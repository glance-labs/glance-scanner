#!/usr/bin/env node

import { Command, Option } from 'commander';
import { renderPath, renderField, renderEvidence, escapeControls, renderMessage } from './render-safe';
import type { CheckedLocation, Discovery } from './surfaces';
import type { Inventory, ScannedTarget, SurfaceReport, TreeConfig } from './surfaces/types';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { MARK } from './brand';
import { nothingFoundToScan } from './verdict';
import { openRepoClone, parseRepoFlags, type RepoClone, releaseClone } from './allowed-repo-url';
import { DEFAULT_FAIL_ON, EXIT_INCOMPLETE, exitCodeFor, parseFailOn } from './exit-code';
import {
  DEFAULT_BASELINE_PATH,
  QUOTED_CONTEXT_LABEL,
  UNRECOGNIZED_CONFIG,
  UNSCANNED_DIR,
  UNSCANNED_FILE,
  type FindingContext,
} from './surfaces/types';
import { toSarif, serializeSarif, SARIF_CATEGORY_RE, type SarifContext, type UnparsedKind } from './sarif';
import { readInventory } from './inventory';
import { performance } from 'node:perf_hooks';
import { createVerboseLog } from './verbose';
import { cloneTreeConfigWarning, resolveTreeConfig } from './tree-config';

const program = new Command();

const FAIL_ON_HELP = 'Lowest severity that exits 1: critical, high, medium, low, or none';
const SARIF_HELP =
  'Emit the report as one SARIF 2.1.0 log on stdout, for GitHub code scanning. Never carries matched text';
const sarifCategoryHelp = (report: string) =>
  `With --sarif, the run category (automationDetails.id); default glance-scanner/${report}/`;
const IGNORE_TREE_CONFIG_HELP =
  "Leave the scanned tree's own .glance/baseline.yml and .glance/allow.yml unread, so they cannot hide a finding. A --baseline file still applies";
const EXIT_CODES_HELP = `
Exit codes:
  0  scan complete, nothing at or above --fail-on
  1  findings at or above --fail-on
  2  scan incomplete, or an error (wins over 1; --allow-incomplete opts out)`;

interface SarifFlags {
  sarif?: boolean;
  sarifCategory?: string;
  json?: boolean;
  evidence?: boolean;
  includeMemoryEvidence?: boolean;
  listCategories?: boolean;
  listRules?: boolean;
}

/**
 * Usage errors for the SARIF flags, before any scanning. Returns the category to
 * stamp, or undefined without `--sarif`. `--evidence` is refused, not ignored:
 * SARIF has no evidence channel.
 */
function sarifCategoryFor(command: 'surfaces' | 'ai_analyze', options: SarifFlags): string | undefined {
  if (options.sarifCategory !== undefined && !options.sarif) throw new Error('--sarif-category needs --sarif');
  if (!options.sarif) return undefined;
  if (options.json) throw new Error('--sarif and --json are two output formats; pick one');
  if (options.evidence || options.includeMemoryEvidence) {
    throw new Error('--sarif never carries matched text; drop --evidence and --include-memory-evidence');
  }
  if (options.listCategories)
    throw new Error('--list-categories has its own JSON output; it cannot be combined with --sarif');
  if (options.listRules) throw new Error('--list-rules has its own JSON output; it cannot be combined with --sarif');
  // The default is a public contract (ADR 0013): GitHub replaces an upload with the same category.
  const category = options.sarifCategory ?? `glance-scanner/${command}/`;
  if (!SARIF_CATEGORY_RE.test(category)) throw new Error(`--sarif-category must match ${SARIF_CATEGORY_RE.source}`);
  return category;
}

function realOr(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Where SARIF paths are relative to: `srcRoot` (the working directory, or the
 * clone under `--repo`) and home, as real paths. Discovery and the engines
 * keep the spelling the user typed (`--dir /tmp/t-link`, a symlinked home or
 * CI workspace), so each typed root that is a symlink is an alias for its real
 * path; without it every result under it would be a file:// outside the repo.
 */
function sarifContext(category: string, srcRoot: string, ...typed: Array<string | undefined>): SarifContext {
  const aliases: Array<[string, string]> = [];
  for (const t of [os.homedir(), ...typed]) {
    if (!t) continue;
    const abs = path.resolve(t);
    const to = realOr(abs);
    if (to !== abs && !aliases.some(([from]) => from === abs)) aliases.push([abs, to]);
  }
  return {
    srcRoot: realOr(srcRoot),
    home: realOr(os.homedir()),
    aliases,
    version: VERSION,
    category,
    resultCap: Number(process.env.GLANCE_TEST_SARIF_RESULT_CAP) || undefined,
  };
}

/**
 * Writes a SARIF log to stdout. True when GitHub's result cap cut it: an
 * upload would close the alerts for every result left out, so the caller
 * treats it as an incomplete scan.
 */
function writeSarif(log: ReturnType<typeof toSarif>): boolean {
  process.stdout.write(serializeSarif(log));
  const cap = log.runs[0].invocations?.[0].toolExecutionNotifications?.find(
    (n) => n.descriptor?.id === 'glance/result-cap',
  );
  if (cap) console.error(`scan incomplete: ${cap.message.text}`);
  return !!cap;
}

const VERSION: string = require('../package.json').version;

// Commander exits 1 on a rejected command line, which reads as a finding. Exit 2
// instead; `--help` and `--version` (exit code 0) fall through to commander.
// Set before any subcommand is declared: commander copies it to each one.
program
  .name('glance-scanner')
  .description(
    'Security scanner for AI agents: scans MCP server configs, skills and other instruction files. No API key needed.',
  )
  .version(require('../package.json').version)
  .option('-v, --verbose', 'Show scan progress on stderr')
  .configureHelp({ showGlobalOptions: true })
  .showHelpAfterError()
  .exitOverride((err) => {
    if (err.exitCode !== 0) process.exit(EXIT_INCOMPLETE);
  });

/**
 * Exit with a status without discarding output already written: `process.exit()`
 * drops stdout still queued for a pipe, truncating a report at 64 KB. So no
 * `process.exit()` in this file: set `process.exitCode` and return, or call this.
 * The unref'd timer keeps a flush that never completes from hanging a CI job.
 */
function exitAfterFlush(code: number): never {
  process.exitCode = code;
  const out = process.stdout;
  if (out.writableLength) {
    out.write('', () => process.exit(code));
    setTimeout(() => process.exit(code), 2000).unref();
  } else {
    process.exit(code);
  }
  return undefined as never;
}

// ── scan command ───────────────────────────────────────────────
//
// An agent reads MCP server entries and skill files as configuration and instruction.
// They are the same on every host, so every platform adapter gets this from the shipped CLI.
const scan = program
  .command('scan [dir]')
  .description('Scan agent surfaces: MCP server configs, skills and other instruction files')
  .option(
    '--inventory <path>',
    'Inventory JSON produced by a platform adapter. Replaces discovery, so it cannot be combined with --dir, --repo, --scan-global-common-paths or --follow-outside-symlinks',
  )
  .option(
    '--dir <dir>',
    'The same as the [dir] argument: the directory to walk for agent surfaces (default: the current directory)',
  )
  .option(
    '--repo <url>',
    'Remote Git repository URL (https:// or git@host:path; clones to a temp dir and walks it). Not with --dir or --inventory. The clone is deleted unless --keep-clone',
  )
  .option('--keep-clone', 'With --repo, leave the clone on disk. The report dir is that directory')
  .option('--ignore-tree-config', IGNORE_TREE_CONFIG_HELP)
  .option(
    '--baseline <path>',
    `Baseline configuration file to read instead of ${DEFAULT_BASELINE_PATH} in the scanned directory. The file must exist. A relative path is read from the current directory, not from --dir`,
  )
  .option(
    '--scan-global-common-paths',
    'Also check the named home and global agent locations (~/.claude.json, ~/.claude/skills, Claude Desktop config, ...). Never walks the home directory',
  )
  .option(
    '--follow-outside-symlinks',
    'Read what a symlink an agent loads leads to outside the scanned directory, instead of naming it and exiting 2. Never a credential or agent session file. Not with --repo or --inventory',
  )
  .option('--json', 'Emit the report as JSON')
  .option('--sarif', SARIF_HELP)
  .option('--sarif-category <id>', sarifCategoryHelp('surfaces'))
  .option('--evidence', 'Include matched text on each finding. Off by default: the caller is sometimes an LLM prompt.')
  .option(
    '--include-memory-evidence',
    'With --evidence, also include matched text from memory files the agent wrote, such as MEMORY.md. Off by default: an agent copies into memory whatever it read.',
  )
  .option(
    '--list-categories',
    'Print the categories that group the rules, as JSON, and exit. --list-rules prints the rules of each one.',
  )
  .option('--list-rules', 'Print every rule this engine has, grouped by category, as JSON, and exit.')
  .option(
    '--policy <level>',
    'balanced (default) reports a directive inside code at medium, with the context in_code; strict reports it as written. There is no "off" level.',
  )
  .option('--fail-on <level>', FAIL_ON_HELP, DEFAULT_FAIL_ON)
  .option('--allow-incomplete', 'Do not exit 2 when part of the scan did not happen; exit on findings alone')
  .option(
    '--max-file-mb <n>',
    'Report any agent surface file in the scanned directory larger than this many megabytes (default 1)',
  )
  .addOption(new Option('--root <dir>').hideHelp())
  .addHelpText('after', EXIT_CODES_HELP)
  .action(async (dirArg: string | undefined, options) => {
    const startedAt = performance.now();
    const verboseLog = createVerboseLog(!!program.opts().verbose);
    let clone: RepoClone | null = null;
    let failed = false;
    try {
      if (dirArg !== undefined) {
        if (options.dir !== undefined) throw new Error('name the directory once: as the argument or with --dir');
        options.dir = dirArg;
      }
      if (options.root !== undefined) {
        console.error("error: unknown option '--root'");
        console.error('hint: --root is now --dir');
        process.exitCode = EXIT_INCOMPLETE;
        return;
      }
      const sarifCategory = sarifCategoryFor('surfaces', options);
      const failOn = parseFailOn(options.failOn);
      const maxFileBytes = parseMaxFileMb(options.maxFileMb);
      const {
        scanSurfaces,
        discoverSurfaces,
        unlistedInto,
        createTreeListing,
        resolvePolicy,
        unparsedConfigKind,
        loadBaseline,
        CATEGORIES,
        rulesByCategory,
      } = require('./surfaces');

      // Answered before any input is required: a consumer asking what this
      // engine can emit should not have to have something to scan.
      if (options.listRules) {
        console.log(JSON.stringify({ schema: 1, categories: rulesByCategory() }, null, 2));
        process.exitCode = 0;
        return;
      }
      if (options.listCategories) {
        console.log(JSON.stringify({ schema: 1, categories: CATEGORIES }, null, 2));
        console.error('note: --list-rules prints every rule, grouped by category');
        process.exitCode = 0;
        return;
      }

      const { policy, warnings } = resolvePolicy(options.policy);

      const dirFlag: string | undefined = options.dir;
      // An empty value is an unset shell variable. Falling back to the current
      // directory would scan something the person did not name.
      if (dirFlag === '' || options.inventory === '' || options.baseline === '') {
        throw new Error('--dir, --inventory and --baseline need a path; got an empty value');
      }
      // Checked before the clone, so a refused combination costs no network.
      const repoRequest = parseRepoFlags(options);
      if (repoRequest) {
        for (const [flag, set] of [
          ['--dir', dirFlag],
          ['--inventory', options.inventory],
          ['--follow-outside-symlinks', options.followOutsideSymlinks],
        ]) {
          if (set !== undefined) throw new Error(`--repo walks its clone; it cannot be combined with ${flag}`);
        }
        clone = await openRepoClone(repoRequest);
      }
      const walkDir: string | undefined = clone?.dir ?? dirFlag;

      // Read before the walk, so a bad baseline fails at once. With --inventory
      // there is no walk, and the current directory is the scanned directory,
      // as it is without --dir. discoverSurfaces resolves --dir the same way.
      const scannedDir = options.inventory === undefined && walkDir !== undefined ? walkDir : process.cwd();
      const treeConfig: TreeConfig = resolveTreeConfig(scannedDir, {
        baselineFlag: options.baseline,
        walked: options.inventory === undefined,
        ignored: !!options.ignoreTreeConfig,
      });
      // A cloned repository is someone else's, so its own config can hide what it holds.
      const treeWarning = clone && cloneTreeConfigWarning(treeConfig);
      if (treeWarning) console.error(treeWarning);
      const baseline = loadBaseline(path.resolve(scannedDir), options.baseline, treeConfig);

      let inv: Inventory;
      let discovery: Discovery | null = null;
      // Discovery and the scan's own walks read the tree through one listing.
      const listing = createTreeListing();
      if (options.inventory !== undefined) {
        // The adapter that wrote the inventory did the discovery. Mixing in a
        // walk or the global locations would scan things it chose to leave out.
        if (dirFlag !== undefined || options.scanGlobalCommonPaths || options.followOutsideSymlinks) {
          throw new Error(
            '--inventory replaces discovery; it cannot be combined with --dir, --scan-global-common-paths or --follow-outside-symlinks',
          );
        }
        inv = readInventory(options.inventory);
      } else {
        discovery = discoverSurfaces({
          dir: walkDir ?? process.cwd(),
          scanGlobalCommonPaths: !!options.scanGlobalCommonPaths,
          followOutsideSymlinks: !!options.followOutsideSymlinks,
          cloned: !!clone,
          listing,
        }) as Discovery;
        inv = discovery.inventory;
      }
      // The auto-run walk can meet a directory discovery did not walk: it joins
      // `unscanned_dirs`, named once.
      const unlistedDirs = new Set<string>(discovery?.unscanned_dirs);

      // Every directory-scoped check takes `discovery.dir`, never the flag, so
      // an implicit and an explicit directory scan the same way.
      const report = await scanSurfaces(inv, {
        evidence: !!options.evidence,
        memoryEvidence: !!options.includeMemoryEvidence,
        policy,
        warnings,
        configScanRoots: discovery ? [discovery.dir] : [],
        autorunDir: discovery ? discovery.dir : undefined,
        autorunGlobalLocations: discovery?.global_common_paths.checked
          ? discovery.global_common_paths.locations
          : undefined,
        autorunPlugins: discovery?.plugin_configs,
        bundleRoots: discovery?.bundle_roots,
        scanGlobalCommonPaths: !!discovery?.global_common_paths.checked,
        followOutsideSymlinks: !!options.followOutsideSymlinks,
        followedOutside: discovery?.followed_outside,
        unscannedDirs: discovery?.unscanned_dirs,
        cloned: !!clone,
        maxFileBytes,
        baseline,
        treeConfig,
        onVerbose: verboseLog,
        listing,
        unlisted: unlistedInto(unlistedDirs),
        unscannedFiles: discovery?.unscanned_files,
        relinked: discovery?.relinked,
      });
      if (discovery && unlistedDirs.size) discovery.unscanned_dirs = [...unlistedDirs].sort();
      // An inventory may list source files; the scan never reads
      // them. Say so, or a clean report could read as covering them.
      const codeFiles = inv && Array.isArray(inv.code_files) ? inv.code_files.length : 0;
      if (codeFiles > 0) {
        console.error(
          `note: the inventory lists ${codeFiles} code file${codeFiles === 1 ? '' : 's'}; ` +
            'glance-scanner does not scan source code.',
        );
      }

      // A config that was present and still not JSON was not scanned.
      // Say so, exit 2, and do not present a clean result.
      // `--allow-incomplete` keeps the report and exits on findings alone.
      const unparsed: string[] = inv?.unparsed_configs || [];
      const pluginConfigs = new Set((discovery?.plugin_configs || []).map((c) => c.path));
      const kindOf = (p: string) => unparsedConfigKind(p, pluginConfigs.has(p)) as UnparsedKind;
      const unparsedKinds = unparsed.map((p) => ({ path: p, kind: kindOf(p) }));
      for (const { path: p, kind } of unparsedKinds) {
        console.error(`scan incomplete: unparsed ${kind}: ${escapeControls(p)}`);
      }
      // Parsed, but no server map the scanner reads: the servers went unchecked.
      const unrecognized: string[] = inv?.unrecognized_configs || [];
      const unrecognizedKinds = unrecognized.map((p) => ({ path: p, kind: kindOf(p) }));
      for (const { path: p, kind } of unrecognizedKinds) {
        console.error(`scan incomplete: ${kind} ${UNRECOGNIZED_CONFIG}: ${escapeControls(p)}`);
      }
      // Found, then not read or scanned, in this run: scanSurfaces sets the
      // list and drops one the input carried. Each was named on stderr as it failed.
      const unscanned: string[] = inv?.unscanned_files || [];
      // Directories the walk could not list: whatever they hold went unread.
      // Each was named on stderr, with its reason, as the walk met it.
      const unscannedDirs: string[] = discovery?.unscanned_dirs || [];
      const incomplete = unparsed.length + unrecognized.length + unscanned.length + unscannedDirs.length > 0;
      if (sarifCategory !== undefined || options.json) {
        // The report goes to stdout; the job log is stderr. A baseline in use
        // and what it baselined belong in the log, as `scan incomplete:` does.
        for (const w of report.warnings || []) {
          if (w.code === 'baseline') console.error(`warning: ${escapeControls(w.message)}`);
        }
        for (const line of baselinedLines(report)) console.error(line);
      }

      let cut = false;
      if (sarifCategory !== undefined) {
        cut = writeSarif(
          toSarif(
            {
              command: 'surfaces',
              report,
              unparsed: unparsedKinds,
              unrecognized: unrecognizedKinds,
              unscanned,
              unscannedDirs,
              // A file found and not scanned, or a directory not listed, is not "nothing was present".
              scannedNothing:
                !!discovery && report.total_scanned === 0 && unscanned.length === 0 && unscannedDirs.length === 0,
              baselineLabel: baseline.label,
              globalCommonPathsChecked: !!discovery?.global_common_paths.checked,
            },
            // The clone sits under os.tmpdir(), which is behind a symlink on macOS.
            sarifContext(sarifCategory, clone?.dir ?? process.cwd(), dirFlag, clone?.dir),
          ),
        );
      } else if (options.json) {
        // `repo` under --repo; `tree_config` whenever the tree holds Glance files of its own.
        const scanned: ScannedTarget = {
          ...(clone ? { repo: clone.repo } : {}),
          ...(treeConfig.files.length ? { tree_config: treeConfig } : {}),
        };
        console.log(
          JSON.stringify(
            {
              ...report,
              ...(discovery
                ? {
                    ...discovery,
                    inventory: undefined,
                    plugin_configs: undefined,
                    bundle_roots: undefined,
                    followed_outside: undefined,
                    relinked: undefined,
                    // Only the locations that were found: which paths we try is ours.
                    global_common_paths: discovery.global_common_paths.checked
                      ? {
                          checked: true,
                          locations: discovery.global_common_paths.locations.filter((l) => l.found),
                        }
                      : discovery.global_common_paths,
                  }
                : {}),
              ...scanned,
              ...(unparsed.length ? { unparsed_configs: unparsed } : {}),
              ...(unrecognized.length ? { unrecognized_configs: unrecognized } : {}),
              ...(unscanned.length ? { unscanned_files: unscanned } : {}),
            },
            null,
            2,
          ),
        );
      } else {
        // Say where we looked BEFORE saying what we found. A clean report from
        // a scanner that checked nothing looks exactly like a clean machine,
        // and absence reported is the only thing that separates them.
        if (discovery) printDiscovery(discovery, clone?.repo);
        let noFindings = 'nothing to report.';
        if (incomplete) {
          // Name everything that went unchecked, across the files of each reason.
          const kindOf = (kinds: { kind: UnparsedKind }[]): UnparsedKind => {
            const mcp = kinds.some((u) => u.kind !== 'auto-run config');
            const autorun = kinds.some((u) => u.kind !== 'MCP config');
            return mcp && autorun ? 'MCP and auto-run config' : mcp ? 'MCP config' : 'auto-run config';
          };
          noFindings = [
            'scan incomplete.',
            ...(unparsed.length ? [`An ${kindOf(unparsedKinds)} was present and could not be parsed.`] : []),
            ...(unrecognized.length ? [`An ${kindOf(unrecognizedKinds)} ${UNRECOGNIZED_CONFIG}.`] : []),
            ...(unscanned.length ? [`A file ${UNSCANNED_FILE}.`] : []),
            ...(unscannedDirs.length
              ? [
                  `${unscannedDirs.length === 1 ? 'A directory' : 'Directories'} ${UNSCANNED_DIR}: ${namePaths(unscannedDirs)}.`,
                ]
              : []),
          ].join(' ');
        } else if (discovery && report.total_scanned === 0) {
          noFindings = nothingFoundToScan({
            repo: !!clone,
            alsoGlobal: discovery.global_common_paths.checked,
          });
        }
        printSurfaceReport(report, !!options.evidence, !discovery, noFindings);
      }
      // Set the code and return; do NOT call process.exit() here: it would
      // truncate a piped report (see exitAfterFlush).
      process.exitCode = exitCodeFor({
        severities: report.findings.map((f) => f.severity),
        failOn,
        incomplete: incomplete || cut,
        allowIncomplete: !!options.allowIncomplete,
      });
      return;
    } catch (err: unknown) {
      failed = true;
      console.error(`error: ${renderMessage(err)}`);
    } finally {
      // Before exitAfterFlush, whose process.exit would skip a finally.
      if (clone) releaseClone(clone, (line) => console.error(line));
      verboseLog('scan complete', { total_ms: Math.round(performance.now() - startedAt) });
    }
    if (failed) exitAfterFlush(2);
  });

// The old name of `scan`. Hidden, and it hands its arguments to `scan` unread.
// shortcut: a `--` is lost on the way, so a directory named like an option needs --dir= here.
const surfaces = program
  .command('surfaces', { hidden: true })
  .helpOption(false)
  .allowUnknownOption()
  .allowExcessArguments()
  .action(async (_options, command: Command) => {
    await scan.parseAsync(command.args, { from: 'user' });
  });
surfaces.outputHelp = (context) => scan.outputHelp(context);

function parseMaxFileMb(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const mb = Number(value);
  if (!Number.isFinite(mb) || mb <= 0) throw new Error(`--max-file-mb must be a positive number, got ${value}`);
  return Math.floor(mb * 1024 * 1024);
}

const GLOBAL_NOT_CHECKED =
  'home and global agent paths not checked (~/.claude.json, ~/.claude/, Claude Desktop config). ' +
  'Add --scan-global-common-paths to include them.';

/**
 * Where this run looked, before what it found, so a clean project is never
 * read as a clean agent setup. Each location found is named; the paths that
 * held nothing are not counted, because the user may never have made them.
 */
function printDiscovery(d: Discovery, repo?: string): void {
  console.log(`${MARK} agent surfaces`);
  console.log(`  dir ${escapeControls(d.dir)}`);
  if (repo) console.log(`  repo ${escapeControls(repo)}`);
  if (d.dir_is_home) {
    console.log('  this is your home directory, and all of it was walked: downloads and transcripts too.');
    console.log('  To check only the paths an agent loads, run from a project with --scan-global-common-paths.');
  }
  const g = d.global_common_paths;
  if (g.checked) printLocations('  home and global agent paths', g.locations);
  else console.log(`  ${GLOBAL_NOT_CHECKED}`);
}

function printLocations(label: string, locations: CheckedLocation[]): void {
  const found = locations.filter((c) => c.found);
  console.log(`${label}: checked; found ${found.length}`);
  for (const c of found) console.log(`    found   ${escapeControls(c.path)}`);
}

/**
 * A `baselined:` line per baselined finding, then an `also in` line per copy.
 * Baselined, not dropped: a planted baseline entry has to stay visible too.
 */
function baselinedLines(report: SurfaceReport): string[] {
  const out: string[] = [];
  for (const b of report.baselined || []) {
    out.push(
      `baselined: ${renderField(b.severity).padEnd(8)} ${renderField(b.rule).padEnd(30)} ${renderPath(b.path, b.line)}  [${renderField(b.id, 16)}] (${escapeControls(b.reason)})`,
    );
    for (const p of b.also_in || []) out.push(`           also in ${renderPath(p)}`);
  }
  return out;
}

/** Human-readable surface report. `noFindings` is the line printed when there are none. */
function printSurfaceReport(report: SurfaceReport, withEvidence: boolean, header: boolean, noFindings: string): void {
  const c = report.counts;
  if (header) console.log(`${MARK} agent surfaces`);
  console.log(
    `  policy ${report.policy}  |  scanned ${report.total_scanned}  |  critical ${c.critical}  high ${c.high}  medium ${c.medium}  info ${c.info}`,
  );
  for (const w of report.warnings || []) {
    // A warning names a path: the planted-.glance.json warning exists to say
    // WHICH file inside the scanned tree it ignored. That path is written by
    // the same person who planted the config.
    console.log(`  warning: ${escapeControls(w.message)}`);
  }
  for (const a of report.allowed || []) {
    // Allowed, not dropped: a planted allowlist entry has to stay visible.
    console.log(
      `  allowed: ${renderPath(a.path)} ${escapeControls(a.event)} ${escapeControls(a.command)} (${escapeControls(a.reason)})`,
    );
  }
  for (const line of baselinedLines(report)) console.log(`  ${line}`);
  if (!report.findings.length) {
    console.log(`  ${noFindings}`);
    return;
  }
  console.log();
  for (const f of report.findings) {
    // Every value here came out of the scanned tree: path and evidence go through
    // render-safe; severity, rule and id are whitelisted because they are ours.
    const loc = renderPath(f.path, f.line);
    console.log(
      `  ${renderField(f.severity).padEnd(8)} ${renderField(f.rule).padEnd(30)} ${loc}  [${renderField(f.id, 16)}]`,
    );
    // Ours, computed: a count and line numbers, never text from the tree.
    if (f.entries !== undefined && Number.isInteger(f.entries) && f.entries > 1) {
      const lines = (f.entry_lines || []).filter((l) => Number.isInteger(l));
      console.log(
        `           ${f.entries} hook entries in this file${lines.length ? `, lines ${lines.join(', ')}` : ''}`,
      );
    }
    // The context marker is display only, added here: the id is over the raw evidence and `contexts` has
    // the reasons for JSON. The label is ours and sits outside the escaped evidence. `in_code` has none
    // here: its evidence already starts with "in fenced block: ".
    if (withEvidence && f.evidence) {
      const marker = (f.contexts || [])
        .filter((c: FindingContext) => c !== 'in_code' && Object.hasOwn(QUOTED_CONTEXT_LABEL, c))
        .map((c: FindingContext) => QUOTED_CONTEXT_LABEL[c])
        .join('; ');
      console.log(`           ${marker ? `${marker}: ` : ''}${renderEvidence(f.evidence)}`);
    }
  }
  if (!withEvidence) {
    console.log();
    console.log('  Matched text is withheld. Re-run with --evidence to see it.');
  } else if (report.findings.some((f) => f.evidence_withheld === 'memory')) {
    console.log();
    console.log('  Matched text in memory files is withheld. Add --include-memory-evidence to see it.');
  }
}

/** Up to eight paths from the tree, escaped, then a count of the rest. */
function namePaths(paths: string[]): string {
  const more = paths.length > 8 ? `, and ${paths.length - 8} more` : '';
  return (
    paths
      .slice(0, 8)
      .map((p) => renderPath(p))
      .join(', ') + more
  );
}

// ── detector command ───────────────────────────────────────────
//
// `lint` answers "would the loader take this package"; `test` answers "does it
// do what it says". Not behind GLANCE_DETECTORS, so a contributor can lint a
// package before turning the engine on.
const detector = program.command('detector').description('Detector package tooling: lint and test a rule package');

detector
  .command('lint <path>')
  .description('Validate a detector package against the manifest and rule schemas and the engine limits')
  .action((target: string) => {
    const { lint } = require('./detectors/lint');
    const res = lint(target);
    for (const line of res.lines) console.log(line);
    if (!res.ok) exitAfterFlush(1);
  });

detector
  .command('test <path>')
  .description("Run a package's inline fixtures, and the gate that every rule fires on >=1 tp and is silent on >=1 fp")
  .action((target: string) => {
    const { test } = require('./detectors/lint');
    const res = test(target);
    for (const line of res.lines) console.log(line);
    if (!res.ok) exitAfterFlush(1);
  });

detector
  .command('list')
  .description('Print the loaded detector packages, with tier, version and lineage, as JSON')
  .action(() => {
    const { discover, describe } = require('./detectors/loader');
    console.log(JSON.stringify(describe(discover()), null, 2));
  });

// ── safe-excerpt command ───────────────────────────────────────
//
// For an agent triaging a surfaces report: the finding is named by id, so a
// hostile path never reaches the agent's shell, and its lines arrive fenced.
program
  .command('safe-excerpt')
  .description(
    "Print a surfaces finding's lines inside a fenced block, with hidden characters made visible, for an agent to triage",
  )
  .requiredOption('--report <file>', 'A surfaces --json report')
  .requiredOption('--id <id>', "The finding's id in that report")
  .option('--before <n>', 'Lines shown before the finding', '5')
  .option('--after <n>', 'Lines shown after the finding', '5')
  .option('--whole', 'Show the whole file')
  .action((options: { report: string; id: string; before: string; after: string; whole?: boolean }) => {
    const { excerpt } = require('./safe-excerpt');
    let reportText: string;
    try {
      reportText = fs.readFileSync(options.report, 'utf8');
    } catch {
      console.error('safe-excerpt: cannot read the report');
      exitAfterFlush(2);
    }
    const count = (v: string) => (/^\d+$/.test(v) ? Number(v) : NaN);
    const res = excerpt(reportText, options.id, {
      before: count(options.before),
      after: count(options.after),
      whole: !!options.whole,
    });
    for (const line of res.lines) (res.ok ? console.log : console.error)(line);
    if (!res.ok) exitAfterFlush(2);
  });

// ── ai-analyze-check command ───────────────────────────────────
//
// For the agent running the experimental scanner-ai-analyze skill: the
// skill writes its report as JSON; this checks it and, with --sarif, converts it.
program
  .command('ai-analyze-check')
  .description(
    'Experimental: check that a scanner-ai-analyze report matches its schema; with --sarif, print it as SARIF',
  )
  .requiredOption('--report <file>', 'The JSON report the skill wrote')
  .option(
    '--sarif',
    `${SARIF_HELP}. Model findings vary between runs, so code scanning alerts may open and close from one run to the next`,
  )
  .option('--sarif-category <id>', sarifCategoryHelp('ai_analyze'))
  .action((options: { report: string; sarif?: boolean; sarifCategory?: string }) => {
    const { checkReport } = require('./ai-analyze-check');
    let input: unknown;
    let sarifCategory: string | undefined;
    try {
      sarifCategory = sarifCategoryFor('ai_analyze', options);
      input = JSON.parse(fs.readFileSync(options.report, 'utf8'));
    } catch (err) {
      console.error(`ai-analyze-check: ${renderMessage(err)}`);
      return exitAfterFlush(2);
    }
    const checked = checkReport(input);
    if (!checked.ok) {
      for (const e of checked.errors) console.error(`ai-analyze-check: ${e}`);
      return exitAfterFlush(2);
    }
    const { report } = checked;
    if (sarifCategory === undefined) {
      console.error(`ai-analyze-check: the report matches the schema (${report.findings.length} findings)`);
      return;
    }
    // An uploaded partial run closes the alerts it did not look for.
    if (report.incomplete.length) {
      console.error('ai-analyze-check: --sarif refuses a report whose incomplete is not empty');
      return exitAfterFlush(2);
    }
    const cut = writeSarif(
      toSarif(
        {
          command: 'ai_analyze',
          findings: report.findings,
          engines: report.engines,
          incompleteReasons: report.incomplete,
          skippedDirs: report.skipped_dirs,
        },
        sarifContext(sarifCategory, report.dir),
      ),
    );
    if (cut) process.exitCode = EXIT_INCOMPLETE;
  });

program.parse();

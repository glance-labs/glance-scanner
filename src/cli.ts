#!/usr/bin/env node

import { Command, Option } from 'commander';
import { renderPath, renderField, renderEvidence, escapeControls, renderMessage } from './render-safe';
import type { CheckedLocation, Discovery } from './surfaces';
import type { Inventory, ScannedTarget, SurfaceReport, TreeConfig } from './surfaces/types';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { dotenvSetsNodeOptions } from './dotenv-safe';
import type { ToolFinding } from './tools-orchestrator';
import {
  type EngineRun,
  type NetworkContact,
  failedEngines,
  NO_PYTHON_FILES_REASON,
  networkContacts,
  networkLine,
} from './engine-run';
import { type FindingsReport, FindingsDeduplicator } from './deduplicator';
import { MARK } from './brand';
import { nothingFoundToScan, verdictLine, actionFor, isAuditClass, type Frame } from './verdict';
import { analyzeReportDir, relativiseFindings } from './finding-paths';
import { displayAllowedRepoUrl, openRepoClone, parseRepoFlags, type RepoClone, releaseClone } from './allowed-repo-url';
import { loadDenylist } from './package-denylist';
import { DEFAULT_FAIL_ON, EXIT_INCOMPLETE, exitCodeFor, incompleteScanReasons, parseFailOn } from './exit-code';
import {
  DEFAULT_BASELINE_PATH,
  QUOTED_CONTEXT_LABEL,
  UNRECOGNIZED_CONFIG,
  UNSCANNED_DIR,
  UNSCANNED_FILE,
  couldNotList,
  type FindingContext,
} from './surfaces/types';
import { toSarif, serializeSarif, SARIF_CATEGORY_RE, type SarifContext, type UnparsedKind } from './sarif';
import { readInventory, codeTarget } from './inventory';
import { performance } from 'node:perf_hooks';
import { createVerboseLog } from './verbose';
import { cloneTreeConfigWarning, resolveTreeConfig } from './tree-config';

const program = new Command();

const FAIL_ON_HELP = 'Lowest severity that exits 1: critical, high, medium, low, or none';
const SARIF_HELP =
  'Emit the report as one SARIF 2.1.0 log on stdout, for GitHub code scanning. Never carries matched text';
const SARIF_CATEGORY_HELP = 'With --sarif, the run category (automationDetails.id); default glance-scanner/<command>/';
const UNSAFE_ENABLE_PIP_HELP =
  'With --with-dependencies, let pip-audit install requirements files with pip, so packages with no wheel are built and audited too. Building them runs code the scanned tree chooses';
const ALLOW_NPMRC_REGISTRY_HELP =
  "Let npm audit use a registry the scanned directory's .npmrc sets, and send the dependency list there. Without it, npm audit does not run when the .npmrc sets one";
const UNSAFE_ENABLE_PYLINT_HOOKS_HELP =
  "With --with-linting, let pylint run the init-hook and load-plugins the scanned project's pylint config sets. They run code from the scanned tree. Without it, pylint does not run when either is set";
const UNSAFE_ENABLE_PIP_WARNING =
  'warning: --unsafe-enable-pip: pip-audit installs the requirements with pip, which can run code the scanned tree chooses';
const IGNORE_TREE_CONFIG_HELP =
  "Leave the scanned tree's own .glance/baseline.yml and .glance/allow.yml unread, so they cannot hide a finding. A --baseline file still applies";
const EXIT_CODES_HELP = `
Exit codes:
  0  scan complete, nothing at or above --fail-on
  1  findings at or above --fail-on
  2  scan incomplete or tool error (wins over 1; --allow-incomplete opts out)`;

interface SarifFlags {
  sarif?: boolean;
  sarifCategory?: string;
  json?: boolean;
  evidence?: boolean;
  includeMemoryEvidence?: boolean;
  listCategories?: boolean;
}

/**
 * Usage errors for the SARIF flags, before any scanning. Returns the category to
 * stamp, or undefined without `--sarif`. `--evidence` is refused, not ignored:
 * SARIF has no evidence channel.
 */
function sarifCategoryFor(command: 'surfaces' | 'analyze' | 'ai_analyze', options: SarifFlags): string | undefined {
  if (options.sarifCategory !== undefined && !options.sarif) throw new Error('--sarif-category needs --sarif');
  if (!options.sarif) return undefined;
  if (options.json) throw new Error('--sarif and --json are two output formats; pick one');
  if (options.evidence || options.includeMemoryEvidence) {
    throw new Error('--sarif never carries matched text; drop --evidence and --include-memory-evidence');
  }
  if (options.listCategories)
    throw new Error('--list-categories has its own JSON output; it cannot be combined with --sarif');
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

/**
 * Human-facing progress output, silenced by `--json`: anything a machine
 * consumes goes to stdout alone; anything a person reads goes through here.
 */
let quietHumanOutput = false;
function say(msg = ''): void {
  if (!quietHumanOutput) console.log(msg);
}

// Commander exits 1 on a rejected command line, which reads as a finding. Exit 2
// instead; `--help` and `--version` (exit code 0) fall through to commander.
// Set before any subcommand is declared: commander copies it to each one.
program
  .name('glance-scanner')
  .description('Security scanner for AI agents. Static analysis by default (semgrep + npm audit), no API key needed.')
  .version(require('../package.json').version)
  .option('-v, --verbose', 'Show scan progress on stderr. On analyze, also print the code around each finding')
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
// skill writes analyze's JSON schema; this checks it and, with --sarif, converts it.
program
  .command('ai-analyze-check')
  .description(
    'Experimental: check that a scanner-ai-analyze report matches the analyze --json schema; with --sarif, print it as SARIF',
  )
  .requiredOption('--report <file>', 'The JSON report the skill wrote')
  .option(
    '--sarif',
    `${SARIF_HELP}. Model findings vary between runs, so code scanning alerts may open and close from one run to the next`,
  )
  .option('--sarif-category <id>', SARIF_CATEGORY_HELP)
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
      console.error(
        `ai-analyze-check: the report matches the analyze --json schema (${report.findings.length} findings)`,
      );
      return;
    }
    // As analyze's exit 2: an uploaded partial run closes the alerts it did not look for.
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

// ── surfaces command ───────────────────────────────────────────
//
// MCP server entries and skill files are read by the agent as configuration and
// instruction, and neither npm audit nor semgrep reads them. They are the same
// on every host, so every platform adapter gets this from the shipped CLI.
program
  .command('surfaces')
  .description('Scan agent surfaces: MCP server configs, skills and other instruction files')
  .option(
    '--inventory <path>',
    'Inventory JSON produced by a platform adapter. Replaces discovery, so it cannot be combined with --dir, --repo or --scan-global-common-paths',
  )
  .option('--dir <dir>', 'Directory to walk for agent surfaces (default: the current directory)')
  .option(
    '--repo <url>',
    'Remote Git repository URL (https:// or git@host:path; clones to a temp dir and walks it, as analyze --repo). Not with --dir or --inventory. The clone is deleted unless --keep-clone',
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
    '--list-global-paths',
    'With --scan-global-common-paths, print every home and global location, found or absent. The default names the hosts and the found locations, and counts absent ones per host',
  )
  .option('--json', 'Emit the report as JSON')
  .option('--sarif', SARIF_HELP)
  .option('--sarif-category <id>', SARIF_CATEGORY_HELP)
  .option('--evidence', 'Include matched text on each finding. Off by default: the caller is sometimes an LLM prompt.')
  .option(
    '--include-memory-evidence',
    'With --evidence, also include matched text from memory files the agent wrote, such as MEMORY.md. Off by default: an agent copies into memory whatever it read.',
  )
  .option(
    '--list-categories',
    'Print the categories this engine can emit, as JSON, and exit. Consumers build their maps from this rather than keeping a copy that drifts.',
  )
  .option(
    '--policy <level>',
    'balanced (default) downgrades a directive quoted inside a code fence to fenced_directive/medium; strict reports it as written. There is no "off" level.',
  )
  .option('--fail-on <level>', FAIL_ON_HELP, DEFAULT_FAIL_ON)
  .option('--allow-incomplete', 'Do not exit 2 when part of the scan did not happen; exit on findings alone')
  .option(
    '--max-file-mb <n>',
    'Report any agent surface file in the scanned directory larger than this many megabytes (default 1)',
  )
  .addOption(new Option('--root <dir>').hideHelp())
  .addHelpText('after', EXIT_CODES_HELP)
  .action(async (options) => {
    const startedAt = performance.now();
    const verboseLog = createVerboseLog(!!program.opts().verbose);
    let clone: RepoClone | null = null;
    let failed = false;
    try {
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
      } = require('./surfaces');

      // Answered before any input is required: a consumer asking what this
      // engine can emit should not have to have something to scan.
      if (options.listCategories) {
        console.log(JSON.stringify({ schema: 1, categories: CATEGORIES }, null, 2));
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
      if (options.listGlobalPaths && !options.scanGlobalCommonPaths) {
        throw new Error('--list-global-paths only applies with --scan-global-common-paths');
      }
      if (options.listGlobalPaths && options.sarif) {
        throw new Error('--list-global-paths changes the text report; it cannot be combined with --sarif');
      }
      // Checked before the clone, so a refused combination costs no network.
      const repoRequest = parseRepoFlags(options);
      if (repoRequest) {
        for (const [flag, set] of [
          ['--dir', dirFlag],
          ['--inventory', options.inventory],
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
      const treeWarning = clone && cloneTreeConfigWarning(treeConfig, 'surfaces');
      if (treeWarning) console.error(treeWarning);
      const baseline = loadBaseline(path.resolve(scannedDir), options.baseline, treeConfig);

      let inv: Inventory;
      let discovery: Discovery | null = null;
      // Discovery and the scan's own walks read the tree through one listing.
      const listing = createTreeListing();
      if (options.inventory !== undefined) {
        // The adapter that wrote the inventory did the discovery. Mixing in a
        // walk or the global locations would scan things it chose to leave out.
        if (dirFlag !== undefined || options.scanGlobalCommonPaths) {
          throw new Error(
            '--inventory replaces discovery; it cannot be combined with --dir or --scan-global-common-paths',
          );
        }
        inv = readInventory(options.inventory);
      } else {
        discovery = discoverSurfaces({
          dir: walkDir ?? process.cwd(),
          scanGlobalCommonPaths: !!options.scanGlobalCommonPaths,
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
        maxFileBytes,
        baseline,
        treeConfig,
        onVerbose: verboseLog,
        listing,
        unlisted: unlistedInto(unlistedDirs),
      });
      if (discovery && unlistedDirs.size) discovery.unscanned_dirs = [...unlistedDirs].sort();
      // An inventory may list source files for analyze; surfaces never reads
      // them. Say so, or a clean report could read as covering them.
      const codeFiles = inv && Array.isArray(inv.code_files) ? inv.code_files.length : 0;
      if (codeFiles > 0) {
        console.error(
          `note: the inventory lists ${codeFiles} code file${codeFiles === 1 ? '' : 's'}; ` +
            'surfaces does not scan source code, only `glance-scanner analyze` does.',
        );
      }

      // A config that was present and still not JSON was not scanned. Same
      // contract as analyze: say so, exit 2, and do not present a clean result.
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
            sarifContext(sarifCategory, clone?.dir ?? process.cwd(), dirFlag),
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
                ? { ...discovery, inventory: undefined, plugin_configs: undefined, bundle_roots: undefined }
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
        if (discovery) printDiscovery(discovery, clone?.repo, !!options.listGlobalPaths);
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
          noFindings = nothingFoundToScan('agent configuration', {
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
 * read as a clean agent setup. Found locations are named; absent ones become a
 * count per host unless `--list-global-paths` asks for every one.
 */
function printDiscovery(d: Discovery, repo?: string, listAllPaths = false): void {
  console.log(`${MARK} agent surfaces`);
  console.log(`  dir ${escapeControls(d.dir)}`);
  if (repo) console.log(`  repo ${escapeControls(repo)}`);
  if (d.dir_is_home) {
    console.log('  this is your home directory, and all of it was walked: downloads and transcripts too.');
    console.log('  To check only the paths an agent loads, run from a project with --scan-global-common-paths.');
  }
  const g = d.global_common_paths;
  if (g.checked) printLocations('  home and global agent paths', g.locations, listAllPaths);
  else console.log(`  ${GLOBAL_NOT_CHECKED}`);
}

function printLocations(label: string, locations: CheckedLocation[], listAllPaths: boolean): void {
  const found = locations.filter((c) => c.found);
  // Found first: the number a reader should take away is how many there were,
  // not how long our list is.
  console.log(`${label}: found ${found.length} of ${locations.length} checked`);
  if (listAllPaths) {
    for (const c of locations) {
      console.log(`    ${c.found ? 'found  ' : 'absent '} ${escapeControls(c.path)}`);
    }
    return;
  }
  // A host with no absent location still appears here, so the line says what
  // was checked and not only what was missing.
  const hosts = [...new Set(locations.map((c) => c.harness))].sort();
  console.log(`    hosts   ${hosts.join(', ')}`);
  for (const c of found) console.log(`    found   ${escapeControls(c.path)}`);
  const absent = locations.filter((c) => !c.found);
  if (!absent.length) return;
  const perHost = hosts
    .map((host) => [host, absent.filter((c) => c.harness === host).length] as const)
    .filter(([, n]) => n > 0)
    .map(([host, n]) => `${host} ${n}`)
    .join(', ');
  console.log(`    absent  ${absent.length}: ${perHost}`);
}

/**
 * A `baselined:` line per baselined finding, then an `also in` line per copy.
 * Baselined, not dropped: a planted baseline entry has to stay visible too.
 */
function baselinedLines(report: SurfaceReport): string[] {
  const out: string[] = [];
  for (const b of report.baselined || []) {
    out.push(
      `baselined: ${renderField(b.severity).padEnd(8)} ${renderField(b.category).padEnd(24)} ${renderPath(b.path, b.line)}  [${renderField(b.id, 16)}] (${escapeControls(b.reason)})`,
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
    // render-safe; severity, category and id are whitelisted because they are ours.
    const loc = renderPath(f.path, f.line);
    console.log(
      `  ${renderField(f.severity).padEnd(8)} ${renderField(f.category).padEnd(24)} ${loc}  [${renderField(f.id, 16)}]`,
    );
    // Ours, computed: a count and line numbers, never text from the tree.
    if (f.entries !== undefined && Number.isInteger(f.entries) && f.entries > 1) {
      const lines = (f.entry_lines || []).filter((l) => Number.isInteger(l));
      console.log(
        `           ${f.entries} hook entries in this file${lines.length ? `, lines ${lines.join(', ')}` : ''}`,
      );
    }
    // The quoted-directive marker is display only, added here: the id is over the
    // raw evidence and `context` carries the class for JSON. The label is
    // ours and sits outside the escaped evidence, never spliced into it.
    if (withEvidence && f.evidence) {
      const marker = QUOTED_CONTEXT_LABEL[f.context as FindingContext];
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

// ── install-tools command ──────────────────────────────────────────────────
program
  .command('install-tools')
  .description('Install missing security tools (semgrep, detect-secrets, bandit, pylint, pip-audit)')
  .option('--semgrep', 'Install only semgrep (powers the default no-API-key scan)')
  .option('--secrets', 'Install only detect-secrets')
  .option('--bandit', 'Install only bandit')
  .option('--linting', 'Install only pylint')
  .option('--dependencies', 'Install only pip-audit')
  .action(async (options) => {
    try {
      const { ToolsOrchestrator } = require('./tools-orchestrator') as typeof import('./tools-orchestrator');
      const orchestrator = new ToolsOrchestrator();

      const selected: string[] = [];
      if (options.semgrep) selected.push('semgrep');
      if (options.secrets) selected.push('detect-secrets');
      if (options.bandit) selected.push('bandit');
      if (options.linting) selected.push('pylint');
      if (options.dependencies) selected.push('pip-audit');
      const tools = selected.length > 0 ? selected : undefined;

      console.log('🔧 Checking installed tools...\n');
      const result = orchestrator.installTools(tools);

      if (result.alreadyPresent.length > 0) {
        console.log(`  ✓ Already installed: ${result.alreadyPresent.join(', ')}`);
      }
      if (result.installed.length > 0) {
        console.log(`  ✓ Installed: ${result.installed.join(', ')}`);
      }
      if (result.failed.length > 0) {
        console.log(`  ✗ Failed: ${result.failed.join(', ')}`);
        // Never "Try: <the command that just failed>". Print the cause.
        for (const line of result.advice) console.log(`    ${line}`);
      }

      console.log('');
      if (result.failed.length === 0) {
        console.log('✅ All tools ready. Run: glance-scanner analyze --file app.py --with-all-checks');
      }
    } catch (error) {
      console.error('Error:', renderMessage(error));
      exitAfterFlush(1);
    }
  });

// ── analyze command ────────────────────────────────────────────────────────
program
  .command('analyze')
  .description('Analyze code for security vulnerabilities')
  .option('--file <path>', 'Path to a single file')
  .option(
    '--path <dir>',
    'Directory to scan recursively (default: the current directory, when no other target is given)',
  )
  .option(
    '--repo <url>',
    'Remote Git repository URL (https:// or git@host:path; clones to a temp dir and scans it). The clone is deleted unless --keep-clone',
  )
  .option('--keep-clone', 'With --repo, leave the clone on disk. The report dir is that directory')
  .option(
    '--ignore-tree-config',
    "Leave the scanned tree's own .glance/baseline.yml and .glance/allow.yml unread. analyze reads neither today; under --repo a clone that holds one gets a warning",
  )
  .option(
    '--inventory <path>',
    'Scan the code_files of an inventory JSON, the file surfaces --inventory reads. npm audit, pip-audit and the denylist read its project_dir, else the directory of the first code file',
  )
  .option('--with-secrets', 'Add detect-secrets scan')
  .option('--verify-secrets', 'Let detect-secrets send found secrets to their provider to check they are live')
  .option(
    '--offline',
    'Start no tool that uses the network: semgrep runs only the rules shipped here, npm audit and pip-audit are skipped',
  )
  .option('--with-bandit', 'Add bandit security scan')
  .option('--with-linting', 'Add pylint scan')
  .option('--with-dependencies', 'Add pip-audit for vulnerable deps')
  .option('--unsafe-enable-pip', UNSAFE_ENABLE_PIP_HELP)
  .option('--allow-npmrc-registry', ALLOW_NPMRC_REGISTRY_HELP)
  .option('--unsafe-enable-pylint-hooks', UNSAFE_ENABLE_PYLINT_HOOKS_HELP)
  .option('--with-all-checks', 'Run all 4 OSS tools')
  .option('--json', 'Output as JSON report')
  .option('--sarif', SARIF_HELP)
  .option('--sarif-category <id>', SARIF_CATEGORY_HELP)
  .option(
    '--denylist <file>',
    'Extra known-malicious npm names or globs, JSON {"entries":[{"pattern","source"}]}, added to the shipped list',
  )
  .option(
    '--exclude <glob>',
    'Skip directories whose name or root-relative path matches this glob (.vscode, .v*, **/build); repeatable. .git and node_modules are always skipped',
    (value: string, previous: string[]) => [...previous, value],
    [] as string[],
  )
  .option('--fail-on <level>', FAIL_ON_HELP, DEFAULT_FAIL_ON)
  .option('--allow-incomplete', 'Do not exit 2 when part of the scan did not happen; exit on findings alone')
  .option('--allow-skip-minified', 'Count *.min.js files left out of semgrep as a complete scan; they are still named')
  .addHelpText('after', EXIT_CODES_HELP)
  .action(async (options) => {
    // Loaded here and in install-tools, not at the top, so other commands start without the engines.
    const { StaticAnalyzer } = require('./static-analyzer') as typeof import('./static-analyzer');
    const { ToolsOrchestrator } = require('./tools-orchestrator') as typeof import('./tools-orchestrator');
    let clone: RepoClone | null = null;
    let failed = false;
    // Declared outside the try, so a run that fails can still say which tools
    // had used the network. `otherContacts` is the clone.
    const otherContacts: NetworkContact[] = [];
    let engineRuns: EngineRun[] = [];
    let verboseLog = createVerboseLog(false);
    const startedAt = performance.now();
    try {
      verboseLog = createVerboseLog(!!program.opts().verbose);
      const sarifCategory = sarifCategoryFor('analyze', options);
      const machineOutput = !!options.json || sarifCategory !== undefined;
      quietHumanOutput = machineOutput;
      const failOn = parseFailOn(options.failOn);
      // Reject a hostile --repo before any scan setup or git spawn.
      const repoRequest = parseRepoFlags(options);
      const repoUrl = repoRequest?.url ?? null;

      // An inventory names its own files. Refuse a second source of files
      // before a clone or any tool starts, as surfaces refuses --dir with it.
      const fromInventory = options.inventory !== undefined;
      // An empty value is an unset shell variable, not a request for the cwd.
      if (options.file === '' || options.path === '')
        throw new Error('--file and --path need a path; got an empty value');
      // No target is `--path .`, as `surfaces` with no `--dir` is `--dir .`.
      if (!repoUrl && !fromInventory && options.file === undefined && options.path === undefined) options.path = '.';
      if (fromInventory) {
        if (options.inventory === '') throw new Error('--inventory needs a path; got an empty value');
        const otherSources: Array<[string, unknown]> = [
          ['--file', options.file],
          ['--path', options.path],
          ['--repo', options.repo],
        ];
        for (const [flag, set] of otherSources) {
          if (set !== undefined)
            throw new Error(`--inventory names the files to scan; it cannot be combined with ${flag}`);
        }
      }

      // A flag that needs the network contradicts --offline. Refuse before a
      // clone or any tool starts, so neither flag silently loses.
      const offline = Boolean(options.offline);
      if (offline) {
        const needsNetwork: Array<[string, unknown, string]> = [
          ['--repo', options.repo, 'which clones over the network'],
          ['--verify-secrets', options.verifySecrets, 'which sends found secrets to their provider'],
        ];
        for (const [flag, set, why] of needsNetwork) {
          if (set) throw new Error(`--offline cannot be combined with ${flag}, ${why}`);
        }
      }

      // Only pip-audit reads it. A flag that changes nothing is refused, as
      // --sarif-category is without --sarif, so the user does not believe
      // they audited what they did not.
      const withPipAudit = Boolean(options.withDependencies || options.withAllChecks);
      if (options.unsafeEnablePip && !withPipAudit) {
        throw new Error('--unsafe-enable-pip needs --with-dependencies or --with-all-checks, which start pip-audit');
      }
      if (options.unsafeEnablePylintHooks && !(options.withLinting || options.withAllChecks)) {
        throw new Error('--unsafe-enable-pylint-hooks needs --with-linting or --with-all-checks, which start pylint');
      }
      // stderr under --json and --sarif too: it is about what ran, not the report.
      // --offline skips pip-audit, so nothing is installed and there is nothing to warn about.
      if (options.unsafeEnablePip && !offline) console.error(UNSAFE_ENABLE_PIP_WARNING);

      const staticAnalyzer = new StaticAnalyzer(new ToolsOrchestrator(verboseLog));

      const orchestrator = new ToolsOrchestrator(verboseLog);
      const deduplicator = new FindingsDeduplicator();

      const usingTools =
        options.withSecrets ||
        options.withBandit ||
        options.withLinting ||
        options.withDependencies ||
        options.withAllChecks;
      if (usingTools) {
        const availability = orchestrator.checkToolAvailability();
        const missing = availability.filter((t) => !t.installed);
        if (missing.length > 0) {
          say('⚠️  Some tools are not installed:');
          for (const t of missing) {
            say(`   → ${t.name}`);
          }
          say('   Run: glance-scanner install-tools\n');
        }
      }

      // Who is reading, from the invocation: see `Frame` in verdict.ts.
      const frame: Frame = repoUrl ? 'adopter' : 'author';

      let files: string[] = [];
      const skippedByFilter = new Map<string, number>();
      const skippedDirs: string[] = [];
      const unlisted: UnlistedDir[] = [];
      const exclude: string[] = (options.exclude || []).map((g: string) => path.posix.normalize(g));
      if (exclude.length && typeof path.matchesGlob !== 'function') {
        console.error(`--exclude needs Node 22.5 or later (path.matchesGlob); this is Node ${process.versions.node}.`);
        process.exit(2);
      }
      let scanDir: string = '';

      // --repo flag: clone to a unique temp dir, scan, clean up.
      // URL allow-list and argv-only git (no shell): see src/allowed-repo-url.ts.
      if (repoRequest) {
        const shown = escapeControls(displayAllowedRepoUrl(repoRequest.url));
        say(`📦 Cloning ${shown}...`);
        otherContacts.push({ tool: 'git clone', to: shown });
        clone = await openRepoClone(repoRequest);
        const repoDir = clone.dir;
        files = getFilesRecursive(repoDir, {
          root: repoDir,
          exclude,
          skippedExtensions: skippedByFilter,
          skippedDirs,
          unlisted,
        });
        scanDir = repoDir;
        say(`   ${files.length} files found.`);
        if (files.length === 0) for (const line of describeSkipped(skippedByFilter)) say(line);
        say('');
      } else if (fromInventory) {
        // The inventory's code_files are this command's part of it; its
        // mcp_servers and instruction_files are surfaces', and are not read here.
        const target = codeTarget(readInventory(options.inventory));
        files = target.files;
        scanDir = target.projectDir ?? '';
      } else if (options.file) {
        files = [options.file];
        scanDir = path.dirname(options.file);
      } else {
        files = getFilesRecursive(options.path, {
          root: options.path,
          exclude,
          skippedExtensions: skippedByFilter,
          skippedDirs,
          unlisted,
        });
        scanDir = options.path;
      }

      // One rule with surfaces for which tree files count. An inventory names files, not a tree.
      const treeConfig =
        fromInventory || !scanDir
          ? null
          : resolveTreeConfig(scanDir, { walked: true, ignored: !!options.ignoreTreeConfig });
      const treeWarning = clone && treeConfig && cloneTreeConfigWarning(treeConfig, 'analyze');
      if (treeWarning) console.error(treeWarning);

      if (files.length === 0 && options.path) for (const line of describeSkipped(skippedByFilter)) say(line);
      for (const line of describeSkippedDirs(skippedDirs)) say(line);
      for (const line of describeUnlistedDirs(unlisted)) say(line);
      for (const file of files) verboseLog('file discovered', { path: path.resolve(file) });
      // A .env that sets NODE_OPTIONS can make any Node tool that loads it run
      // code. This process never loads it (dotenv-safe.ts), so npm audit runs
      // without it; the user is told, and the value is not printed.
      for (const envFile of [...new Set([scanDir, '.'].filter(Boolean).map((d) => path.resolve(d, '.env')))]) {
        if (dotenvSetsNodeOptions(envFile)) {
          console.error(
            `warning: ${renderPath(envFile)} sets NODE_OPTIONS; glance-scanner does not load it, and npm audit runs without it`,
          );
        }
      }
      say(`Scanning ${files.length} file(s)...\n`);

      let allToolFindings: ToolFinding[] = [];

      // Static engines run once over the whole scan, not per file: semgrep pays
      // ~2.5s of startup per run, and npm audit is a property of a directory.
      {
        const { findings: staticFindings, engines } = await staticAnalyzer.scan(files, scanDir, {
          disposableTree: Boolean(repoUrl),
          denylist: loadDenylist(options.denylist),
          offline,
          allowNpmrcRegistry: Boolean(options.allowNpmrcRegistry),
        });
        allToolFindings.push(...staticFindings);
        engineRuns = engines;

        // The banner names the mode actually running.
        say('Static analysis (no API key).');
        for (const line of StaticAnalyzer.describe(engines)) say(line);
        say('');

        // A warning here means part of the scan did not happen. It goes to
        // stderr as well, because a warning that only ever appears above a
        // report is a warning that gets scrolled past.
        for (const e of engines) {
          for (const w of e.warnings || []) console.error(`warning: ${e.name}: ${w}`);
          if (!e.ran && /scanned 0 of/.test(e.reason || '')) console.error(`warning: ${e.name}: ${e.reason}`);
        }

        if (!engines.some((e) => e.ran)) {
          // Nothing was available. Say so plainly and stop. There is no
          // fallback to fabricated output.
          if (files.length === 0 && fromInventory) {
            say(
              scanDir
                ? 'The inventory lists no code files, and nothing in its project directory applied.'
                : 'The inventory lists no code files, so nothing was scanned.',
            );
          } else if (files.length === 0) {
            // No input, not no engine. The closing verdict says so once,
            // in the words surfaces uses; the extension list above says why.
          } else if (engines.some((e) => e.left_out?.length)) {
            // semgrep is installed; it was given nothing. "Install one" would be wrong.
            say('semgrep left out every file on purpose (*.min.js), so nothing was scanned.');
          } else if (failedEngines(engines).length) {
            // Installed and failed, online or offline: "install one" or "--offline
            // left nothing" would be the wrong cause.
            say('No engine completed a scan, so nothing was scanned. Each engine line above says why.');
          } else if (offline) {
            say('--offline left no engine with anything to check, so nothing was scanned.');
          } else {
            say('No static analysis engine is available, so nothing was scanned.');
            say('  Install one: glance-scanner install-tools --semgrep');
          }
        }
      }

      for (const file of files) {
        if (!fs.existsSync(file)) continue;

        // Tool-based scans (always available)
        const toolOptions = {
          withSecrets: options.withSecrets || options.withAllChecks,
          verifySecrets: Boolean(options.verifySecrets),
          withBandit: options.withBandit || options.withAllChecks,
          withLinting: options.withLinting || options.withAllChecks,
          withDependencies: options.withDependencies || options.withAllChecks,
          enablePylintHooks: Boolean(options.unsafeEnablePylintHooks),
        };

        if (Object.values(toolOptions).some((v) => v)) {
          const toolResult = await orchestrator.runAllTools(file, scanDir, toolOptions);
          allToolFindings.push(...toolResult.findings);
          for (const run of toolResult.engines) absorbEngineRun(engineRuns, run);
        }
      }

      // pip-audit is a property of the scanned directory, not of each file.
      if (options.withDependencies || options.withAllChecks) {
        const pip = await orchestrator.runPipAudit(scanDir, { offline, enablePip: Boolean(options.unsafeEnablePip) });
        allToolFindings.push(...pip.findings);
        absorbEngineRun(engineRuns, pip.run);
      }

      // --with-linting on a tree with no .py files is not applicable, like
      // npm audit with no package.json. Name it rather than omitting the line.
      if ((options.withLinting || options.withAllChecks) && !engineRuns.some((e) => e.name === 'pylint')) {
        absorbEngineRun(engineRuns, { name: 'pylint', ran: false, reason: NO_PYTHON_FILES_REASON, findings: 0 });
      }

      const optionalEngines = engineRuns.filter((e) => OPTIONAL_TOOL_ENGINES.has(e.name));
      if (optionalEngines.length) {
        for (const line of StaticAnalyzer.describe(optionalEngines)) say(line);
        say('');
      }
      // On stderr too, as for the default engines above: a part of the scan
      // that did not happen must not scroll past in the report alone.
      for (const e of optionalEngines) {
        for (const w of e.warnings || []) console.error(`warning: ${e.name}: ${w}`);
      }

      // Deduplicate and generate report. Paths are relativised before dedup: the
      // dedup key holds the path, and two runs of one repo must agree.
      if (repoUrl && scanDir) {
        allToolFindings = relativiseFindings(allToolFindings, scanDir);
      }
      // `dir` is the base relative paths resolve against, as in a surfaces
      // report, and the root of each id. `--inventory` names no directory, so
      // its paths and ids stay as written.
      const reportDir = fromInventory ? undefined : analyzeReportDir(scanDir);
      const unifiedFindings = deduplicator.deduplicate(allToolFindings, reportDir);

      const report = deduplicator.generateReport(unifiedFindings);

      const where: { dir?: string; repo?: string } = reportDir
        ? { dir: reportDir, ...(clone ? { repo: clone.repo } : {}) }
        : {};

      // A directory the walk could not list hid whatever it held.
      const incompleteReasons = [
        ...unlisted.map((u) => couldNotList(u.dir, u.error)),
        ...incompleteScanReasons(engineRuns, { allowLeftOut: !!options.allowSkipMinified }),
      ];
      const network = [...otherContacts, ...networkContacts(engineRuns)];
      let cut = false;
      if (sarifCategory !== undefined) {
        cut = writeSarif(
          toSarif(
            {
              command: 'analyze',
              findings: report.findings,
              engines: engineRuns,
              incompleteReasons,
              skippedDirs,
              filesScanned: files.length,
              scannedNothing: files.length === 0 && !fromInventory,
            },
            sarifContext(sarifCategory, repoUrl ? scanDir : process.cwd(), options.path, scanDir),
          ),
        );
      } else if (options.json) {
        // `engines` lets a machine consumer tell a clean scan from one that did not
        // happen; `incomplete` holds the `scan incomplete:` reasons, empty when complete.
        console.log(
          deduplicator.generateJSON({
            ...report,
            ...where,
            incomplete: incompleteReasons,
            engines: engineRuns,
            skipped_dirs: skippedDirs,
            unscanned_dirs: unlisted.map((u) => u.relative),
            ...(treeConfig?.files.length ? { tree_config: treeConfig } : {}),
            network,
          }),
        );
      } else {
        printUnifiedReport(
          report,
          program.opts().verbose ? files : [],
          frame,
          engineRuns,
          files.length,
          fromInventory ? { projectDir: !!scanDir } : undefined,
          where,
          unlisted.length,
          !!options.allowSkipMinified,
        );
        console.log(`\n${networkLine(network)}`);
      }

      for (const reason of incompleteReasons) console.error(`scan incomplete: ${reason}`);
      // The network line is the last line of every run. Under a machine format
      // stdout is the report, so it goes to stderr, where `scan incomplete:` goes.
      if (machineOutput) console.error(networkLine(network));
      process.exitCode = exitCodeFor({
        severities: report.findings.map((f) => f.severity),
        failOn,
        incomplete: incompleteReasons.length > 0 || cut,
        allowIncomplete: !!options.allowIncomplete,
      });
    } catch (error) {
      failed = true;
      console.error('Error:', renderMessage(error));
      // A run that fails after a tool used the network still says so.
      const contacted = [...otherContacts, ...networkContacts(engineRuns)];
      if (contacted.length) console.error(networkLine(contacted));
    } finally {
      // Delete a --repo clone after the report, including when analyze throws
      // after git succeeded. process.exit inside catch would skip this, so the
      // catch only sets the flag and exitAfterFlush runs after finally.
      if (clone) releaseClone(clone, (line) => console.error(line));
      verboseLog('scan complete', { total_ms: Math.round(performance.now() - startedAt) });
    }
    if (failed) exitAfterFlush(EXIT_INCOMPLETE);
  });

const OPTIONAL_TOOL_ENGINES = new Set(['detect-secrets', 'bandit', 'pylint', 'pip-audit']);

/** Fold a per-file --with-* run into the engine list, one entry per tool. */
function absorbEngineRun(engines: EngineRun[], run: EngineRun): void {
  const i = engines.findIndex((e) => e.name === run.name);
  if (i === -1) {
    engines.push(run);
    return;
  }
  const prev = engines[i];
  // One warning per engine, not one per file it ran on.
  const warnings = [...new Set([...(prev.warnings || []), ...(run.warnings || [])])];
  const ms = (prev.ms || 0) + (run.ms || 0);
  const skippedFiles = [...(prev.skipped_files || []), ...(run.skipped_files || [])];
  const incompleteFiles = [...(prev.incomplete_files || []), ...(run.incomplete_files || [])];
  engines[i] = {
    name: run.name,
    ran: prev.ran && run.ran,
    reason: prev.ran ? run.reason : prev.reason,
    findings: prev.findings + run.findings,
    ms: ms || undefined,
    warnings: warnings.length ? warnings : undefined,
    skipped_files: skippedFiles.length ? skippedFiles : undefined,
    incomplete_files: incompleteFiles.length ? incompleteFiles : undefined,
    network: prev.network || run.network,
  };
}

// The extensions `analyze` reads. One list, so the filter and the message that
// explains the filter cannot drift apart.
const SCAN_EXTENSIONS = [
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.jsx',
  '.tsx',
  '.py',
  '.java',
  '.go',
  '.sh',
  '.rb',
  '.php',
  '.yaml',
  '.yml',
  '.json',
  '.xml',
];

// Always skipped, and not listed in the report. Every other dot-folder is
// scanned, because auto-run files live in .github, .vscode and the harness
// directories. `--exclude` skips more.
const ALWAYS_EXCLUDED_DIRS = ['.git', 'node_modules'];

interface FileWalk {
  root: string;
  exclude: string[];
  skippedExtensions?: Map<string, number>;
  skippedDirs: string[];
  unlisted: UnlistedDir[];
}

/** A directory the walk could not list: `relative` to the root for --json, `dir` and `error` for the reason. */
interface UnlistedDir {
  dir: string;
  relative: string;
  error: unknown;
}

// Each --exclude is a glob (Node's path.matchesGlob), normalized so `./.vscode` works,
// and tried against the directory's name, its root-relative path, and that path with a
// trailing slash: `.vscode`, `.vscode/`, `.v*`, `fixtures/sub`, `**/build`.
function isExcludedDir(walk: FileWalk, name: string, relative: string): boolean {
  const rel = relative.split(path.sep).join('/');
  return walk.exclude.some((g) => [name, rel, `${rel}/`].some((p) => path.matchesGlob(p, g)));
}

function getFilesRecursive(dir: string, walk: FileWalk): string[] {
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    // Skip it and scan the rest; the caller names it and the scan is incomplete.
    walk.unlisted.push({ dir, relative: path.relative(walk.root, dir) || '.', error });
    return [];
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (ALWAYS_EXCLUDED_DIRS.includes(entry.name)) continue;
      const relative = path.relative(walk.root, full);
      if (isExcludedDir(walk, entry.name, relative)) walk.skippedDirs.push(relative);
      else files.push(...getFilesRecursive(full, walk));
    } else if (SCAN_EXTENSIONS.includes(path.extname(entry.name))) {
      files.push(full);
    } else if (walk.skippedExtensions) {
      const ext = path.extname(entry.name);
      walk.skippedExtensions.set(ext, (walk.skippedExtensions.get(ext) || 0) + 1);
    }
  }

  return files;
}

/** One line naming the directories the walk did not enter; names come from the tree. */
function describeSkippedDirs(skippedDirs: string[]): string[] {
  if (skippedDirs.length === 0) return [];
  return [`   Skipped directories: ${namePaths(skippedDirs)}`];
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

/** One line naming the directories the walk could not list; names come from the tree. */
function describeUnlistedDirs(unlisted: UnlistedDir[]): string[] {
  if (unlisted.length === 0) return [];
  return [`   Could not list: ${namePaths(unlisted.map((u) => u.relative))}`];
}

/**
 * Says what the extension filter skipped, only when nothing matched, where
 * "0 files" looks like a broken install. Extensions come from the tree: renderField.
 */
function describeSkipped(skipped: Map<string, number>): string[] {
  const total = [...skipped.values()].reduce((a, b) => a + b, 0);
  if (total === 0) return ['   The directory has no files outside the skipped directories.'];
  const ranked = [...skipped.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  // Empty key = no extension. That label is ours; only real extensions come
  // from the tree and need the escape.
  const shown = ranked.slice(0, 6).map(([ext, n]) => `${n} ${ext === '' ? '(no extension)' : renderField(ext, 24)}`);
  const more = ranked.length > 6 ? `, and ${ranked.length - 6} more kinds` : '';
  return [
    `   0 of ${total} files matched. Skipped: ${shown.join(', ')}${more}.`,
    `   Scanned extensions: ${SCAN_EXTENSIONS.join(' ')}`,
  ];
}

function printCodeContext(filePath: string, line: number, scannedFiles: string[], contextLines: number = 4): void {
  // Resolve file: if "unknown", try to find the right file from scanned files
  let resolvedPath = filePath;
  if (filePath === 'unknown' && scannedFiles.length > 0) {
    if (scannedFiles.length === 1) {
      resolvedPath = scannedFiles[0];
    }
  }

  try {
    const code = fs.readFileSync(resolvedPath, 'utf-8');
    const lines = code.split('\n');
    const start = Math.max(0, line - contextLines - 1);
    const end = Math.min(lines.length, line + contextLines);

    if (line < 1 || line > lines.length) return;

    const pad = String(end).length;

    for (let i = start; i < end; i++) {
      const lineNum = i + 1;
      const marker = lineNum === line ? '>' : ' ';
      const gutter = String(lineNum).padStart(pad);
      // A raw source line from the file under report: escaped, not quoted,
      // because the gutter already marks where the line begins.
      console.log(`   ${marker} ${gutter} | ${escapeControls(lines[i])}`);
    }
    console.log('');
  } catch {
    // File not readable — skip context
  }
}

function printUnifiedReport(
  report: FindingsReport,
  verboseFiles: string[] = [],
  frame: Frame = 'author',
  engines: EngineRun[] = [],
  fileCount = 0,
  inventory?: { projectDir: boolean },
  where?: { dir?: string; repo?: string },
  unlistedDirs = 0,
  allowLeftOut = false,
) {
  const { summary, findings } = report;

  console.log(`\n=== ${MARK} GLANCE SECURITY REPORT ===\n`);
  // Same fact as the JSON `dir` / `repo`, before the verdict, as surfaces
  // prints its directory before what it found. The path is the one the user
  // named, or the cwd, so it is escaped the same way as a surfaces `dir`.
  if (where?.dir) console.log(`dir ${escapeControls(where.dir)}`);
  if (where?.repo) console.log(`repo ${escapeControls(where.repo)}`);
  if (where?.dir || where?.repo) console.log('');

  // The verdict first, before any counts (see verdict.ts). Built from integers
  // and fixed strings, so not renderField.
  console.log(`${verdictLine(findings, engines, frame, fileCount, inventory, unlistedDirs, allowLeftOut)}\n`);

  console.log(`📊 Summary:`);
  console.log(`  Total Issues: ${summary.total}`);
  console.log(`  Critical: ${summary.critical}`);
  console.log(`  High: ${summary.high}`);
  console.log(`  Medium: ${summary.medium}`);
  console.log(`  Low: ${summary.low}`);
  console.log(`  Tools: ${summary.tools_covered.join(', ')}\n`);

  if (findings.length === 0) {
    // No "✓ clean" line here. The verdict above already said what ran and what
    // it does not cover, and a tick beside it would undo that.
    return;
  }

  console.log(`📋 Findings (${findings.length}):\n`);

  for (const finding of findings) {
    const severityEmoji: Record<string, string> = {
      CRITICAL: '🔴',
      HIGH: '🟠',
      MEDIUM: '🟡',
      LOW: '🔵',
    };

    // An audit-class rule reports a construct worth looking at, not a defect
    // it has established. Tagged inline so the severity is never read alone.
    const auditTag = isAuditClass(finding) ? ' [audit]' : '';
    console.log(
      `${severityEmoji[finding.severity]} [${renderField(finding.severity)}]${auditTag} ${renderPath(finding.file, finding.line)}`,
    );
    // More than one category at one line means the rules disagree about what
    // the problem IS, not that one of them is noise. Both get named.
    const others = (finding.categories || []).filter((c) => c !== finding.category);
    console.log(
      `   Category: ${renderField(finding.category)}${others.length ? ` (also: ${others.map((c: string) => renderField(c)).join(', ')})` : ''}`,
    );
    // A tool's message quotes the offending source line, so it is attacker
    // text with a vendor's wrapper around it.
    console.log(`   Message: ${escapeControls(finding.message)}`);
    console.log(`   Tools: ${finding.tools.map((x: string) => renderField(x)).join(', ')}`);
    // Every rule that fired here. With collapsing on file+line, this is the
    // only place the count of contributing rules is visible.
    if (finding.rules?.length) {
      console.log(`   Rules: ${finding.rules.map((r: string) => renderField(r, 80)).join(', ')}`);
    }
    // One sentence on what to do, derived from the rule class. Absent when the
    // rule does not support one: see actionFor.
    // actionFor renders the tree values it quotes; escaping again would double it.
    const action = actionFor(finding);
    if (action) console.log(`   Action: ${action}`);

    // Verbose mode: show code context around the finding
    if (verboseFiles.length > 0 && finding.line && finding.file) {
      let filePath = finding.file;
      // If the finding file path is relative, try to resolve against verboseFiles
      if (!path.isAbsolute(filePath)) {
        // Try to find the file in the scanned files list
        const match = verboseFiles.find((f) => f.endsWith(filePath) || f.endsWith(finding.file));
        if (match) filePath = match;
      }
      printCodeContext(filePath, finding.line, verboseFiles);
    }

    console.log();
  }
}

program.parse();

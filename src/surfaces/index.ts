/**
 * The agent-surface scan engine.
 *
 * Takes an Inventory (produced by a platform adapter) and returns findings.
 * It contains no knowledge of Hermes, Claude Code, Cursor or any other host.
 * The adapter knows where the files are; this knows what is wrong with them.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  type BaselinedFinding,
  type Inventory,
  type Finding,
  type SurfaceReport,
  type Severity,
  type Policy,
  type Warning,
  type RuleId,
  type TreeConfig,
  rulesOf,
  RULE_INFO,
  couldNotScan,
} from './types';
import { isSampleConfig, scanMcpServer, type RawFinding } from './mcp-rules';
import { scanSettingsText } from './settings';
import { README_FILE_RE, scanInstructionFile } from './instruction-rules';
import { rulesSkipping } from '../detectors';
import { canonical } from './text';
import { DEFAULT_POLICY, findPlantedConfigs, plantedConfigWarnings } from './config';
import { holdsAutorun, scanAutorun } from './autorun';
import { scanCiScripts } from './ci-scripts';
import { type Unlisted, walkScanTree } from './tree-walk';
import { createTreeListing, type TreeListing } from './listing';
import { DEFAULT_MAX_FILE_BYTES, scanOversized } from './oversized';
import { scanSkillBinaries } from './skill-binary';
import { isExtensionManifest, manifestProse } from './desktop-extensions';
import { fileKey, TEST_PATH_RE } from './paths';
import { applyBaseline, baselineWarning, type Baseline } from './baseline';
import { realPath, type CheckedLocation, type PluginConfig } from './discover';
import { startFileLog, type VerboseLog } from '../verbose';
import { severityRank } from '../severity';
import { renderPath } from '../render-safe';

export * from './types';
export { loadBaseline } from './baseline';
export { discoverSurfaces, unlistedInto } from './discover';
export { createTreeListing } from './listing';
export type { Discovery, DiscoveryOptions, GlobalCommonPaths, CheckedLocation } from './discover';
export * from './config';
export { findObfuscation } from './obfuscation';
export { scanAutorun, parseAllowlist, unparsedConfigKind } from './autorun';
export { DEFAULT_MAX_FILE_BYTES } from './oversized';

const REFUSED_SECRET_SCRIPT =
  'a config runs it, and it links to a credential or agent session file, so it was not opened; ' +
  'remove the link, or pass --allow-incomplete';
const refusedScript = (cloned: boolean) =>
  'a config runs it, and it links out of the scanned folder, so it was not opened; scan a folder that holds both, ' +
  (cloned ? 'or pass --allow-incomplete' : 'or pass --follow-outside-symlinks to read it, or --allow-incomplete');

/**
 * Stable fingerprint over rule, path, line and normalized evidence. Evidence is canonicalised, so a whitespace
 * edit or a re-hidden directive does not mint a new id and defeat a baseline. `filePath` is a content key
 * (`content:<sha256>` or `at:<entryAnchor>`), so identical content in two places is one finding with both addresses.
 */
export function fingerprint(rule: string, filePath: string, line: number | undefined, evidence: string): string {
  const h = crypto.createHash('sha256');
  h.update(
    [
      rule,
      filePath,
      line === undefined ? '' : String(line),
      canonical(evidence || '')
        .replace(/\s+/g, ' ')
        .trim(),
    ].join(' '),
  );
  return h.digest('hex').slice(0, 8);
}

const ANCHOR_DIRS = new Set(['.github', '.cursor', '.vscode', '.devcontainer', '.claude', '.gemini', '.codex']);

/**
 * Where a no-line finding sits, stable across checkouts and edits: the path
 * from its last agent or CI directory (`.github/scripts/x.sh`), else the file
 * name. Its evidence already names what it is about (ADR 0013).
 */
export function entryAnchor(filePath: string): string {
  const segs = filePath.replace(/\\/g, '/').split('/').filter(Boolean);
  for (let i = segs.length - 2; i >= 0; i--) {
    if (ANCHOR_DIRS.has(segs[i])) return segs.slice(i).join('/');
  }
  return segs[segs.length - 1] || filePath;
}

/**
 * Throws when a finding names a file outside `counted`, the files total_scanned
 * counts. Such a finding makes every scanned-to-found ratio wrong, so it
 * is an engine defect and fails the scan rather than print. `notScanned` names
 * which side is wrong. Paths compare resolved, so one file spelled two ways is one.
 */
export function assertCounted(
  findings: ReadonlyArray<Pick<Finding, 'rule' | 'path' | 'also_in'>>,
  counted: Iterable<string>,
  notScanned: Iterable<string>,
): void {
  const resolved = (paths: Iterable<string>) => new Set([...paths].map((p) => path.resolve(p)));
  const countedSet = resolved(counted);
  const notScannedSet = resolved(notScanned);
  for (const f of findings) {
    const uncounted = [f.path, ...(f.also_in || [])].filter((p) => !countedSet.has(path.resolve(p)));
    if (!uncounted.length) continue;
    throw new Error(
      `engine defect: a ${f.rule} finding names ${uncounted.map((p) => renderPath(p)).join(', ')}, which total_scanned does not count` +
        (uncounted.some((p) => notScannedSet.has(path.resolve(p)))
          ? '; the file was found and not scanned, so the finding should not exist'
          : '; the file was read, so the count misses it'),
    );
  }
}

function surfaceFiles(lists: ReadonlyArray<readonly string[]>): string[] {
  const byKey = new Map<string, string>();
  for (const list of lists) {
    for (const file of list) {
      const key = fileKey(file);
      if (!byKey.has(key)) byKey.set(key, file);
    }
  }
  return [...byKey.values()];
}

export interface ScanOptions {
  /**
   * Include the matched text on each finding. Off by default here, because the
   * caller is sometimes an LLM prompt, and quoting a payload delivers it.
   */
  evidence?: boolean;
  /**
   * Also include it on findings in memory files. Off by default even with
   * `evidence`: see `InstructionFileEntry.memory`.
   */
  memoryEvidence?: boolean;
  engineVersion?: string;
  now?: string;
  /** How a directive inside a code fence is reported. Defaults to balanced. */
  policy?: Policy;
  /** Warnings raised before the scan started, e.g. by policy resolution. */
  warnings?: Warning[];
  /** Directories to sweep for a planted config. The CLI passes the scanned directory. */
  configScanRoots?: string[];
  /** Directory to check for auto-run surfaces. The CLI passes `discovery.dir`. */
  autorunDir?: string;
  /** Found HARNESS_SURFACES rows, when `--scan-global-common-paths`. */
  autorunGlobalLocations?: CheckedLocation[];
  /** The plugins' own auto-run files, from discovery. */
  autorunPlugins?: PluginConfig[];
  /** Skill folders and plugin roots discovery entered, for the native-binary check. */
  bundleRoots?: string[];
  /** Commands that run a file under the home directory are in scope. */
  scanGlobalCommonPaths?: boolean;
  /** Follow a link out of the scanned directory where an agent loads it. */
  followOutsideSymlinks?: boolean;
  /** The outside paths discovery read, with `followOutsideSymlinks`. */
  followedOutside?: string[];
  /** The folders discovery named as not listed. */
  unscannedDirs?: string[];
  /** The scanned directory is a clone. */
  cloned?: boolean;
  /** Surface files over this many bytes are reported. */
  maxFileBytes?: number;
  /** The baseline configuration to apply, already read. */
  baseline?: Baseline;
  /** The tree's own Glance files, resolved once by the CLI; a file is read only when listed and not ignored. */
  treeConfig?: TreeConfig;
  onVerbose?: VerboseLog;
  /** The listing discovery walked, so the tree is listed once per scan. */
  listing?: TreeListing;
  /** Called with a directory the auto-run walk could not list. */
  unlisted?: Unlisted;
  /** Surface files discovery found and would not open, already named on stderr. */
  unscannedFiles?: string[];
  /** Paths whose file was read before by another path. One that adds no finding is not reported or counted. */
  relinked?: string[];
}

export async function scanSurfaces(inv: Inventory, opts: ScanOptions = {}): Promise<SurfaceReport> {
  // `code_files` is never read here: the scanner reads no source code and starts no external tool.
  const raws: RawFinding[] = [];
  const policy: Policy = opts.policy || DEFAULT_POLICY;

  const servers = inv.mcp_servers || [];
  // An adapter mid-migration may send a file under both keys; it is scanned once.
  const seenListed = new Set<string>();
  const listed = (inv.instruction_files || []).concat(inv.prompt_files || []).filter((p) => {
    const key = fileKey(p.path);
    if (seenListed.has(key)) return false;
    seenListed.add(key);
    return true;
  });

  // A config file inside the scan target is never read, only reported: a tree
  // that tries to configure the tool inspecting it is worth knowing about.
  const listing = opts.listing || createTreeListing();
  const planted = findPlantedConfigs(
    ([] as string[]).concat(listed.map((p) => p.path)).concat(servers.map((s2) => s2.source)),
    opts.configScanRoots || [],
    listing,
  );
  const warnings: Warning[] = (opts.warnings || []).concat(plantedConfigWarnings(planted));
  const followed = new Set(opts.followedOutside || []);
  const followOutside = opts.followOutsideSymlinks
    ? (link: string) => followed.has(link) || holdsAutorun(link)
    : undefined;
  // One walk feeds both checks, on its own terms, through the listing discovery walked.
  const tree = opts.autorunDir
    ? walkScanTree(opts.autorunDir, {
        globalLocations: opts.autorunGlobalLocations,
        listing,
        unlisted: opts.unlisted,
        followOutside,
      })
    : null;
  // With no scanned folder, as for --inventory, paths count from the working folder.
  const root = opts.autorunDir ?? process.cwd();
  const autorun =
    opts.autorunDir && tree
      ? scanAutorun(opts.autorunDir, tree, {
          scanGlobalCommonPaths: opts.scanGlobalCommonPaths,
          followOutsideSymlinks: opts.followOutsideSymlinks,
          onVerbose: opts.onVerbose,
          plugins: opts.autorunPlugins,
          treeConfig: opts.treeConfig,
        })
      : null;
  // A script an auto-run config runs is read the way a script in a hooks folder is.
  const listedKeys = new Set(listed.map((p) => fileKey(p.path)));
  // One a skill keeps in its tests folder or archive is live once a config runs it.
  const configRuns = new Set((autorun?.scripts || []).map(fileKey));
  let prompts = listed
    .map((p) => (configRuns.has(fileKey(p.path)) ? { ...p, archived: undefined, test_fixture: undefined } : p))
    .concat((autorun?.scripts || []).filter((file) => !listedKeys.has(fileKey(file))).map((file) => ({ path: file })));
  // First paths first: a link is dropped only when a path read before it gave the same findings.
  const relinkedKeys = new Set((opts.relinked || []).map(fileKey));
  prompts = prompts
    .filter((p) => !relinkedKeys.has(fileKey(p.path)))
    .concat(prompts.filter((p) => relinkedKeys.has(fileKey(p.path))));
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const ci = opts.autorunDir && tree ? scanCiScripts(opts.autorunDir, tree.files, maxFileBytes) : null;
  const ciScripts = ci?.findings || [];
  // The size check reads each file a surface reads once, by its first path, and a config that did not
  // parse. Of the CI-script check's reads, only its callers: an oversized one is read as empty. Its
  // other .github/ files would bring back images.
  const oversized = scanOversized(
    surfaceFiles([
      autorun?.checkedFiles || [],
      prompts.map((p) => p.path),
      servers.map((s) => s.source),
      inv.config_files || [],
      inv.unparsed_configs || [],
      inv.unrecognized_configs || [],
      ci?.callerFiles || [],
    ]).filter((file) => !relinkedKeys.has(fileKey(file))),
    maxFileBytes,
  );
  const binaries = scanSkillBinaries(opts.bundleRoots || [], listing, opts.autorunDir, {
    home: tree?.home,
    followed,
    unscannedDirs: new Set(opts.unscannedDirs || []),
  });
  raws.push(...(autorun?.findings || []), ...ciScripts, ...oversized, ...binaries);
  if (autorun) {
    warnings.push(...autorun.warnings);
    if (autorun.unparsed.length) {
      const seen = new Set(inv.unparsed_configs || []);
      const extra = autorun.unparsed.filter((p) => !seen.has(p));
      if (extra.length) inv.unparsed_configs = (inv.unparsed_configs || []).concat(extra);
    }
  }
  // Files found and then not scanned, from this run only: a list an input
  // inventory carried would name no path on stderr. `unread` counts the server
  // entries and instruction files among them, which total_scanned leaves out.
  const unscanned: string[] = [...(opts.unscannedFiles || [])];
  let unread = 0;
  // A script a config runs through a link that is not followed. Discovery read or named the ones it lists.
  for (const { script: file, outside } of autorun?.refused || []) {
    if (listedKeys.has(fileKey(file)) || unscanned.includes(file)) continue;
    unscanned.push(file);
    // biome-ignore lint/suspicious/noConsole: the scan-incomplete reason goes to stderr by design
    console.error(
      `scan incomplete: ${couldNotScan('autorun', file, outside ? refusedScript(!!opts.cloned) : REFUSED_SECRET_SCRIPT)}`,
    );
  }
  // Each file total_scanned counts, for the check that every finding names one.
  const scannedPaths = new Set<string>();

  // Verbose output reports a config file once for its run of entries, so
  // three servers in one file are one file. Scan order stays the inventory's.
  let mcpFile: { source: string; scanned: (rules: readonly RuleId[]) => void; failed: boolean } | undefined;
  const endMcpFile = () => {
    if (mcpFile && !mcpFile.failed) mcpFile.scanned(rulesOf('mcp'));
  };
  for (const s of servers) {
    if (mcpFile?.source !== s.source) {
      endMcpFile();
      mcpFile = { source: s.source, scanned: startFileLog(opts.onVerbose, s.source, 'mcp'), failed: false };
    }
    try {
      const found = scanMcpServer(s, policy, root);
      raws.push(...found);
      scannedPaths.add(s.source);
      // Under the id of the real file, so the merge below sees a live copy and mints no second finding.
      const unpinned = s.live_link && found.find((f) => f.rule === 'unpinned_remote_execution');
      if (unpinned) {
        raws.push({ ...unpinned, path: s.live_link as string, anchor: s.source });
        scannedPaths.add(s.live_link as string);
      }
    } catch (e) {
      // A malformed entry must not take the scan down. Skipping it is one
      // missed detection; throwing is every detection missed.
      if (!mcpFile.failed) unscanned.push(s.source);
      mcpFile.failed = true;
      unread++;
      // biome-ignore lint/suspicious/noConsole: the scan-incomplete reason goes to stderr by design
      console.error(`scan incomplete: ${couldNotScan('mcp', s.source, e)}`);
    }
  }
  endMcpFile();

  // Content key per instruction file. The same skill copied into every profile is
  // the same file, and its findings are the same findings.
  const contentKey: Record<string, string> = {};
  // Findings per content, scanned once: a copy gets them under its own path. The key holds all the rules
  // read from a path: extension, test folder, README name and skipped paths. A copy never takes findings read another way.
  const byContent = new Map<string, RawFinding[]>();
  // Each real file is read once, and each way of reading and rating it is judged once: many links can lead to one.
  const hashes = new Map<string, string>();
  const judged = new Set<string>();

  // What each content was found to hold, with what lowers or withholds it, to drop a link that adds nothing.
  const readings = new Set<string>();
  const signature = (key: string, f: RawFinding, context = '') =>
    JSON.stringify([key, f.rule, f.severity, f.contexts, f.line, f.endLine, f.evidence, context]);
  const repeats = new Set<string>();

  for (const p of prompts) {
    const scanned = startFileLog(opts.onVerbose, p.path, 'instruction');
    try {
      const real = realPath(p.path);
      let text: string | undefined;
      const read = () => (text ??= fs.readFileSync(p.path, 'utf8'));
      const hash = hashes.get(real) ?? crypto.createHash('sha256').update(read()).digest('hex');
      hashes.set(real, hash);
      contentKey[p.path] = hash;
      const configRun = configRuns.has(fileKey(p.path));
      // An extension manifest is JSON: only its prose fields are instructions.
      const manifest = isExtensionManifest(p.path);
      const relinked = relinkedKeys.has(fileKey(p.path));
      // Not `path.extname`, which finds none in `.sh`.
      const ext = /\.[^.]*$/.exec(path.basename(p.path).toLowerCase())?.[0];
      const key = [
        contentKey[p.path],
        ext,
        TEST_PATH_RE.test(p.path),
        README_FILE_RE.test(p.path),
        configRun,
        manifest,
        rulesSkipping(p.path, root),
      ].join(':');
      const found =
        byContent.get(key) ||
        scanInstructionFile(p.path, manifest ? manifestProse(read()) : read(), policy, configRun, root);
      byContent.set(key, found);
      const secrecy = p.memory ? 'memory' : '';
      const lowered = p.archived ? 'archived' : p.test_fixture ? 'test' : '';
      const sign = (f: RawFinding, low: string) => signature(contentKey[p.path], f, `${secrecy}:${low}`);
      const reading = `${key}:${secrecy}:${lowered}`;
      const repeat = judged.has(reading);
      judged.add(reading);
      if (relinked && (repeat || found.every((f) => readings.has(sign(f, '')) || readings.has(sign(f, lowered))))) {
        repeats.add(p.path);
        continue;
      }
      for (const f of found) readings.add(sign(f, lowered));
      // A loop, not a spread: a 16 MiB file yields more findings than a call takes arguments.
      for (const f of found) raws.push(f.path === p.path ? f : { ...f, path: p.path });
      scannedPaths.add(p.path);
      scanned(rulesOf('instruction'));
    } catch (e) {
      // biome-ignore lint/suspicious/noConsole: the scan-incomplete reason goes to stderr by design
      console.error(`scan incomplete: ${couldNotScan('instruction', p.path, e)}`);
      unscanned.push(p.path);
      unread++;
    }
  }

  prompts = prompts.filter((p) => !repeats.has(p.path));

  // Settings checks. A file with no servers is not in `servers`, and
  // one with no hooks is not in `prompts`, so this is the pass that reads it.
  // A file already counted as a server or an instruction file is not counted again.
  const settingsContentKey: Record<string, string> = {};
  const counted = new Set<string>(servers.map((s) => s.source).concat(prompts.map((p) => p.path)));
  let settingsOnly = 0;
  const unparsed = new Set(inv.unparsed_configs || []);
  for (const file of inv.config_files || []) {
    if (unparsed.has(file)) continue;
    const scanned = startFileLog(opts.onVerbose, file, 'settings');
    try {
      const text = fs.readFileSync(file, 'utf8');
      settingsContentKey[file] = crypto.createHash('sha256').update(text).digest('hex');
      const found = scanSettingsText(file, text);
      const signed = found.map((f) => signature(settingsContentKey[file], f));
      if (relinkedKeys.has(fileKey(file)) && signed.every((s) => readings.has(s))) continue;
      for (const s of signed) readings.add(s);
      raws.push(...found);
      scannedPaths.add(file);
      scanned(rulesOf('settings'));
      if (!counted.has(file)) settingsOnly++;
    } catch (e) {
      // biome-ignore lint/suspicious/noConsole: the scan-incomplete reason goes to stderr by design
      console.error(`scan incomplete: ${couldNotScan('settings', file, e)}`);
      unscanned.push(file);
    }
  }
  unscanned.push(...(autorun?.unscanned || []));
  if (unscanned.length) inv.unscanned_files = [...new Set(unscanned)];
  else delete inv.unscanned_files;
  // A file a finding names is counted in total_scanned. A surface that
  // would not read is not, and is listed as not scanned, so it gets no size finding.
  const notRead = new Set(unscanned);
  const notReadKeys = new Set(unscanned.map(fileKey));
  for (let i = raws.length - 1; i >= 0; i--) {
    if (raws[i].rule === 'oversized_file' && notReadKeys.has(fileKey(raws[i].path))) raws.splice(i, 1);
  }
  for (const file of autorun?.checkedFiles || []) if (!notRead.has(file)) scannedPaths.add(file);
  for (const f of ciScripts) scannedPaths.add(f.path);
  // The size check read the size of each file it reports, so the file counts as
  // scanned even when no other check read it, as with a config that did not parse.
  const countedKeys = new Set([...scannedPaths].map(fileKey));
  let sizeOnly = 0;
  for (const r of raws) {
    if (r.rule !== 'oversized_file' || countedKeys.has(fileKey(r.path))) continue;
    countedKeys.add(fileKey(r.path));
    scannedPaths.add(r.path);
    sizeOnly++;
  }
  // The native-binary check read each file it reports; a folder's summary finding is no file.
  const bundleRoots = new Set(opts.bundleRoots || []);
  let binaryOnly = 0;
  for (const r of binaries) {
    if (countedKeys.has(fileKey(r.path))) continue;
    countedKeys.add(fileKey(r.path));
    scannedPaths.add(r.path);
    if (!bundleRoots.has(r.path)) binaryOnly++;
  }

  // Content key per MCP config source. One that will not read (an adapter's synthetic label, or an
  // inline-only entry such as `P6_inline_secret.json`) stays unset, so its fingerprint falls back to the raw path.
  const mcpContentKey: Record<string, string> = {};

  for (const s of servers) {
    if (mcpContentKey[s.source] !== undefined) continue;
    try {
      mcpContentKey[s.source] = crypto.createHash('sha256').update(fs.readFileSync(s.source, 'utf8')).digest('hex');
    } catch {}
  }

  // The same, for auto-run files (ADR 0005): a planted hook copied to two
  // checkouts is one finding.
  const autorunContentKey: Record<string, string> = {};
  if (autorun) {
    for (const f of autorun.findings) {
      if (autorunContentKey[f.path] !== undefined) continue;
      try {
        autorunContentKey[f.path] = crypto.createHash('sha256').update(fs.readFileSync(f.path)).digest('hex');
      } catch {
        // Unreadable: fingerprint falls back to the raw path.
      }
    }
  }

  const findings: Finding[] = raws.map((r) => {
    const key =
      r.surface === 'instruction'
        ? contentKey[r.path]
        : r.surface === 'mcp'
          ? mcpContentKey[r.path]
          : r.surface === 'autorun'
            ? autorunContentKey[r.path]
            : r.surface === 'settings'
              ? settingsContentKey[r.path]
              : undefined;
    const f: Finding = {
      // Prompt findings key on content, not path: see `Finding.id`.
      // A line pins a finding inside its file, so the file's bytes key it
      // (ADR 0005). Without one, the file's place does: see `entryAnchor`.
      id: fingerprint(
        r.rule,
        r.line === undefined ? `at:${entryAnchor(r.anchor ?? r.path)}` : key ? `content:${key}` : r.path,
        r.line,
        r.evidence,
      ),
      rule: r.rule,
      category: RULE_INFO[r.rule].category,
      severity: r.severity,
      surface: r.surface,
      path: r.path,
    };
    if (r.line !== undefined) f.line = r.line;
    if (r.endLine !== undefined && r.endLine !== r.line) f.end_line = r.endLine;
    // Printed form only: the id above is over the raw evidence (ADR 0005, ADR 0013).
    if (opts.evidence) {
      f.evidence = r.shownEvidence !== undefined ? r.shownEvidence : r.evidence;
    }
    // Carried past the fingerprint above on purpose: `contexts` says why a
    // finding was downgraded and must not change its id.
    if (r.contexts?.length) f.contexts = [...r.contexts];
    // After the fingerprint, like `contexts`: the count and lines describe the
    // finding, the evidence already keys it.
    if (r.entries !== undefined && r.entries > 1) {
      f.entries = r.entries;
      f.entry_lines = r.entryLines || [];
    }
    return f;
  });

  const linked = new Set(raws.filter((r) => r.anchor && r.anchor !== r.path).map((r) => r.path));
  // Dedupe on the fingerprint, and keep the locations: dropping duplicates
  // silently would hide where the problem lives, so a finding lists every address.
  const byId: Record<string, Finding> = {};
  const locations: Record<string, string[]> = {};
  const unique: Finding[] = [];
  const slot: Record<string, number> = {};
  for (const f of findings) {
    if (!byId[f.id]) {
      byId[f.id] = f;
      locations[f.id] = [f.path];
      slot[f.id] = unique.length;
      unique.push(f);
      continue;
    }
    if (locations[f.id].indexOf(f.path) === -1) locations[f.id].push(f.path);
    // The same send twice on a line is one finding at its higher severity, not whichever came first.
    // The higher copy replaces the kept one whole, so its contexts come with it.
    const higher = severityRank(f.severity) - severityRank(byId[f.id].severity);
    if (higher > 0) {
      byId[f.id] = f;
      unique[slot[f.id]] = f;
    }
  }
  // A finding at any memory location is that memory's text, even when the
  // first copy reached is not in a memory folder, so the check runs on every
  // location and after the merge.
  const memory = new Set(prompts.filter((p) => p.memory).map((p) => p.path));
  const archived = new Set(prompts.filter((p) => p.archived).map((p) => p.path));
  const testFixture = new Set(prompts.filter((p) => p.test_fixture).map((p) => p.path));
  for (const f of unique) {
    const unpinned = f.rule === 'unpinned_remote_execution';
    const lowers = (p: string) => (unpinned ? isSampleConfig(root, p) : testFixture.has(p));
    // Only how the agent loads text: an auto-run file runs when a tool opens its folder, archived or not.
    if (f.surface === 'instruction' && locations[f.id].every((p) => archived.has(p))) {
      f.severity = 'info';
      f.contexts = [...(f.contexts ?? []), 'archived'];
    }
    // A finding already at info keeps its own, more precise, context. `credential_leak` has its own test-path rule.
    if (
      policy !== 'strict' &&
      (unpinned || (f.surface === 'instruction' && f.rule !== 'credential_leak')) &&
      f.severity !== 'info' &&
      locations[f.id].every((p) => lowers(p) || archived.has(p))
    ) {
      f.severity = 'info';
      f.contexts = [...(f.contexts ?? []), 'test_fixture'];
    }
    if (opts.evidence && !opts.memoryEvidence && locations[f.id].some((p) => memory.has(p))) {
      delete f.evidence;
      f.evidence_withheld = 'memory';
    }
    const rank = (p: string) => (archived.has(p) ? 2 : lowers(p) ? 1 : 0);
    const paths = locations[f.id].slice().sort((a, b) => {
      // An archived or test copy goes after a live one, linked or not: the live copy is why it stays high.
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      // A linked copy goes after the file it links to, so the finding names the real file.
      if (linked.has(a) !== linked.has(b)) return linked.has(a) ? 1 : -1;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    if (paths.length > 1) {
      f.path = paths[0];
      f.occurrences = paths.length;
      f.also_in = paths.slice(1);
    }
  }

  assertCounted(unique, scannedPaths, [...notRead, ...unparsed]);

  unique.sort((a, b) => {
    const d = severityRank(b.severity) - severityRank(a.severity);
    if (d !== 0) return d;
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    if ((a.line || 0) !== (b.line || 0)) return (a.line || 0) - (b.line || 0);
    // Two rules can match one line, so the rule id settles the order.
    return a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0;
  });

  // After the merge, so an entry names the finding as --json prints it.
  let reported = unique;
  let baselined: BaselinedFinding[] | undefined;
  const baseline = opts.baseline;
  if (baseline?.entries?.length) {
    ({ findings: reported, baselined } = applyBaseline(unique, baseline.entries, baseline.dir));
  }
  // An empty default file is silent; an empty file the user named is not.
  if (baseline?.entries && (baseline.entries.length || baseline.named)) {
    warnings.push(baselineWarning(baseline, baseline.entries.length));
  }

  const counts: Record<Severity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    info: 0,
  };
  for (const f of reported) counts[f.severity]++;

  return {
    schema: 1,
    engine_version: opts.engineVersion || require('../../package.json').version,
    scanned_at: opts.now || new Date().toISOString(),
    policy,
    evidence: !!opts.evidence,
    memory_evidence: !!opts.evidence && !!opts.memoryEvidence,
    warnings,
    total_scanned:
      servers.length +
      prompts.length -
      unread +
      settingsOnly +
      (autorun ? autorun.checked - autorun.unscanned.length : 0) +
      ciScripts.length +
      sizeOnly +
      binaryOnly,
    counts,
    findings: reported,
    ...(autorun ? { allowed: autorun.allowed } : {}),
    ...(baselined ? { baselined } : {}),
  };
}

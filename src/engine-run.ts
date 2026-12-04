import { renderPath } from './render-safe';

/** Engines that had nothing to do. `incompleteScanReasons` treats these as complete. */
export const NO_PACKAGE_JSON_REASON = 'no package.json in the scanned directory';
export const NO_PACKAGE_JSON_OR_LOCKFILE_REASON = 'no package.json or lockfile in the scanned directory';
export const NO_SCANNABLE_FILES_REASON = 'no scannable files';
export const NO_PYTHON_FILES_REASON = 'no Python files';
export const NO_REQUIREMENTS_REASON = 'no requirements.txt or pyproject.toml in the scanned directory';
export const NO_SUPPORTED_PIP_AUDIT_PROJECT_REASON =
  'setup.py/setup.cfg is not a supported pip-audit project file; add requirements.txt or pyproject.toml';
/** The user passed `--offline`, so an engine that needs the network was not started. Also complete. */
export const OFFLINE_REASON = 'skipped by --offline';
/** Under `--offline` semgrep has only the rules shipped here, and none covers the language of any file. Also complete. */
export const OFFLINE_NO_RULE_REASON =
  '--offline leaves only the rules shipped with glance-scanner, and none of them covers these files';
/** Every file semgrep would get was left out on purpose; not a failure. `left_out` decides completeness. */
export const ALL_LEFT_OUT_REASON = 'every file was left out on purpose';

/** Engines that had nothing to do, or that --offline turned off, as opposed to ones that failed. */
const NOT_APPLICABLE_REASONS = new Set([
  NO_PACKAGE_JSON_REASON,
  NO_PACKAGE_JSON_OR_LOCKFILE_REASON,
  NO_SCANNABLE_FILES_REASON,
  NO_PYTHON_FILES_REASON,
  NO_REQUIREMENTS_REASON,
  NO_SUPPORTED_PIP_AUDIT_PROJECT_REASON,
  OFFLINE_REASON,
  OFFLINE_NO_RULE_REASON,
  ALL_LEFT_OUT_REASON,
]);

/** An engine that did not run because it had nothing to do or the user turned it off; complete, not failed. */
export function isNotApplicable(e: Pick<EngineRun, 'ran' | 'reason'>): boolean {
  return !e.ran && NOT_APPLICABLE_REASONS.has(e.reason || '');
}

/** How every "the tool is missing" reason starts, as opposed to a tool that was there and failed. */
export const NOT_INSTALLED_PREFIX = 'not installed';

/**
 * Engines that were installed and should have run, and did not. A
 * missing tool is not here: "install it" is the right advice for that one, and
 * the wrong advice for a semgrep that could not reach semgrep.dev.
 */
export function failedEngines<T extends Pick<EngineRun, 'name' | 'ran' | 'reason'>>(engines: T[]): T[] {
  return engines.filter(
    (e) => !e.ran && !!e.reason && !isNotApplicable(e) && !e.reason.startsWith(NOT_INSTALLED_PREFIX),
  );
}

/** A file semgrep started but gave up on (Timeout, OutOfMemory, StackOverflow). */
export interface IncompleteFile {
  file: string;
  error: string;
  rules: number;
}

/** A file the scanner chose not to give an engine, and why. */
export interface LeftOutFile {
  file: string;
  reason: string;
}

/** semgrep's default ignore pattern for minified files (docs/tool-contracts.md#semgrep). */
export const MINIFIED_BUNDLE = '*.min.js';
/** The flag that makes leaving minified bundles out of semgrep a complete scan. */
export const ALLOW_SKIP_MINIFIED_FLAG = '--allow-skip-minified';

/** What an engine did on this run, so the CLI can say so by name. */
export interface EngineRun {
  name: string;
  ran: boolean;
  /** Present when `ran` is false. Stated to the user verbatim. */
  reason?: string;
  /**
   * Things that happened during a run that ran. Printed with the engine line
   * and never swallowed: a partial scan reported as a clean one is the failure
   * this field exists to prevent.
   */
  warnings?: string[];
  /** Files the engine was handed but did not look at; any entry makes the scan incomplete. */
  skipped_files?: string[];
  /** Files the engine started but gave up on; also incomplete. */
  incomplete_files?: IncompleteFile[];
  /** Files deliberately not given to the engine. Named in the report; incomplete unless the user's flag accepts it. */
  left_out?: LeftOutFile[];
  findings: number;
  ms?: number;
  /**
   * Where the tool was allowed to reach over the network on this run. Set when
   * the tool was started with network use on, whether or not it then succeeded;
   * absent when it was not started or was started offline. Fixed strings only.
   */
  network?: string;
  /** Other tools this engine started that reached the network, such as pip resolving requirements for pip-audit. */
  also_contacted?: NetworkContact[];
}

/** The part of an engine's run that the verdict and the exit code read; tests build just these fields. */
export type EngineSummary = Pick<
  EngineRun,
  'name' | 'ran' | 'reason' | 'skipped_files' | 'incomplete_files' | 'left_out'
>;

/** `<file> (semgrep Timeout on 3 rules)`; the path comes from the scanned tree. */
export function describeIncompleteFile(f: IncompleteFile): string {
  return `${renderPath(f.file)} (semgrep ${f.error} on ${f.rules} rule${f.rules === 1 ? '' : 's'})`;
}

/** `3 files`, `1 file`. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** `semgrep left out 3 files on purpose (*.min.js)`, one per engine and reason; names are not quoted here. */
export function leftOutSummaries(engines: Pick<EngineRun, 'name' | 'left_out'>[]): string[] {
  const out: string[] = [];
  for (const e of engines) {
    const byReason = new Map<string, number>();
    for (const f of e.left_out || []) byReason.set(f.reason, (byReason.get(f.reason) || 0) + 1);
    for (const [reason, n] of byReason) {
      out.push(`${e.name.replace(/ \(.*$/, '')} left out ${plural(n, 'file')} on purpose (${reason})`);
    }
  }
  return out;
}

/** One tool that was started with network use on, and where it reaches. */
export interface NetworkContact {
  tool: string;
  to: string;
}

/** The engines that were started with network use on, in run order; `semgrep (p/default)` reads `semgrep`. */
export function networkContacts(engines: EngineRun[]): NetworkContact[] {
  return engines.flatMap((e) => [
    ...(e.network ? [{ tool: e.name.replace(/ \(.*$/, ''), to: e.network }] : []),
    ...(e.also_contacted || []),
  ]);
}

/** The one line printed after every run. Callers escape any `to` that is not a fixed string. */
export function networkLine(contacts: NetworkContact[]): string {
  return contacts.length
    ? `Network: ${contacts.map((c) => `${c.tool} → ${c.to}`).join('; ')}`
    : 'Network: none. No tool that uses the network was started.';
}

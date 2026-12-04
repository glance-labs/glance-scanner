/**
 * The verdict line, the invocation frame, and the per-finding action sentence.
 * Every sentence is derived from the findings, never composed: the verdict never
 * claims more certainty than they carry, and nothing guesses at a fix.
 */

import { type EngineSummary, failedEngines, leftOutSummaries, plural } from './engine-run';
import { escapeControls, renderPath } from './render-safe';
import { detailsField, type FindingDetails } from './finding-details';

/**
 * Who is reading: `--repo` is an adopter ("should I trust this?"), `--path` and
 * `--file` an author ("should I ship?"). It changes the wording only, never what
 * is found or how it ranks.
 */
export type Frame = 'adopter' | 'author';

export type VerdictFinding = {
  severity?: string;
  category?: string;
  tool?: string;
  tools?: string[];
  file?: string;
  line?: number;
  rules?: string[];
  details?: FindingDetails;
};

/**
 * Is this finding from semgrep's `audit` rule class, which flags a construct
 * worth a look rather than asserting a defect? Only when every rule on the
 * collapsed finding is, so a non-audit rule on the same line is never softened.
 */
export function isAuditClass(f: VerdictFinding): boolean {
  const rules = f.rules?.length ? f.rules : [String(detailsField(f.details, 'check_id') || '')];
  const named = rules.filter(Boolean);
  return named.length > 0 && named.every((r) => r.includes('.audit.'));
}

const BLOCKING = new Set(['CRITICAL', 'HIGH']);

/** Severities that stop a release, from rules that assert a defect. */
export function blockers(findings: VerdictFinding[]): VerdictFinding[] {
  return findings.filter((f) => BLOCKING.has(String(f.severity)) && !isAuditClass(f));
}

/** "1 critical", "2 critical and 1 high". Counts, not adjectives. */
function severityPhrase(findings: VerdictFinding[]): string {
  const crit = findings.filter((f) => f.severity === 'CRITICAL').length;
  const high = findings.filter((f) => f.severity === 'HIGH').length;
  const parts: string[] = [];
  if (crit) parts.push(`${crit} critical`);
  if (high) parts.push(`${high} high`);
  return parts.join(' and ');
}

/**
 * The verdict, in one line, before any counts.
 * With zero findings it says what was checked: "no issues found" can hide an
 * engine that did not run, or engines that do not look for the reader's worry.
 */
export function verdictLine(
  findings: VerdictFinding[],
  engines: EngineSummary[],
  frame: Frame,
  fileCount: number,
  /**
   * The files came from an `--inventory`. Listing none is a complete scan of
   * nothing (ADR 0007), so it is not called a failure. `projectDir` says
   * whether a project_dir gave the dependency engines somewhere to look.
   */
  inventory?: { projectDir: boolean },
  /** Directories the walk could not list: what they held went unscanned. */
  unlistedDirs = 0,
  /** The user accepted files left out on purpose (`--allow-skip-minified`), so they are not a gap. */
  allowLeftOut = false,
): string {
  const ran = engines.filter((e) => e.ran).map((e) => e.name);
  // A file an engine skipped or gave up on is named in the headline, findings or not.
  const notScanned = new Set(
    engines.flatMap((e) => [
      ...(e.skipped_files || []),
      ...(e.incomplete_files || []).map((f) => f.file),
      ...(allowLeftOut ? [] : (e.left_out || []).map((f) => f.file)),
    ]),
  );
  // Every verdict says what was left out on purpose, accepted or not.
  const leftOut = leftOutSummaries(engines)
    .map((l) => `${l}.`)
    .join(' ');
  const gaps = [
    notScanned.size > 0 ? `${plural(notScanned.size, 'file')} not fully scanned` : '',
    unlistedDirs > 0 ? `${plural(unlistedDirs, 'directory', 'directories')} could not be listed` : '',
  ].filter(Boolean);
  const incomplete = `Scan incomplete: ${gaps.join(', ')}.`;
  // A failed engine is named whether or not another ran, so no one is sent to
  // install a tool they have, and a denylist cannot stand in for semgrep.
  // Names are fixed strings; the reason is escaped on the engine's own line.
  const failed = failedEngines(engines).map((e) => e.name);
  const didNotRun = failed.length ? `${failed.join(' and ')} did not run.` : '';

  if (findings.length > 0) {
    const verdict = findingsVerdict(findings, frame);
    return [verdict, gaps.length > 0 ? incomplete : '', didNotRun, leftOut].filter(Boolean).join(' ');
  }

  if (gaps.length > 0) {
    return [incomplete, didNotRun, leftOut, 'This is not a clean result.'].filter(Boolean).join(' ');
  }
  if (ran.length === 0 && leftOut) return `Nothing was checked: ${leftOut}`;
  if (ran.length === 0 && fileCount === 0 && inventory) {
    return inventory.projectDir
      ? 'Nothing was checked: the inventory lists no code files, and nothing in its project directory applied.'
      : 'Nothing was checked: the inventory lists no code files.';
  }
  if (ran.length === 0 && fileCount === 0) {
    return nothingFoundToScan('file with a scanned extension', { repo: frame === 'adopter' });
  }
  if (ran.length === 0 && failed.length > 0) {
    return `Nothing was checked: ${didNotRun} This is not a clean result.`;
  }
  if (ran.length === 0) {
    return 'Nothing was checked: no analysis engine was available. This is not a clean result.';
  }
  const what = ran.join(' and ');
  const scope = fileCount > 0 ? ` across ${plural(fileCount, 'file')}` : '';
  if (failed.length > 0) {
    return [`Nothing found by ${what}${scope}, but ${didNotRun}`, leftOut, 'This is not a clean result.']
      .filter(Boolean)
      .join(' ');
  }
  return [
    `Nothing found by ${what}${scope}.`,
    leftOut,
    'That is not the same as safe: these engines match known patterns and do not reason about intent.',
  ]
    .filter(Boolean)
    .join(' ');
}

function findingsVerdict(findings: VerdictFinding[], frame: Frame): string {
  const blocking = blockers(findings);

  if (blocking.length > 0) {
    const phrase = severityPhrase(blocking);
    return frame === 'author'
      ? `${phrase}: fix before shipping. Details below.`
      : `${phrase}: not safe to adopt as-is. Details below.`;
  }

  // Nothing blocking. Everything that remains is either audit-class or below
  // the blocking severities, and neither asserts a defect.
  const audits = findings.filter(isAuditClass).length;
  const rest = findings.length - audits;

  if (audits > 0 && rest === 0) {
    const tail =
      frame === 'author'
        ? 'worth a look before this code handles untrusted input.'
        : 'worth a look before trusting this code with untrusted input.';
    return `No blockers. ${plural(audits, 'audit finding')} ${tail}`;
  }

  const tail = frame === 'author' ? 'worth reading before shipping.' : 'worth reading before trusting this code.';
  return `No blockers. ${plural(findings.length, 'finding')} ${tail}`;
}

/**
 * One sentence saying what to do about a finding, ready to print: tree values
 * are rendered here. Other rule classes get null on purpose: a guessed
 * remediation is no better than an invented line number.
 */
export function actionFor(f: VerdictFinding): string | null {
  const tools = f.tools?.length ? f.tools : [String(f.tool || '')];

  if (f.category === 'known_malicious_package') {
    const pkg = escapeControls(String(detailsField(f.details, 'name') || '').trim());
    return pkg
      ? `Remove ${pkg}. It is a known malicious package.`
      : 'Remove this package. It is a known malicious package.';
  }

  if (tools.includes('npm-audit')) {
    const fix = detailsField(f.details, 'fixAvailable');
    const pkg = String(detailsField(f.details, 'name') || '').trim();
    if (fix && typeof fix === 'object' && fix.version) {
      const major = fix.isSemVerMajor ? ' (a major version change)' : '';
      return `Update ${escapeControls(fix.name || pkg)} to ${escapeControls(fix.version)}${major}.`;
    }
    // npm reports `true` when a fix exists but not which version, and `false`
    // when none is published. Both are stated as npm states them.
    if (fix === true) return `A fix is published. Run \`npm audit fix\` to take it.`;
    if (fix === false) return `No fix is published yet. The options are to pin, patch or drop this dependency.`;
    return null;
  }

  if (f.category === 'hardcoded_secrets') {
    return 'Rotate this credential and remove it from the file.';
  }

  if (isAuditClass(f) && f.file) {
    return `Open ${renderPath(f.file, f.line)} and check whether this value can come from outside the program.`;
  }

  return null;
}

/**
 * The line `surfaces` and `analyze` end with when they found nothing to scan:
 * a fact, not an alarm, since a wrong folder is the common cause. It
 * still says nothing was checked, so it never reads as a clean result.
 */
export type NothingToScan = 'agent configuration' | 'file with a scanned extension';

export function nothingFoundToScan(what: NothingToScan, opts: { repo: boolean; alsoGlobal?: boolean }): string {
  const where = opts.repo ? 'this repository' : 'this directory';
  const also = opts.alsoGlobal ? ' or the home and global agent paths' : '';
  // A repository was named on purpose, so there is no path to check.
  const hint = opts.repo ? '' : ' Make sure you targeted the correct path.';
  return `Nothing found to scan: no ${what} in ${where}${also}, so nothing was checked.${hint}`;
}

/** The SARIF note for a run that scanned nothing. CI readers keep the strong wording. */
export function nothingScannedNote(what: NothingToScan): string {
  return `nothing found to scan. This is not a clean result: no ${what} was present where this run looked.`;
}

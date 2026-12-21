// The exit-code contract: 0 clean, 1 findings at or above --fail-on, 2 incomplete
// or tool error. 2 wins over 1, so "could not check" never reads as "checked,
// fine"; only --allow-incomplete turns it back into 0 or 1.

import { severityRank } from './severity';

export const EXIT_CLEAN = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_INCOMPLETE = 2;

export const FAIL_ON_LEVELS = ['critical', 'high', 'medium', 'low', 'none'] as const;
export type FailOn = (typeof FAIL_ON_LEVELS)[number];
export const DEFAULT_FAIL_ON: FailOn = 'high';

// `info` sits below `low`, so no threshold reaches it.
/** Throws on an unknown level; the caller turns that into exit 2. */
export function parseFailOn(value: string | undefined): FailOn {
  if (value === undefined) return DEFAULT_FAIL_ON;
  const level = String(value).toLowerCase();
  if ((FAIL_ON_LEVELS as readonly string[]).includes(level)) return level as FailOn;
  throw new Error(`--fail-on must be one of ${FAIL_ON_LEVELS.join(', ')} (got "${value}")`);
}

export function severityMeetsThreshold(severity: string, failOn: FailOn): boolean {
  if (failOn === 'none') return false;
  const rank = severityRank(severity);
  return rank !== undefined && rank >= (severityRank(failOn) as number);
}

export function exitCodeFor(opts: {
  severities: string[];
  failOn: FailOn;
  incomplete: boolean;
  allowIncomplete: boolean;
}): number {
  if (opts.incomplete && !opts.allowIncomplete) return EXIT_INCOMPLETE;
  return opts.severities.some((s) => severityMeetsThreshold(s, opts.failOn)) ? EXIT_FINDINGS : EXIT_CLEAN;
}

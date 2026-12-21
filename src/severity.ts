/**
 * One severity scale for every command: higher is more severe. `info` is
 * surfaces' lowest level and `low` is ai_analyze's, so `info` sits below `low`.
 * Case-insensitive. An unknown level has no rank, and never compares as one.
 */
type Level = 'critical' | 'high' | 'medium' | 'low' | 'info';
/** A level on the scale, in either case: its rank is never undefined. */
export type RankedSeverity = Level | Uppercase<Level>;

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
} satisfies Record<Level, number>;

export function severityRank(severity: RankedSeverity): number;
export function severityRank(severity: unknown): number | undefined;
export function severityRank(severity: unknown): number | undefined {
  const level = String(severity).toLowerCase();
  return Object.hasOwn(SEVERITY_RANK, level) ? SEVERITY_RANK[level] : undefined;
}

/**
 * The line a scan ends with when it found nothing to scan: a fact, not an
 * alarm, since a wrong folder is the common cause. It still says nothing was
 * checked, so it never reads as a clean result.
 */
export function nothingFoundToScan(opts: { repo: boolean; alsoGlobal?: boolean }): string {
  const where = opts.repo ? 'this repository' : 'this directory';
  const also = opts.alsoGlobal ? ' or the home and global agent paths' : '';
  // A repository was named on purpose, so there is no path to check.
  const hint = opts.repo ? '' : ' Make sure you targeted the correct path.';
  return `Nothing found to scan: no agent configuration in ${where}${also}, so nothing was checked.${hint}`;
}

/** The SARIF note for a run that scanned nothing. CI readers keep the strong wording. */
export const NOTHING_SCANNED_NOTE =
  'nothing found to scan. This is not a clean result: no agent configuration was present where this run looked.';

import * as path from 'node:path';

/** Whether a `path.relative` result leaves its base. `..` as a segment, not a name: `..config.js` is inside. */
export const isOutside = (rel: string, p: typeof path = path) =>
  rel === '..' || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel);

/**
 * An absolute path relative to `root`. A relative
 * path, or one outside the root or on another drive, keeps its spelling rather than a
 * `../..` chain. `p` lets a test run win32 rows.
 */
export function toRepoRelative(file: unknown, root: string, p: typeof path = path): string {
  const f = String(file ?? '');
  if (!f || !root) return f;

  const absRoot = p.resolve(root);
  const absFile = p.isAbsolute(f) ? p.resolve(f) : null;
  if (!absFile) return f;

  const rel = p.relative(absRoot, absFile);
  // Outside the root, or resolving to the root itself.
  if (!rel || isOutside(rel, p)) return f;
  return rel;
}

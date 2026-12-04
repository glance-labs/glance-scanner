import * as path from 'node:path';
import { toRepoRelative } from '../finding-paths';

export const SRCROOT = '%SRCROOT%';

/** A spelling of a root and its real path, such as a symlinked `--dir` and what it points at. */
export type Alias = readonly [from: string, to: string];

/** RFC 3986 percent-encoding per path segment; a drive letter keeps its colon. */
function encodePath(p: string): string {
  return p
    .split('/')
    .map((seg, i) =>
      (i === 0 || (i === 1 && p.startsWith('/'))) && /^[A-Za-z]:$/.test(seg)
        ? seg
        : encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
    )
    .join('/');
}

/** `file:///abs`, with the trailing slash SARIF requires of a base when `dir`. */
export function fileUri(abs: string, dir = false): string {
  let p = abs.replace(/\\/g, '/');
  if (!p.startsWith('/')) p = `/${p}`;
  if (dir && !p.endsWith('/')) p += '/';
  return `file://${encodePath(p)}`;
}

/**
 * `abs` with a symlinked spelling of a root swapped for the root's real path.
 * The longest matching spelling wins. Only the root prefix is rewritten, so a
 * symlink inside the tree keeps the path it was found at.
 */
export function rebase(abs: string, aliases: readonly Alias[] = []): string {
  const match = [...aliases]
    .filter(([from]) => abs === from || abs.startsWith(from.endsWith(path.sep) ? from : from + path.sep))
    .sort((a, b) => b[0].length - a[0].length)[0];
  return match ? match[1] + abs.slice(match[0].length) : abs;
}

export interface Roots {
  srcRoot: string;
  /** The home directory, so a home file is `~/...`. */
  home?: string;
  /** Symlinked spellings of the roots that finding paths may use. */
  aliases?: readonly Alias[];
}

const posix = (rel: string): string =>
  rel
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.')
    .join('/');

/**
 * Where a finding's path points. A relative path resolves against `srcRoot`,
 * never the process cwd, so `toSarif` stays pure.
 *
 * - `uri`: percent-encoded and relative to `srcRoot` inside it, else an
 *   absolute `file://` URI (`--json` already prints that path, and dropping
 *   the result would hide a finding).
 * - `identity`: the path with no checkout or home prefix, for ids and
 *   fingerprints (ADR 0013): the uri inside, `~/...` under home, else absolute.
 * - `rel`: `identity` before percent-encoding.
 */
export function place(file: string, roots: Roots): { inside: boolean; uri: string; rel: string; identity: string } {
  const abs = rebase(path.resolve(roots.srcRoot, file), roots.aliases);
  const inRoot = toRepoRelative(abs, roots.srcRoot);
  if (inRoot !== abs) {
    const rel = posix(inRoot);
    return { inside: true, uri: encodePath(rel), rel, identity: encodePath(rel) };
  }
  const inHome = roots.home ? toRepoRelative(abs, roots.home) : abs;
  const rel = inHome !== abs ? `~/${posix(inHome)}` : abs.replace(/\\/g, '/');
  return { inside: false, uri: fileUri(abs), rel, identity: rel };
}

// The file list the auto-run and CI-script checks read, walked once for both,
// through the listing discovery walked (`listing.ts`), so no directory is read twice.
// Credential files and session stores are never listed. A link is followed to a target
// inside the walked folder, and a file behind it keeps the name a harness loads it by.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CLAUDE_UNLOADED_PLUGIN_DIRS,
  isCredentialFile,
  pathIsInside,
  realPath,
  type CheckedLocation,
} from './discover';
import { createTreeListing, type TreeListing } from './listing';
import { endsWithPath, posixRelative } from './paths';
import { skipsDir, WALK_DEPTH } from './walk-limits';

// Entries listed behind links per walked root; past it, a linked folder is reported unlisted.
// The most in 25 public agent repos was 13,368, so this leaves room and stops fan-out.
const LINK_BUDGET = 20_000;

/** Called with a directory the walk could not list, and the error. */
export type Unlisted = (dir: string, error: unknown) => void;

// Session stores and history files, as paths below home; `*` is any one folder.
// Each is skipped only there: a same-named folder elsewhere is walked (ADR-0012).
// A project folder name starts with `-`, or a drive on Windows: see README.md.
const CLAUDE_PROJECT_FOLDER = process.platform === 'win32' ? /^(-|[A-Za-z]--)/ : /^-/;
// Read only for its `memory/`.
const CLAUDE_PROJECT = ['.claude', 'projects', CLAUDE_PROJECT_FOLDER];
export const SESSION_STORES: ReadonlyArray<ReadonlyArray<string | RegExp>> = [
  CLAUDE_PROJECT,
  ['.claude', 'history.jsonl'],
  ['.claude', 'sessions'],
  ['.codex', 'history.jsonl'],
  ['.codex', 'sessions'],
  ['.codex', 'archived_sessions'],
  ['.grok', 'history.jsonl'],
  ['.grok', 'sessions'],
  ['.grok', 'memory', '*', 'sessions'],
  ['.hermes', 'sessions'],
  ['.hermes', 'profiles', '*', 'sessions'],
  ['.pi', 'agent', 'sessions'],
  ['.local', 'share', 'goose', 'sessions'],
  ['.gemini', 'tmp'],
  ['.cursor', 'sessions'],
  ['.cursor', 'projects', '*', 'agent-transcripts'],
];

/** True for a store or history file, or anything in one, given as its path below home. */
function isSessionPath(rel: readonly string[]): boolean {
  return SESSION_STORES.some(
    (store) =>
      store.length <= rel.length &&
      store.every((s, i) => s === '*' || (typeof s === 'string' ? s === rel[i] : s.test(rel[i]))) &&
      (store !== CLAUDE_PROJECT || (rel.length > 3 && rel[3] !== 'memory')),
  );
}

/** The root as segments below home, or null when it is not under home. */
function belowHome(root: string, home: string): string[] | null {
  if (!home) return null;
  let rel: string;
  try {
    rel = posixRelative(fs.realpathSync(home), fs.realpathSync(root));
  } catch {
    return null;
  }
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split('/').filter(Boolean);
}

/**
 * `skip` is an entry not to list or enter. `follow` follows links whose real path is in `bound`,
 * each real folder once; without it, a link is handed to `onLink`.
 */
export interface WalkOptions {
  maxDepth: number;
  skip: (full: string, isDir: boolean, depth: number) => boolean;
  follow?: { bound: string; visited: Set<string> };
  onLink?: (full: string, depth: number) => void;
}

// Every file below `root`, sorted, never a credential file. With `follow`, a dangling
// link is skipped and a file is named once, by its real path when inside the root.
export function walk(root: string, list: TreeListing, unlisted: Unlisted, opts: WalkOptions): string[] {
  const { follow } = opts;
  const realRoot = follow ? realPath(root) : root;
  const out = new Map<string, string>();
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  for (let frame = stack.pop(); frame; frame = stack.pop()) {
    const { dir, depth } = frame;
    let entries: fs.Dirent[];
    try {
      entries = list(dir);
    } catch (error) {
      unlisted(dir, error);
      continue;
    }
    // Sorted when following, so which link reaches a folder first does not depend on the filesystem.
    const ordered = follow ? [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) : entries;
    for (const e of ordered) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink() && !follow) {
        opts.onLink?.(full, depth);
        continue;
      }
      const real = follow ? realPath(full) : full;
      if (follow && !pathIsInside(follow.bound, real)) continue;
      let kind: { isFile(): boolean; isDirectory(): boolean } = e;
      try {
        if (e.isSymbolicLink()) kind = fs.statSync(full);
      } catch {
        continue;
      }
      if ((kind.isDirectory() && depth >= opts.maxDepth) || opts.skip(full, kind.isDirectory(), depth)) continue;
      if (kind.isDirectory()) {
        if (follow?.visited.has(real)) continue;
        follow?.visited.add(real);
        stack.push({ dir: full, depth: depth + 1 });
      } else if (kind.isFile() && !isCredentialFile(full, [root])) {
        // A link to a credential file, or into a .ssh folder, is one too: judged by its target.
        if (follow && isCredentialFile(real, [path.parse(real).root])) continue;
        out.set(real, follow && pathIsInside(realRoot, real) ? path.join(root, path.relative(realRoot, real)) : full);
      }
    }
  }
  return [...out.values()].sort();
}

// Every folder, a harness folder too, is skipped by the rule discovery applies to
// a project (`skipsDir`): these checks read config files where a harness loads them.
function walkProject(
  root: string,
  home: string,
  list: TreeListing,
  unlisted: Unlisted,
  skipChildren: readonly string[] = [],
): string[] {
  const top = belowHome(root, home);
  // Sessions by their path below home, and credentials anywhere: never opened or stat-ed.
  const isSession = (p: string) =>
    !!top && isSessionPath([...top, ...posixRelative(root, p).split('/').filter(Boolean)]);
  // skipChildren is only the tree's direct children, same as discovery.
  const skipDir = (full: string, name: string, depth: number) =>
    skipsDir(full, root) ||
    (depth === 0 && skipChildren.indexOf(name) !== -1) ||
    (endsWithPath(path.dirname(full), '.claude/plugins') && CLAUDE_UNLOADED_PLUGIN_DIRS.indexOf(name) !== -1);
  const realRoot = realPath(root);
  const asRoot = (real: string) => path.join(root, path.relative(realRoot, real));
  // Links are followed after every real entry is listed, shallowest first and in name order,
  // then the links behind them as found, so the budget drops the same folders and never a real one.
  const links: Array<{ full: string; depth: number; up: string[] }> = [];
  const found = (up: string[], dir: string, real: string) => (full: string, depth: number) => {
    const rel = path.relative(dir, path.dirname(full));
    const chain = [...up, real];
    for (const seg of rel ? rel.split(path.sep) : []) chain.push(path.join(chain[chain.length - 1], seg));
    links.push({ full, depth, up: chain });
  };
  let spent = 0;
  const behindLink: TreeListing = (dir) => {
    if (spent >= LINK_BUDGET) throw new Error(`over the budget of ${LINK_BUDGET} entries behind links`);
    const entries = [...list(dir)].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    spent += entries.length;
    return entries;
  };
  const files = walk(root, list, unlisted, {
    maxDepth: WALK_DEPTH,
    skip: (full, isDir, depth) => isSession(full) || (isDir && skipDir(full, path.basename(full), depth)),
    onLink: found([], root, realRoot),
  });
  links.sort((a, b) => a.depth - b.depth || (a.full < b.full ? -1 : 1));
  // A harness loads a file by where it sits, so a file behind a link keeps the link's name.
  // Sessions and credentials are judged by the real path too; `skipsDir` by the link's name.
  for (const { full, depth, up } of links) {
    if (isSession(full) || isCredentialFile(full, [root])) continue;
    const real = realPath(full);
    if (!pathIsInside(realRoot, real) || up.includes(real)) continue;
    // Where the link really leads, spelled from `root`.
    const target = asRoot(real);
    if (isSession(target) || isCredentialFile(target, [root])) continue;
    let kind: fs.Stats;
    try {
      kind = fs.statSync(full);
    } catch {
      continue;
    }
    if (kind.isFile()) files.push(full);
    if (!kind.isDirectory() || depth >= WALK_DEPTH || skipDir(full, path.basename(full), depth)) continue;
    // A folder whose files are all credentials, such as .ssh, is not entered.
    if (isCredentialFile(path.join(target, '-'), [root])) continue;
    const inReal = (p: string) => target + p.slice(full.length);
    const below = walk(full, behindLink, unlisted, {
      maxDepth: WALK_DEPTH - depth - 1,
      skip: (p, isDir, d) =>
        isSession(p) || isSession(inReal(p)) || (isDir && skipDir(p, path.basename(p), d + depth + 1)),
      onLink: (p, d) => found(up, full, real)(p, d + depth + 1),
    });
    files.push(...below);
  }
  return files.sort();
}

export interface ScanTree {
  /** Every file the walk found under the scanned directory, sorted. */
  files: string[];
  /** Each found global location in order, with its files: a file row is itself, a tree row is walked. */
  global: Array<{ location: CheckedLocation; files: string[] }>;
  /** The home directory the walk skipped session stores under. */
  home: string;
}

/** Walks the scanned directory, and the found global locations when given. */
export function walkScanTree(
  dir: string,
  opts: { home?: string; globalLocations?: CheckedLocation[]; listing?: TreeListing; unlisted?: Unlisted } = {},
): ScanTree {
  const unlisted = opts.unlisted || (() => {});
  const home = opts.home || os.homedir();
  const list = opts.listing || createTreeListing();
  const global: ScanTree['global'] = [];
  for (const location of opts.globalLocations || []) {
    if (!location.found) continue;
    if (location.kind === 'file') global.push({ location, files: [location.path] });
    else if (location.kind === 'tree')
      global.push({
        location,
        files: walkProject(location.path, home, list, unlisted, location.skipChildren || []),
      });
  }
  return { files: walkProject(dir, home, list, unlisted), global, home };
}

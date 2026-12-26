// How deep each walk of a scanned tree goes, and which folders it never enters.
// Depth counts folders below the walk's root: at depth 6 a walk reads the files in
// `root/1/.../6/` and lists no folder below it. Every walk imports these.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TreeListing } from './listing';

/**
 * How many folders below its root a walk of the scanned folder goes. Depth 8 cost
 * 32-49% more wall time on large trees and found nothing more; it waits on
 * one listing shared by discovery and the auto-run walk.
 */
export const WALK_DEPTH = 6;

/**
 * Inside a harness folder discovery goes deeper: 8 reaches an installed plugin
 * skill (`cache/<mkt>/<plugin>/<ver>/skills/<name>/SKILL.md`); Grok marketplace
 * plugins sit about as deep.
 */
export const HARNESS_WALK_DEPTH = 8;

/**
 * Entries one walk lists behind links; past it, a linked folder is reported unlisted.
 * The most in 25 public agent repos was 13,368, so this leaves room and stops fan-out.
 */
export const LINK_BUDGET = 20_000;

/** `list`, refusing once it has listed `LINK_BUDGET` entries. */
export function budgeted(list: TreeListing): TreeListing {
  let spent = 0;
  return (dir) => {
    if (spent >= LINK_BUDGET) throw new Error(`over the budget of ${LINK_BUDGET} entries behind links`);
    const entries = list(dir);
    spent += entries.length;
    return entries;
  };
}

/** Never entered by any walk, not even for a skill. */
export const NEVER_ENTER: readonly string[] = ['.git', 'node_modules'];

/**
 * Dependency, build and cache folders a walk of a project skips: what they hold
 * was not written for the project's agent. Inside a harness folder a skill is
 * often named `build` or `vendor`, so discovery skips only `NEVER_ENTER` there.
 */
export const PROJECT_SKIP: readonly string[] = [
  ...NEVER_ENTER,
  'dist',
  'build',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  'target',
  'vendor',
  '.cache',
];

/**
 * Whether a walk from `root` that skips `skip` leaves out `dir`. A skip-listed folder holding
 * `SKILL.md` below a `skill` or `skills` folder under `root` is walked; `NEVER_ENTER` never is.
 */
export function skipsDir(dir: string, root: string, skip: readonly string[] = PROJECT_SKIP): boolean {
  const name = path.basename(dir);
  if (skip.indexOf(name) === -1) return false;
  if (NEVER_ENTER.indexOf(name) !== -1) return true;
  const segs = [path.basename(root), ...path.relative(root, dir).split(path.sep)];
  if (!segs.some((seg) => /^skills?$/i.test(seg))) return true;
  try {
    return !fs.statSync(path.join(dir, 'SKILL.md')).isFile();
  } catch {
    return true;
  }
}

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

/** The store or history file a path is in, or undefined. Both are given as paths below home. */
export function sessionStoreOf(rel: readonly string[]): string | undefined {
  const found = SESSION_STORES.find(
    (store) =>
      store.length <= rel.length &&
      store.every((s, i) => s === '*' || (typeof s === 'string' ? s === rel[i] : s.test(rel[i]))) &&
      (store !== CLAUDE_PROJECT || (rel.length > 3 && rel[3] !== 'memory')),
  );
  return found && rel.slice(0, found.length).join('/');
}

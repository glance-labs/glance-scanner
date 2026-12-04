/**
 * The Glance files the scanned tree holds for itself, resolved once, so the
 * warning, the JSON and each read agree on both commands. Only `surfaces` reads
 * them; `analyze` resolves the same value to warn about a clone.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { escapeControls } from './render-safe';
import { ALLOWLIST_PATH, DEFAULT_BASELINE_PATH, type TreeConfig } from './surfaces/types';

/** The tree's own Glance files a `surfaces` scan of `dir` would read, and whether `--ignore-tree-config` is set. */
export function resolveTreeConfig(
  dir: string,
  opts: { baselineFlag?: string; walked: boolean; ignored: boolean },
): TreeConfig {
  // A named --baseline replaces the tree's, and only a walk reads the allowlist.
  const read = [
    ...(opts.baselineFlag === undefined ? [DEFAULT_BASELINE_PATH] : []),
    ...(opts.walked ? [ALLOWLIST_PATH] : []),
  ];
  return { files: read.filter((rel) => fs.existsSync(path.resolve(dir, rel))), ignored: opts.ignored };
}

/** Whether a scan reads `file` of the tree's own config: listed and not ignored. */
export function readsTreeFile(tree: TreeConfig | undefined, file: string): boolean {
  return !tree || (!tree.ignored && tree.files.includes(file));
}

/** The stderr warning for a clone that holds Glance files of its own, worded for `command`, else null. */
export function cloneTreeConfigWarning(tree: TreeConfig, command: 'surfaces' | 'analyze'): string | null {
  if (!tree.files.length || tree.ignored) return null;
  const files = tree.files.map(escapeControls).join(', ');
  if (command === 'analyze') {
    return (
      `warning: the clone holds its own Glance configuration (${files}). analyze does not read it, ` +
      'but surfaces would, and it can hide surfaces findings: scan it with surfaces --ignore-tree-config.'
    );
  }
  return (
    `warning: the clone holds its own Glance configuration (${files}), ` +
    'which can hide findings. Run again with --ignore-tree-config to see every finding.'
  );
}

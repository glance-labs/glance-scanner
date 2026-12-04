/**
 * The inventory file `surfaces --inventory` and `analyze --inventory` both
 * read. One reader, so a bad file reads the same in either command.
 *
 * The schema lives with `surfaces`, which defined it (`src/surfaces/types.ts`,
 * `src/surfaces/README.md#inventory-schema`). `analyze` reads two of its
 * fields: `code_files` and `project_dir`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { escapeControls } from './render-safe';
import type { Inventory } from './surfaces/types';

export function readInventory(file: string): Inventory {
  let inv: unknown;
  try {
    inv = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    // A JSON SyntaxError quotes part of the file, and the file is an
    // adapter's account of a scanned tree: escape it like any tree value.
    if (e instanceof SyntaxError) throw new Error(`the inventory is not valid JSON: ${escapeControls(e.message)}`);
    throw e;
  }
  if (!inv || typeof inv !== 'object' || Array.isArray(inv)) {
    throw new Error('the inventory is not a JSON object');
  }
  const { schema } = inv as { schema?: unknown };
  if (schema !== 1) {
    throw new Error(`unsupported inventory schema ${escapeControls(String(schema))}, expected 1`);
  }
  return inv as Inventory;
}

/** What `analyze` scans from an inventory: its code files, and the directory the dependency engines read. */
export interface CodeTarget {
  files: string[];
  /** `project_dir` when set, else the first code file's directory; undefined when neither exists. */
  projectDir: string | undefined;
}

/**
 * The part of an inventory `analyze` scans. A malformed `code_files` or
 * `project_dir` is an error, not an empty list: a typo in an adapter must not
 * read as a complete scan of nothing.
 */
export function codeTarget(inv: Inventory): CodeTarget {
  const raw: unknown = inv.code_files;
  if (raw !== undefined && !Array.isArray(raw)) throw new Error('the inventory’s code_files is not a list');
  const files = ((raw as unknown[]) || []).map((c, i) => {
    const p = c && typeof c === 'object' ? (c as { path?: unknown }).path : undefined;
    if (typeof p !== 'string' || p === '') throw new Error(`the inventory’s code_files[${i}] has no "path"`);
    return p;
  });
  const dir: unknown = inv.project_dir;
  if (dir !== undefined && (typeof dir !== 'string' || dir === ''))
    throw new Error('the inventory’s project_dir is not a path');
  return { files, projectDir: (dir as string | undefined) ?? (files.length ? path.dirname(files[0]) : undefined) };
}

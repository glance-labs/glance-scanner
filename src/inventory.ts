/**
 * Reads the inventory file `scan --inventory` takes. The schema is in
 * `src/surfaces/types.ts` and `src/surfaces/README.md#inventory-schema`.
 */
import * as fs from 'node:fs';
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

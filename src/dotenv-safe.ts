// A `.env` is never loaded: it often sits in the repository being scanned, and
// what the scanner reads from the environment moves configuration or output.

import * as fs from 'node:fs';
import * as dotenv from 'dotenv';

/** Whether the `.env` file at `file` defines NODE_OPTIONS. Nothing is loaded. */
export function dotenvSetsNodeOptions(file: string): boolean {
  try {
    return dotenv.parse(fs.readFileSync(file, 'utf8')).NODE_OPTIONS !== undefined;
  } catch {
    return false;
  }
}

// One listing of the scanned tree per scan. Every walk of a scan reads a
// directory through it, so each directory is listed once between them, and each
// walk still applies its own limits (`walk-limits.ts`) and skip rules.

import * as fs from 'node:fs';

/** A directory's entries, or the error `fs.readdirSync` threw for it, from the first time it was listed. */
export type TreeListing = (dir: string) => fs.Dirent[];

/** A new listing, empty until a walk reads through it. One per scan: it never re-reads a directory. */
export function createTreeListing(): TreeListing {
  const listed = new Map<string, fs.Dirent[] | { error: unknown }>();
  return (dir) => {
    let entries = listed.get(dir);
    if (!entries) {
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        entries = { error };
      }
      listed.set(dir, entries);
    }
    if (!Array.isArray(entries)) throw entries.error;
    return entries;
  };
}

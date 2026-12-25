// Native code in a skill folder or plugin root. A skill is instructions and scripts,
// so an executable or library there is worth a look whatever it does. The check
// reads at most 4 bytes of a file.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { linksToSession, pathIsInside, realPath, scanPlace } from './discover';
import { createTreeListing, type TreeListing } from './listing';
import type { RawFinding } from './mcp-rules';
import { walk } from './tree-walk';
import { HARNESS_WALK_DEPTH, NEVER_ENTER } from './walk-limits';

export const NATIVE_EXTENSIONS: readonly string[] = ['.exe', '.dll', '.so', '.dylib', '.sys', '.scr', '.com'];

/** Findings listed per folder before one summary finding stands for the rest. */
export const MAX_PER_FOLDER = 20;

const MAGIC: ReadonlyArray<{ name: string; bytes: readonly number[] }> = [
  { name: 'PE', bytes: [0x4d, 0x5a] },
  { name: 'ELF', bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { name: 'Mach-O', bytes: [0xfe, 0xed, 0xfa, 0xce] },
  { name: 'Mach-O', bytes: [0xfe, 0xed, 0xfa, 0xcf] },
  { name: 'Mach-O', bytes: [0xce, 0xfa, 0xed, 0xfe] },
  { name: 'Mach-O', bytes: [0xcf, 0xfa, 0xed, 0xfe] },
  { name: 'Mach-O fat', bytes: [0xca, 0xfe, 0xba, 0xbe] },
];

/** The format whose magic number starts the file, or null. Reads at most 4 bytes. */
export function nativeMagic(file: string): string | null {
  const head = Buffer.alloc(4);
  let n = 0;
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    n = fs.readSync(fd, head, 0, 4, 0);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  const hit = MAGIC.find((m) => m.bytes.length <= n && m.bytes.every((b, i) => head[i] === b));
  return hit ? hit.name : null;
}

/**
 * One `native_binary_in_skill` finding per native file in each skill folder or plugin root, up to `MAX_PER_FOLDER`,
 * then one for the rest. Evidence names the folder by its own name, so the id holds across checkouts. `followed`
 * holds the outside links discovery followed, and `unscannedDirs` the folders it named as not listed.
 */
export function scanSkillBinaries(
  roots: readonly string[],
  listing: TreeListing = createTreeListing(),
  scanDir?: string,
  opts: { home?: string; followed?: ReadonlySet<string>; unscannedDirs?: ReadonlySet<string> } = {},
): RawFinding[] {
  const findings: RawFinding[] = [];
  // Each root's native files: the finding, its real file, and the depth of this root if it holds the file (-1: not).
  const walked: Array<{ root: string; folder: string; hits: Array<{ f: RawFinding; file: string; depth: number }> }> =
    [];
  const scanned = scanDir ? realPath(scanDir) : undefined;
  const place = scanPlace(scanDir ?? '/', opts.home || os.homedir());
  for (const root of [...roots].sort()) {
    const folder = path.basename(root);
    const hits: Array<{ f: RawFinding; file: string; depth: number }> = [];
    // A global skill, outside the scanned folder, is bounded by its own folder.
    const real = realPath(root);
    const inScan = !!scanned && pathIsInside(scanned, real);
    // A project's link to an outside skill, which may link back into the project.
    const linkedOut = !!scanDir && !!scanned && !inScan && !!opts.followed?.size && pathIsInside(scanDir, root);
    const bounds = linkedOut ? [real, scanned] : [inScan ? scanned : real];
    const files = walk(root, listing, () => {}, {
      maxDepth: HARNESS_WALK_DEPTH,
      skip: (full, isDir) =>
        isDir &&
        (NEVER_ENTER.indexOf(path.basename(full)) !== -1 || (!!opts.followed?.size && !!opts.unscannedDirs?.has(full))),
      // The root is visited from the start, so a link back up to it does not rename its files.
      follow: {
        bounds,
        visited: new Set([real]),
        outside: (link) => !!opts.followed?.has(link),
        secret: (full, real) => linksToSession(full, real, place),
      },
    });
    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      const byExt = NATIVE_EXTENSIONS.indexOf(ext) !== -1;
      const magic = nativeMagic(file);
      if (!byExt && !magic) continue;
      const reason = [byExt ? `extension ${ext}` : '', magic ? `${magic} magic number` : '']
        .filter(Boolean)
        .join(' and ');
      const f: RawFinding = {
        rule: 'native_binary_in_skill',
        category: 'native_binary_in_skill',
        severity: 'high',
        surface: 'skill_binary',
        path: file,
        evidence: `${reason}, in skill or plugin folder ${folder}`,
      };
      const target = realPath(file);
      hits.push({ f, file: target, depth: pathIsInside(real, target) ? real.length : -1 });
    }
    walked.push({ root, folder, hits });
  }
  // A file reached from several roots is one finding, owned by the innermost root holding it.
  // Only a root's own files count toward its cap; a copy of a listed file takes its id and
  // evidence, so it lands in also_in; a copy of one past the cap is in its owner's summary.
  const owner = new Map<string, { f: RawFinding; depth: number }>();
  for (const { hits } of walked)
    for (const h of hits) if ((owner.get(h.file)?.depth ?? -2) < h.depth) owner.set(h.file, h);
  const listed = new Set<RawFinding>();
  for (const { root, folder, hits } of walked) {
    const own = hits.filter((h) => owner.get(h.file) === h);
    for (const h of own.slice(0, MAX_PER_FOLDER)) listed.add(h.f);
    findings.push(...own.slice(0, MAX_PER_FOLDER).map((h) => h.f));
    if (own.length > MAX_PER_FOLDER) {
      findings.push({
        rule: 'native_binary_in_skill',
        category: 'native_binary_in_skill',
        severity: 'high',
        surface: 'skill_binary',
        path: root,
        evidence: `${own.length} native files in skill or plugin folder ${folder}; the first ${MAX_PER_FOLDER} are listed`,
      });
    }
  }
  for (const { hits } of walked) {
    for (const h of hits) {
      const o = owner.get(h.file)?.f;
      if (!o || o === h.f || !listed.has(o)) continue;
      h.f.evidence = o.evidence;
      h.f.anchor = o.path;
      findings.push(h.f);
    }
  }
  return findings;
}

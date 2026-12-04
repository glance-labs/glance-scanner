#!/usr/bin/env node
// Removes leftover glance-* entries from the OS temp folder: the ones test runs
// or `analyze --repo` left behind. Only entries owned by the current user and
// untouched for --min-age minutes (default 60) go, so a run that is still
// going, here or in another checkout, keeps its folders.
//
// npm test runs this at the end, locally. It does nothing when CI is set:
// CI machines are thrown away after the job.
//   node tools/clean-tmp.js [--dry-run] [--min-age=<minutes>]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (process.env.CI) {
  console.log('clean-tmp: CI is set, skipping');
  process.exit(0);
}

const flags = process.argv.slice(2);
const dryRun = flags.includes('--dry-run');
const ageFlag = flags.find((f) => f.startsWith('--min-age='));
const ageText = ageFlag ? ageFlag.slice('--min-age='.length) : '60';
const minAgeMs = Number(ageText) * 60 * 1000;
const unknown = flags.filter((f) => f !== '--dry-run' && f !== ageFlag);
if (unknown.length || !/^\d+(\.\d+)?$/.test(ageText)) {
  console.error('usage: node tools/clean-tmp.js [--dry-run] [--min-age=<minutes>]');
  process.exit(2);
}

const tmp = os.tmpdir();
// Windows has no uid; its temp folder is per user already.
const uid = typeof process.getuid === 'function' ? process.getuid() : null;
const now = Date.now();
const stale = [];
for (const name of fs.readdirSync(tmp)) {
  if (!name.startsWith('glance-')) continue;
  const p = path.join(tmp, name);
  let st;
  try {
    st = fs.lstatSync(p);
  } catch {
    continue;
  }
  if (uid !== null && st.uid !== uid) continue;
  if (now - st.mtimeMs < minAgeMs) continue;
  stale.push(p);
}

const SHOW = 20;
const done = [];
for (const p of stale) {
  if (!dryRun) {
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch (e) {
      console.error(`clean-tmp: could not remove ${p}: ${e.message}`);
      continue;
    }
  }
  done.push(p);
}
const verb = dryRun ? 'would remove' : 'removed';
for (const p of done.slice(0, SHOW)) console.log(`  ${verb} ${p}`);
if (done.length > SHOW) console.log(`  ... and ${done.length - SHOW} more`);
console.log(`clean-tmp: ${verb} ${done.length} glance-* entr${done.length === 1 ? 'y' : 'ies'} from ${tmp}`);

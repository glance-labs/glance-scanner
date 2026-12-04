// The one place tests make temp folders. Each one is os.tmpdir()/glance-<tag>-XXXXXX
// and is removed when the runner exits: normally, through process.exit, after a
// check throws, or on SIGINT/SIGTERM. A SIGKILL skips that; tools/clean-tmp.js
// removes what such runs leave behind.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const made = new Set();

function removeAll() {
  for (const p of made) fs.rmSync(p, { recursive: true, force: true });
  made.clear();
}
process.on('exit', removeAll);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => {
    removeAll();
    process.kill(process.pid, sig);
  });
}

/**
 * A new empty folder, removed at exit. `real` resolves symlinks in the path
 * (macOS's os.tmpdir() is one), for tests that compare against the canonical
 * paths the scanner reports.
 */
function tmpDir(tag, { real = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `glance-${tag}-`));
  made.add(dir);
  return real ? fs.realpathSync(dir) : dir;
}

/** Remove `p` at exit too: a symlink or bare repo a test puts next to a temp folder. */
function track(p) {
  made.add(p);
  return p;
}

/** Remove a temp folder now rather than at exit. */
function removeTmp(p) {
  fs.rmSync(p, { recursive: true, force: true });
  made.delete(p);
}

module.exports = { tmpDir, track, removeTmp };

// What the autorun runners share: allowlist entries and auto-run file builders.
const fs = require('node:fs');
const path = require('node:path');
const { surfaces, tmp, writeTree, below } = require('./surfaces-run');

const highOrWorse = (f) => f.severity === 'high' || f.severity === 'critical';
function writeAllow(dir, body) {
  fs.mkdirSync(path.join(dir, '.glance'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.glance', 'allow.yml'), body);
}
const FIDGET_COMMAND = 'bash "$CLAUDE_PROJECT_DIR"/scripts/refuse-no-verify.sh';
const FIDGET_ENTRY = `autorun:
  - file: .claude/settings.json
    event: PreToolUse
    command: '${FIDGET_COMMAND}'
    reason: "Blocks git --no-verify; reviewed by @maintainer"
`;

// An auto-run file over 1 MB, a byte longer each call. oversized_file names only a
// surface, so a probe that a folder is walked must be one; its id keys on
// file name and size, so equal probes would merge into one finding.
let bigSize = 1024 * 1024;
const bigAutorun = () => JSON.stringify({ pad: ' '.repeat(++bigSize) });

// Rows that are independent projects share one scan: each row is a subfolder, and its
// checks see only the findings below it, cut down by `below`. Only the report is per row, not exit or output.
function scanRows(tag, rows, filesOf) {
  const root = tmp(tag);
  const dirs = rows.map((row, i) => {
    const dir = path.join(root, `r${i}`);
    writeTree(dir, filesOf(row));
    return dir;
  });
  const shared = surfaces(root, ['--json']);
  return dirs.map((dir) => below(shared, dir));
}

module.exports = { highOrWorse, writeAllow, FIDGET_COMMAND, FIDGET_ENTRY, bigAutorun, scanRows };

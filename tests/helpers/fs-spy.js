// Preloaded with `node --require`: appends "<fs call>\t<path>" to $FS_SPY_LOG
// for every open, read, stat and listing, so a test can prove a file was never touched.
const fs = require('node:fs');
const log = process.env.FS_SPY_LOG;
if (log) {
  const append = fs.appendFileSync;
  for (const name of [
    'openSync',
    'readFileSync',
    'statSync',
    'lstatSync',
    'existsSync',
    'realpathSync',
    'readdirSync',
  ]) {
    const original = fs[name];
    fs[name] = function (p, ...rest) {
      if (typeof p === 'string' && p !== log) {
        try {
          append(log, `${name}\t${p}\n`);
        } catch {}
      }
      return original.call(this, p, ...rest);
    };
  }
}

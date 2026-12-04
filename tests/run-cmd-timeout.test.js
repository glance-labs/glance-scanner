#!/usr/bin/env node
// RunCmd (npm, pip resolution) and runToolCmd
// (bandit, detect-secrets, pip-audit) end the whole process tree on a timeout and wait for it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const { tmpDir } = require('./helpers/tmp-dir');
const { ToolsOrchestrator } = require('../dist/tools-orchestrator');

// A zombie still answers kill(pid, 0), but it runs nothing and writes nothing.
function running(pid) {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch {
    return true;
  }
}

// A tool that ignores SIGTERM and starts a child of its own, like npm fetching a git dependency.
function stubbornTree(dir) {
  const pids = path.join(dir, 'pids.txt');
  const script = path.join(dir, 'tool.sh');
  fs.writeFileSync(
    script,
    `trap '' TERM\nsleep 60 &\necho $! > ${JSON.stringify(pids)}\necho $$ >> ${JSON.stringify(pids)}\nwait\n`,
  );
  const readPids = () =>
    fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').trim().split('\n').map(Number).filter(Boolean) : [];
  return { script, readPids };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function goneWithin(ms, pids) {
  const end = Date.now() + ms;
  while (pids.some(running) && Date.now() < end) await sleep(20);
  return pids.filter(running);
}

function reaped(pid) {
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `pid ${pid} has been reaped`);
}

const TIMEOUT_MS = 1500;
const CLOSE_WAIT_CAP_MS = 5000;

const timeoutCases = [
  {
    via: 'runCmd',
    run: (_t, cmd, args, dir) => new ToolsOrchestrator().runCmd(cmd, args, dir, TIMEOUT_MS),
    error: (cmd) => `${cmd} timeout (${TIMEOUT_MS}ms)`,
  },
  {
    via: 'runToolCmd',
    run: (t, cmd, args, dir) => {
      const bin = path.join(dir, 'bin');
      fs.mkdirSync(bin);
      const argv = [cmd, ...args].map((a) => JSON.stringify(a)).join(' ');
      fs.writeFileSync(path.join(bin, 'stub-tool'), `#!/bin/sh\nexec ${argv}\n`, { mode: 0o755 });
      const savedPath = process.env.PATH;
      t.after(() => {
        process.env.PATH = savedPath;
      });
      process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
      return new ToolsOrchestrator().runToolCmd('stub-tool', 'stub_tool', [], dir, TIMEOUT_MS);
    },
    error: () => `stub-tool timeout (${TIMEOUT_MS}ms)`,
  },
];

// A tool whose child starts its own session, so the group kill misses it, and holds the tool's stdout
// for holdMs. The child writes holder.done just before it exits, so a test can tell it let go of stdout.
function escapedHolder(dir, holdMs) {
  const pidFile = path.join(dir, 'holder.pid');
  const doneFile = path.join(dir, 'holder.done');
  const holderSrc = `setTimeout(() => { require('node:fs').writeFileSync(${JSON.stringify(doneFile)}, ''); process.exit(0); }, ${holdMs})`;
  const script = path.join(dir, 'tool.js');
  fs.writeFileSync(
    script,
    `const holder = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(holderSrc)}], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] });
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(holder.pid));
setInterval(() => {}, 1000);
`,
  );
  const holderPid = () => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0);
  const holderDone = () => fs.existsSync(doneFile);
  return { script, holderPid, holderDone };
}

async function startedHolder(holderPid) {
  const end = Date.now() + TIMEOUT_MS;
  while (!holderPid() && Date.now() < end) await sleep(20);
  const pid = holderPid();
  assert.ok(pid && running(pid), 'the escaped child is running before the timeout');
  return pid;
}

for (const { via, run: start, error } of timeoutCases) {
  test(`a ${via} timeout kills the tool and its children, and returns after the tool has exited`, async (t) => {
    const dir = tmpDir('run-cmd-timeout');
    const { script, readPids } = stubbornTree(dir);
    t.after(() => {
      for (const pid of readPids()) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    });

    const run = await start(t, '/bin/sh', [script], dir);
    const [child, tool] = readPids();

    assert.equal(run.error, error('/bin/sh'));
    reaped(tool);
    // The grandchild is reparented to init, which reaps it on its own schedule, so a zombie counts as gone.
    assert.deepEqual(await goneWithin(1000, [child]), [], "the tool's own child is killed too");
  });

  test(`a ${via} timeout returns only after every process holding the tool's output is gone`, async (t) => {
    const dir = tmpDir('run-cmd-close');
    const { script, holderPid, holderDone } = escapedHolder(dir, TIMEOUT_MS + 1500);
    t.after(() => {
      try {
        process.kill(holderPid(), 'SIGKILL');
      } catch {}
    });

    const pending = start(t, process.execPath, [script], dir);
    await startedHolder(holderPid);
    assert.equal(holderDone(), false, 'the escaped child still holds stdout at the timeout');
    const run = await pending;

    assert.equal(run.error, error(process.execPath));
    assert.equal(holderDone(), true, 'the escaped child let go of stdout before the run returned');
  });

  test(`a ${via} timeout stops waiting for a process holding the tool's output after ${CLOSE_WAIT_CAP_MS} ms`, async (t) => {
    const dir = tmpDir('run-cmd-cap');
    const { script, holderPid, holderDone } = escapedHolder(dir, 12000);
    t.after(() => {
      try {
        process.kill(holderPid(), 'SIGKILL');
      } catch {}
    });

    const began = Date.now();
    const pending = start(t, process.execPath, [script], dir);
    await startedHolder(holderPid);
    const run = await pending;
    const elapsed = Date.now() - began;

    assert.equal(run.error, error(process.execPath));
    assert.equal(holderDone(), false, 'the escaped child still holds stdout when the run returns');
    assert.ok(
      elapsed < TIMEOUT_MS + CLOSE_WAIT_CAP_MS + 2000,
      `returned ${elapsed} ms after the start, within the timeout plus the cap`,
    );
  });
}

// runCmd's tool has its own process group, so the terminal's Ctrl-C no longer reaches it directly.
test('Ctrl-C during runCmd kills the tool and its children', async (t) => {
  const dir = tmpDir('run-cmd-sigint');
  const { script, readPids } = stubbornTree(dir);
  t.after(() => {
    for (const pid of readPids()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  });
  const scan = spawn(
    process.execPath,
    [
      '-e',
      `new (require(${JSON.stringify(require.resolve('../dist/tools-orchestrator'))}).ToolsOrchestrator)().runCmd('/bin/sh', [${JSON.stringify(script)}])`,
    ],
    { stdio: 'ignore' },
  );
  const exited = new Promise((r) => scan.on('exit', (code, signal) => r({ code, signal })));
  const end = Date.now() + 5000;
  while (readPids().length < 2 && Date.now() < end) await sleep(20);
  const pids = readPids();
  assert.equal(pids.length, 2, 'the tool started its child');

  scan.kill('SIGINT');
  assert.deepEqual(await exited, { code: 130, signal: null });
  assert.deepEqual(await goneWithin(1000, pids), [], 'the tool and its child are gone');
});

#!/usr/bin/env node
/**
 * --repo is an allow-listed URL, never a
 * shell string. These cases are the validation seam: no network, no real git.
 */
const path = require('node:path');
const { tmpDir, track } = require('./helpers/tmp-dir');
const fs = require('node:fs');
const os = require('node:os');

const dist = path.join(__dirname, '..', 'dist', 'allowed-repo-url');
const {
  parseAllowedRepoUrl,
  cloneAllowedRepo,
  displayAllowedRepoUrl,
  REPO_URL_ERROR,
  gitSpawnOptions,
  taskkillArgs,
  killGit,
} = require(dist);

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 400)}`);
  }
}

function throwsError(fn) {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
}

console.log('\nAllowed --repo URLs\n');

const accepted = [
  ['https://github.com/owner/repo.git', 'https'],
  ['https://github.com/owner/repo', 'https'],
  ['https://example.com:8443/org/repo.git', 'https'],
  ['https://user@github.com/owner/repo.git', 'https'],
  ['git@github.com:owner/repo.git', 'ssh'],
  ['git@github.com:owner/repo', 'ssh'],
  ['git@gitlab.example.com:group/sub/repo.git', 'ssh'],
];
for (const [value, kind] of accepted) {
  const parsed = parseAllowedRepoUrl(value);
  ok(`accepts ${kind} ${value}`, parsed.kind === kind && parsed.href === value, JSON.stringify(parsed));
}

const semicolonUrl = 'https://x/y; id > /tmp/pwned #';
const uploadPackUrl = '--upload-pack=touch /tmp/pwned';

const rejected = [
  [semicolonUrl, 'https URL containing ;'],
  [uploadPackUrl, 'leading --upload-pack='],
  ['-u./evil', 'leading dash'],
  ['http://github.com/owner/repo.git', 'http://'],
  ['git://github.com/owner/repo.git', 'git://'],
  ['ssh://git@github.com/owner/repo.git', 'ssh://'],
  ['file:///tmp/repo', 'file://'],
  ['ext::sh -c touch /tmp/pwned', 'ext:: transport'],
  ['git@github.com:owner/repo;id', 'git@ URL containing ;'],
  ['', 'empty string'],
  ['.', 'local path'],
  ['/tmp/foo', 'absolute path'],
  ['HTTPS://github.com/owner/repo.git', 'uppercase scheme'],
  ['https://user:s3cret-token-99@github.com/owner/repo.git', 'https URL with password'],
  ['https://github.com/owner/repo\u0000.git', 'https URL containing NUL'],
  ['https://github.com/owner/repo\u007f.git', 'https URL containing DEL'],
  ['https://github.com/owner/repo\u0085.git', 'https URL containing U+0085'],
  ['https://github.com/owner/repo\u009b.git', 'https URL containing U+009B'],
];
for (const [value, label] of rejected) {
  const err = throwsError(() => parseAllowedRepoUrl(value));
  ok(`rejects ${label}`, !!err && err.message === REPO_URL_ERROR, err?.message);
}

{
  const userOnly = 'https://leakme99@github.com/owner/repo.git';
  const parsed = parseAllowedRepoUrl(userOnly);
  ok(
    'display form strips username-only userinfo',
    displayAllowedRepoUrl(parsed) === 'https://github.com/owner/repo.git',
    displayAllowedRepoUrl(parsed),
  );
}

/** The error `fn`'s promise rejects with, or null. */
async function rejects(fn) {
  try {
    await fn();
    return null;
  } catch (err) {
    return err;
  }
}

// cloneAllowedRepo is async; the CLI checks run after it.
(async () => {
  console.log('\nHow git is stopped, per platform\n');
  {
    // CI runs on Linux only, so the Windows branch is checked with an injected platform.
    const killer = () => {
      const calls = [];
      return { calls, group: (pid, sig) => calls.push(['group', pid, sig]), tree: (pid) => calls.push(['tree', pid]) };
    };
    ok('win32: git is not detached, so Ctrl-C still reaches it', gitSpawnOptions('win32').detached === false);
    ok('linux: git gets its own process group', gitSpawnOptions('linux').detached === true);
    ok(
      'git runs with no shell, stdin and stdout closed, stderr read',
      JSON.stringify(gitSpawnOptions('linux')) ===
        JSON.stringify({ shell: false, detached: true, stdio: ['ignore', 'ignore', 'pipe'] }),
      JSON.stringify(gitSpawnOptions('linux')),
    );
    ok(
      'win32: taskkill ends the whole tree, forcibly',
      JSON.stringify(taskkillArgs(4242)) === JSON.stringify(['/T', '/F', '/PID', '4242']),
      JSON.stringify(taskkillArgs(4242)),
    );
    const win = killer();
    killGit(4242, 'SIGTERM', 'win32', win);
    ok(
      'win32: git is stopped by its process tree, never by a group kill',
      JSON.stringify(win.calls) === JSON.stringify([['tree', 4242]]),
      JSON.stringify(win.calls),
    );
    const linux = killer();
    killGit(4242, 'SIGTERM', 'linux', linux);
    ok(
      'linux: git is stopped by a kill to its process group',
      JSON.stringify(linux.calls) === JSON.stringify([['group', 4242, 'SIGTERM']]),
      JSON.stringify(linux.calls),
    );
    const gone = {
      group: () => {
        throw new Error('ESRCH');
      },
      tree: () => {},
    };
    ok('a git already gone is not an error', !throwsError(() => killGit(4242, 'SIGKILL', 'linux', gone)));
  }

  console.log('\ncloneAllowedRepo does not spawn a shell\n');

  function fakeGit() {
    const calls = [];
    const runGit = (file, args, env) => {
      calls.push({ file, args: [...args], env: { ...env }, command: null });
    };
    return { calls, runGit };
  }

  {
    const { calls, runGit } = fakeGit();
    const err = await rejects(() => cloneAllowedRepo({ kind: 'https', href: semicolonUrl }, runGit));
    ok('semicolon URL throws before git', !!err && err.message === REPO_URL_ERROR, err?.message);
    ok('semicolon URL never calls git', calls.length === 0, JSON.stringify(calls));
  }

  {
    const { calls, runGit } = fakeGit();
    const err = await rejects(() => cloneAllowedRepo({ kind: 'https', href: uploadPackUrl }, runGit));
    ok('--upload-pack URL throws before git', !!err && err.message === REPO_URL_ERROR, err?.message);
    ok('--upload-pack URL never calls git', calls.length === 0, JSON.stringify(calls));
  }

  {
    const { calls, runGit } = fakeGit();
    const href = 'https://github.com/owner/repo.git';
    const url = parseAllowedRepoUrl(href);
    let dest = '';
    try {
      dest = await cloneAllowedRepo(url, runGit);
      ok(
        'valid https clone dest is under tmpdir with glance-repo- prefix',
        typeof dest === 'string' && dest.startsWith(path.join(os.tmpdir(), 'glance-repo-')),
        dest,
      );
      ok('valid https clone dest exists (mkdtemp)', fs.existsSync(dest), dest);
      ok(
        'git is invoked as an argv array, not a shell string',
        calls.length === 1 && calls[0].file === 'git' && Array.isArray(calls[0].args) && calls[0].command == null,
        JSON.stringify(calls),
      );
      ok(
        'git argv is clone --depth 1 -- <url> <dest>',
        JSON.stringify(calls[0].args) === JSON.stringify(['clone', '--depth', '1', '--', href, dest]),
        JSON.stringify(calls[0]?.args),
      );
    } finally {
      if (dest)
        try {
          fs.rmSync(dest, { recursive: true, force: true });
        } catch {}
    }
  }

  {
    const { calls, runGit } = fakeGit();
    const href = 'git@github.com:owner/repo.git';
    const url = parseAllowedRepoUrl(href);
    let dest = '';
    try {
      dest = await cloneAllowedRepo(url, runGit);
      ok(
        'valid git@ clone argv ends option parsing before the URL',
        calls.length === 1 && calls[0].args.indexOf('--') < calls[0].args.indexOf(href),
        JSON.stringify(calls[0]?.args),
      );
    } finally {
      if (dest)
        try {
          fs.rmSync(dest, { recursive: true, force: true });
        } catch {}
    }
  }

  {
    const { calls, runGit } = fakeGit();
    const runGitThrows = (file, args, options) => {
      runGit(file, args, options);
      throw new Error('git failed');
    };
    const url = parseAllowedRepoUrl('https://github.com/owner/repo.git');
    let leaked = '';
    const err = await rejects(async () => {
      leaked = await cloneAllowedRepo(url, runGitThrows);
    });
    ok('failed clone throws', !!err && err.message === 'git failed', err?.message);
    ok('failed clone does not return a dest', leaked === '', leaked);
    const destFromCall = calls[0]?.args[calls[0].args.length - 1];
    ok('failed clone removes the mkdtemp dir', destFromCall && !fs.existsSync(destFromCall), destFromCall);
  }

  {
    const href = 'https://leakme99@github.com/owner/repo.git';
    const url = parseAllowedRepoUrl(href);
    const { runGit } = fakeGit();
    const runGitThrows = (file, args, options) => {
      runGit(file, args, options);
      throw new Error(`Command failed: git clone --depth 1 -- ${href} /tmp/x`);
    };
    const err = await rejects(() => cloneAllowedRepo(url, runGitThrows));
    ok('clone error does not include userinfo', !!err && !String(err.message).includes('leakme99'), err?.message);
  }
  {
    // ssh's reason comes before git's fatal line; git's own boilerplate does not.
    const url = parseAllowedRepoUrl('git@github.com:owner/repo.git');
    const stderr = [
      "Cloning into '/tmp/glance-repo-x'...",
      'Host key verification failed.',
      'fatal: Could not read from remote repository.',
      '',
      'Please make sure you have the correct access rights',
      'and the repository exists.',
      '',
    ].join('\n');
    const err = await rejects(() =>
      cloneAllowedRepo(url, () => {
        throw Object.assign(new Error('git exited 128'), { stderr });
      }),
    );
    ok(
      'an ssh failure keeps the ssh reason and drops git boilerplate',
      err?.message === 'git clone failed: Host key verification failed.; Could not read from remote repository.',
      err?.message,
    );
  }
})().then(() => {
  console.log('\nscan --repo rejects injection at the CLI\n');

  const { spawnSync } = require('node:child_process');
  const CLI = path.join(__dirname, '..', 'dist', 'cli.js');

  function gitStubBin(marker) {
    const dir = tmpDir('99-git');
    fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
    return dir;
  }

  function scanRepo(url, marker) {
    const bin = gitStubBin(marker);
    try {
      return spawnSync('node', [CLI, 'scan', '--repo', url], {
        encoding: 'utf-8',
        timeout: 15000,
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
      });
    } finally {
      try {
        fs.rmSync(bin, { recursive: true, force: true });
      } catch {}
    }
  }

  {
    const marker = track(path.join(os.tmpdir(), `glance-99-cli-semi-${process.pid}`));
    try {
      fs.unlinkSync(marker);
    } catch {}
    const r = scanRepo(semicolonUrl, marker);
    ok('CLI semicolon URL exits 2', r.status === 2, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    ok('CLI semicolon URL names the allow-list', (r.stderr || '').includes(REPO_URL_ERROR), r.stderr);
    ok('CLI semicolon URL never ran git', !fs.existsSync(marker), marker);
  }

  {
    const marker = track(path.join(os.tmpdir(), `glance-99-cli-upload-${process.pid}`));
    try {
      fs.unlinkSync(marker);
    } catch {}
    // Equals-form so commander cannot treat the value as another flag.
    const bin = gitStubBin(marker);
    let r;
    try {
      r = spawnSync('node', [CLI, 'scan', `--repo=${uploadPackUrl}`], {
        encoding: 'utf-8',
        timeout: 15000,
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
      });
    } finally {
      try {
        fs.rmSync(bin, { recursive: true, force: true });
      } catch {}
    }
    ok('CLI --upload-pack URL exits 2', r.status === 2, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    ok('CLI --upload-pack URL names the allow-list', (r.stderr || '').includes(REPO_URL_ERROR), r.stderr);
    ok('CLI --upload-pack URL never ran git', !fs.existsSync(marker), marker);
  }

  {
    const marker = track(path.join(os.tmpdir(), `glance-99-cli-token-${process.pid}`));
    try {
      fs.unlinkSync(marker);
    } catch {}
    const token = 's3cret-token-99';
    const r = scanRepo(`https://user:${token}@github.com/owner/repo.git`, marker);
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    ok('CLI password URL exits 2', r.status === 2, `exit ${r.status}\n${out}`);
    ok('CLI password URL names the allow-list', out.includes(REPO_URL_ERROR), r.stderr);
    ok('CLI password URL never ran git', !fs.existsSync(marker), marker);
    ok('CLI password URL does not print the token', !out.includes(token), out);
  }

  {
    const destFile = track(path.join(os.tmpdir(), `glance-99-cli-dest-${process.pid}`));
    const baseline = track(path.join(os.tmpdir(), `glance-99-cli-baseline-${process.pid}.yml`));
    try {
      fs.unlinkSync(destFile);
    } catch {}
    fs.writeFileSync(baseline, 'not: [a baseline');
    const bin = tmpDir('99-git-ok');
    fs.writeFileSync(
      path.join(bin, 'git'),
      ['#!/bin/sh', 'dest=$6', `printf '%s' "$dest" > '${destFile}'`, 'exit 0', ''].join('\n'),
      { mode: 0o755 },
    );
    let r;
    try {
      r = spawnSync(
        'node',
        [CLI, 'scan', '--repo', 'https://leakme99@github.com/owner/repo.git', '--baseline', baseline],
        {
          encoding: 'utf-8',
          timeout: 15000,
          env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
        },
      );
    } finally {
      try {
        fs.rmSync(bin, { recursive: true, force: true });
      } catch {}
      try {
        fs.unlinkSync(baseline);
      } catch {}
    }
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    const dest = fs.existsSync(destFile) ? fs.readFileSync(destFile, 'utf8') : '';
    try {
      fs.unlinkSync(destFile);
    } catch {}
    ok('CLI throw after clone exits 2', r.status === 2, `exit ${r.status}\n${out}`);
    ok('CLI throw after clone ran git', !!dest, dest);
    ok('CLI throw after clone deletes the dest', dest && !fs.existsSync(dest), dest);
    ok('CLI output has no userinfo', !out.includes('leakme99'), out);
  }

  console.log(`\n  allowed-repo-url: ${failures} failure(s)\n`);
  process.exit(failures > 0 ? 1 : 0);
});

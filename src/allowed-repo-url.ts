/**
 * --repo is an allow-listed URL, then a git argv, never a string a shell parses:
 * a `;` would run a command, and a leading `-` (`--upload-pack=`) would be
 * a git option. Only `https://` and `git@host:path` URLs pass; the clone runs
 * through execFile, with no shell and `--` before the URL, into an `mkdtempSync` dir.
 */

import { type SpawnOptionsWithStdioTuple, type StdioNull, type StdioPipe, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { escapeControls } from './render-safe';
import { exitSignalPending, onExitSignal } from './signal-exit';

export const REPO_URL_ERROR = '--repo must be an https:// URL or a git@host:path SSH URL';

/** A --repo value that passed the allow-list. */
export type AllowedRepoUrl = {
  readonly kind: 'https' | 'ssh';
  readonly href: string;
};

/** Runs git from an argv, never a shell string, with `env`; may return a promise. */
type GitRunner = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => unknown;

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,253}[A-Za-z0-9])?$/;
const SSH_PATH = /^[A-Za-z0-9._/@+-]+$/;

function reject(): never {
  throw new Error(REPO_URL_ERROR);
}

/**
 * Accept only https:// URLs and git@host:path URLs. Reject anything that
 * starts with `-`, contains a semicolon, carries an https password, or is
 * otherwise not a remote URL.
 */
export function parseAllowedRepoUrl(value: unknown): AllowedRepoUrl {
  if (typeof value !== 'string' || value.length === 0) reject();
  if (value.startsWith('-')) reject();
  // Semicolon and whitespace are the shell-injection characters;
  // other C0/DEL controls have no place in a clone URL either.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting C0 and DEL controls is the point
  if (/[\0-\x1f\x7f\s;]/.test(value)) reject();

  if (value.startsWith('https://')) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      reject();
    }
    if (parsed.protocol !== 'https:' || !parsed.hostname) reject();
    if (parsed.hostname.startsWith('-') || !HOST.test(parsed.hostname)) reject();
    // A password in the URL is a secret. Username-only (https://user@host/...)
    // stays allowed; https://user:token@host/... does not.
    if (parsed.password) reject();
    return { kind: 'https', href: value };
  }

  const ssh = /^git@([^:]+):(.+)$/.exec(value);
  if (ssh && HOST.test(ssh[1]) && SSH_PATH.test(ssh[2]) && !ssh[2].startsWith('-')) {
    return { kind: 'ssh', href: value };
  }

  reject();
}

/** Log/error form of an allow-listed URL, with https userinfo stripped. */
export function displayAllowedRepoUrl(url: AllowedRepoUrl): string {
  if (url.kind !== 'https') return url.href;
  const parsed = new URL(url.href);
  parsed.username = '';
  parsed.password = '';
  return parsed.href;
}

function withoutUserinfo(text: string, url: AllowedRepoUrl): string {
  return text.split(url.href).join(displayAllowedRepoUrl(url));
}

// No login prompt, so a private URL fails instead of hanging; no LFS download,
// which an installed git-lfs would otherwise run during the clone.
const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' };

// Each running git's process group, and the promise of its exit, so a signal can stop it and wait.
const liveGit = new Map<number, Promise<void>>();

const defaultGitRunner: GitRunner = (file, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, [...args], { ...gitSpawnOptions(process.platform), env });
    const pid = child.pid;
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const closed = new Promise<void>((resolveClosed) => child.on('close', () => resolveClosed()));
    if (pid) liveGit.set(pid, closed);
    const done = (err: Error | null) => {
      if (pid) liveGit.delete(pid);
      if (err) reject(Object.assign(err, { stderr }));
      else resolve(undefined);
    };
    child.on('error', done);
    child.on('close', (code, signal) => {
      done(code === 0 ? null : Object.assign(new Error(`git exited ${signal ?? code}`), { signal }));
    });
  });

const within = (ms: number, p: Promise<unknown>) =>
  Promise.race([p, new Promise((resolve) => setTimeout(resolve, ms).unref())]);

/**
 * How git is spawned. Elsewhere it gets its own process group, so one kill reaches git-remote-https too.
 * Windows has no groups, and a detached git there no longer gets the console's Ctrl-C.
 */
export function gitSpawnOptions(
  platform: NodeJS.Platform,
): SpawnOptionsWithStdioTuple<StdioNull, StdioNull, StdioPipe> {
  return { shell: false, detached: platform !== 'win32', stdio: ['ignore', 'ignore', 'pipe'] };
}

/** taskkill's arguments: the whole tree, forced, since a console program may ignore a polite close. */
export function taskkillArgs(pid: number): string[] {
  return ['/T', '/F', '/PID', String(pid)];
}

/** How `killGit` reaches git and its helpers; tests inject one. */
export type GitKiller = { group(pid: number, signal: NodeJS.Signals): void; tree(pid: number): void };

const systemKiller: GitKiller = {
  group: (pid, signal) => process.kill(-pid, signal),
  tree: (pid) => {
    spawn('taskkill', taskkillArgs(pid), { stdio: 'ignore', windowsHide: true }).on('error', () => {});
  },
};

/** Signal git's process group; on Windows, end its process tree with taskkill, which is always forced. */
export function killGit(
  pid: number,
  signal: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
  killer: GitKiller = systemKiller,
): void {
  try {
    if (platform === 'win32') killer.tree(pid);
    else killer.group(pid, signal);
  } catch {
    /* already gone */
  }
}

/** Stop each git and wait for it to exit, so nothing writes into a folder about to be deleted. */
async function stopGit(): Promise<void> {
  await Promise.all(
    [...liveGit].map(async ([pid, closed]) => {
      killGit(pid, 'SIGTERM');
      await within(2000, closed);
      killGit(pid, 'SIGKILL');
      await within(500, closed);
    }),
  );
}

// git's lines that say nothing about why the clone failed.
const GIT_NOISE = [
  /^Cloning into /,
  /^Please make sure you have the correct access rights/,
  /^and the repository exists\.?$/,
];

/**
 * Why git failed, in its own words: every stderr line but the noise, `fatal: `
 * stripped. ssh's and the remote's lines come before git's fatal line and name the cause.
 */
function gitCause(err: unknown): string {
  const e = err as { stderr?: unknown; message?: unknown; signal?: unknown };
  const lines = String(e?.stderr ?? '')
    .split('\n')
    .map((l) => l.trim().replace(/^fatal: /, ''))
    .filter((l) => l && !GIT_NOISE.some((re) => re.test(l)));
  if (lines.length) return `git clone failed: ${[...new Set(lines)].join('; ')}`;
  if (typeof e?.signal === 'string') return `git clone failed: git was stopped by ${e.signal}`;
  return String(e?.message ?? err);
}

function remove(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* nothing left to do on the way out */
  }
}

/**
 * Shallow-clone `url` into a fresh mkdtemp dir, removed if git fails or a signal arrives.
 * Re-parses `url.href`, so a forged AllowedRepoUrl cannot skip the allow-list; tests inject `runGit`.
 */
export async function cloneAllowedRepo(url: AllowedRepoUrl, runGit: GitRunner = defaultGitRunner): Promise<string> {
  const allowed = parseAllowedRepoUrl(url.href);
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'glance-repo-'));
  // Only while git runs: a partial clone is always deleted, even under --keep-clone.
  // After this step a signal acts as it does without --repo (README, "What it runs").
  const unregister = onExitSignal(async () => {
    await stopGit();
    remove(dest);
  });
  try {
    await runGit('git', ['clone', '--depth', '1', '--', allowed.href, dest], { ...process.env, ...GIT_ENV });
    return dest;
  } catch (err) {
    // A signal stopped git: its handler deletes the folder and exits, so report no failed clone.
    if (exitSignalPending()) await new Promise(() => {});
    remove(dest);
    throw new Error(withoutUserinfo(gitCause(err), allowed));
  } finally {
    unregister();
  }
}

/** `--repo` and `--keep-clone` as one request. */
export type RepoRequest = { readonly url: AllowedRepoUrl; readonly keepClone: boolean };

/** A clone made for one scan: where it is, the URL as shown, and whether `--keep-clone` keeps it. */
export type RepoClone = { readonly dir: string; readonly repo: string; readonly keep: boolean };

/**
 * Read `--repo` and `--keep-clone` before any scan setup or git spawn. Null
 * without `--repo`. An empty `--repo` is an unset shell variable and is refused.
 */
export function parseRepoFlags(options: { repo?: unknown; keepClone?: unknown }): RepoRequest | null {
  const keepClone = Boolean(options.keepClone);
  if (options.repo === undefined) {
    if (keepClone) throw new Error('--keep-clone applies to --repo');
    return null;
  }
  return { url: parseAllowedRepoUrl(options.repo), keepClone };
}

/** Clone a `--repo` request; see cloneAllowedRepo for what a signal does. */
export async function openRepoClone(request: RepoRequest, runGit: GitRunner = defaultGitRunner): Promise<RepoClone> {
  const dir = await cloneAllowedRepo(request.url, runGit);
  return { dir, repo: displayAllowedRepoUrl(request.url), keep: request.keepClone };
}

/**
 * End a clone's life after the scan: delete it, or under `--keep-clone` leave
 * it and pass `say` the `kept clone:` line.
 */
export function releaseClone(clone: RepoClone, say: (line: string) => void): void {
  if (clone.keep) {
    say(`kept clone: ${escapeControls(clone.dir)}`);
    return;
  }
  remove(clone.dir);
}

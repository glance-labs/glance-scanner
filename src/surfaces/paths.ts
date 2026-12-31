// Generic path helpers. Every check imports them from here, so no check
// imports another check's module.

import * as fs from 'node:fs';
import * as path from 'node:path';

/** File extensions that the auto-run and CI-script checks treat as scripts. */
export const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.sh', '.bash', '.py', '.ps1', '.rb', '.pl']);

/**
 * Languages whose prose is quoted. Shell is not here: `echo` and heredocs print unquoted words to the agent.
 */
export const CODE_EXT = '[cm]?[jt]sx?|py|rb|go|rs|java|kts?|swift|c|cc|cpp|h|hpp|cs|php';
export const CODE_RE = new RegExp(String.raw`\.(?:${CODE_EXT})$`, 'i');

/**
 * A path that is test code rather than shipped code: the `test_fixture` context.
 * It downgrades and never suppresses, since an attacker can create `fixtures/`.
 */
export const TEST_PATH_RE =
  /(?:^|[/\\])(?:tests?|__tests__|specs?|fixtures?|testdata|mocks?)[/\\]|\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.(?:py|go|rb)$|(?:^|[/\\])test_[^/\\]*\.py$/i;

/** The path from `root` to `file`, with `/` separators on every platform. */
export function posixRelative(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}

/** The path with `/` separators on every platform. */
export function asPosix(file: string): string {
  return file.split(path.sep).join('/');
}

/** Whether the path ends with `suffix`, a `/`-separated run of whole segments. */
export function endsWithPath(file: string, suffix: string): boolean {
  const n = asPosix(file);
  return n === suffix || n.endsWith(`/${suffix}`);
}

/** Whether `file` is strictly below `root`. */
export function isInside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Whether `file` is in a test folder under `root`, or named like test code. A folder above `root` does not count. */
export function inTestFolder(root: string, file: string): boolean {
  return isInside(root, file) && TEST_PATH_RE.test(posixRelative(root, file));
}

/** The real path of `p`, or `p` itself when it cannot be resolved. */
export function realPath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * One key for a file however it is spelled: absolute, with `/` separators, and in
 * lower case on Windows, whose file names ignore case.
 */
export function fileKey(file: string): string {
  const key = asPosix(path.resolve(file));
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

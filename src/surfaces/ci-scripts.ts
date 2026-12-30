// The CI-script check. It reports a script under a CI folder that nothing
// in its project names. It reads the file list from `tree-walk.ts` and does not walk the tree again.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import type { RawFinding } from './mcp-rules';
import { isInside, posixRelative, SCRIPT_EXTENSIONS } from './paths';

/** Folders a CI system keeps its config and scripts in. Each is checked against its own files. */
const CI_ROOTS = new Set(['.github', '.gitlab', '.circleci', '.buildkite']);

/** The shared list plus what CI on Windows and macOS runs. Compared lower-cased: `.BAT` is `.bat`. */
const CI_SCRIPT_EXTENSIONS = new Set([...SCRIPT_EXTENSIONS, '.cmd', '.bat', '.zsh', '.psm1']);

/**
 * Scripts a CI system runs by their name and place, so no file names them: a
 * folder below a root, and the stems it runs. Buildkite repository hooks:
 * buildkite.com/docs/agent/v3/hooks.
 */
const RUN_BY_NAME: ReadonlyArray<{ folder: string; stems: ReadonlySet<string> }> = [
  {
    folder: '.buildkite/hooks',
    // Only the hooks Buildkite runs from the repository: the rest run before checkout.
    stems: new Set([
      'post-checkout',
      'pre-command',
      'command',
      'post-command',
      'pre-artifact',
      'post-artifact',
      'pre-exit',
    ]),
  },
];

function runByName(project: string, script: string): boolean {
  const folder = posixRelative(project, path.dirname(script));
  const stem = path.basename(script).replace(/\.[^.]+$/, '');
  return RUN_BY_NAME.some((r) => r.folder === folder && r.stems.has(stem));
}

type Extract = (text: string) => string;

const whole: Extract = (text) => text;

/** Every string in a parsed value: a command, an argv entry or an entry point. */
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringsIn);
  return [];
}

const packageScripts: Extract = (text) => {
  try {
    return stringsIn(JSON.parse(text).scripts).join('\n');
  } catch {
    return '';
  }
};

/** The tables of a TOML file whose dotted name matches, as their strings. */
const tomlTables =
  (...tableNames: RegExp[]): Extract =>
  (text) => {
    let doc: unknown;
    try {
      doc = parseToml(text);
    } catch {
      return '';
    }
    const out: string[] = [];
    const visit = (value: unknown, at: string) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return;
      if (at && tableNames.some((n) => n.test(at))) {
        out.push(...stringsIn(value));
        return;
      }
      for (const [k, v] of Object.entries(value)) visit(v, at ? `${at}.${k}` : k);
    };
    visit(doc, '');
    return out.join('\n');
  };

/**
 * Files anywhere in the project that can run a CI script, by file name, and
 * the part of each that names what it runs. A row per format; a file with no
 * smaller part that holds commands is read whole.
 */
const CALLERS: ReadonlyArray<{ file: RegExp; text: Extract }> = [
  { file: /^package\.json$/, text: packageScripts },
  { file: /^(GNUmakefile|[Mm]akefile)$/, text: whole },
  {
    file: /^pyproject\.toml$/,
    text: tomlTables(
      /^project\.scripts$/,
      /^tool\.poetry\.scripts$/,
      /^tool\.hatch\.envs\..+\.scripts$/,
      /^tool\.pdm\.scripts$/,
    ),
  },
  { file: /^tox\.ini$/, text: whole },
  { file: /^noxfile\.py$/, text: whole },
  { file: /^(\.?justfile|Justfile)$/, text: whole },
  { file: /^[Tt]askfile(\.dist)?\.ya?ml$/, text: whole },
  { file: /^[Rr]akefile(\.rb)?$/, text: whole },
  { file: /^build\.gradle(\.kts)?$/, text: whole },
  { file: /^\.pre-commit-config\.yaml$/, text: whole },
  // CI configs with no folder of their own: callers, not roots.
  { file: /^\.gitlab-ci\.ya?ml$/, text: whole },
  { file: /^azure-pipelines\.ya?ml$/, text: whole },
  { file: /^Jenkinsfile$/, text: whole },
];

function callerOf(file: string): Extract | undefined {
  const base = path.basename(file);
  return CALLERS.find((c) => c.file.test(base))?.text;
}

/** The CI root a file sits in, nearest first, or null. */
function ciRootOf(file: string, scanRoot: string): string | null {
  for (let d = path.dirname(file); d === scanRoot || isInside(scanRoot, d); d = path.dirname(d)) {
    if (CI_ROOTS.has(path.basename(d))) return d;
  }
  return null;
}

/**
 * Whether `name` occurs in `text` as a whole token. A whole token has no word character
 * or `-` on either side and no extension after it, so `ci` inside "specific" does not match.
 */
function namesToken(text: string, name: string): boolean {
  for (let i = text.indexOf(name); i !== -1; i = text.indexOf(name, i + 1)) {
    const before = i === 0 ? '' : text[i - 1];
    const after = text.slice(i + name.length, i + name.length + 2);
    if (/[\w-]/.test(before)) continue;
    if (/^[\w-]/.test(after) || /^\.\w/.test(after)) continue;
    return true;
  }
  return false;
}

/** `python -m <package>`, as a command or as an argument list. Bounded, or a long run of `-python` is quadratic. */
const PYTHON_M =
  /(?:python[\d.]*|sys\.executable)[\s"',)}]+(?:-[^\s"',]+[\s"',]+){0,4}?-m[\s"',]+([\w-]+(?:\.[\w-]+)*)/gi;

/** A folder that a command runs from, or that Python looks for packages in. */
const RUNS_FROM =
  /(?:\bcd\s|\bchdir\(|\bcwd=|\bworking-directory:|\bchangedir\s*=|\bPYTHONPATH[=:])[\s"']*([^\s"';&|)]+)/g;

/**
 * Whether `text` runs the package that `script` is the `__main__.py` of, from the folder that holds it.
 * Python finds it only from there, so `python -m pip` alone does not name a planted `.github/pip`.
 */
function runsPackage(text: string, script: string): boolean {
  if (path.posix.basename(script) !== '__main__.py') return false;
  const packageFolder = `/${path.posix.dirname(script)}`;
  const folders = new Set([...text.matchAll(RUNS_FROM)].map((m) => `/${m[1].replace(/\/$/, '')}`));
  const names = new Set([...text.matchAll(PYTHON_M)].map((m) => `/${m[1].replace(/\./g, '/')}`));
  return [...names].some(
    (name) =>
      packageFolder.endsWith(name) && [...folders].some((f) => f.endsWith(packageFolder.slice(0, -name.length))),
  );
}

/** Each CI root in the scan, its files, and the callers in `CALLERS` in its project. */
function ciProjects(
  scanRoot: string,
  files: readonly string[],
): Array<{ ciRoot: string; project: string; rootFiles: string[]; callerFiles: string[] }> {
  const filesByCiRoot = new Map<string, string[]>();
  for (const f of files) {
    const ciRoot = ciRootOf(f, scanRoot);
    if (!ciRoot) continue;
    const list = filesByCiRoot.get(ciRoot);
    if (list) list.push(f);
    else filesByCiRoot.set(ciRoot, [f]);
  }
  return [...filesByCiRoot].map(([ciRoot, rootFiles]) => {
    const project = path.dirname(ciRoot);
    return { ciRoot, project, rootFiles, callerFiles: files.filter((f) => isInside(project, f) && callerOf(f)) };
  });
}

/**
 * Scripts under a CI root that no other file in that root and no caller in `CALLERS`
 * in its project names, with the root each sits in. Each root is checked on its own,
 * so a nested project's scripts are checked against that project's files.
 */
function unreferencedCiScripts(
  scanRoot: string,
  files: readonly string[],
  maxFileBytes: number,
): { unreferenced: Array<{ script: string; root: string }>; callers: Set<string> } {
  const out: Array<{ script: string; root: string }> = [];
  const callers = new Set<string>();
  for (const { ciRoot, project, rootFiles, callerFiles } of ciProjects(scanRoot, files)) {
    for (const f of callerFiles) callers.add(f);
    for (const script of unreferencedInProject(project, rootFiles, callerFiles, maxFileBytes))
      out.push({ script, root: ciRoot });
  }
  out.sort((a, b) => (a.script < b.script ? -1 : a.script > b.script ? 1 : 0));
  return { unreferenced: out, callers };
}

/** CI does not run a test file or a package marker such as `__init__.py`, so neither is reported. */
function isTestOrMarker(project: string, file: string): boolean {
  const base = path.basename(file);
  return (
    base === '__init__.py' ||
    base.startsWith('test_') ||
    /_test\.[^.]+$/.test(base) ||
    posixRelative(project, file).split('/').includes('tests')
  );
}

function unreferencedInProject(
  project: string,
  rootFiles: string[],
  callerFiles: string[],
  maxFileBytes: number,
): string[] {
  const textCache = new Map<string, string>();
  const readText = (f: string) => {
    if (!textCache.has(f)) {
      try {
        textCache.set(f, fs.statSync(f).size > maxFileBytes ? '' : fs.readFileSync(f, 'utf8'));
      } catch {
        textCache.set(f, '');
      }
    }
    return textCache.get(f) as string;
  };
  const isScript = (f: string) => CI_SCRIPT_EXTENSIONS.has(path.extname(f).toLowerCase());
  const scripts = rootFiles.filter((f) => isScript(f) && !isTestOrMarker(project, f) && !runByName(project, f));
  const referenceSources = [
    ...rootFiles.filter((f) => !isScript(f)).map((f) => ({ from: f, text: readText(f) })),
    ...callerFiles.map((f) => ({ from: f, text: (callerOf(f) as Extract)(readText(f)) })),
  ];
  // Only another script can name a script by its bare stem, as in `source helper`.
  // In prose or config, "release" or "setup" is an ordinary word.
  const spellingsOf = (from: string, script: string) => {
    const rel = path.relative(path.dirname(from), script).split(path.sep).join('/');
    const pathSpellings = [posixRelative(project, script), rel];
    return isScript(from) ? [...pathSpellings, rel.replace(/\.[^./]+$/, '')] : pathSpellings;
  };
  const refersTo = (from: string, text: string, script: string) =>
    from !== script &&
    (spellingsOf(from, script).some((n) => namesToken(text, n)) || runsPackage(text, posixRelative(project, script)));
  const reachableFrom = (starts: string[], candidates: string[]) => {
    const reached = new Set<string>();
    for (const queue = [...starts]; queue.length; ) {
      const from = queue.pop() as string;
      const text = readText(from);
      for (const script of candidates)
        if (!reached.has(script) && refersTo(from, text, script)) {
          reached.add(script);
          queue.push(script);
        }
    }
    return reached;
  };
  const referenced = new Set<string>();
  for (const { from, text } of referenceSources)
    for (const script of scripts) if (refersTo(from, text, script)) referenced.add(script);
  for (const script of reachableFrom([...referenced], scripts)) referenced.add(script);

  // Each unreferenced chain gets one finding, on the script that nothing names. A cycle has
  // no such script, so every script in it is reported, and two planted scripts that name each other still show.
  const unreferenced = scripts.filter((script) => !referenced.has(script));
  const chainHeads = unreferenced.filter(
    (script) => !unreferenced.some((other) => refersTo(other, readText(other), script)),
  );
  const reachedFromHeads = reachableFrom(chainHeads, unreferenced);
  return unreferenced.filter((script) => chainHeads.includes(script) || !reachedFromHeads.has(script));
}

/**
 * The evidence is in the id. `.github/` keeps its sentence word for word, so its
 * ids and baselines do not move; it names fewer callers than the check now reads.
 */
function evidenceFor(root: string): string {
  return root === '.github'
    ? 'no file under .github/, package.json script or Makefile names this script'
    : `no other file under ${root}/ and no build or CI file in its project names this script`;
}

/**
 * One `unreferenced_ci_script` finding for each script that nothing names; each counts as scanned.
 * `callerFiles` are the callers it read: one over the size limit reads as empty, so the size check takes them.
 */
export function scanCiScripts(
  scanRoot: string,
  files: readonly string[],
  maxFileBytes: number,
): { findings: RawFinding[]; callerFiles: string[] } {
  const { unreferenced, callers } = unreferencedCiScripts(scanRoot, files, maxFileBytes);
  const findings: RawFinding[] = unreferenced.map(({ script, root }) => ({
    rule: 'unreferenced_ci_script',
    severity: 'info',
    surface: 'ci_script',
    path: script,
    evidence: evidenceFor(path.basename(root)),
  }));
  return { findings, callerFiles: [...callers] };
}

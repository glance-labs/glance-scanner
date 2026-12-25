// One pass over shell text: the scripts each command runs, for the list of files the scan reads,
// and the files it writes, for the dropper check. The auto-run findings keep their own resolver.

import * as path from 'node:path';

/** A word that holds this names no file: an unknown variable or a substitution. */
export const UNKNOWN = '\0';

/** A word a command runs, known variables expanded; the folder it starts from (null: unknown); given to a runner, so a script whatever its name. */
export type Operand = { word: string; cwd?: string | null; interpreted: boolean };
/** The known variables, such as `CLAUDE_PROJECT_DIR` and `HOME`, and the folder the command starts in. */
export type OperandContext = { vars: Record<string, string>; start: string };

type Cwd = string | null | undefined;
type Token =
  | { word: string; at: number }
  | { sep: string }
  | { sub: string; at: number }
  | { write: string; at: number }
  | { read: string };

const list = (words: string) => words.split(' ');

// Longest first, so `&&` is not read as two `&`.
const OPERATORS = list('&& || ;; |& &>> &> >> >& >| <<< <<- << <& <> ; | & ( ) > <');
const SEPARATORS = new Set(list('&& || ;; |& ; | & ( )'));
const WRITES = new Set(list('&>> &> >> >& >| >'));
// A variable is kept as a marker until the end, so a value with spaces stays one word
// when a `bash -c` string is split again. `$PWD` is the folder at that point.
const VAR_MARK = /@@GLANCE_VAR_(\w+?)@@/g;
const mark = (name: string) => `@@GLANCE_VAR_${name}@@`;

/** The text from `open` at `from` to its matching `close`, quotes skipped; and the index after it. */
function balanced(text: string, from: number, open: string, close: string): [string, number] {
  let depth = 0;
  let quote = '';
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) quote = c === quote ? '' : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === open && open !== close) depth++;
    else if (c === close && (open === close ? i > from : --depth === 0)) return [text.slice(from + 1, i), i + 1];
  }
  return [text.slice(from + 1), text.length];
}

/**
 * Shell words, separators, substitutions and write targets. Quotes and escapes are read the way
 * a POSIX shell reads them, a backslash before a path character is a Windows separator, and a heredoc body is skipped.
 */
function tokenize(text: string): Token[] {
  const out: Token[] = [];
  const heredocs: string[] = [];
  let word: string | null = null;
  let wordAt = 0;
  let drop: 'target' | 'write' | 'read' | 'heredoc' | '' = '';
  let dropAt = 0;
  let i = 0;
  const add = (s: string) => {
    if (word === null) wordAt = i;
    word = (word ?? '') + s;
  };
  const end = () => {
    if (word === null) return;
    if (drop === 'heredoc') heredocs.push(word);
    else if (drop === 'write') out.push({ write: word, at: dropAt });
    else if (drop === 'read') out.push({ read: word });
    else if (!drop) out.push({ word, at: wordAt });
    drop = '';
    word = null;
  };
  // `$(...)` or a backtick span at `i`: its command is read, and the word around it is unknown.
  const substitute = (i: number): number => {
    const [sub, next] = balanced(text, i, text[i], text[i] === '(' ? ')' : '`');
    out.push({ sub, at: i + 1 });
    add(UNKNOWN);
    return next;
  };
  const expand = (i: number): number => {
    if (text[i + 1] === '(') return substitute(i + 1);
    const braced = text[i + 1] === '{';
    const m = (braced ? /^\{([A-Za-z_]\w*)(?::?[-=+?][^}]*)?\}/ : /^([A-Za-z_]\w*)/).exec(text.slice(i + 1));
    // Gemini CLI's path separator.
    if (/^\{(?:\/|pathSeparator)\}/.test(text.slice(i + 1))) {
      add('/');
      return text.indexOf('}', i) + 1;
    }
    if (braced && !m) {
      add(UNKNOWN);
      return balanced(text, i + 1, '{', '}')[1];
    }
    if (!m) {
      add('$');
      return i + 1;
    }
    add(mark(m[1]));
    return i + 1 + m[0].length;
  };
  const escaped = (next: string | undefined): string => (next && /[\w.-]/.test(next) ? '/' : (next ?? ''));
  while (i < text.length) {
    const c = text[i];
    if (c === '\\' && text[i + 1] === '\n') i += 2;
    else if (c === '\\') {
      add(escaped(text[i + 1]));
      i += /[\w.-]/.test(text[i + 1] ?? '') ? 1 : 2;
    } else if (c === "'") {
      const close = text.indexOf("'", i + 1);
      add(text.slice(i + 1, close === -1 ? undefined : close));
      i = close === -1 ? text.length : close + 1;
    } else if (c === '"') {
      add('');
      for (i++; i < text.length && text[i] !== '"'; ) {
        if (text[i] === '\\' && /["\\$`\n]/.test(text[i + 1] ?? '')) {
          add(text[i + 1] === '\n' ? '' : text[i + 1]);
          i += 2;
        } else if (text[i] === '\\') {
          add(escaped(text[i + 1]));
          i++;
        } else if (text[i] === '$') i = expand(i);
        else if (text[i] === '`') i = substitute(i);
        else add(text[i++]);
      }
      i++;
    } else if (c === '$') i = expand(i);
    else if (c === '`') i = substitute(i);
    else if (c === '~' && word === null && /^(\/|\s|$)/.test(text.slice(i + 1, i + 2))) {
      add(mark('HOME'));
      i++;
    } else if (c === '#' && word === null) {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '\n') {
      end();
      out.push({ sep: '\n' });
      i++;
      // A heredoc body runs nothing: skip to each delimiter line.
      for (const delim of heredocs.splice(0)) {
        const stop = text.slice(i).search(new RegExp(`^[\\t ]*${delim.replace(/\W/g, '\\$&')}[\\t ]*$`, 'm'));
        i = stop === -1 ? text.length : i + stop;
        while (i < text.length && text[i] !== '\n') i++;
      }
    } else if (/\s/.test(c)) {
      end();
      i++;
    } else {
      const op = OPERATORS.find((o) => text.startsWith(o, i));
      if (!op) add(text[i++]);
      else {
        // `2>file`: the digits are the redirect's own, not a word.
        if (!SEPARATORS.has(op) && word !== null && /^\d+$/.test(word)) word = null;
        end();
        // `>&2` and `>&-` copy or close a descriptor. A copy to any other descriptor writes somewhere unknown.
        const fd = op === '>&' ? /^\s*(\d+|-)(?![^\s;&|)])/.exec(text.slice(i + 2))?.[1] : undefined;
        if (fd && !/^[12-]$/.test(fd)) out.push({ write: UNKNOWN, at: i });
        if (SEPARATORS.has(op)) out.push({ sep: op });
        else
          drop =
            op === '<<' || op === '<<-' ? 'heredoc' : WRITES.has(op) && !fd ? 'write' : op === '<' ? 'read' : 'target';
        dropAt = i;
        i += op.length;
      }
    }
  }
  end();
  return out;
}

/** Words before the command that run it: flags that take a value, and any fixed arguments. */
const PREFIXES: Record<string, { values?: string[]; args?: number }> = {
  sudo: { values: list('-u -g -h -p -C -D -U --user --group --host --chdir') },
  env: { values: list('-u -C --unset --chdir') },
  exec: { values: list('-a') },
  nice: { values: list('-n') },
  time: { values: list('-f -o') },
  timeout: { values: list('-s -k --signal --kill-after'), args: 1 },
  xargs: { values: list('-I -n -P -d -L -s -E -a') },
  ...Object.fromEntries(list('nohup command call if then else elif do while until { !').map((w) => [w, {}])),
};

/**
 * A runner row. `valueFlags` take a value, `preload` values are files loaded first (`node -r`), `inline` is a command-string flag (`bash -c`),
 * `sub` subcommands come before the script (`deno run`), `rest` is a command (`npx`) or a script or a command (`uv run`),
 * `cwdFlag`'s value is the folder the rest runs in (`uv --directory`), and `ci` flags are case-insensitive.
 */
interface Runner {
  valueFlags?: string[];
  preload?: string[];
  inline?: RegExp;
  sub?: string[];
  rest?: 'command' | 'file';
  cwdFlag?: string;
  ci?: boolean;
}

const SHELL: Runner = { valueFlags: list('-o -O --rcfile --init-file'), inline: /^-[a-z]*c[a-z]*$/ };
const NODE_PRELOADS = list('-r --require --import --loader --experimental-loader');
const NODE: Runner = {
  valueFlags: [...NODE_PRELOADS, ...list('-C --conditions --env-file --input-type')],
  preload: NODE_PRELOADS,
};
const PWSH: Runner = {
  ci: true,
  inline: /^-c(ommand)?$/i,
  valueFlags: list(
    '-executionpolicy -ep -workingdirectory -wd -configurationname -settingsfile -outputformat -inputformat -windowstyle',
  ),
};
const PACKAGES: Runner = { valueFlags: list('-p --package'), rest: 'command' };
const RUN: Runner = { sub: ['run'], rest: 'command' };
export const RUNNERS: Record<string, Runner> = {
  ...Object.fromEntries(list('bash sh zsh dash').map((w) => [w, SHELL])),
  ...Object.fromEntries(list('node tsx ts-node').map((w) => [w, NODE])),
  ...Object.fromEntries(list('poetry pipenv pdm hatch rye').map((w) => [w, RUN])),
  ...Object.fromEntries(list('python py').map((w) => [w, { valueFlags: list('-W -X') }])),
  ruby: { valueFlags: list('-I -r -C -E') },
  perl: {},
  deno: { sub: ['run'], valueFlags: list('--config -c --import-map --env-file') },
  bun: { sub: ['run'], valueFlags: list('--cwd --env-file -r --preload') },
  source: {},
  '.': {},
  pwsh: PWSH,
  powershell: PWSH,
  npx: PACKAGES,
  bunx: PACKAGES,
  npm: { ...PACKAGES, sub: list('exec x') },
  // shortcut: `--filter` runs in each selected package's folder; read from the start until workspaces are parsed.
  pnpm: { sub: list('dlx exec'), valueFlags: list('-F --filter -C --dir'), rest: 'command' },
  yarn: { sub: list('node exec dlx'), rest: 'command' },
  cmd: {},
  uv: {
    sub: ['run'],
    rest: 'file',
    cwdFlag: '--directory',
    valueFlags: list(
      '--with --with-requirements --with-editable --python -p --project --directory --index --extra --group --package --env-file --from',
    ),
  },
};

/** `python3.12` is `python`, `C:\Tools\node.exe` is `node`, `tsx@latest` is `tsx`. */
function runnerName(word: string): string {
  const base = word
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .replace(/(.)@[^@]*$/, '$1')
    .toLowerCase();
  return /^python[\d.]*$/.test(base) ? 'python' : base;
}

/** The command after its prefixes and leading `NAME=value` assignments. */
function stripPrefixes(words: string[]): string[] {
  let i = 0;
  for (;;) {
    while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i])) i++;
    const prefix = PREFIXES[words[i]];
    if (!prefix) return words.slice(i);
    for (i++; i < words.length && words[i].startsWith('-'); ) if ((prefix.values ?? []).includes(words[i++])) i++;
    i += prefix.args ?? 0;
  }
}

/** The scripts a runner is given: preloads, then the script, or the command it runs, and its folder. */
function runnerOperands(r: Runner, args: string[], cmdName: string) {
  if (cmdName === 'cmd') {
    // `cmd /s /c "a && b"` passes one string, read as a `bash -c` string is.
    const rest = args.slice(args.findIndex((a) => /^\/[ck]$/i.test(a)) + 1 || args.length);
    return rest.length === 1 ? { files: [], inline: rest[0] } : { files: [], command: rest };
  }
  const files: string[] = [];
  let i = 0;
  let subbed = false;
  let dir: string | undefined;
  for (; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) {
      if (!r.sub?.includes(a) || subbed) break;
      subbed = true;
      if (RUNNERS[a]) break;
      continue;
    }
    const [flag, value] = (r.ci ? a.toLowerCase() : a).split(/=(.*)/);
    if (r.inline?.test(flag)) return { files, inline: args[i + 1] ?? '' };
    if (flag === r.cwdFlag) dir = value ?? args[i + 1] ?? UNKNOWN;
    if (r.preload?.includes(flag) && (value ?? args[i + 1])) files.push(value ?? args[i + 1]);
    if (r.valueFlags?.includes(flag) && value === undefined) i++;
  }
  const rest = args.slice(i);
  if (r.rest === 'command' || (r.rest === 'file' && rest[0] && RUNNERS[runnerName(rest[0])]))
    return { files, command: rest, dir };
  return { files: rest[0] ? [...files, rest[0]] : files, dir };
}

// The folder and the `pushd` stack: a `( )` subshell gets a copy.
// `prev` is the folder `cd -` returns to, absent until a command leaves one.
type Scope = { cwd: Cwd; dirs: Cwd[]; prev?: Cwd };
// `written` maps each path written so far to its writes; `globs` counts the glob uses, which are capped.
type Pass = { ctx: OperandContext; out: Operand[]; writes: Write[]; written: Map<string, Write[]>; globs: number };
/** A write's path and offset; `runs` once a later command uses the file, or when its target is unknown or a glob. */
export type Write = { path: string; at: number; runs: boolean };

/** The word with its variables, `$PWD` as the folder it is read in. */
function unmark(word: string, ctx: OperandContext, cwd: Cwd): string {
  return word.replace(VAR_MARK, (_, name: string) =>
    name !== 'PWD' ? (ctx.vars[name] ?? UNKNOWN) : cwd === null ? UNKNOWN : (cwd ?? ctx.start),
  );
}

const WILDCARD: Record<string, string> = { '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' };
const wildcards = (text: string) => text.replace(/\*\*\/|\*\*|\*|\?/g, (m) => WILDCARD[m]);

/** `*`, `**`, `?` and `{a,b}` as a regular expression over a whole `/` path. */
export function globToRegExp(glob: string): RegExp {
  // Each alternative gets its own wildcards: a bare `*` in `(?:a|*)` would not compile.
  const re = glob
    .replace(/[.+^$()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/|\*\*|\*|\?|\{([^}]*)\}/g, (m, alts?: string) =>
      alts !== undefined ? `(?:${alts.split(',').map(wildcards).join('|')})` : WILDCARD[m],
    );
  return new RegExp(`^${re}$`, 'i');
}
const GLOB = /[*?{]/;
const GLOB_CAP = 64;

/** The one resolver: the path a word names from `cwd`, or null when the word or the folder is unknown. */
function resolve(ctx: OperandContext, cwd: Cwd, word: string): string | null {
  const w = unmark(word, ctx, cwd);
  if (w.includes(UNKNOWN) || (cwd === null && !path.isAbsolute(w))) return null;
  return path.resolve(cwd ?? ctx.start, w);
}

/**
 * A command uses `word`: each write so far to the path it names, or that its glob matches, runs. A run
 * target that can't be resolved matches like a glob, the unknown part as the wildcard.
 */
function uses(pass: Pass, cwd: Cwd, word: string, run: boolean): void {
  let p = resolve(pass.ctx, cwd, word);
  const w = unmark(word, pass.ctx, cwd).split(UNKNOWN).join('**');
  if (p === null && run) p = w.startsWith('**') || path.isAbsolute(w) ? w : `**/${w}`;
  if (p === null) return;
  for (const write of pass.written.get(p) ?? []) write.runs = true;
  // A crafted file of many globs would cost a scan each: past the cap, every write runs.
  if (!GLOB.test(p) || ++pass.globs > GLOB_CAP + 1) return;
  const g = pass.globs > GLOB_CAP ? /^/ : globToRegExp(p.replace(/\\/g, '/'));
  for (const [key, writes] of pass.written) if (g.test(key.replace(/\\/g, '/'))) for (const x of writes) x.runs = true;
}

/** A command executes `word`: it is listed, and it uses the file. */
function executes(pass: Pass, cwd: Cwd, word: string, interpreted: boolean): void {
  pass.out.push({ word: unmark(word, pass.ctx, cwd), cwd, interpreted });
  uses(pass, cwd, word, true);
}

// Commands that only show a file in the terminal, when no pipe, redirect or substitution takes their output.
const SHOWS = new Set(list('cat less head tail grep wc'));

/**
 * One simple command: `NAME=value` sets a variable, `cd`, `pushd` and `popd` move the scope, and anything else
 * executes its script. `at` is a word's offset, where a `bash -c` string starts.
 */
function simpleCommand(pass: Pass, words: string[], scope: Scope, depth: number, at: (w: string) => number): void {
  // shortcut: an assignment holds for the rest of the text, subshells included.
  if (words.length && words.every((w) => /^[A-Za-z_]\w*=/.test(w)))
    for (const w of words)
      pass.ctx.vars[w.slice(0, w.indexOf('='))] = unmark(w.slice(w.indexOf('=') + 1), pass.ctx, scope.cwd);
  const [first, ...args] = stripPrefixes(words);
  if (!first) return;
  const target = args.find((a) => !a.startsWith('-'));
  const moves = first === 'cd' || first === 'pushd' || first === 'popd';
  const from = scope.cwd;
  // A `popd` on an empty stack fails and stays put. A bare `cd` goes home, and `cd -` goes back.
  if (first === 'popd') scope.cwd = scope.dirs.length ? scope.dirs.pop() : scope.cwd;
  if (first === 'pushd') scope.dirs.push(scope.cwd);
  if (first === 'cd' && args.includes('-')) scope.cwd = 'prev' in scope ? scope.prev : null;
  else if (first === 'cd' || first === 'pushd')
    scope.cwd = resolve(pass.ctx, scope.cwd, target ?? (pass.ctx.vars.HOME ? mark('HOME') : UNKNOWN));
  if (moves) scope.prev = from;
  if (moves || first === 'eval') return;
  const name = runnerName(first);
  const runner = RUNNERS[name];
  if (!runner) executes(pass, scope.cwd, first, false);
  if (!runner) return;
  const r = runnerOperands(runner, args, name);
  const sub = {
    ...scope,
    cwd: r.dir === undefined ? scope.cwd : resolve(pass.ctx, scope.cwd, r.dir),
    dirs: [...scope.dirs],
  };
  for (const file of r.files) executes(pass, sub.cwd, file, true);
  if (r.command) simpleCommand(pass, r.command, sub, depth, at);
  // The string's first character follows its opening quote.
  if (r.inline !== undefined) commandOperands(pass, r.inline, sub, depth + 1, at(r.inline) + 1, false);
}

/** Reads `command`, at offset `base` of the text; `shown` when its output can reach the terminal. */
function commandOperands(pass: Pass, command: string, scope: Scope, depth: number, base: number, shown: boolean) {
  // Nesting is bounded so a hostile config cannot overflow the stack.
  if (depth > 3) return;
  let words: string[] = [];
  let ats: number[] = [];
  let reads: string[] = [];
  let writes: Array<{ write: string; at: number }> = [];
  const outer: Scope[] = [];
  const flush = (sep = '') => {
    // Any use of a written file runs it, unless the command only shows it in the terminal.
    if (!(shown && SHOWS.has(words[0]) && sep !== '|' && sep !== '|&' && !writes.length))
      for (const w of [...words, ...reads]) uses(pass, scope.cwd, w, false);
    simpleCommand(pass, words, scope, depth, (w) => base + ats[words.lastIndexOf(w)]);
    for (const { write, at } of writes) {
      const p = resolve(pass.ctx, scope.cwd, write);
      // An unknown or glob target may be a file that runs.
      const w: Write = { path: p ?? write, at: base + at, runs: p === null || GLOB.test(p) || pass.globs > GLOB_CAP };
      pass.writes.push(w);
      if (p !== null && !pass.written.get(p)?.push(w)) pass.written.set(p, [w]);
    }
    words = [];
    ats = [];
    reads = [];
    writes = [];
  };
  for (const t of tokenize(command)) {
    if ('sep' in t) {
      flush(t.sep);
      if (t.sep === '(') outer.push(scope);
      if (t.sep === '(') scope = { ...scope, dirs: [...scope.dirs] };
      if (t.sep === ')') scope = outer.pop() ?? scope;
    } else if ('sub' in t)
      commandOperands(pass, t.sub, { ...scope, dirs: [...scope.dirs] }, depth + 1, base + t.at, false);
    else if ('write' in t) writes.push(t);
    else if ('read' in t) reads.push(t.read);
    else {
      words.push(t.word);
      ats.push(t.at);
    }
  }
  flush();
}

/**
 * The scripts shell `text` runs: each command's first word after a prefix such as `sudo`, or the file a runner is
 * given, `bash -c` strings and substitutions read the same way. Also every write, each marked when it runs.
 */
export function shellPass(text: string, ctx: OperandContext) {
  const pass: Pass = { ctx: { ...ctx, vars: { ...ctx.vars } }, out: [], writes: [], written: new Map(), globs: 0 };
  commandOperands(pass, text, { cwd: undefined, dirs: [] }, 0, 0, true);
  return { operands: pass.out, writes: pass.writes };
}

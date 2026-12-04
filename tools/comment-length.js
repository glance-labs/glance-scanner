#!/usr/bin/env node
/**
 * Warns on each comment block a branch adds or edits that runs past 3 lines,
 * the ceiling in docs/agents/comments.md. It never fails, even when it cannot
 * run: a long block can be justified, and review decides. A file's header is
 * exempt.
 *
 *   node tools/comment-length.js [base]    # base defaults to origin/main
 *
 * Under GitHub Actions each warning is an annotation on the pull request.
 */
const { execFileSync } = require('node:child_process');

const CEILING = 3;
const CODE = /\.(ts|tsx|mts|cts|c?js|mjs)$/;
const SHEBANG_SH = /^#!.*\b(ba|z|da)?sh\b/;
const annotate = process.env.GITHUB_ACTIONS === 'true';

// A path is the PR author's, so it is hostile: escaped by src/render-safe.ts,
// which `npm ci` builds into dist/ (docs/agents/rendering.md).
let renderMessage;
let renderPath;
try {
  ({ renderMessage, renderPath } = require('../dist/render-safe'));
} catch {
  console.log(
    `${annotate ? '::warning title=comment-length::' : 'comment-length: '}dist/ is not built, so nothing was checked. Run npm ci or npm run build.`,
  );
  process.exit(0);
}
// GitHub's workflow-command escaping: data, then property values.
const ghData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const ghProp = (s) => ghData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

function warn(msg) {
  console.log(annotate ? `::warning title=comment-length::${ghData(renderMessage(msg))}` : `comment-length: ${msg}`);
}

function git(args) {
  return execFileSync('git', ['--literal-pathspecs', ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Line numbers HEAD added or changed in `file`, from a zero-context diff. */
function addedLines(mergeBase, file) {
  const lines = new Set();
  const diff = git(['diff', '-U0', '--no-renames', mergeBase, 'HEAD', '--', file]);
  for (const m of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = start; i < start + count; i++) lines.add(i);
  }
  return lines;
}

/**
 * Where `/*` opens on `line` outside a string or regex literal, or -1. Stops at
 * a `//` comment. A `/` after an operator or at the start opens a regex.
 */
function blockOpen(line) {
  let quote = null;
  let inClass = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\') i++;
      else if (quote === '/' && c === '[') inClass = true;
      else if (quote === '/' && c === ']') inClass = false;
      else if (c === quote && !inClass) quote = null;
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '/' && line[i + 1] === '/') return -1;
    else if (c === '/' && line[i + 1] === '*') return i;
    else if (c === '/' && /(^|[(,=:[!&|?{};+\-*%<>~^]|\breturn)\s*$/.test(line.slice(0, i))) quote = '/';
  }
  return -1;
}

/**
 * Comment blocks, 1-based and inclusive: runs of whole-line `//` or `#`
 * comments, and `/* *\/` comments wherever they open. Shell skips the shebang.
 */
function blocks(text, shell) {
  const lines = text.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const t = lines[i].trim();
    let end = -1;
    const open = shell ? -1 : blockOpen(lines[i]);
    if (shell) {
      if (t.startsWith('#') && !(i === 0 && t.startsWith('#!'))) {
        end = i;
        while (end + 1 < lines.length && lines[end + 1].trim().startsWith('#')) end++;
      }
    } else if (t.startsWith('//')) {
      end = i;
      while (end + 1 < lines.length && lines[end + 1].trim().startsWith('//')) end++;
    } else if (open >= 0) {
      end = i;
      while (end < lines.length && !lines[end].includes('*/', end === i ? open + 2 : 0)) end++;
      end = Math.min(end, lines.length - 1);
    }
    if (end >= 0) {
      out.push({ start: i + 1, end: end + 1 });
      i = end + 1;
    } else {
      i++;
    }
  }
  return out;
}

/** Lines of `b` that carry comment text, not only `/**`, `*`, `*\/` or `//`. */
function textLines(lines, b) {
  let n = 0;
  for (let i = b.start - 1; i < b.end; i++) {
    if (/[^\s/*#]/.test(lines[i].replace(/^.*?(\/\*+|\/\/+|#+)/, ''))) n++;
  }
  return n;
}

/** 1-based line of the first line that is neither a shebang nor blank. */
function firstContentLine(text) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!(i === 0 && lines[i].startsWith('#!')) && lines[i].trim()) return i + 1;
  }
  return 0;
}

function main(base) {
  let mergeBase;
  try {
    mergeBase = git(['merge-base', base, 'HEAD']).trim();
  } catch {
    warn(`cannot find a merge base with ${renderPath(base)}, so nothing was checked. Fetch it, or pass the base ref.`);
    return;
  }

  // --no-renames: a renamed and edited file is an add, so its blocks count.
  const files = git(['diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM', mergeBase, 'HEAD'])
    .split('\0')
    .filter((f) => f && !f.startsWith('tests/fixtures/') && !f.startsWith('dist/'));
  let warned = 0;

  for (const file of files) {
    let text;
    try {
      text = git(['show', `HEAD:${file}`]);
    } catch {
      continue;
    }
    const shell = /\.sh$/.test(file) || SHEBANG_SH.test(text.split('\n')[0]);
    if (!CODE.test(file) && !shell) continue;
    const added = addedLines(mergeBase, file);
    const header = firstContentLine(text);
    const lines = text.split('\n');
    for (const b of blocks(text, shell)) {
      const length = textLines(lines, b);
      if (length <= CEILING || b.start === header) continue;
      let touched = false;
      for (let l = b.start; l <= b.end && !touched; l++) touched = added.has(l);
      if (!touched) continue;
      warned++;
      const msg = `comment block of ${length} lines; the ceiling is ${CEILING} unless the why earns more (docs/agents/comments.md)`;
      if (annotate) {
        console.log(
          `::warning file=${ghProp(renderMessage(file))},line=${b.start},endLine=${b.end},` +
            `title=Comment over ${CEILING} lines::${msg}`,
        );
      } else console.log(`${renderPath(file)}:${b.start}-${b.end}: ${msg}`);
    }
  }

  console.log(
    `comment-length: ${warned} block(s) over ${CEILING} lines in ${files.length} changed file(s) against ${renderPath(base)}`,
  );
}

try {
  main(process.argv[2] || 'origin/main');
} catch (e) {
  warn(`could not finish, so some blocks went unchecked: ${e.message}`);
}
process.exit(0);

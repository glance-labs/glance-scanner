#!/usr/bin/env node
/**
 * Prepares a release on the current branch: bumps package.json and the lock
 * file, dates the CHANGELOG's Unreleased entries, and points SECURITY.md and
 * the container guide at the new version when it is not an rc. RELEASING.md runs it.
 *
 *   npm run release:prep -- <patch|minor|major|[v]X.Y.Z>[-rc.N] [--npm-latest <version|none>] [--date YYYY-MM-DD]
 *   node tools/release-prep.js notes <[v]X.Y.Z[-rc.N]>   print that version's CHANGELOG section
 *   node tools/release-prep.js notes <[v]X.Y.Z[-rc.N]> --summary   the same, as the release page shows it
 *
 * Without --npm-latest it asks the registry for the package's `latest`. It
 * prints the new version as its last line of output.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const UNRELEASED = /^## Unreleased[ \t]*$/m;
const DOCKER_GUIDE = 'docs/guides/docker.md';
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/;

class Refusal extends Error {}

/** A version this project releases: X.Y.Z or X.Y.Z-rc.N, nothing else. */
function parse(v) {
  const m = SEMVER.exec(v);
  if (!m || m.slice(1).some((n) => n !== undefined && n.length > 1 && n.startsWith('0'))) return null;
  return { core: m.slice(1, 4).map(Number), rc: m[4] === undefined ? null : Number(m[4]) };
}

/** Semver precedence, for the two shapes `parse` accepts: an rc sorts below its release. */
function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
  if (a.rc === b.rc) return 0;
  if (a.rc === null) return 1;
  if (b.rc === null) return -1;
  return a.rc - b.rc;
}

const format = (v) => `${v.core.join('.')}${v.rc === null ? '' : `-rc.${v.rc}`}`;

/** The version a bump names. Bumping from an rc releases that rc, as npm's `inc` does. */
function target(bump, current) {
  // A version copied from a tag keeps its `v`; package.json and the CHANGELOG never carry one.
  const m = /^(patch|minor|major|v?\d+\.\d+\.\d+)(?:-rc\.(\d+))?$/.exec(bump);
  if (!m) throw new Refusal(`"${bump}" is not patch, minor, major or [v]X.Y.Z, with an optional -rc.N.`);
  const rc = m[2] === undefined ? null : Number(m[2]);
  let core;
  if (/^v?\d/.test(m[1])) {
    core = m[1].replace(/^v/, '').split('.').map(Number);
  } else {
    const [x, y, z] = current.core;
    const pre = current.rc !== null;
    if (m[1] === 'major') core = pre && y === 0 && z === 0 ? [x, 0, 0] : [x + 1, 0, 0];
    else if (m[1] === 'minor') core = pre && z === 0 ? [x, y, 0] : [x, y + 1, 0];
    else core = pre ? [x, y, z] : [x, y, z + 1];
  }
  const next = parse(format({ core, rc }));
  if (!next) throw new Refusal(`"${bump}" does not make a valid version.`);
  return next;
}

/** npm's `latest` for the package, or null when it was never published. */
function registryLatest(name) {
  try {
    return execFileSync('npm', ['view', name, 'dist-tags.latest'], { encoding: 'utf8', stdio: 'pipe' }).trim() || null;
  } catch (e) {
    if (/E404/.test(String(e.stderr))) return null;
    throw new Refusal(`could not read npm's latest for ${name}; pass --npm-latest <version|none>.\n${e.stderr}`);
  }
}

/** The CHANGELOG cut at each `## ` heading: the text before the first, then one entry per section. */
function sections(text) {
  const starts = [...text.matchAll(/^## .*$/gm)].map((m) => m.index);
  const out = { preamble: text.slice(0, starts[0] ?? text.length), list: [] };
  starts.forEach((s, i) => {
    const raw = text.slice(s, starts[i + 1] ?? text.length);
    const nl = raw.indexOf('\n');
    const heading = nl < 0 ? raw : raw.slice(0, nl);
    out.list.push({ heading, body: (nl < 0 ? '' : raw.slice(nl)).trim(), raw });
  });
  return out;
}

/** Sections read from the file keep their bytes. Only new sections are formatted. */
const render = ({ preamble, list }) =>
  preamble + list.map((s) => s.raw ?? `${s.heading}\n\n${s.body ? `${s.body}\n\n` : ''}`).join('');

/** The version a `## X.Y.Z — date` heading names, parsed, or null for any other heading. */
const versionOf = (heading) => parse(/^## (\S+) — /.exec(heading)?.[1] ?? '');

/** Whether `heading` is `version`'s own section: an rc's heading is never its release's. */
const isHeadingOf = (heading, version) => {
  const v = versionOf(heading);
  return v !== null && compare(v, version) === 0;
};

/**
 * Moves the Unreleased entries under a dated heading for `version`. A release
 * also takes in its rc sections, so the CHANGELOG keeps one entry per release.
 */
function dateEntries(text, version, date) {
  const doc = sections(text);
  const at = doc.list.findIndex((s) => UNRELEASED.test(s.heading));
  if (at < 0) throw new Refusal('CHANGELOG.md has no "## Unreleased" heading.');
  const v = parse(version);
  if (doc.list.some((s) => isHeadingOf(s.heading, v))) {
    throw new Refusal(`CHANGELOG.md already has a "## ${version} — " heading.`);
  }
  const ownRc = (s) => {
    const h = versionOf(s.heading);
    return h !== null && h.rc !== null && compare({ core: h.core, rc: null }, v) === 0;
  };
  const rcs = v.rc === null ? doc.list.filter(ownRc) : [];
  const bodies = [doc.list[at].body, ...rcs.map((s) => s.body)];
  // Only absorbed rcs repeat headings; a lone body moves as written.
  const body = rcs.length ? mergeBodies(bodies) : bodies[0];
  // An rc or a patch may ship only fixes too small for an entry; a minor or major says what it adds.
  const [, minor, patch] = v.core;
  if (!body && v.rc === null && patch === 0) {
    throw new Refusal(`## Unreleased is empty: a ${minor === 0 ? 'major' : 'minor'} release needs an entry.`);
  }
  const rest = doc.list.filter((s, i) => i !== at && !rcs.includes(s));
  rest.splice(at, 0, { heading: doc.list[at].heading, body: '' }, { heading: `## ${version} — ${date}`, body });
  return render({ preamble: doc.preamble, list: rest });
}

/** Names `version` as the latest supported release in SECURITY.md's table. */
function updateSecurityPolicy(text, version) {
  const supported = /^\| \d+\.\d+\.[\dx]+ \(latest\) \| ✅ \|$/m;
  const unsupported = /^\| < [\d.]+ +\| ❌ \|$/m;
  if (!supported.test(text) || !unsupported.test(text)) {
    throw new Refusal('SECURITY.md has no supported-versions table to update.');
  }
  return text.replace(supported, `| ${version} (latest) | ✅ |`).replace(unsupported, `| < ${version}   | ❌ |`);
}

/** Points the container guide's image tags at `version`: `:vX` keeps to the major, `:vX.Y.Z` names the release. */
function updateDockerGuide(text, version) {
  const tag = /(\/glance-scanner:v)\d+(\.\d+\.\d+)?(?![\w-]|\.\w)/g;
  if (!tag.test(text)) throw new Refusal(`${DOCKER_GUIDE} has no image tag to update.`);
  return text.replace(tag, (_, image, exact) => image + (exact ? version : version.split('.')[0]));
}

function sectionOf(text, version) {
  const v = parse(version);
  if (!v) throw new Refusal(`"${version}" is not X.Y.Z or X.Y.Z-rc.N.`);
  const found = sections(text).list.find((s) => isHeadingOf(s.heading, v));
  if (!found) throw new Refusal(`CHANGELOG.md has no "## ${version} — " heading.`);
  return found;
}

const notes = (text, version) => sectionOf(text, version).body;

const FENCE = /^\s*(```|~~~)/;
const LIST = /^(?:[-*+]|\d+[.)]) /;
// Bold up to the first `**` outside a code span, so `**/*.js` in backticks doesn't end it.
const BOLD = /^\*\*((?:`[^`]*`|`(?![^`]*`)|[^*`]|\*(?!\*))+?)\*\*/;

/** Feeds lines one by one; true while inside a fenced block, which only its own marker closes. */
function fenceTracker() {
  let fence = null;
  return (line) => {
    const mark = FENCE.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark === fence) fence = null;
    return fence !== null;
  };
}

/** Paragraphs split at blank lines, keeping a fenced code block whole. */
function blocks(text) {
  const out = [];
  let cur = [];
  const fenced = fenceTracker();
  for (const line of text.split('\n')) {
    if (!fenced(line) && !line.trim()) {
      if (cur.length) out.push(cur.join('\n'));
      cur = [];
    } else cur.push(line);
  }
  if (cur.length) out.push(cur.join('\n'));
  return out;
}

/** A section body cut at its `### ` headings, outside fenced code: the text before the first, then each heading's text. */
function byHeading(body) {
  const intro = [];
  const groups = new Map();
  let current = intro;
  const fenced = fenceTracker();
  for (const line of body.split('\n')) {
    if (!fenced(line) && /^### /.test(line)) {
      const heading = line.trim();
      if (!groups.has(heading)) groups.set(heading, []);
      current = groups.get(heading);
    } else current.push(line);
  }
  const join = (lines) => lines.join('\n').trim();
  return { intro: join(intro), groups: new Map([...groups].map(([h, lines]) => [h, join(lines)])) };
}

/** The order of the CHANGELOG's `### ` headings. Any other heading follows them. */
const HEADING_ORDER = [
  'Security and privacy',
  'Breaking',
  'Finding identity',
  'Changed',
  'Added',
  'Fixed',
  'Removed',
  'Documentation',
  'Internal',
].map((h) => `### ${h}`);

/** Bodies, newest first, merged into one: one `### ` heading each, the newest entries first under it. */
function mergeBodies(bodies) {
  const split = bodies.filter(Boolean).map(byHeading);
  const seen = new Set(split.flatMap((c) => [...c.groups.keys()]));
  const order = [...HEADING_ORDER.filter((h) => seen.has(h)), ...[...seen].filter((h) => !HEADING_ORDER.includes(h))];
  const parts = split.map((c) => c.intro);
  for (const h of order) {
    const entries = split.map((c) => c.groups.get(h)).filter(Boolean);
    parts.push(entries.length ? `${h}\n\n${entries.join('\n\n')}` : h);
  }
  return parts.filter(Boolean).join('\n\n');
}

const oneLine = (s) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .join(' ');

/** A list item, cut to its bold first sentence when it has one. */
const bullet = (item) => {
  const text = item.replace(LIST, '');
  return `- ${oneLine(BOLD.exec(text)?.[1] ?? text)}`;
};

/** GitHub's anchor for a Markdown heading. */
const anchor = (heading) =>
  heading
    .replace(/^#+\s*/, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/ /g, '-');

/**
 * The release-page form of `version`'s section, linked to the full one. An entry shows as its bold
 * first sentence, or as the bullets that open a heading; other prose under a heading is detail and
 * is left out, as is a heading left empty. Lines are unwrapped: a release page renders every newline.
 */
function summary(text, version, repo) {
  const found = sectionOf(text, version);
  const link = `https://github.com/${repo}/blob/v${version}/CHANGELOG.md#${anchor(found.heading)}`;
  const intro = [];
  const groups = [{ heading: null, items: [] }];
  let opening = true;
  for (const b of blocks(found.body)) {
    const group = groups[groups.length - 1];
    const lead = BOLD.exec(b);
    if (/^### /.test(b)) {
      groups.push({ heading: b.trim(), items: [] });
      opening = true;
      continue;
    }
    if (lead) group.items.push(`- ${oneLine(lead[1])}`);
    else if (opening && LIST.test(b)) group.items.push(...b.split(/\n(?=(?:[-*+]|\d+[.)]) )/).map(bullet));
    else if (group.heading === null && !FENCE.test(b)) intro.push(oneLine(b));
    opening = false;
  }
  if (!intro.length && groups.every((g) => !g.items.length)) {
    return '## Changelog\n\nNo user-facing changes are listed for this version.\n';
  }
  const parts = ['## Changelog', `Highlights. Each entry's full explanation is in [CHANGELOG.md](${link}).`, ...intro];
  for (const g of groups) {
    if (!g.items.length) continue;
    if (g.heading) parts.push(g.heading);
    parts.push(g.items.join('\n'));
  }
  return `${parts.join('\n\n')}\n`;
}

/** owner/repo from package.json's GitHub repository URL. */
function repoOf(pkg) {
  const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  const m = /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url || '');
  if (!m) throw new Refusal('package.json has no GitHub repository URL.');
  return m[1];
}

function options(argv) {
  const opts = { bump: null, npmLatest: undefined, date: new Date().toISOString().slice(0, 10) };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--npm-latest') opts.npmLatest = argv[++i];
    else if (a === '--date') opts.date = argv[++i];
    else if (!a.startsWith('-') && opts.bump === null) opts.bump = a;
    else throw new Refusal(`unexpected argument "${a}".`);
  }
  if (!opts.bump) throw new Refusal('name a bump: patch, minor, major or [v]X.Y.Z, with an optional -rc.N.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.date || '')) throw new Refusal('--date takes YYYY-MM-DD.');
  return opts;
}

function prepare(argv) {
  const opts = options(argv);
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const current = parse(pkg.version);
  if (!current) throw new Refusal(`package.json's version "${pkg.version}" is not X.Y.Z or X.Y.Z-rc.N.`);
  const next = target(opts.bump, current);
  const version = format(next);
  if (compare(next, current) <= 0) throw new Refusal(`${version} is not greater than package.json's ${pkg.version}.`);

  const latestRaw = opts.npmLatest === undefined ? registryLatest(pkg.name) : opts.npmLatest;
  if (latestRaw && latestRaw !== 'none') {
    const latest = parse(latestRaw);
    if (!latest) throw new Refusal(`npm's latest "${latestRaw}" is not a version this check can compare.`);
    if (compare(next, latest) <= 0) throw new Refusal(`${version} is not greater than npm's latest ${latestRaw}.`);
  }

  const file = path.join(root, 'CHANGELOG.md');
  const changelog = dateEntries(fs.readFileSync(file, 'utf8'), version, opts.date);

  const readDoc = (name) => {
    try {
      return fs.readFileSync(path.join(root, name), 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') throw new Refusal(`${name} is missing.`);
      throw e;
    }
  };
  const docs = { 'SECURITY.md': updateSecurityPolicy, [DOCKER_GUIDE]: updateDockerGuide };
  const updated = Object.entries(docs).map(([name, update]) => {
    const text = readDoc(name);
    return [name, next.rc === null ? update(text, version) : text];
  });

  // --ignore-scripts: the bump writes the version files and runs nothing of the repo's.
  execFileSync('npm', ['version', version, '--no-git-tag-version', '--ignore-scripts'], { cwd: root, stdio: 'pipe' });
  fs.writeFileSync(file, changelog);
  for (const [name, text] of updated) fs.writeFileSync(path.join(root, name), text);
  console.log(version);
}

function main(argv) {
  if (argv[0] !== 'notes') return prepare(argv);
  const short = argv.includes('--summary');
  const args = argv.slice(1).filter((a) => a !== '--summary');
  if (args.length !== 1) throw new Refusal('notes takes one version, and optionally --summary.');
  const version = args[0].replace(/^v(?=\d)/, '');
  // A Windows checkout may give CHANGELOG.md CRLF endings: .gitattributes pins LF for code only.
  const text = fs.readFileSync(path.join(process.cwd(), 'CHANGELOG.md'), 'utf8').replace(/\r\n/g, '\n');
  if (!short) return process.stdout.write(`${notes(text, version)}\n`);
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  process.stdout.write(summary(text, version, repoOf(pkg)));
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.error(`release-prep: ${e.message}`);
    process.exit(1);
  }
}

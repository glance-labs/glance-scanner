#!/usr/bin/env node
/**
 * Prepares a release on the current branch: bumps package.json and the lock
 * file, dates the CHANGELOG's Unreleased entries, and points SECURITY.md at
 * the new version when it is not an rc. RELEASING.md runs it.
 *
 *   npm run release:prep -- <patch|minor|major|[v]X.Y.Z>[-rc.N] [--npm-latest <version|none>] [--date YYYY-MM-DD]
 *   node tools/release-prep.js notes <[v]X.Y.Z[-rc.N]>   print that version's CHANGELOG section
 *
 * Without --npm-latest it asks the registry for the package's `latest`. It
 * prints the new version as its last line of output.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const UNRELEASED = /^## Unreleased[ \t]*$/m;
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
  const body = [doc.list[at].body, ...rcs.map((s) => s.body)].filter(Boolean).join('\n\n');
  if (!body) throw new Refusal('## Unreleased is empty: nothing to release.');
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

/** The body of `version`'s CHANGELOG section. */
function notes(text, version) {
  const v = parse(version);
  const found = sections(text).list.find((s) => isHeadingOf(s.heading, v));
  if (!found) throw new Refusal(`CHANGELOG.md has no "## ${version} — " heading.`);
  return found.body;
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

  const securityPath = path.join(root, 'SECURITY.md');
  let securityText;
  try {
    securityText = fs.readFileSync(securityPath, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') throw new Refusal('SECURITY.md is missing.');
    throw e;
  }
  const security = next.rc === null ? updateSecurityPolicy(securityText, version) : null;

  // --ignore-scripts: the bump writes the version files and runs nothing of the repo's.
  execFileSync('npm', ['version', version, '--no-git-tag-version', '--ignore-scripts'], { cwd: root, stdio: 'pipe' });
  fs.writeFileSync(file, changelog);
  if (security !== null) fs.writeFileSync(securityPath, security);
  console.log(version);
}

function main(argv) {
  if (argv[0] !== 'notes') return prepare(argv);
  if (argv.length !== 2) throw new Refusal('notes takes one version.');
  const version = argv[1].replace(/^v(?=\d)/, '');
  if (!parse(version)) throw new Refusal(`"${version}" is not X.Y.Z or X.Y.Z-rc.N.`);
  process.stdout.write(`${notes(fs.readFileSync(path.join(process.cwd(), 'CHANGELOG.md'), 'utf8'), version)}\n`);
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

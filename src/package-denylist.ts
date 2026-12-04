import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAILSAFE_SCHEMA, loadAll as loadYamlDocuments } from 'js-yaml';
import { parse as parseJsonc, type ParseError, printParseErrorCode } from 'jsonc-parser';
import { type EngineRun, NO_PACKAGE_JSON_OR_LOCKFILE_REASON } from './engine-run';
import { renderPath, escapeControls } from './render-safe';
import type { ToolFinding } from './tools-orchestrator';
import { detailsField } from './finding-details';
import SHIPPED from './malicious-packages.json';

// Known-malicious npm names, matched offline on name regardless of version:
// npm audit only sees a package GitHub has a malware advisory for.
// Lockfiles are read with their own formats' parsers, the exception in ADR 0002.

export interface DenylistEntry {
  pattern: string;
  source: string;
  campaign?: string;
  added?: string;
}

/** A denylist finding's details. `advisories` holds the npm audit messages folded into it. */
export interface DenylistDetails {
  name: string;
  pattern: string;
  source: string;
  added?: string;
  foundIn: string[];
  advisories?: string[];
}

export const DENYLIST_ENGINE = 'malicious-package denylist';
export const KNOWN_MALICIOUS_CATEGORY = 'known_malicious_package';
/** The denylist's category, in the shape of a `RISK_TAXONOMY` entry. */
export const KNOWN_MALICIOUS = {
  id: KNOWN_MALICIOUS_CATEGORY,
  name: 'Known malicious package',
  description:
    'A package named in package.json or a lockfile matches the known-malicious npm denylist, shipped or extended with --denylist. Matched offline, by name or glob.',
};
export const MANIFEST_NAMES = [
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
];
/** Same class as npm audit's skip: not-applicable, not incomplete. */
export const DENYLIST_NOT_APPLICABLE = NO_PACKAGE_JSON_OR_LOCKFILE_REASON;
const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The shipped list, plus `--denylist <file>` entries (same JSON shape). Throws on a malformed file.
 *
 * First matching pattern wins. Shipped entries are tried before `--denylist`,
 * so an extra file can add names but cannot replace a shipped pattern's source.
 */
export function loadDenylist(extraFile?: string): DenylistEntry[] {
  const entries = validEntries(SHIPPED, 'the shipped denylist');
  if (!extraFile) return entries;
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(extraFile, 'utf-8'));
  } catch (err: unknown) {
    throw new Error(`--denylist ${renderPath(extraFile)}: ${escapeControls(errorMessage(err))}`);
  }
  return [
    ...entries,
    ...validEntries(data, `--denylist ${renderPath(extraFile)}`, `user denylist ${escapeControls(extraFile)}`),
  ];
}

function validEntries(data: unknown, label: string, defaultSource?: string): DenylistEntry[] {
  const list = Array.isArray(data) ? data : isRecord(data) ? data.entries : undefined;
  if (!Array.isArray(list)) throw new Error(`${label}: expected {"entries": [...]} or an array`);
  return list.map((raw, i) => {
    const e = isRecord(raw) ? raw : undefined;
    const pattern = e && typeof e.pattern === 'string' ? e.pattern : '';
    const listedSource = e && typeof e.source === 'string' ? e.source : '';
    const source = listedSource || defaultSource;
    if (!pattern || !source) {
      throw new Error(`${label}: entry ${i} needs a "pattern" and a "source"`);
    }
    return {
      pattern,
      source,
      campaign: e && typeof e.campaign === 'string' ? e.campaign : undefined,
      added: e && typeof e.added === 'string' ? e.added : undefined,
    };
  });
}

/** `*` matches any run of characters, `/` included; everything else is literal. */
export function globMatches(pattern: string, name: string): boolean {
  const body = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}$`).test(name);
}

/** `name@range` or `@scope/name@range` to `name`; the `@` that opens a scope is not a separator. */
function nameFromSpec(spec: string): string {
  const at = spec.indexOf('@', 1);
  return at === -1 ? spec : spec.slice(0, at);
}

/** bun.lock is JSONC: trailing commas and comments are allowed. Throws on anything else. */
function parseBunLock(text: string): unknown {
  const errors: ParseError[] = [];
  const doc = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length) throw new Error(`${printParseErrorCode(errors[0].error)} at offset ${errors[0].offset}`);
  return doc;
}

/** A pnpm `packages:`/`snapshots:` key to a name: `/a@1.0.0`, `@s/a@1.0.0(peer@2)`, or v5 `/a/1.0.0`. */
function nameFromPnpmKey(raw: string): string {
  const key = raw.replace(/^\//, '').replace(/\(.*$/, '');
  if (key.indexOf('@', 1) !== -1) return nameFromSpec(key);
  return key
    .split('/')
    .slice(0, key.startsWith('@') ? 2 : 1)
    .join('/');
}

/** Every package name a manifest or lockfile mentions, direct or transitive. */
export function packageNamesIn(file: string, text: string): string[] {
  const base = file.split(/[\\/]/).pop();
  const names = new Set<string>();
  const add = (n: unknown) => {
    if (typeof n === 'string' && n.trim()) names.add(n.trim());
  };
  // Yarn name@npm:range → only name. alias@npm:pkg@version or
  // alias@npm:@scope/pkg → also the target. After @npm:, a leading @ is a
  // scoped name; a later @ is name@version. Token spelling is not used.
  const addFromSpec = (spec: string) => {
    add(nameFromSpec(spec));
    const proto = spec.indexOf('@npm:');
    if (proto === -1) return;
    const target = spec.slice(proto + 5);
    if (target.startsWith('@') || target.indexOf('@', 1) !== -1) add(nameFromSpec(target));
  };

  if (base === 'package.json') {
    const pkg = JSON.parse(text) as unknown;
    const rec = isRecord(pkg) ? pkg : {};
    for (const section of DEPENDENCY_SECTIONS) {
      const block = rec[section];
      if (!isRecord(block)) continue;
      for (const [name, range] of Object.entries(block)) {
        add(name);
        if (typeof range === 'string' && range.startsWith('npm:')) addFromSpec(range.slice(4));
      }
    }
    for (const field of ['bundledDependencies', 'bundleDependencies'] as const) {
      const list = rec[field];
      if (Array.isArray(list)) for (const name of list) add(name);
    }
  } else if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') {
    const lock = JSON.parse(text) as unknown;
    const rec = isRecord(lock) ? lock : {};
    const packages = rec.packages;
    if (isRecord(packages)) {
      for (const [key, entry] of Object.entries(packages)) {
        const at = key.lastIndexOf('node_modules/');
        if (at !== -1) add(key.slice(at + 'node_modules/'.length));
        // packages[""] is the root project's identity, not a dependency.
        if (key !== '' && isRecord(entry)) add(entry.name);
      }
    }
    const walkV1 = (deps: unknown) => {
      if (!isRecord(deps)) return;
      for (const [name, entry] of Object.entries(deps)) {
        add(name);
        if (!isRecord(entry)) continue;
        if (typeof entry.version === 'string' && entry.version.startsWith('npm:')) {
          addFromSpec(entry.version.slice(4));
        }
        walkV1(entry.dependencies);
      }
    };
    walkV1(rec.dependencies);
  } else if (base === 'yarn.lock') {
    // Each key is an entry header, `a@^1, a@npm:1.0.0`, in classic and berry alike. Loaded here,
    // as sarif loads this module for every command and the parser costs about 13 ms.
    const { parseSyml } = require('@yarnpkg/parsers') as typeof import('@yarnpkg/parsers');
    for (const header of Object.keys(parseSyml(text))) {
      if (header === '__metadata') continue;
      for (const spec of header.split(',')) if (spec.trim()) addFromSpec(spec.trim());
    }
  } else if (base === 'pnpm-lock.yaml') {
    // pnpm 10 writes two documents, config dependencies then the project, and both list packages.
    for (const doc of loadYamlDocuments(text, { schema: FAILSAFE_SCHEMA })) {
      if (!isRecord(doc)) continue;
      for (const section of ['packages', 'snapshots']) {
        const block = doc[section];
        if (isRecord(block)) for (const key of Object.keys(block)) add(nameFromPnpmKey(key));
      }
    }
  } else if (base === 'bun.lock') {
    const lock = parseBunLock(text);
    const rec = isRecord(lock) ? lock : {};
    const packages = rec.packages;
    if (isRecord(packages)) {
      for (const [key, entry] of Object.entries(packages)) {
        if (Array.isArray(entry) && typeof entry[0] === 'string') addFromSpec(entry[0]);
        else add(key);
      }
    }
    const workspaces = rec.workspaces;
    if (isRecord(workspaces)) {
      for (const ws of Object.values(workspaces)) {
        if (!isRecord(ws)) continue;
        for (const section of DEPENDENCY_SECTIONS) {
          const block = ws[section];
          if (isRecord(block)) for (const name of Object.keys(block)) add(name);
        }
      }
    }
  }
  return [...names];
}

/** Checks the manifests and lockfiles at the root of `dir`. No network, no install. */
export function runDenylist(dir: string, entries: DenylistEntry[]): { findings: ToolFinding[]; run: EngineRun } {
  const started = Date.now();
  const present = MANIFEST_NAMES.map((n) => join(dir || '.', n)).filter((p) => existsSync(p));
  if (!dir || present.length === 0) {
    return { findings: [], run: { name: DENYLIST_ENGINE, ran: false, reason: DENYLIST_NOT_APPLICABLE, findings: 0 } };
  }

  const warnings: string[] = [];
  const hits = new Map<string, { entry: DenylistEntry; files: string[] }>();
  for (const file of present) {
    let names: string[];
    try {
      names = packageNamesIn(file, readFileSync(file, 'utf-8'));
    } catch (err: unknown) {
      warnings.push(`could not parse ${renderPath(file)}: ${escapeControls(errorMessage(err).slice(0, 120))}`);
      continue;
    }
    // First matching pattern wins; loadDenylist puts shipped entries first.
    for (const name of names) {
      const entry = entries.find((e) => globMatches(e.pattern, name));
      if (!entry) continue;
      const hit = hits.get(name) || { entry, files: [] };
      hit.files.push(file);
      hits.set(name, hit);
    }
  }

  const findings: ToolFinding[] = [...hits].map(([name, { entry, files }]) => ({
    tool: 'denylist',
    severity: 'CRITICAL',
    file: files[0],
    message: `${name}: known malicious package (denylist pattern ${entry.pattern}${entry.campaign ? `, campaign ${entry.campaign}` : ''}) — ${entry.source}`,
    category: KNOWN_MALICIOUS_CATEGORY,
    details: { name, pattern: entry.pattern, source: entry.source, added: entry.added, foundIn: files },
  }));

  return {
    findings,
    run: {
      name: DENYLIST_ENGINE,
      ran: true,
      findings: findings.length,
      ms: Date.now() - started,
      warnings: warnings.length ? warnings : undefined,
    },
  };
}

/** One finding per package: an npm audit hit on a denylisted name folds into the denylist finding. */
export function foldAuditIntoDenylist(denylisted: ToolFinding[], audit: ToolFinding[]): ToolFinding[] {
  const byName = new Map<unknown, DenylistDetails>();
  for (const f of denylisted) {
    if (f.details && 'pattern' in f.details) byName.set(f.details.name, f.details);
  }
  return audit.filter((a) => {
    const match = byName.get(String(detailsField(a.details, 'name') || ''));
    if (!match) return true;
    match.advisories = [...(match.advisories || []), a.message];
    return false;
  });
}

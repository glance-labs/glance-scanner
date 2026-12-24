/**
 * Discovery, validation and loading of detector packages: the discover and
 * verify steps. Every refusal names the package, the rule and the limit.
 *
 * Only the first-party packages are discovered today: `detectors/` in a
 * checkout, the build's `bundle.json` in a packed install. `discover()` already
 * takes an ordered list of sources, in which a later source may add a package
 * but never remove one.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseYaml, YamlError } from './yaml';
import { SchemaValidator, formatErrors } from './jsonschema';
import {
  type Rule,
  type Severity,
  type Macros,
  type CompiledRule,
  compileRule,
  RuleError,
  restrictRegex,
  MAX_RULES_PER_PACKAGE,
  MAX_RULE_FILE_BYTES,
  MAX_SHARED_FILE_BYTES,
} from './engine';
import { ENGINE_VERSION } from './tokenizer';
import { severityRank } from '../severity';
import { RULES } from '../surfaces/types';

export type TrustTier = 'first_party' | 'certified' | 'community' | 'private';

/** A detector manifest, the fields read here. `glance-detector.schema.json` validates it before any is read. */
export interface Manifest {
  id: string;
  version: string;
  license: string;
  extends?: string | null;
  lineage?: { forked_from?: string; forked_at?: string; reason?: string } | null;
  overrides?: object | null;
  surfaces: string[];
  emits: { static: { categories: string[]; max_severity: Severity } };
  distribution: { channel: 'first_party' | 'public' | 'private_org' };
  certifications?: unknown[];
  implementation: { rules: string; engine: string; shared?: string };
}

export interface LoadedPackage {
  manifest: Manifest;
  id: string;
  version: string;
  /** Computed by the registry, never read from the manifest. */
  tier: TrustTier;
  lineage: { extends: string | null; forked_from?: string; reason?: string };
  macros: Macros;
  rules: CompiledRule[];
}

export interface LoadProblem {
  package: string;
  file?: string;
  rule?: string;
  message: string;
}

export interface LoadResult {
  packages: LoadedPackage[];
  problems: LoadProblem[];
}

export function schemaDir(): string {
  // dist/detectors/loader.js -> repo root, and src/detectors/loader.ts likewise
  // under ts-node. Both are two levels below the root.
  return path.join(__dirname, '..', '..', 'schema');
}

let _manifestSchema: SchemaValidator | null = null;
let _ruleSchema: SchemaValidator | null = null;
let _sharedSchema: SchemaValidator | null = null;

function manifestSchema(): SchemaValidator {
  if (!_manifestSchema) {
    _manifestSchema = new SchemaValidator(
      JSON.parse(fs.readFileSync(path.join(schemaDir(), 'glance-detector.schema.json'), 'utf8')),
    );
  }
  return _manifestSchema;
}
function ruleSchema(): SchemaValidator {
  if (!_ruleSchema) {
    _ruleSchema = new SchemaValidator(
      JSON.parse(fs.readFileSync(path.join(schemaDir(), 'glance-rule.schema.json'), 'utf8')),
    );
  }
  return _ruleSchema;
}
function sharedSchema(): SchemaValidator {
  if (!_sharedSchema) {
    _sharedSchema = new SchemaValidator(
      JSON.parse(fs.readFileSync(path.join(schemaDir(), 'glance-shared.schema.json'), 'utf8')),
    );
  }
  return _sharedSchema;
}

/**
 * The trust tier, computed rather than read. A detector that could declare
 * itself `first_party` would claim the authority that goes with it, so the
 * manifest's `distribution.trust_tier` must be null and this fills it.
 */
export function computeTier(manifest: Manifest): TrustTier {
  const id: string = manifest.id || '';
  if (id.indexOf('glance/') === 0 && manifest.distribution && manifest.distribution.channel === 'first_party') {
    return 'first_party';
  }
  if (Array.isArray(manifest.certifications) && manifest.certifications.length) return 'certified';
  if (manifest.distribution && manifest.distribution.channel === 'private_org') return 'private';
  return 'community';
}

/** Why a detector does not load when another rule holds one of its rule ids. `holder` says where that rule is. */
function takenBy(id: string, holder: string): string {
  return `rule "${id}" is taken: the rule "${id}" ${holder} already holds that id`;
}

/** The caps a tier imposes. */
export function tierCaps(tier: TrustTier): { maxSeverity: Severity; kinds: string[] } {
  if (tier === 'community') return { maxSeverity: 'high', kinds: ['pattern', 'semantic'] };
  return { maxSeverity: 'critical', kinds: ['pattern', 'semantic', 'native'] };
}

function readYamlFile(file: string): unknown {
  const text = fs.readFileSync(file, 'utf8');
  return parseYaml(text);
}

function loadMacros(dir: string, manifest: Manifest, problems: LoadProblem[], pkgId: string): Macros {
  const rel = manifest.implementation?.shared || 'rules/_shared.yaml';
  const file = path.join(dir, rel);
  if (!fs.existsSync(file)) return {};

  const size = fs.statSync(file).size;
  if (size > MAX_SHARED_FILE_BYTES) {
    problems.push({
      package: pkgId,
      file: rel,
      message: `_shared.yaml is ${size} bytes, limit is ${MAX_SHARED_FILE_BYTES}`,
    });
    return {};
  }

  let parsed: unknown;
  try {
    parsed = readYamlFile(file);
  } catch (e) {
    problems.push({ package: pkgId, file: rel, message: (e as Error).message });
    return {};
  }

  const errs = sharedSchema().validate(parsed);
  if (errs.length) {
    for (const m of formatErrors(errs)) problems.push({ package: pkgId, file: rel, message: m });
    return {};
  }
  const doc = parsed as { macros: Record<string, string> };

  const macros: Macros = {};
  for (const name of Object.keys(doc.macros)) {
    const body: string = doc.macros[name];
    const bad = restrictRegex(body);
    if (bad.length) {
      problems.push({ package: pkgId, file: rel, message: `macro ${name}: ${bad.join('; ')}` });
      continue;
    }
    macros[name] = body;
  }
  return macros;
}

function globRules(dir: string, pattern: string): string[] {
  // `rules/*.yaml` is the only glob shape the manifest allows, so a directory
  // listing with a suffix filter, not a glob engine a crafted name could surprise.
  const m = /^(.*)\/\*(\.[a-z]+)$/.exec(pattern);
  if (!m) throw new Error(`implementation.rules must look like "<dir>/*.<ext>", got: ${pattern}`);
  const sub = path.join(dir, m[1]);
  if (!fs.existsSync(sub)) return [];
  return fs
    .readdirSync(sub)
    .filter((n) => n.slice(-m[2].length) === m[2] && n[0] !== '_')
    .sort()
    .map((n) => path.join(sub, n));
}

export function loadPackage(dir: string, problems: LoadProblem[]): LoadedPackage | null {
  const manifestFile = path.join(dir, 'glance-detector.yaml');
  const pkgLabel = path.basename(dir);

  if (!fs.existsSync(manifestFile)) {
    problems.push({ package: pkgLabel, message: 'no glance-detector.yaml' });
    return null;
  }

  let parsed: unknown;
  try {
    parsed = readYamlFile(manifestFile);
  } catch (e) {
    const msg = e instanceof YamlError ? e.message : (e as Error).message;
    problems.push({ package: pkgLabel, file: 'glance-detector.yaml', message: msg });
    return null;
  }

  const mErrs = manifestSchema().validate(parsed);
  if (mErrs.length) {
    for (const m of formatErrors(mErrs)) {
      problems.push({ package: pkgLabel, file: 'glance-detector.yaml', message: m });
    }
    return null;
  }
  const manifest = parsed as Manifest;

  const pkgId: string = manifest.id;

  // `overrides` is legal only with `extends`. The schema cannot express the
  // pairing, so the loader does.
  if (manifest.overrides && !manifest.extends) {
    problems.push({
      package: pkgId,
      message: 'overrides is set but extends is not; overrides is only legal on a derived detector',
    });
    return null;
  }

  // The engine version is pinned by core. A package built against another one
  // is refused rather than run on this one and hoped for.
  if (manifest.implementation.engine !== ENGINE_VERSION) {
    problems.push({
      package: pkgId,
      message: `built for engine ${manifest.implementation.engine}, this core is ${ENGINE_VERSION}`,
    });
    return null;
  }

  // This repository is Apache-2.0. A package sitting in it under another licence is a
  // licensing claim nobody made.
  if (manifest.license !== 'Apache-2.0') {
    problems.push({
      package: pkgId,
      message: `licence is ${manifest.license}; packages in this repository must be Apache-2.0`,
    });
    return null;
  }

  const tier = computeTier(manifest);
  const caps = tierCaps(tier);
  const maxSev = manifest.emits.static.max_severity;
  if (severityRank(maxSev) > severityRank(caps.maxSeverity)) {
    problems.push({
      package: pkgId,
      message:
        'declares max_severity ' +
        maxSev +
        ', which its computed trust tier (' +
        tier +
        ') caps at ' +
        caps.maxSeverity,
    });
    return null;
  }

  const macros = loadMacros(dir, manifest, problems, pkgId);

  const files = globRules(dir, manifest.implementation.rules);
  if (files.length > MAX_RULES_PER_PACKAGE) {
    problems.push({ package: pkgId, message: `${files.length} rules, limit is ${MAX_RULES_PER_PACKAGE}` });
    return null;
  }

  const declaredSurfaces: string[] = manifest.surfaces;
  const declaredCategories: string[] = manifest.emits.static.categories;
  const rules: CompiledRule[] = [];
  let failed = false;

  for (const file of files) {
    const rel = path.relative(dir, file);
    const size = fs.statSync(file).size;
    if (size > MAX_RULE_FILE_BYTES) {
      problems.push({
        package: pkgId,
        file: rel,
        message: `rule file is ${size} bytes, limit is ${MAX_RULE_FILE_BYTES}`,
      });
      failed = true;
      continue;
    }

    let doc: unknown;
    try {
      doc = readYamlFile(file);
    } catch (e) {
      problems.push({ package: pkgId, file: rel, message: (e as Error).message });
      failed = true;
      continue;
    }

    const rErrs = ruleSchema().validate(doc);
    if (rErrs.length) {
      for (const m of formatErrors(rErrs)) problems.push({ package: pkgId, file: rel, message: m });
      failed = true;
      continue;
    }

    const rule = doc as Rule;
    const base = path.basename(file).replace(/\.[a-z]+$/, '');
    if (rule.id !== base) {
      problems.push({
        package: pkgId,
        file: rel,
        rule: rule.id,
        message: `rule id "${rule.id}" does not match its file name "${base}"; the file name IS the rule id`,
      });
      failed = true;
      continue;
    }

    // A first-party detector may ship a built-in rule under its id: that is the same rule (ADR 0022).
    if (tier !== 'first_party' && (RULES as string[]).includes(rule.id)) {
      problems.push({ package: pkgId, file: rel, rule: rule.id, message: takenBy(rule.id, 'built into the scanner') });
      failed = true;
      continue;
    }

    // A rule may not emit a category or reach a surface its package did not
    // declare: a rule quietly exceeding the manifest makes it false.
    const emitted = [rule.category].concat(
      rule.fenced
        ? Object.values(rule.fenced.by_mode).flatMap((v) => (v && v !== 'inherit' && v.category ? [v.category] : []))
        : [],
    );
    for (const c of emitted) {
      if (declaredCategories.indexOf(c) === -1) {
        problems.push({
          package: pkgId,
          file: rel,
          rule: rule.id,
          message: `emits category "${c}", which the manifest does not declare`,
        });
        failed = true;
      }
    }
    for (const s of rule.surfaces) {
      if (declaredSurfaces.indexOf(s) === -1) {
        problems.push({
          package: pkgId,
          file: rel,
          rule: rule.id,
          message: `declares surface "${s}", which the manifest does not declare`,
        });
        failed = true;
      }
    }
    // A detector implements one category (ADR 0023): every rule declares the first.
    if (rule.category !== declaredCategories[0] && declaredCategories.indexOf(rule.category) !== -1) {
      problems.push({
        package: pkgId,
        file: rel,
        rule: rule.id,
        message: `declares category "${rule.category}", but a detector implements one category, "${declaredCategories[0]}"`,
      });
      failed = true;
    }
    if (severityRank(rule.severity) > severityRank(maxSev)) {
      problems.push({
        package: pkgId,
        file: rel,
        rule: rule.id,
        message: `severity ${rule.severity} exceeds the package max_severity ${maxSev}`,
      });
      failed = true;
    }
    if (rule.on_field && rule.regions) {
      problems.push({
        package: pkgId,
        file: rel,
        rule: rule.id,
        message: 'on_field and regions are mutually exclusive: a structured surface has no regions',
      });
      failed = true;
    }

    // Evidence redaction is forced, not requested.
    if (
      (rule.category === 'credential_leak' || rule.category === 'secret_in_config') &&
      rule.evidence &&
      rule.evidence.redact === false
    ) {
      problems.push({
        package: pkgId,
        file: rel,
        rule: rule.id,
        message: `category ${rule.category} forces evidence.redact; a rule cannot turn it off`,
      });
      failed = true;
    }

    try {
      const compiled = compileRule(rule, macros);
      compiled.rule.package = pkgId;
      rules.push(compiled);
    } catch (e) {
      const msg = e instanceof RuleError ? e.message : (e as Error).message;
      problems.push({ package: pkgId, file: rel, rule: rule.id, message: msg });
      failed = true;
    }
  }

  // A detector implements one category (ADR 0023). It may also declare
  // fenced_directive, which a fence policy reports, until
  // glance-labs/glance-scanner#236 decides whether that category stays.
  for (const c of declaredCategories.slice(1)) {
    if (c !== 'fenced_directive') {
      problems.push({
        package: pkgId,
        message: `declares category "${c}", but a detector implements one category, "${declaredCategories[0]}"`,
      });
      failed = true;
    }
  }

  if (failed) return null;

  if (!rules.length) {
    problems.push({ package: pkgId, message: `no rules found at ${manifest.implementation.rules}` });
    return null;
  }

  return {
    manifest,
    id: pkgId,
    version: manifest.version,
    tier,
    lineage: {
      extends: manifest.extends || null,
      forked_from: manifest.lineage ? manifest.lineage.forked_from : undefined,
      reason: manifest.lineage ? manifest.lineage.reason : undefined,
    },
    macros,
    rules,
  };
}

/** The first-party packages in this repository. */
export function packagesDir(): string {
  return path.join(__dirname, '..', '..', 'detectors');
}

/** A package as `tools/detector-bundle.js` writes it: validated at build time, rules not yet compiled. */
type BundledPackage = Omit<LoadedPackage, 'rules'> & { rules: Rule[] };

/** The build's validated copy of `packagesDir()`, which the npm package ships instead of `detectors/`. */
export function bundleFile(): string {
  return path.join(__dirname, 'bundle.json');
}

function loadBundle(): LoadResult {
  const bundled: BundledPackage[] = JSON.parse(fs.readFileSync(bundleFile(), 'utf8')).packages;
  return {
    packages: bundled.map((p) => ({ ...p, rules: p.rules.map((r) => compileRule(r, p.macros)) })),
    problems: [],
  };
}

/** The refusal for a detector with a rule id that one of the `loaded` detectors holds, or null. */
function takenRule(pkg: LoadedPackage, loaded: LoadedPackage[]): LoadProblem | null {
  for (const { rule } of pkg.rules) {
    const holder = loaded.find((p) => p.rules.some((r) => r.rule.id === rule.id));
    if (holder) return { package: pkg.id, rule: rule.id, message: takenBy(rule.id, `of ${holder.id}`) };
  }
  return null;
}

/**
 * Discover and load every package in a set of source directories. Discovery sweeps the sources in order; a
 * later one may add a package but never replace one, and no detector takes a rule id of a first-party one.
 * With no sources and no `detectors/` beside `dist/`, it reads the build's bundle.
 */
export function discover(sources?: string[]): LoadResult {
  if (!sources && !fs.existsSync(packagesDir()) && fs.existsSync(bundleFile())) return loadBundle();
  const dirs = sources || [packagesDir()];
  const problems: LoadProblem[] = [];
  const packages: LoadedPackage[] = [];
  const seen: { [id: string]: string } = {};

  for (const source of dirs) {
    if (!fs.existsSync(source)) continue;
    for (const name of fs.readdirSync(source).sort()) {
      const dir = path.join(source, name);
      if (!fs.statSync(dir).isDirectory()) continue;
      const pkg = loadPackage(dir, problems);
      if (!pkg) continue;
      if (seen[pkg.id]) {
        problems.push({
          package: pkg.id,
          message: `already loaded from ${seen[pkg.id]}; a later source may add a detector but never replace one`,
        });
        continue;
      }
      seen[pkg.id] = dir;
      packages.push(pkg);
    }
  }

  // A fork replaces, never overlays: loading a parent with its derivative would run both. Discovery drops
  // both, since dropping only the derivative would silently give the org the rules it forked away from.
  // A fork that is not first-party and holds a built-in rule id stops in `loadPackage`, and its parent loads.
  const ids = packages.map((p) => p.id);
  const conflicted: { [id: string]: true } = {};
  for (const p of packages) {
    if (!p.lineage.extends) continue;
    const parent = p.lineage.extends.split('@')[0];
    if (ids.indexOf(parent) !== -1) {
      problems.push({
        package: p.id,
        message:
          'extends ' +
          parent +
          ', which is also loaded. A fork replaces its parent; it never runs alongside it. Uninstall one.',
      });
      conflicted[p.id] = true;
      conflicted[parent] = true;
    }
  }

  // This runs after the fork pass: a fork may hold its parent's rule ids, and that pass drops both.
  // First-party detectors go first, so no other publisher takes one of their rule ids (ADR 0022).
  const live = packages.filter((p) => !conflicted[p.id]);
  const ours = (p: LoadedPackage) => p.tier === 'first_party';
  const kept: LoadedPackage[] = [];
  for (const p of [...live.filter(ours), ...live.filter((p) => !ours(p))]) {
    const taken = takenRule(p, kept);
    if (taken) problems.push(taken);
    else kept.push(p);
  }
  return { packages: live.filter((p) => kept.includes(p)), problems };
}

/** What `detector list` prints for the loaded set. */
export interface LoadedSet {
  engine: string;
  packages: Array<{
    id: string;
    version: string;
    tier: TrustTier;
    lineage: LoadedPackage['lineage'];
    categories: string[];
    surfaces: string[];
    rules: string[];
  }>;
  problems: LoadProblem[];
}

/** The loaded set, as `--json` reports it: id, version, tier, lineage, rules. */
export function describe(result: LoadResult): LoadedSet {
  return {
    engine: ENGINE_VERSION,
    packages: result.packages.map((p) => ({
      id: p.id,
      version: p.version,
      tier: p.tier,
      lineage: p.lineage,
      categories: p.manifest.emits.static.categories,
      surfaces: p.manifest.surfaces,
      rules: p.rules.map((r) => r.rule.id),
    })),
    problems: result.problems,
  };
}

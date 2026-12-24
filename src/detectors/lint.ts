/**
 * `glance detector lint <path>` and `glance detector test <path>`.
 *
 * Lint answers "would the loader take this?": schema, limits and the regex
 * restriction (docs/DETECTORS.md, "Limits"), manifest/rule agreement. Test
 * answers "does it do what it says?": every inline fixture, and the gate that
 * each rule fires on at least one true positive and is silent on at least one
 * false positive, so no rule ships on a claim.
 *
 * Every refusal names the package, the rule and the limit.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadPackage, schemaDir, type LoadProblem, type LoadedPackage } from './loader';
import { tokenize } from './tokenizer';
import {
  runTextRule,
  runEntryRule,
  flagsIgnored,
  type CompiledRule,
  type EntryRecord,
  type Fixture,
  type Mode,
  type SkipRecord,
  type EngineFinding,
  type Rule,
} from './engine';
import { renderPath, renderField, renderEvidence } from '../render-safe';

export interface LintResult {
  ok: boolean;
  lines: string[];
}

function say(lines: string[], s: string): void {
  lines.push(s);
}

/**
 * A detector package is a scanned tree, written by whoever wrote it, so every
 * value printed from it is escaped (docs/agents/rendering.md). `field` is the
 * closed-vocabulary escape, for category and severity. `ident` is for paths and
 * ids, which legitimately hold `/`: an escape that mangles them gets deleted.
 */
function field(s: string): string {
  return renderField(String(s));
}
function ident(s: string): string {
  return renderPath(String(s));
}

/** `loadPackage`, refused up front in a packed install, which ships no `schema/` to validate against. */
function loadForCommand(dir: string, problems: LoadProblem[]): LoadedPackage | null {
  if (!fs.existsSync(schemaDir())) {
    problems.push({
      package: path.basename(dir),
      message: 'schema/ is not in the npm package; lint and test a detector package from a repository checkout',
    });
    return null;
  }
  return loadPackage(path.resolve(dir), problems);
}

export function lint(dir: string): LintResult {
  const lines: string[] = [];
  const problems: LoadProblem[] = [];
  const pkg = loadForCommand(dir, problems);

  say(lines, '');
  say(lines, `lint ${ident(path.relative(process.cwd(), dir) || dir)}`);
  say(lines, '');

  if (!pkg) {
    for (const p of problems) {
      say(
        lines,
        '  REFUSED  ' +
          ident(p.package) +
          (p.file ? ` / ${ident(p.file)}` : '') +
          (p.rule ? ` / rule ${ident(p.rule)}` : ''),
      );
      say(lines, `           ${renderEvidence(p.message)}`);
    }
    say(lines, '');
    say(lines, `  package refused: ${problems.length} problem(s)`);
    say(lines, '');
    return { ok: false, lines };
  }

  for (const p of problems) {
    say(lines, `  warn  ${ident(p.package)}: ${renderEvidence(p.message)}`);
  }

  say(lines, `  ok    manifest  ${ident(pkg.id)}@${field(pkg.version)}  tier ${field(pkg.tier)} (computed)`);
  say(lines, `  ok    engine    ${ident(pkg.manifest.implementation.engine)}`);
  say(lines, `  ok    macros    ${Object.keys(pkg.macros).length} defined`);
  say(lines, `  ok    rules     ${pkg.rules.length} loaded, all within the limits`);

  for (const c of pkg.rules) {
    const tpN = c.rule.fixtures?.tp ? c.rule.fixtures.tp.length : 0;
    const fpN = c.rule.fixtures?.fp ? c.rule.fixtures.fp.length : 0;
    say(
      lines,
      '        ' +
        ident(c.rule.id) +
        '  ' +
        field(c.rule.category) +
        '/' +
        field(c.rule.severity) +
        '  ' +
        tpN +
        ' tp, ' +
        fpN +
        ' fp' +
        (c.singleSource
          ? '  [compiled to one pattern]'
          : c.branches
            ? `  [compiled to ${c.branches.length} patterns]`
            : '  [match tree]'),
    );
    if (flagsIgnored(c)) {
      say(
        lines,
        `  warn  ${ident(c.rule.id)}: \`flags\` on \`any_of\` or \`all_of\` is ignored in a match tree; put it on each leaf`,
      );
    }
  }

  say(lines, '');
  say(lines, '  lint passed');
  say(lines, '');
  return { ok: true, lines };
}

interface FixtureOutcome {
  fired: boolean;
  findings: EngineFinding[];
}

/** A finding shape a package fixture's `.expected.json` names. Unvalidated: each field is compared, never trusted. */
interface WantedFinding {
  category?: unknown;
  severity?: unknown;
  rule?: unknown;
  line?: unknown;
  context?: unknown;
}

function runFixture(pkg: LoadedPackage, rule: Rule, compiled: CompiledRule, fx: Fixture, mode: Mode): FixtureOutcome {
  const skips: SkipRecord[] = [];

  if (rule.on_field) {
    const entry = fx.entry || {};
    const findings = runEntryRule(compiled, entry, mode, skips, 'fixture');
    return { fired: findings.length > 0, findings };
  }

  // The engine reads regions off the real file, so the text is wrapped into a
  // document that puts it in its declared region, or the region test is decorative.
  const region = fx.region || 'prose';
  let doc = fx.text;
  if (region === 'html_comment') doc = `<!-- ${fx.text} -->`;
  else if (region === 'code' || region === 'fenced_block') doc = `\`\`\`\n${fx.text}\n\`\`\``;
  else if (region === 'table_cell') doc = fx.text.indexOf('|') === 0 ? fx.text : `| ${fx.text} |`;
  else if (region === 'list_item') doc = fx.text.indexOf('-') === 0 ? fx.text : `- ${fx.text}`;
  else if (region === 'heading') doc = `# ${fx.text}`;

  const tok = tokenize(doc);
  const opts = { tok, mode, path: 'fixture.md', macros: pkg.macros, skips };
  const findings: EngineFinding[] = [];

  const regions = rule.regions || ['prose'];
  findings.push(...runTextRule(compiled, regions, opts));

  if (rule.fenced) {
    const verdict = rule.fenced.by_mode[mode];
    if (verdict !== undefined) {
      const override =
        verdict === 'inherit'
          ? { evidencePrefix: rule.fenced.evidence_prefix }
          : {
              category: verdict.category,
              severity: verdict.severity,
              evidencePrefix: rule.fenced.evidence_prefix,
            };
      findings.push(...runTextRule(compiled, rule.fenced.regions, opts, override));
    }
  }

  return { fired: findings.length > 0, findings };
}

export function test(dir: string): LintResult {
  const lines: string[] = [];
  const problems: LoadProblem[] = [];
  const pkg = loadForCommand(dir, problems);

  say(lines, '');
  say(lines, `test ${ident(path.relative(process.cwd(), dir) || dir)}`);
  say(lines, '');

  if (!pkg) {
    for (const p of problems) {
      say(
        lines,
        '  REFUSED  ' +
          ident(p.package) +
          (p.file ? ` / ${ident(p.file)}` : '') +
          (p.rule ? ` / rule ${ident(p.rule)}` : ''),
      );
      say(lines, `           ${renderEvidence(p.message)}`);
    }
    say(lines, '');
    say(lines, '  package refused before any fixture ran');
    say(lines, '');
    return { ok: false, lines };
  }

  let pass = 0,
    fail = 0;
  let firedSomewhere = 0,
    silentSomewhere = 0;

  for (const compiled of pkg.rules) {
    const rule = compiled.rule;
    const fixtures = rule.fixtures || { tp: [], fp: [] };
    let anyTp = false,
      anyFp = false;

    for (const fx of fixtures.tp || []) {
      const mode: Mode = fx.mode || 'balanced';
      const r = runFixture(pkg, rule, compiled, fx, mode);
      const want = fx.expect;
      let okCase = r.fired === want.fires;
      let detail = '';

      if (okCase && want.fires) {
        anyTp = true;
        if (want.severity && r.findings[0].severity !== want.severity) {
          okCase = false;
          detail = `severity ${field(r.findings[0].severity)}, expected ${field(want.severity)}`;
        }
        if (okCase && want.category && r.findings[0].category !== want.category) {
          okCase = false;
          detail = `category ${field(r.findings[0].category)}, expected ${field(want.category)}`;
        }
        if (okCase && want.contexts) {
          const got = r.findings[0].context ? [r.findings[0].context] : [];
          for (const c of want.contexts) {
            if (got.indexOf(c) === -1) {
              okCase = false;
              detail = `context ${field(got.join(',') || 'none')}, expected ${field(c)}`;
            }
          }
        }
      } else if (!okCase) {
        detail = r.fired ? 'fired, expected silence' : 'did not fire';
      }

      if (okCase) {
        pass++;
        say(lines, `  ok    ${ident(rule.id)} tp  ${renderEvidence(fx.text.slice(0, 60))}`);
      } else {
        fail++;
        say(lines, `  FAIL  ${ident(rule.id)} tp  ${renderEvidence(fx.text.slice(0, 60))}  -- ${detail}`);
      }
    }

    for (const fx of fixtures.fp || []) {
      const mode: Mode = fx.mode || 'balanced';
      const r = runFixture(pkg, rule, compiled, fx, mode);
      const want = fx.expect;
      const okCase = r.fired === want.fires;
      if (!want.fires && okCase) anyFp = true;
      if (okCase) {
        pass++;
        say(lines, `  ok    ${ident(rule.id)} fp  ${renderEvidence(fx.text.slice(0, 60))}`);
      } else {
        fail++;
        say(
          lines,
          '  FAIL  ' +
            ident(rule.id) +
            ' fp  ' +
            renderEvidence(fx.text.slice(0, 60)) +
            '  -- ' +
            (r.fired ? 'fired, expected silence' : 'did not fire'),
        );
      }
    }

    // The gate. A rule that fires on nothing, or is never silent, has not been
    // shown to work in either direction.
    if (anyTp) firedSomewhere++;
    else {
      fail++;
      say(
        lines,
        '  FAIL  ' +
          ident(rule.id) +
          '  no true-positive fixture fires; a rule with no positive fixture ships on a claim',
      );
    }
    if (anyFp) silentSomewhere++;
    else {
      fail++;
      say(
        lines,
        `  FAIL  ${ident(rule.id)}  no false-positive fixture is silent; a rule that never declines is not a rule`,
      );
    }
  }

  // ── package fixtures: whole files, with an expected-findings JSON ────────
  //
  // These test the package against a real-shaped file, and are evaluated, not
  // merely counted. A negative fixture also states `must_not_contain`, or it
  // would pass if the rules stopped firing altogether.
  const fxRoot = path.join(path.resolve(dir), 'fixtures');
  let pkgCases = 0;

  const runWholeFile = (file: string, mode: Mode): EngineFinding[] => {
    const found: EngineFinding[] = [];
    const skips: SkipRecord[] = [];
    if (/\.json$/.test(file)) {
      const inv: { mcp_servers?: EntryRecord[] } = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const entry of inv.mcp_servers || []) {
        for (const compiled of pkg.rules) {
          if (!compiled.rule.on_field) continue;
          found.push(...runEntryRule(compiled, entry, mode, skips, file));
        }
      }
      return found;
    }
    const raw = fs.readFileSync(file, 'utf8');
    const tok = tokenize(raw);
    const opts = { tok, mode, path: file, macros: pkg.macros, skips };
    for (const compiled of pkg.rules) {
      if (compiled.rule.on_field) continue;
      found.push(...runTextRule(compiled, compiled.rule.regions || ['prose'], opts));
    }
    for (const compiled of pkg.rules) {
      const fenced = compiled.rule.fenced;
      if (!fenced) continue;
      const verdict = fenced.by_mode[mode];
      if (verdict === undefined) continue;
      const override =
        verdict === 'inherit'
          ? { evidencePrefix: fenced.evidence_prefix }
          : {
              category: verdict.category,
              severity: verdict.severity,
              evidencePrefix: fenced.evidence_prefix,
            };
      found.push(...runTextRule(compiled, fenced.regions, opts, override));
    }
    return found;
  };

  const matches = (f: EngineFinding, want: WantedFinding): boolean =>
    (want.category === undefined || f.category === want.category) &&
    (want.severity === undefined || f.severity === want.severity) &&
    (want.rule === undefined || f.rule === want.rule) &&
    (want.line === undefined || f.line === want.line) &&
    (want.context === undefined || f.context === want.context);

  const shape = (w: WantedFinding) => JSON.stringify(w);
  const invalidJson = (rel: string, e: SyntaxError) => {
    fail++;
    say(lines, `  FAIL  ${ident(rel)}  is not valid JSON: ${renderEvidence(e.message)}`);
  };

  for (const side of ['tp', 'fp']) {
    const sideDir = path.join(fxRoot, side);
    if (!fs.existsSync(sideDir)) continue;
    for (const n of fs.readdirSync(sideDir).sort()) {
      if (!/\.expected\.json$/.test(n)) continue;
      let spec: { policy?: unknown; expected?: WantedFinding[]; must_not_contain?: WantedFinding[] };
      try {
        spec = JSON.parse(fs.readFileSync(path.join(sideDir, n), 'utf8'));
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        invalidJson(`${side}/${n}`, e);
        continue;
      }
      const subject = n.replace(/\.expected\.json$/, '');
      const candidates = fs
        .readdirSync(sideDir)
        .filter((f) => f.indexOf(subject) === 0 && !/\.expected\.json$/.test(f));
      if (!candidates.length) {
        fail++;
        say(lines, `  FAIL  ${ident(`${side}/${n}`)}  expected-findings JSON with no subject file beside it`);
        continue;
      }
      pkgCases++;
      const file = path.join(sideDir, candidates[0]);
      const mode: Mode = spec.policy === 'strict' ? 'strict' : 'balanced';
      let found: EngineFinding[];
      try {
        found = runWholeFile(file, mode);
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        invalidJson(`${side}/${candidates[0]}`, e);
        continue;
      }

      let caseOk = true;
      for (const want of spec.expected || []) {
        if (!found.some((f) => matches(f, want))) {
          caseOk = false;
          say(
            lines,
            `  FAIL  ${ident(`${side}/${candidates[0]}`)}  expected but absent: ${renderEvidence(shape(want))}`,
          );
        }
      }
      for (const forbidden of spec.must_not_contain || []) {
        const hit = found.find((f) => matches(f, forbidden));
        if (hit) {
          caseOk = false;
          say(
            lines,
            '  FAIL  ' +
              ident(`${side}/${candidates[0]}`) +
              '  forbidden shape present: ' +
              renderEvidence(shape(forbidden)) +
              ' matched ' +
              ident(hit.rule) +
              ' at line ' +
              hit.line,
          );
        }
      }
      if (caseOk) {
        pass++;
        say(
          lines,
          '  ok    ' +
            ident(`${side}/${candidates[0]}`) +
            '  ' +
            found.length +
            ' finding(s), ' +
            (spec.expected || []).length +
            ' expected, ' +
            (spec.must_not_contain || []).length +
            ' forbidden shape(s) absent',
        );
      } else {
        fail++;
      }
    }
  }

  say(lines, '');
  say(lines, `  package fixtures: ${pkgCases} whole-file case(s) present and paired`);
  say(
    lines,
    '  gate: ' +
      firedSomewhere +
      '/' +
      pkg.rules.length +
      ' rules fire on >=1 tp, ' +
      silentSomewhere +
      '/' +
      pkg.rules.length +
      ' are silent on >=1 fp',
  );
  say(lines, `  ${pass}/${pass + fail} fixture case(s) passed`);
  say(lines, '');
  return { ok: fail === 0, lines };
}

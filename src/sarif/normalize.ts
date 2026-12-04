import {
  QUOTED_CONTEXT_LABEL,
  type Finding as SurfaceFinding,
  type Severity as SurfaceSeverity,
} from '../surfaces/types';
import type { UnifiedFinding } from '../deduplicator';
import { detailsField, type FindingDetails } from '../finding-details';
import { renderField, escapeControls } from '../render-safe';
import { isAuditClass } from '../verdict';
import { KNOWN_MALICIOUS_CATEGORY } from '../package-denylist';
import { aiAnalyzeRule, analyzeRule, type RuleDoc, surfacesRule, unmappedRule } from './rules';
import { AI_ANALYZE_TOOL } from '../ai-analyze-categories';
import { idFile } from '../deduplicator';
import { place, type Roots } from './uri';

export type Command = 'surfaces' | 'analyze' | 'ai_analyze';

export function sentenceCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
/** `analyze` adds `low`. */
export type Severity = SurfaceSeverity | 'low';

/**
 * One finding, command-neutral. The only place that knows the shape of either
 * command's finding; `emit.ts` works from rows alone.
 *
 * `message` is composed here from our own text and rendered-safe facts. No
 * field of either finding type that can hold matched text (`evidence`,
 * `message`, `details` blobs) is read.
 */
export interface Row {
  category: string;
  rule: RuleDoc;
  severity: Severity;
  /** Every location carrying this finding; one SARIF result each. Empty when the finding has none. */
  paths: string[];
  line?: number;
  endLine?: number;
  glanceId: string;
  /**
   * What tells this finding apart from others of its rule at the same path, in
   * our `primaryLocationLineHash`. Never message text, severity or an absolute
   * prefix (ADR 0013).
   */
  key: string;
  message: string;
  properties: Record<string, unknown>;
}

function lineOf(n: unknown): number | undefined {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : undefined;
}

/**
 * The rule for a surfaces category. `surfaces` emits only its own categories;
 * anything else gets a rendered-safe placeholder rule rather than none.
 */
function surfaceRule(category: string): { category: string; rule: RuleDoc } {
  const rule = surfacesRule(category);
  if (rule) return { category, rule };
  const safe = renderField(category, 200);
  return { category: safe, rule: unmappedRule(safe) };
}

export function surfaceRow(f: SurfaceFinding): Row {
  const { category, rule } = surfaceRule(f.category);
  const parts = [`${rule.name}.`];
  const label = f.context ? QUOTED_CONTEXT_LABEL[f.context] : undefined;
  if (label) parts.push(`${sentenceCase(label)}; downgraded.`);
  if (f.entries && f.entries > 1) {
    const lines = (f.entry_lines || []).filter((l) => Number.isInteger(l) && l > 0);
    parts.push(
      `${f.entries} hook entries in this file${lines.length ? `, at line${lines.length === 1 ? '' : 's'} ${lines.join(', ')}` : ''}.`,
    );
  }
  const others = (f.occurrences || 1) - 1;
  if (others > 0) parts.push(`Same content at ${others} other location${others === 1 ? '' : 's'}.`);
  const line = lineOf(f.line);
  const endLine = line !== undefined ? lineOf(f.end_line) : undefined;
  return {
    category,
    rule,
    severity: f.severity,
    paths: [f.path, ...(f.also_in || [])].filter(Boolean),
    line,
    endLine: line !== undefined && endLine !== undefined && endLine > line ? endLine : undefined,
    glanceId: renderField(f.id, 64),
    // The id is over category, evidence and the file's content or place; never
    // severity, context or message (ADR 0005, ADR 0013).
    key: renderField(f.id, 64),
    message: parts.join(' '),
    properties: {
      'glance/id': renderField(f.id, 64),
      'glance/severity': f.severity,
      'glance/surface': f.surface,
      ...(f.context ? { 'glance/context': f.context } : {}),
      ...(f.occurrences && f.occurrences > 1 ? { 'glance/occurrences': f.occurrences } : {}),
      ...(f.entries && f.entries > 1 ? { 'glance/entries': f.entries } : {}),
    },
  };
}

/** Advisory ids from npm audit `via` objects (GHSA from the URL, else the numeric source) or pip-audit `id`. */
function advisoryIds(details: FindingDetails | undefined): string[] {
  const ids: string[] = [];
  const via = detailsField(details, 'via');
  for (const v of Array.isArray(via) ? via : []) {
    if (!v || typeof v !== 'object') continue;
    const ghsa = String(v.url || '').match(/GHSA(?:-[0-9a-z]{4}){3}/i);
    if (ghsa) ids.push(ghsa[0]);
    else if (v.source !== undefined) ids.push(String(v.source));
  }
  const id = detailsField(details, 'id');
  if (id) ids.push(String(id));
  return [...new Set(ids.map((i) => renderField(i, 40)))].sort();
}

function analyzeFacts(f: UnifiedFinding): string[] {
  const d = f.details;
  if (f.category === 'vulnerable_dependency' || (f.tools || []).includes('pip-audit')) {
    // pip-audit names the installed version; npm audit only an affected range, which is not one.
    const version = detailsField(d, 'version');
    const ids = advisoryIds(d);
    const pkg = [renderField(detailsField(d, 'name'), 80), version ? renderField(version, 40) : '']
      .filter(Boolean)
      .join(' ');
    return [`${pkg}${ids.length ? `: ${ids.join(', ')}` : ''}.`];
  }
  if (f.category === KNOWN_MALICIOUS_CATEGORY) {
    return [
      `${renderField(detailsField(d, 'name'), 80)} matches the denylist (${renderField(detailsField(d, 'source'), 80)}).`,
    ];
  }
  return [];
}

/**
 * The JSON id's file part is relative to the report's `dir`, so the SARIF id
 * swaps it for the path relative to the source root (or `~`). It equals the
 * `--json` id of a scan run from the source root.
 */
export function analyzeRow(f: UnifiedFinding, roots: Roots): Row {
  const known = ((f.tools || []).includes(AI_ANALYZE_TOOL) ? aiAnalyzeRule : analyzeRule)(f.category);
  const category = known ? f.category : renderField(f.category, 200);
  const rule = known || unmappedRule(category);
  const rules = (f.rules || []).map((r) => renderField(r, 80));
  const parts = [`${rule.name}.`, ...analyzeFacts(f)];
  if (rules.length) parts.push(`Rules: ${rules.join(', ')}.`);
  const file = f.file && f.file !== 'unknown' ? f.file : '';
  const line = lineOf(f.line);
  // `:<line>` or `::<package or rule>`, what follows the file in the JSON id.
  // The file part is percent-encoded, so the first `:` ends it.
  const colon = f.id.indexOf(':');
  const rest = file && colon > 0 ? f.id.slice(colon) : undefined;
  const id = escapeControls(rest !== undefined ? idFile(place(file, roots).rel) + rest : f.id);
  return {
    category,
    rule,
    severity: String(f.severity).toLowerCase() as Severity,
    paths: file ? [file] : [],
    line,
    glanceId: id,
    // Our hash adds the rule id and the path, so the key is the line or what
    // tells the finding apart in its file.
    key: line !== undefined ? `line:${line}` : (rest ?? f.id).replace(/^::/, ''),
    message: parts.join(' '),
    properties: {
      'glance/id': id,
      'glance/severity': f.severity,
      'glance/tools': (f.tools || []).map((t) => renderField(t)),
      'glance/rules': rules,
      'glance/categories': (f.categories || []).map((c) => renderField(c, 200)),
      'glance/audit': isAuditClass(f),
    },
  };
}

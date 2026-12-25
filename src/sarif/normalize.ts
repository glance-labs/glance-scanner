import {
  QUOTED_CONTEXT_LABEL,
  type Finding as SurfaceFinding,
  type Severity as SurfaceSeverity,
} from '../surfaces/types';
import { idFile, type UnifiedFinding } from '../ai-analyze-check';
import { renderField, escapeControls } from '../render-safe';
import { aiAnalyzeRule, type RuleDoc, surfacesRule, unmappedRule } from './rules';
import { place, type Roots } from './uri';

export type Command = 'surfaces' | 'ai_analyze';

export function sentenceCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
/** `ai_analyze` adds `low`. */
export type Severity = SurfaceSeverity | 'low';

/**
 * One finding, report-neutral: `emit.ts` works from rows alone. `message` is our
 * own text and rendered-safe facts. No field that can hold matched text
 * (`evidence`, `message`, `details` blobs) is read.
 */
export interface Row {
  /** The part of the SARIF rule id after the command: a surfaces rule id, or an `ai_analyze` category. */
  name: string;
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
 * The SARIF rule for a surfaces rule id. `surfaces` emits only its own rules;
 * anything else gets a rendered-safe placeholder rule rather than none.
 */
function surfaceRule(id: string): { name: string; rule: RuleDoc } {
  const rule = surfacesRule(id);
  if (rule) return { name: id, rule };
  const safe = renderField(id, 200);
  return { name: safe, rule: unmappedRule(safe, 'Rule') };
}

export function surfaceRow(f: SurfaceFinding): Row {
  const { name, rule } = surfaceRule(f.rule);
  const parts = [`${rule.name}.`];
  const contexts = (f.contexts || []).filter((c) => Object.hasOwn(QUOTED_CONTEXT_LABEL, c));
  for (const c of contexts) parts.push(`${sentenceCase(QUOTED_CONTEXT_LABEL[c])}; downgraded.`);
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
    name,
    rule,
    severity: f.severity,
    paths: [f.path, ...(f.also_in || [])].filter(Boolean),
    line,
    endLine: line !== undefined && endLine !== undefined && endLine > line ? endLine : undefined,
    glanceId: renderField(f.id, 64),
    // The id is over rule, evidence and the file's content or place; never
    // severity, contexts or message (ADR 0005, ADR 0013).
    key: renderField(f.id, 64),
    message: parts.join(' '),
    properties: {
      'glance/id': renderField(f.id, 64),
      'glance/rule': renderField(f.rule, 200),
      'glance/severity': f.severity,
      'glance/surface': f.surface,
      ...(contexts.length ? { 'glance/contexts': contexts } : {}),
      ...(f.occurrences && f.occurrences > 1 ? { 'glance/occurrences': f.occurrences } : {}),
      ...(f.entries && f.entries > 1 ? { 'glance/entries': f.entries } : {}),
    },
  };
}

/**
 * The JSON id's file part is relative to the report's `dir`, so the SARIF id
 * swaps it for the path relative to the source root (or `~`).
 */
export function aiAnalyzeRow(f: UnifiedFinding, roots: Roots): Row {
  const known = aiAnalyzeRule(f.category);
  const category = known ? f.category : renderField(f.category, 200);
  const rule = known || unmappedRule(category, 'Category');
  const rules = (f.rules || []).map((r) => renderField(r, 80));
  const parts = [`${rule.name}.`];
  if (rules.length) parts.push(`Rules: ${rules.join(', ')}.`);
  const file = f.file && f.file !== 'unknown' ? f.file : '';
  const line = lineOf(f.line);
  // `:<line>` or `::<package or rule>`, what follows the file in the JSON id.
  // The file part is percent-encoded, so the first `:` ends it.
  const colon = f.id.indexOf(':');
  const rest = file && colon > 0 ? f.id.slice(colon) : undefined;
  const id = escapeControls(rest !== undefined ? idFile(place(file, roots).rel) + rest : f.id);
  return {
    name: category,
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
    },
  };
}

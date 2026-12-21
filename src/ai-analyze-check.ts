/**
 * Checks a report the experimental `scanner-ai-analyze` skill wrote, and holds
 * the report's schema. It refuses anything that drifts from the schema, so
 * `toSarif` can trust what it is given. No model runs here.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderField, renderMessage, renderPath } from './render-safe';
import { isOutside, toRepoRelative } from './finding-paths';
import { AI_ANALYZE_CATEGORIES, AI_ANALYZE_TOOL } from './ai-analyze-categories';

export const AI_ANALYZE_ENGINE = 'ai_analyze (experimental)';

/** An ai_analyze finding's severities, most severe first. */
export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;

/** One finding of an ai_analyze report: one place in a file. */
export interface UnifiedFinding {
  id: string;
  file: string;
  line?: number;
  severity: (typeof SEVERITIES)[number];
  category: string;
  message: string;
  tools: string[];
  /** The category ids, as `categories`. */
  rules: string[];
  /** Every category found here. More than one means genuinely distinct problems. */
  categories: string[];
  /** One entry per category, in order. */
  sources: FindingSource[];
  /** Any JSON the agent adds; nothing here reads it. */
  details?: unknown;
}

/** One category of a finding, with its own severity. */
export interface FindingSource {
  tool: string;
  rule: string;
  severity: string;
}

/** The engine line of a report: the skill names itself once. */
export interface EngineRun {
  name: string;
  ran: boolean;
  findings: number;
}

/** The keys of a report, sorted. */
const REPORT_KEYS: readonly string[] = [
  'dir',
  'engines',
  'findings',
  'incomplete',
  'network',
  'skipped_dirs',
  'summary',
  'unscanned_dirs',
];

/** The keys of a finding, and those it may add. */
const FINDING_KEYS: readonly string[] = [
  'categories',
  'category',
  'file',
  'id',
  'line',
  'message',
  'rules',
  'severity',
  'sources',
  'tools',
] satisfies (keyof UnifiedFinding)[];
const OPTIONAL_FINDING_KEYS: readonly string[] = ['details'] satisfies (keyof UnifiedFinding)[];

/** The file part of a finding id: percent-encoded, with `/` for either separator. `src/sarif` swaps it for a root-relative one. */
export function idFile(file: string): string {
  return encodeURIComponent(file.replace(/\\/g, '/'));
}

/** The `summary` a report must carry for its findings. */
function summaryOf(findings: UnifiedFinding[]) {
  const summary = { total: findings.length, critical: 0, high: 0, medium: 0, low: 0, tools_covered: [] as string[] };
  for (const f of findings) summary[f.severity.toLowerCase() as 'critical' | 'high' | 'medium' | 'low']++;
  summary.tools_covered = [...new Set(findings.flatMap((f) => f.tools))].sort();
  return summary;
}

const CATEGORY_ORDER = AI_ANALYZE_CATEGORIES.map((c) => c.id);
const CATEGORY_IDS = new Set(CATEGORY_ORDER);

export interface AiReport {
  dir: string;
  findings: UnifiedFinding[];
  engines: EngineRun[];
  incomplete: string[];
  skipped_dirs: string[];
}

export type CheckResult = { ok: true; report: AiReport } | { ok: false; errors: string[] };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameKeys = (o: Record<string, unknown>, keys: readonly string[]) => sameJson(Object.keys(o).sort(), keys);
const isSeverity = (v: unknown) => SEVERITIES.some((s) => s === v);
/** A list of agent-written strings, escaped for stderr. */
const renderList = (xs: string[]) => `[${xs.map((x) => renderField(x, 60)).join(', ')}]`;

/** The real path of a regular file inside `dir`, or why `file` is not one. Realpath, so a symlink out is refused. */
function realFileInDir(dir: string, file: string): { realFile: string } | string {
  let realFile: string;
  try {
    realFile = fs.realpathSync(path.join(dir, file));
    if (!fs.statSync(realFile).isFile()) return `${renderPath(file)} is not a regular file`;
  } catch {
    return `${renderPath(file)} does not exist under dir`;
  }
  if (isOutside(path.relative(dir, realFile))) return `${renderPath(file)} resolves outside dir`;
  return { realFile };
}

/** The real path of `file`, which must be written relative to `dir` with no `./` or `..`, or why it is not. */
function asFindingFile(dir: string, file: string): { realFile: string } | string {
  const norm = toRepoRelative(path.join(dir, file), dir).replace(/\\/g, '/');
  if (norm !== file) return `file must be written ${renderPath(norm)}, relative to dir and inside it`;
  return realFileInDir(dir, file);
}

/** A `file not read` path: a regular file, relative to dir as a finding's `file` is, or absolute and outside dir. Never read. */
function isNotReadPath(dir: string, file: string): boolean {
  // Controls only, so `C:\x` passes. A leading `//` or `\\` is UNC, which Windows
  // fetches over SMB, so it is refused before any stat.
  if (renderMessage(file) !== file || /^[\\/]{2}/.test(file)) return false;
  if (path.isAbsolute(file)) {
    // Normalized, and outside dir both as written and once resolved, so one file has one spelling.
    if (path.resolve(file) !== file || !isOutside(path.relative(dir, file))) return false;
    try {
      return isOutside(path.relative(dir, fs.realpathSync(file))) && fs.statSync(file).isFile();
    } catch {
      return false;
    }
  }
  return typeof asFindingFile(dir, file) !== 'string';
}

function checkFinding(f: unknown, at: string, dir: string, errors: string[]): void {
  const keys = isObject(f) ? Object.keys(f) : [];
  const known = (k: string) => FINDING_KEYS.includes(k) || OPTIONAL_FINDING_KEYS.includes(k);
  if (!isObject(f) || !FINDING_KEYS.every((k) => keys.includes(k)) || !keys.every(known)) {
    errors.push(`${at}: needs the keys ${FINDING_KEYS.join(', ')}, and may add ${OPTIONAL_FINDING_KEYS.join(', ')}`);
    return;
  }
  const bad = (m: string): void => {
    errors.push(`${at}: ${m}`);
  };
  if (!CATEGORY_IDS.has(String(f.category))) bad(`unknown category ${renderField(f.category, 60)}`);
  const cats = isStrings(f.categories) ? f.categories : [];
  if (
    !cats.length ||
    !cats.includes(String(f.category)) ||
    !cats.every((c) => CATEGORY_IDS.has(c)) ||
    new Set(cats).size !== cats.length
  )
    bad('categories must list category and other known category ids, each once');
  // SARIF prints `rules`, so they are category ids, never the model's words (ADR 0013).
  if (!sameJson(f.rules, cats)) bad(`rules must be ${renderList(cats)}, as categories`);
  if (
    !Array.isArray(f.sources) ||
    f.sources.length !== cats.length ||
    f.sources.some(
      (s, i) =>
        !isObject(s) ||
        !sameKeys(s, ['rule', 'severity', 'tool']) ||
        s.tool !== AI_ANALYZE_TOOL ||
        s.rule !== cats[i] ||
        !isSeverity(s.severity),
    )
  )
    bad(
      `sources must be one { tool: "${AI_ANALYZE_TOOL}", rule, severity } per category, in order: rule ${renderList(cats)}, each with its severity`,
    );
  else {
    // The finding takes the most severe source, and on a tie the category first in the
    // skill's tables, which list AI_ANALYZE_CATEGORIES in order.
    const top = Math.min(...f.sources.map((s) => SEVERITIES.indexOf(s.severity)));
    const lead = f.sources
      .filter((s) => SEVERITIES.indexOf(s.severity) === top)
      .map((s) => s.rule)
      .sort((a, b) => CATEGORY_ORDER.indexOf(a) - CATEGORY_ORDER.indexOf(b))[0];
    if (f.severity !== SEVERITIES[top] || f.category !== lead)
      bad(
        `category and severity must be ${renderField(lead, 60)} and ${SEVERITIES[top]}: the most severe source, first in table order on a tie`,
      );
  }
  if (!sameJson(f.tools, [AI_ANALYZE_TOOL])) bad(`tools must be ["${AI_ANALYZE_TOOL}"]`);
  if (typeof f.message !== 'string' || !f.message.trim()) bad('message must be a non-empty string');
  if (typeof f.file !== 'string' || !f.file || path.isAbsolute(f.file)) {
    bad('file must be relative to dir');
    return;
  }
  const found = asFindingFile(dir, f.file);
  if (typeof found === 'string') {
    bad(found);
    return;
  }
  const text = fs.readFileSync(found.realFile, 'utf8');
  // A trailing newline ends the last line; it does not start another.
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  if (!Number.isInteger(f.line) || (f.line as number) < 1 || (f.line as number) > lines) {
    bad(`line must be a whole number from 1 to ${lines}`);
    return;
  }
  const id = `${idFile(f.file)}:${f.line}`;
  if (f.id !== id) bad(`id must be ${id}`);
}

/** Every way `input` differs from the report schema, or the typed report. */
export function checkReport(input: unknown): CheckResult {
  if (!isObject(input) || !sameKeys(input, REPORT_KEYS))
    return { ok: false, errors: [`the report needs exactly the keys ${REPORT_KEYS.join(', ')}`] };
  const errors: string[] = [];
  const dir = input.dir;
  let realDir = '';
  try {
    realDir = fs.realpathSync(String(dir));
    if (realDir !== dir) errors.push(`dir must be written ${renderPath(realDir)}`);
  } catch {
    errors.push(`dir ${renderPath(dir)} does not exist`);
  }
  for (const k of ['incomplete', 'skipped_dirs', 'unscanned_dirs'])
    if (!isStrings(input[k])) errors.push(`${k} must be a list of strings`);
  if (!Array.isArray(input.network) || input.network.length) errors.push('network must be []');
  const findings = Array.isArray(input.findings) ? input.findings : [];
  if (!Array.isArray(input.findings)) errors.push('findings must be a list');
  if (errors.length) return { ok: false, errors };

  // Triage matches a `file not read` path to a finding's `file`, so a path inside dir
  // takes that same form; an absolute path names a file outside dir.
  for (const [i, entry] of (input.incomplete as string[]).entries()) {
    const m = entry.match(/^(category not checked|file not read): (.+)$/);
    const valid = !!m && (m[1] === 'category not checked' ? CATEGORY_IDS.has(m[2]) : isNotReadPath(realDir, m[2]));
    if (!valid)
      errors.push(
        `incomplete[${i}] must be "category not checked: <category id>" or "file not read: <path>", the path as a finding's file is written, or absolute for a file outside dir`,
      );
  }
  for (const [i, f] of findings.entries()) checkFinding(f, `findings[${i}]`, realDir, errors);
  const ids = findings.map((f) => f.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup)
    errors.push(
      `id ${renderField(dup, 200)} appears twice: one place is one finding, with every category in categories`,
    );

  // The summary needs well-formed findings.
  if (errors.length) return { ok: false, errors };
  const summary = summaryOf(findings as UnifiedFinding[]);
  if (!sameJson(input.summary, summary)) errors.push(`summary must be ${JSON.stringify(summary)}`);
  const engines = [{ name: AI_ANALYZE_ENGINE, ran: true, findings: findings.length }];
  if (!sameJson(input.engines, engines)) errors.push(`engines must be ${JSON.stringify(engines)}`);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    report: {
      dir: realDir,
      findings: findings as UnifiedFinding[],
      engines: engines as EngineRun[],
      incomplete: input.incomplete as string[],
      skipped_dirs: input.skipped_dirs as string[],
    },
  };
}

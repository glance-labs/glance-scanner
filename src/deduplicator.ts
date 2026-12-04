import type { ToolFinding } from './tools-orchestrator';
import { detailsField, type FindingDetails } from './finding-details';
import { severityRank } from './severity';
import { toRepoRelative } from './finding-paths';

/** analyze's finding severities, most severe first. */
export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;

export interface UnifiedFinding {
  id: string;
  file: string;
  line?: number;
  severity: (typeof SEVERITIES)[number];
  category: string;
  message: string;
  tools: string[];
  /** Every rule that fired at this file and line, most specific name available. */
  rules: string[];
  /** Every taxonomy id contributed here. More than one means genuinely distinct problems. */
  categories: string[];
  /** One entry per engine finding folded in here, never merged, so two hits on one line stay two. */
  sources: FindingSource[];
  details?: FindingDetails;
}

/** The keys of an `analyze --json --path` report, sorted; a test pins them to a real run. */
export const ANALYZE_REPORT_KEYS: readonly string[] = [
  'dir',
  'engines',
  'findings',
  'incomplete',
  'network',
  'skipped_dirs',
  'summary',
  'unscanned_dirs',
];

/** The keys of an `analyze --json` finding, and those it adds when an engine supplies them; a test pins them to a real run. */
export const FINDING_KEYS: readonly string[] = [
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
export const OPTIONAL_FINDING_KEYS: readonly string[] = ['details'] satisfies (keyof UnifiedFinding)[];

/** The counts and findings at the heart of an analyze report. */
export interface FindingsReport {
  summary: {
    total: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
    tools_covered: string[];
  };
  findings: UnifiedFinding[];
}

/** An engine finding behind a unified one, in the engine's own terms. */
export interface FindingSource {
  tool: string;
  /** The engine's rule id, e.g. bandit `B101`, pylint `undefined-variable`, a semgrep check id. */
  rule: string;
  /** The engine's own severity, unmapped, or `none` when the engine has no severity. */
  severity: string;
}

/**
 * A finding's id: `<file>:<line>`, or `<file>::<discriminator>` with no line,
 * such as `src%2Fa-b.js:3`. `file` is percent-encoded with `/` for either
 * separator, so similar names stay apart and a Windows path gives the same id;
 * callers pass a lossless discriminator. Without the file, two files hit at the
 * same line would collide and one would be silently dropped.
 */
function findingId(file: string, line: number | undefined, discriminator: string): string {
  const filePart = idFile(file || 'unknown');

  // A place in a file is one finding. Two semgrep rules firing on the same
  // `res.send('<h1>' + req.query.q + '</h1>')` are two descriptions of one
  // problem, and counting them twice inflates every total on a real repo.
  if (line) return `${filePart}:${line}`;
  return `${filePart}::${discriminator}`;
}

/** The file part of a finding id. `src/sarif` swaps it for a root-relative one. */
export function idFile(file: string): string {
  return encodeURIComponent(file.replace(/\\/g, '/'));
}

/**
 * What tells a tool finding with no line apart from others in its file. A
 * dependency hit keys on `category:name`, plus pip-audit's advisory id (one
 * finding per advisory, where npm audit gives one per package); anything else on
 * its rule. Never the message, which can be edited upstream: an id is a public
 * contract (ADR 0013). Parts are percent-encoded so `lodash.merge` and
 * `lodash-merge` stay apart.
 */
export function toolDiscriminator(f: { tool?: string; category?: string; details?: FindingDetails }): string {
  const name = detailsField(f.details, 'name');
  const id = detailsField(f.details, 'id');
  const parts =
    typeof name === 'string' && name
      ? [f.category || f.tool, name, f.tool === 'pip-audit' && id ? String(id) : '']
      : [detailsField(f.details, 'check_id') || f.category || f.tool];
  return parts
    .filter(Boolean)
    .map((p) => encodeURIComponent(String(p)))
    .join(':');
}

export class FindingsDeduplicator {
  /**
   * Merge tool findings so each place in a file is one finding. An id's file part is
   * relative to `idRoot`, the report's `dir`, so no checkout path is in it; `file` stays as typed.
   */
  deduplicate(toolFindings: ToolFinding[], idRoot?: string): UnifiedFinding[] {
    const unified: Map<string, UnifiedFinding> = new Map();

    for (const finding of toolFindings) {
      const idPath = idRoot ? toRepoRelative(finding.file, idRoot) : finding.file;
      const key = findingId(idPath, finding.line, toolDiscriminator(finding));
      const source = {
        tool: finding.tool,
        rule: String(finding.engineRule || this.ruleName(finding)),
        severity: String(finding.engineSeverity || 'none'),
      };
      const held = unified.get(key);
      if (!held) {
        unified.set(key, {
          id: key,
          file: finding.file,
          line: finding.line,
          severity: this.mapSeverity(finding.severity),
          // Engines that classify (semgrep, npm audit) supply a taxonomy id;
          // the Python tools fall back to the tool name.
          category: finding.category || finding.tool,
          message: finding.message,
          tools: [finding.tool],
          rules: [this.ruleName(finding)].filter(Boolean),
          categories: [finding.category || finding.tool].filter(Boolean),
          sources: [source],
          details: finding.details,
        });
      } else {
        this.fold(held, {
          tool: finding.tool,
          rule: this.ruleName(finding),
          category: finding.category || finding.tool,
          severity: this.mapSeverity(finding.severity),
          message: finding.message,
          source,
          details: finding.details,
        });
      }
    }

    return Array.from(unified.values()).sort((a, b) => {
      const bySeverity = severityRank(b.severity) - severityRank(a.severity);
      if (bySeverity !== 0) return bySeverity;
      return (a.line || 0) - (b.line || 0);
    });
  }

  /**
   * Fold a second finding into one already held at this file and line. The most
   * severe supplies severity, category, message and details; every contributor stays
   * named in `rules`, `categories` and `sources`, so a distinct problem stays visible.
   */
  private fold(
    existing: UnifiedFinding,
    incoming: {
      tool: string;
      rule: string;
      category: string;
      severity: UnifiedFinding['severity'];
      message: string;
      source: FindingSource;
      details?: UnifiedFinding['details'];
    },
  ): void {
    existing.sources.push(incoming.source);
    if (!existing.tools.includes(incoming.tool)) existing.tools.push(incoming.tool);
    if (incoming.rule && !existing.rules.includes(incoming.rule)) existing.rules.push(incoming.rule);
    if (incoming.category && !existing.categories.includes(incoming.category)) {
      existing.categories.push(incoming.category);
    }

    if (severityRank(incoming.severity) > severityRank(existing.severity)) {
      existing.severity = incoming.severity;
      existing.category = incoming.category || existing.category;
      existing.message = incoming.message || existing.message;
      existing.details = incoming.details;
    }
  }

  /** The rule that produced a finding, by the most specific name available. */
  private ruleName(f: { details?: FindingDetails; category?: string; tool?: string }): string {
    return String(detailsField(f.details, 'check_id') || f.category || f.tool || '').trim();
  }

  private mapSeverity(severity: string): 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' {
    if (!severity) return 'MEDIUM';
    const map: Record<string, 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'> = {
      CRITICAL: 'CRITICAL',
      HIGH: 'HIGH',
      MEDIUM: 'MEDIUM',
      LOW: 'LOW',
      ERROR: 'HIGH',
      WARNING: 'MEDIUM',
      NOTICE: 'LOW',
    };
    return map[severity.toUpperCase()] || 'MEDIUM';
  }

  generateReport(unifiedFindings: UnifiedFinding[]): FindingsReport {
    const toolsCovered = new Set<string>();
    const summary = {
      total: unifiedFindings.length,
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      tools_covered: [] as string[],
    };

    for (const finding of unifiedFindings) {
      summary[finding.severity.toLowerCase() as 'critical' | 'high' | 'medium' | 'low']++;
      for (const t of finding.tools) toolsCovered.add(t);
    }

    summary.tools_covered = Array.from(toolsCovered).sort();

    return { summary, findings: unifiedFindings };
  }

  generateJSON(report: unknown): string {
    return JSON.stringify(report, null, 2);
  }
}

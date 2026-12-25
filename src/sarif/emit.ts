import { createHash } from 'node:crypto';
import type * as Sarif from 'sarif';
import type { Command, Row, Severity } from './normalize';
import { fileUri, place, type Roots, SRCROOT } from './uri';
import { deprecatedIdsFor, type RuleDoc, ruleId } from './rules';
import { severityRank } from '../severity';

/** GitHub rejects a whole upload over this many results in one run. */
const MAX_RESULTS = 25000;

/**
 * The `partialFingerprints` key of the finding id. The version rises when the inputs of the JSON `id`
 * change (ADR 0013).
 */
const FINDING_ID_KEY: Record<Command, string> = { surfaces: 'glanceFindingId/v2', ai_analyze: 'glanceFindingId/v1' };

const LEVEL: Record<Severity, Sarif.Result.level> = {
  critical: 'error',
  high: 'error',
  medium: 'warning',
  low: 'note',
  info: 'note',
};

/** Trivy's band midpoints; info has none, so a rule with only info results shows as a non-security note. */
const SECURITY_SEVERITY: Record<Severity, string | undefined> = {
  critical: '9.5',
  high: '8.0',
  medium: '5.5',
  low: '2.0',
  info: undefined,
};

const LEVEL_RANK: Record<string, number> = { error: 0, warning: 1, note: 2 };

export interface Notice {
  level: 'error' | 'warning' | 'note';
  id: string;
  text: string;
  /** A path, resolved against srcRoot like a finding's. */
  path?: string;
}

export interface RunShape {
  command: Command;
  rows: Row[];
  notices: Notice[];
  /** False when the scan did not cover everything; the result cap can also clear it. */
  complete: boolean;
  extensions: string[];
  invocationProperties: Record<string, unknown>;
}

/** `srcRoot` is absolute: the working directory, or the clone under `--repo`. */
export interface SarifContext extends Roots {
  version: string;
  /** `automationDetails.id`. */
  category: string;
  /** Below GitHub's limit only in tests, so a cut log needs a few results. */
  resultCap?: number;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Our `primaryLocationLineHash`, for results upload-sarif does not hash. Inputs
 * are fixed by ADR 0013: rule id, the identity path and the row's key. Never
 * message, severity, release or an absolute prefix.
 */
function lineHash(id: string, identity: string, key: string): string {
  return `${createHash('sha256').update(`${id}\0${identity}\0${key}`).digest('hex').slice(0, 16)}:1`;
}

function artifactLocation(at: { inside: boolean; uri: string }): Sarif.ArtifactLocation {
  return at.inside ? { uri: at.uri, uriBaseId: SRCROOT } : { uri: at.uri };
}

/** A result before the cut, with the fields it sorts and is scored on. */
interface Pending {
  result: Sarif.Result;
  ruleId: string;
  rule: RuleDoc;
  severity: Severity;
  level: Sarif.Result.level;
  uri: string;
  startLine: number;
  glanceId: string;
}

export function emit(run: RunShape, ctx: SarifContext): Sarif.Log {
  const rules = new Map<string, RuleDoc>();
  const pending: Pending[] = [];
  const dropped: Sarif.Notification[] = [];

  for (const row of run.rows) {
    const id = ruleId(run.command, row.ruleKey);
    if (!row.paths.length) {
      dropped.push({
        level: 'warning',
        descriptor: { id: 'glance/no-location' },
        message: { text: `A ${id} finding (${row.glanceId}) has no file, so it is not a result.` },
      });
      continue;
    }
    let rule = rules.get(id);
    if (!rule) {
      rule = row.rule;
      rules.set(id, rule);
    }
    for (const p of row.paths) {
      const at = place(p, ctx);
      const outside = !at.inside;
      const region: Sarif.Region | undefined =
        row.line !== undefined
          ? { startLine: row.line, ...(row.endLine !== undefined ? { endLine: row.endLine } : {}) }
          : undefined;
      // upload-sarif hashes the line's content when it can, which survives
      // edits; it skips results with no line or outside the checkout, so those
      // get a stable hash of our own.
      const ownHash = region === undefined || outside;
      const level = LEVEL[row.severity];
      const result: Sarif.Result = {
        ruleId: id,
        ruleIndex: -1,
        level,
        message: { text: row.message },
        locations: [{ physicalLocation: { artifactLocation: artifactLocation(at), ...(region ? { region } : {}) } }],
        partialFingerprints: {
          [FINDING_ID_KEY[run.command]]: row.glanceId,
          ...(ownHash ? { primaryLocationLineHash: lineHash(id, at.identity, row.key) } : {}),
        },
        properties: { ...row.properties, ...(outside ? { 'glance/outsideSrcRoot': true } : {}) },
      };
      pending.push({
        result,
        ruleId: id,
        rule,
        severity: row.severity,
        level,
        uri: at.uri,
        startLine: row.line ?? 0,
        glanceId: row.glanceId,
      });
    }
  }

  pending.sort(
    (a, b) =>
      LEVEL_RANK[a.level] - LEVEL_RANK[b.level] ||
      cmp(a.uri, b.uri) ||
      a.startLine - b.startLine ||
      cmp(a.ruleId, b.ruleId) ||
      cmp(a.glanceId, b.glanceId),
  );

  const notifications: Sarif.Notification[] = run.notices.map((n) => ({
    level: n.level,
    descriptor: { id: n.id },
    message: { text: n.text },
    ...(n.path
      ? { locations: [{ physicalLocation: { artifactLocation: artifactLocation(place(n.path, ctx)) } }] }
      : {}),
  }));
  notifications.push(...dropped);

  let complete = run.complete;
  const cap = Math.min(ctx.resultCap ?? MAX_RESULTS, MAX_RESULTS);
  const kept = pending.slice(0, cap);
  if (pending.length > cap) {
    complete = false;
    const cut = pending.length - cap;
    notifications.push({
      level: 'warning',
      descriptor: { id: 'glance/result-cap' },
      message: { text: `${cut} ${cut === 1 ? 'result' : 'results'} omitted: GitHub's ${MAX_RESULTS}-per-run limit.` },
    });
  }

  // Only rules a kept result references, sorted, so ruleIndex is stable. A
  // rule is scored from its kept results only: the cut can drop its worst.
  const used = new Map<string, { rule: RuleDoc; highest: Severity; results: Sarif.Result[] }>();
  for (const k of kept) {
    const u = used.get(k.ruleId);
    if (!u) used.set(k.ruleId, { rule: k.rule, highest: k.severity, results: [k.result] });
    else {
      u.results.push(k.result);
      if (severityRank(k.severity) > severityRank(u.highest)) u.highest = k.severity;
    }
  }
  const sortedRules = [...used].sort(([a], [b]) => cmp(a, b));
  sortedRules.forEach(([, u], i) => {
    for (const r of u.results) r.ruleIndex = i;
  });

  const sarifRun: Sarif.Run = {
    tool: {
      driver: {
        name: 'glance-scanner',
        version: ctx.version,
        semanticVersion: ctx.version,
        informationUri: 'https://github.com/glance-labs/glance-scanner',
        rules: sortedRules.map(([id, u]) => descriptor(id, u.rule, u.highest, run.command, ctx.version)),
      },
      ...(run.extensions.length
        ? { extensions: [...new Set(run.extensions)].sort(cmp).map((name) => ({ name })) }
        : {}),
    },
    automationDetails: { id: ctx.category },
    originalUriBaseIds: { [SRCROOT]: { uri: fileUri(ctx.srcRoot, true) } },
    invocations: [
      {
        executionSuccessful: complete,
        toolExecutionNotifications: notifications,
        properties: run.invocationProperties,
      },
    ],
    results: kept.map((k) => k.result),
  };

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [sarifRun],
  };
}

/**
 * GitHub reads `security-severity` from the rule only, so the rule carries the
 * highest severity among its results in this run as score and default level
 * (ADR 0013). Each result keeps its own `level` and `glance/severity`.
 */
function descriptor(
  id: string,
  rule: RuleDoc,
  highest: Severity,
  command: Command,
  version: string,
): Sarif.ReportingDescriptor {
  const link = `https://github.com/glance-labs/glance-scanner/blob/v${version}/${rule.doc}`;
  const score = SECURITY_SEVERITY[highest];
  const deprecatedIds = deprecatedIdsFor(id);
  return {
    id,
    ...(deprecatedIds.length ? { deprecatedIds } : {}),
    name: id.slice(command.length + 1),
    shortDescription: { text: rule.name },
    fullDescription: { text: rule.description },
    help: {
      text: `${rule.description} Documentation: ${link}`,
      markdown: `**${rule.name}**\n\n${rule.description}\n\n[Documentation](${link})`,
    },
    defaultConfiguration: { level: LEVEL[highest] },
    properties: {
      tags: ['security', `glance-${command}`, rule.tag, ...(rule.moreTags ?? [])],
      ...(rule.category !== undefined ? { 'glance/category': rule.category } : {}),
      ...(score !== undefined ? { 'security-severity': score } : {}),
    },
  };
}

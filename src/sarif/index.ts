/**
 * SARIF 2.1.0 output for `surfaces` and `analyze`, and for the experimental
 * `ai_analyze` report, which has analyze's shape (ADR 0013).
 *
 * The seam between a finished report and bytes on stdout. `toSarif` is pure:
 * no fs, no clock, no env, no `process.cwd()`. The same input and context give
 * byte-identical output.
 *
 * SARIF has no evidence channel. Nothing here reads `evidence`, a tool's
 * `message` or `details` blobs; see `normalize.ts`.
 */
import type * as Sarif from 'sarif';
import {
  UNRECOGNIZED_CONFIG,
  UNSCANNED_DIR,
  UNSCANNED_FILE,
  type SurfaceReport,
  type UnparsedKind,
} from '../surfaces/types';
import type { UnifiedFinding } from '../deduplicator';
import type { EngineRun } from '../engine-run';
import { escapeControls } from '../render-safe';
import { DENYLIST_ENGINE } from '../package-denylist';
import { nothingScannedNote } from '../verdict';
import { analyzeRow, sentenceCase, surfaceRow } from './normalize';
import { emit, type Notice, type SarifContext } from './emit';

export type { SarifContext, UnparsedKind };

export type SarifInput =
  | {
      command: 'surfaces';
      report: SurfaceReport;
      unparsed: { path: string; kind: UnparsedKind }[];
      /** MCP-only configs that parsed but hold no server map the scanner reads. */
      unrecognized: { path: string; kind: UnparsedKind }[];
      /** Files found and then not read or scanned. */
      unscanned: string[];
      /** Directories the walk could not list. Optional: an `--inventory` run has no walk. */
      unscannedDirs?: string[];
      scannedNothing: boolean;
      globalCommonPathsChecked: boolean;
      /** The baseline configuration as named in messages, unescaped; the notes name it. */
      baselineLabel: string;
    }
  | {
      /** `ai_analyze` reports have analyze's shape and differ only in their rules. */
      command: 'analyze' | 'ai_analyze';
      findings: UnifiedFinding[];
      engines: EngineRun[];
      incompleteReasons: string[];
      skippedDirs: string[];
      /** Absent for `ai_analyze`, whose report does not count files. */
      filesScanned?: number;
      /** A walk found no file to scan; an inventory that lists none looked at no path. */
      scannedNothing?: boolean;
    };

/** `--sarif-category` values GitHub accepts and that need no escaping anywhere. */
export const SARIF_CATEGORY_RE = /^[A-Za-z0-9._/-]{1,255}$/;

export function toSarif(input: SarifInput, ctx: SarifContext): Sarif.Log {
  if (input.command === 'surfaces') {
    const { report } = input;
    const unscannedDirs = input.unscannedDirs || [];
    const notices: Notice[] = [
      ...input.unparsed.map(
        ({ path, kind }): Notice => ({
          level: 'error',
          id: 'glance/unparsed-config',
          path,
          text: `${sentenceCase(kind)} was present and could not be parsed`,
        }),
      ),
      ...input.unrecognized.map(
        ({ path, kind }): Notice => ({
          level: 'error',
          id: 'glance/unrecognized-config',
          path,
          text: `${sentenceCase(kind)} ${UNRECOGNIZED_CONFIG}`,
        }),
      ),
      ...input.unscanned.map(
        (path): Notice => ({
          level: 'error',
          id: 'glance/unscanned-file',
          path,
          text: `File ${UNSCANNED_FILE}`,
        }),
      ),
      ...unscannedDirs.map(
        (path): Notice => ({
          level: 'error',
          id: 'glance/unscanned-dir',
          path,
          text: `Directory ${UNSCANNED_DIR}`,
        }),
      ),
      ...(report.warnings || []).map(
        (w): Notice => ({
          level: 'warning',
          id: `glance/${w.code}`,
          text: escapeControls(w.message),
        }),
      ),
      ...(report.allowed || []).map(
        (a): Notice => ({
          level: 'note',
          id: 'glance/autorun-allowed',
          path: a.path,
          text: `${a.category} allowed by an allowlist entry`,
        }),
      ),
      // One note per location: a copy of a baselined finding is named too.
      ...(report.baselined || []).flatMap((b) =>
        [b.path, ...(b.also_in || [])].map(
          (p): Notice => ({
            level: 'note',
            id: 'glance/baselined',
            path: p,
            text: `${b.category} ${b.id} baselined by ${escapeControls(input.baselineLabel)}`,
          }),
        ),
      ),
      ...(input.scannedNothing
        ? [{ level: 'note', id: 'glance/nothing-scanned', text: nothingScannedNote('agent configuration') } as Notice]
        : []),
    ];
    return emit(
      {
        command: 'surfaces',
        rows: report.findings.map(surfaceRow),
        notices,
        complete:
          input.unparsed.length === 0 &&
          input.unrecognized.length === 0 &&
          input.unscanned.length === 0 &&
          unscannedDirs.length === 0,
        extensions: [],
        invocationProperties: {
          policy: report.policy,
          totalScanned: report.total_scanned,
          globalCommonPathsChecked: input.globalCommonPathsChecked,
        },
      },
      ctx,
    );
  }

  const notices: Notice[] = [
    ...input.incompleteReasons.map((r): Notice => ({ level: 'error', id: 'glance/incomplete', text: r })),
    // An engine that ran and says part of its input was not checked (pip-audit's
    // unpinned requirements, npm audit's generated lockfile). Warnings are built
    // escaped by the engine, like incomplete reasons, so they are not escaped twice.
    ...input.engines
      .filter((e) => e.ran)
      .flatMap((e) =>
        (e.warnings || []).map(
          (w): Notice => ({
            level: 'warning',
            id: 'glance/engine-warning',
            text: `${e.name}: ${w}`,
          }),
        ),
      ),
    ...(input.scannedNothing
      ? [
          {
            level: 'note',
            id: 'glance/nothing-scanned',
            text: nothingScannedNote('file with a scanned extension'),
          } as Notice,
        ]
      : []),
  ];
  return emit(
    {
      command: input.command,
      rows: input.findings.map((f) => analyzeRow(f, ctx)),
      notices,
      complete: input.incompleteReasons.length === 0,
      extensions: input.engines.filter((e) => e.ran).map((e) => engineId(e.name)),
      invocationProperties: {
        ...(input.filesScanned !== undefined ? { filesScanned: input.filesScanned } : {}),
        skippedDirs: input.skippedDirs.length,
      },
    },
    ctx,
  );
}

/**
 * The engine's tool id, as findings name it in `glance/tools`: `semgrep`, not
 * the report's `semgrep (p/default + glance rules)`.
 */
function engineId(name: string): string {
  if (name.startsWith('semgrep')) return 'semgrep';
  if (name === 'npm audit') return 'npm-audit';
  if (name === DENYLIST_ENGINE) return 'denylist';
  return name;
}

export function serializeSarif(log: Sarif.Log): string {
  return `${JSON.stringify(log, null, 2)}\n`;
}

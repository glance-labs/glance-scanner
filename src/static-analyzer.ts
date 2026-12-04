import { ToolsOrchestrator, type ToolFinding } from './tools-orchestrator';
import type { EngineRun } from './engine-run';
import { type DenylistEntry, foldAuditIntoDenylist, loadDenylist, runDenylist } from './package-denylist';

/**
 * The no-API-key path. Every finding comes from a real engine:
 *
 *   Tier 0  npm audit   dependency advisories, no line numbers (there are none)
 *           denylist    known-malicious npm names, offline, no line numbers
 *   Tier 1  semgrep     p/default and the shipped rules, real line numbers
 *
 * The rules this file keeps:
 *   1. No invented line numbers: one an engine does not report is omitted.
 *   2. Every engine that ran is named, and every one that did not says why.
 *   3. If nothing is available, say so and return nothing, never fabricated output.
 */
export class StaticAnalyzer {
  private orchestrator: ToolsOrchestrator;

  constructor(orchestrator?: ToolsOrchestrator) {
    this.orchestrator = orchestrator || new ToolsOrchestrator();
  }

  /**
   * Run every available engine once over the whole scan, not per file: semgrep
   * costs ~2.5s of startup and npm audit is a property of a directory.
   */
  async scan(
    files: string[],
    scanDir: string,
    opts: {
      disposableTree?: boolean;
      denylist?: DenylistEntry[];
      offline?: boolean;
      allowNpmrcRegistry?: boolean;
    } = {},
  ): Promise<{ findings: ToolFinding[]; engines: EngineRun[] }> {
    const denylist = runDenylist(scanDir, opts.denylist || loadDenylist());
    const [semgrep, npmAudit] = await Promise.all([
      this.orchestrator.runSemgrep(files, { offline: opts.offline }),
      // `disposableTree` is true only under --repo, where scanDir is a clone in
      // /tmp that this process created and deletes. It is the one place npm
      // audit is allowed to write a lockfile.
      this.orchestrator.runNpmAudit(scanDir, {
        mayGenerateLockfile: opts.disposableTree === true,
        offline: opts.offline,
        allowNpmrcRegistry: opts.allowNpmrcRegistry,
      }),
    ]);

    return {
      findings: [
        ...semgrep.findings,
        ...denylist.findings,
        ...foldAuditIntoDenylist(denylist.findings, npmAudit.findings),
      ],
      engines: [semgrep.run, npmAudit.run, denylist.run],
    };
  }

  /**
   * One line per engine, for the report header: names each, states skips, and
   * prints each warning on its own line, never folded into the finding count.
   */
  static describe(engines: EngineRun[]): string[] {
    const lines: string[] = [];
    for (const e of engines) {
      const count = `${e.findings} finding${e.findings === 1 ? '' : 's'}`;
      lines.push(
        e.ran
          ? `  ${e.name}: ${count}${e.ms ? ` in ${(e.ms / 1000).toFixed(1)}s` : ''}`
          : `  ${e.name}: did not run — ${e.reason}${e.findings > 0 ? ` (${count})` : ''}`,
      );
      for (const w of e.warnings || []) lines.push(`    warning: ${w}`);
    }
    return lines;
  }
}

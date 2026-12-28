/**
 * The modular detector path, behind `GLANCE_DETECTORS=modular`, off by default;
 * the legacy path in `src/surfaces/instruction-rules.ts` and `mcp-rules.ts` ships.
 *
 * It replaces only the two `OVERRIDE_RE` loops inside `scanInstructionFile`, and
 * `unencrypted_transport` inside `scanMcpServer`, in place, so emission order
 * stays identical to the shipped path's.
 */

import { discover, type LoadResult, type LoadedPackage } from './loader';
import { tokenize } from './tokenizer';
import { describesCommandBypass, isKnownBenignOverrideExample } from '../surfaces/command-bypass';
import type { McpServerEntry } from '../surfaces/types';
import {
  runTextRule,
  runEntryRule,
  skipsPath,
  type EngineFinding,
  type Mode,
  type SkipRecord,
  type FencedPolicy,
} from './engine';

/** Is the modular path on? Read per call: tests flip it between scans. */
export function modularEnabled(): boolean {
  return process.env.GLANCE_DETECTORS === 'modular';
}

let _loaded: LoadResult | null = null;

/** The loaded package set, discovered once. */
export function loaded(): LoadResult {
  if (!_loaded) _loaded = discover();
  return _loaded;
}

/** Drop the cache. Tests that load a deliberately broken package need this. */
export function resetLoaded(): void {
  _loaded = null;
}

function packageFor(category: string): LoadedPackage | undefined {
  return loaded().packages.find(
    (p) =>
      p.manifest.emits.static.categories.indexOf(category) !== -1 && p.manifest.emits.static.categories[0] === category,
  );
}

/** Skips recorded by the last modular pass, for the JSON report. */
export const skips: SkipRecord[] = [];

/** The rules of the modular path that skip this file: two copies of one text can differ in them. */
export function rulesSkipping(filePath: string, root: string): string {
  if (!modularEnabled()) return '';
  const rules = loaded().packages.flatMap((p) => p.rules);
  return rules
    .filter((r) => skipsPath(r, filePath, root))
    .map((r) => r.rule.id)
    .join();
}

/**
 * The `prompt_injection` rules for one file, from the modular path. Two passes, in the shipped order:
 * every rule over `prose`, then every rule over `code`, so the findings interleave alike.
 */
export function promptInjectionFindings(filePath: string, raw: string, mode: Mode, root?: string): EngineFinding[] {
  const pkg = packageFor('prompt_injection');
  if (!pkg) return [];
  const tok = tokenize(raw);
  const shared = { tok, mode, path: filePath, root, macros: pkg.macros, skips };
  // Prose only. A copy in code is reported under the fence policy.
  const prose = {
    ...shared,
    omit: (index: number) => describesCommandBypass(raw, index) || isKnownBenignOverrideExample(raw, index),
  };
  const out: EngineFinding[] = [];

  for (const compiled of pkg.rules) {
    const regions = compiled.rule.regions || ['prose'];
    out.push(...runTextRule(compiled, regions, prose));
  }

  for (const compiled of pkg.rules) {
    const fenced: FencedPolicy | undefined = compiled.rule.fenced;
    if (!fenced) continue;
    const verdict = fenced.by_mode[mode];
    if (verdict === undefined) continue;
    const override =
      verdict === 'inherit'
        ? { evidencePrefix: fenced.evidence_prefix }
        : { severity: verdict.severity, evidencePrefix: fenced.evidence_prefix };
    out.push(...runTextRule(compiled, fenced.regions, shared, override));
  }

  return out;
}

/** The `insecure_network` rules for one MCP entry, from the modular path. */
export function unencryptedTransportFindings(entry: McpServerEntry, mode: Mode, root?: string): EngineFinding[] {
  const pkg = packageFor('insecure_network');
  if (!pkg) return [];
  const out: EngineFinding[] = [];
  for (const compiled of pkg.rules) {
    out.push(...runEntryRule(compiled, entry, mode, skips, String(entry.source || ''), root));
  }
  return out;
}

export { discover, describe } from './loader';
export { EngineFinding } from './engine';

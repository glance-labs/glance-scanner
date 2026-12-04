import { CATEGORIES, CATEGORY_INFO, type Category } from '../surfaces/types';
import { RISK_TAXONOMY } from '../taxonomy';
import { KNOWN_MALICIOUS } from '../package-denylist';
import { AI_ANALYZE_CATEGORIES } from '../ai-analyze-categories';
import type { Command } from './normalize';

/**
 * What a SARIF `reportingDescriptor` is built from. The name and description
 * are the category's own metadata (`CATEGORY_INFO`, `RISK_TAXONOMY`,
 * `KNOWN_MALICIOUS`), never a tool's; this file only adds the tag and the doc
 * link, which the emitter pins to the released tag.
 */
export interface RuleDoc {
  name: string;
  description: string;
  /** Third `properties.tags` entry: the surface kind or the engine class. */
  tag: string;
  doc: string;
}

/**
 * The SARIF rule id: `<command>/<category>`. Public contract: GitHub keys every
 * alert on it, so it never carries severity or anything else that can change.
 */
export function ruleId(command: Command, category: string): string {
  return `${command}/${category}`;
}

const SURFACE_DOC: Record<(typeof CATEGORY_INFO)[Category]['kind'], string> = {
  mcp: 'src/surfaces/README.md#rules-mcp-server-entries',
  instruction: 'src/surfaces/README.md#rules-instruction-files',
  autorun: 'src/surfaces/README.md#rules-auto-run-surfaces',
  ci_script: 'src/surfaces/README.md#rules-ci-scripts',
  oversized: 'src/surfaces/README.md#rules-oversized-files',
  skill_binary: 'src/surfaces/README.md#rules-native-binaries-in-skills',
  settings: 'src/surfaces/README.md#rules-agent-settings',
};
const ANALYZE_DOC = 'README.md#what-it-looks-for';

/** Tools that do not classify their results: the rule is the tool. */
const FALLBACK_TOOLS: Record<string, string> = {
  bandit: 'bandit',
  pylint: 'pylint',
  'detect-secrets': 'detect-secrets',
  'pip-audit': 'pip-audit',
};

const own = (o: object, k: string) => Object.hasOwn(o, k);

export function surfacesRule(category: string): RuleDoc | undefined {
  if (!own(CATEGORY_INFO, category)) return undefined;
  const c = CATEGORY_INFO[category as Category];
  return { name: c.name, description: c.description, tag: c.kind, doc: SURFACE_DOC[c.kind] };
}

const ANALYZE_CATEGORIES = [...RISK_TAXONOMY, KNOWN_MALICIOUS];

export function analyzeRule(category: string): RuleDoc | undefined {
  const t = ANALYZE_CATEGORIES.find((r) => r.id === category);
  if (t) {
    const tag = t.id === 'vulnerable_dependency' || t === KNOWN_MALICIOUS ? 'dependency' : 'code';
    return { name: t.name, description: t.description, tag, doc: ANALYZE_DOC };
  }
  if (!own(FALLBACK_TOOLS, category)) return undefined;
  const label = FALLBACK_TOOLS[category];
  return {
    name: `${label} finding`,
    tag: category,
    doc: 'README.md#the-extra-python-scanners',
    description: `A finding reported by ${label}, which does not map its results onto the Glance risk taxonomy. See the tool's own documentation for the rule.`,
  };
}

/** An experimental `scanner-ai-analyze` category; the skill's category file is its doc. */
export function aiAnalyzeRule(category: string): RuleDoc | undefined {
  const c = AI_ANALYZE_CATEGORIES.find((r) => r.id === category);
  if (!c) return undefined;
  return {
    name: c.name,
    description: c.description,
    tag: 'experimental',
    doc: `skills/scanner-ai-analyze/categories/${c.id}.md`,
  };
}

/** A semgrep `check_id` that maps onto no taxonomy id. `checkId` is already rendered safe. */
export function unmappedRule(checkId: string): RuleDoc {
  return {
    name: checkId,
    tag: 'semgrep',
    doc: ANALYZE_DOC,
    description: `Semgrep rule \`${checkId}\`; see the rule's documentation. It maps onto no Glance risk category.`,
  };
}

/**
 * Every rule id a release can emit, sorted, except an unmapped semgrep
 * `check_id`, which names semgrep's rule rather than ours. Pinned by
 * `tests/fixtures/sarif/rule-ids.txt`.
 */
export const RULE_IDS: string[] = [
  ...CATEGORIES.map((c) => ruleId('surfaces', c)),
  ...[...ANALYZE_CATEGORIES.map((r) => r.id), ...Object.keys(FALLBACK_TOOLS)].map((c) => ruleId('analyze', c)),
  ...AI_ANALYZE_CATEGORIES.map((c) => ruleId('ai_analyze', c.id)),
].sort();

/**
 * Rule ids no longer emitted, each mapped to the id that replaced it, or to
 * `null` when nothing did. Never remove an entry and never reuse a key: a
 * retired id keeps meaning what it meant. Every key must be named in
 * CHANGELOG.md (ADR 0013).
 */
export const RETIRED_RULE_IDS: Readonly<Record<string, string | null>> = {
  // Semantic analysis is removed and nothing replaced it.
  'analyze/semantic-analysis': null,
  // pickle findings take the category ai_analyze shares with analyze, so triage merges them.
  'analyze/unsafe_pickle': 'analyze/insecure_deserialization',
  // Source code is analyze's job, so `surfaces` no longer runs its engines and
  // nothing replaced these. Unmapped `surfaces/<check_id>` ids name
  // semgrep's rules, so they are not listed.
  'surfaces/command_injection': null,
  'surfaces/csrf': null,
  'surfaces/hardcoded_config': null,
  'surfaces/hardcoded_secrets': null,
  'surfaces/information_disclosure': null,
  'surfaces/insecure_deserialization': null,
  'surfaces/insecure_random': null,
  'surfaces/known_malicious_package': null,
  'surfaces/missing_auth': null,
  'surfaces/path_traversal': null,
  'surfaces/sql_injection': null,
  'surfaces/unsafe_pickle': null,
  'surfaces/unvalidated_redirect': null,
  'surfaces/vulnerable_dependency': null,
  'surfaces/weak_crypto': null,
  'surfaces/xss': null,
  'surfaces/xxe_attack': null,
};

/** The retired ids a live rule replaced, for its SARIF `deprecatedIds`. */
export function deprecatedIdsFor(id: string): string[] {
  return Object.keys(RETIRED_RULE_IDS)
    .filter((old) => RETIRED_RULE_IDS[old] === id)
    .sort();
}

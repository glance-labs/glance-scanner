import { CATEGORIES, CATEGORY_INFO, CATEGORY_RULES, type Category, RULE_INFO, sarifTags } from '../surfaces/types';
import { AI_ANALYZE_CATEGORIES } from '../ai-analyze-categories';
import type { Command } from './normalize';

/**
 * What a SARIF `reportingDescriptor` is built from. The name and description
 * are the category's own (`CATEGORY_INFO`, `AI_ANALYZE_CATEGORIES`); this file
 * adds the tags, the `glance/category` value and the doc link, which the emitter pins to the released tag.
 */
export interface RuleDoc {
  name: string;
  description: string;
  /** Third `properties.tags` entry: the surface kind, or `experimental`. */
  tag: string;
  doc: string;
  /** The category of the rules behind a surfaces descriptor: `properties["glance/category"]`. */
  category?: string;
  /** The tags after `tag`: the category, then the external ids. GitHub keeps 10 tags on a rule. */
  moreTags?: string[];
}

/**
 * The SARIF rule id: `<report>/<category>`. Public contract: GitHub keys every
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
const own = (o: object, k: string) => Object.hasOwn(o, k);

export function surfacesRule(category: string): RuleDoc | undefined {
  if (!own(CATEGORY_INFO, category)) return undefined;
  const c = CATEGORY_INFO[category as Category];
  // shortcut: a SARIF rule is still a category, so it takes its first rule's category and all its rules' ids
  // together; glance-labs/glance-scanner#236 makes each rule a SARIF rule.
  const rules = CATEGORY_RULES[category as Category];
  return {
    name: c.name,
    description: c.description,
    tag: c.kind,
    doc: SURFACE_DOC[c.kind],
    category: RULE_INFO[rules[0]].category,
    moreTags: sarifTags(rules),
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

/** A category this release has no entry for. `category` is already rendered safe. */
export function unmappedRule(category: string): RuleDoc {
  return {
    name: category,
    tag: 'unmapped',
    doc: 'README.md#what-it-looks-for',
    description: `Category \`${category}\`, which this release of glance-scanner does not describe.`,
  };
}

/** Every rule id a release can emit, sorted. Pinned by `tests/fixtures/sarif/rule-ids.txt`. */
export const RULE_IDS: string[] = [
  ...CATEGORIES.map((c) => ruleId('surfaces', c)),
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
  // The `analyze` command is removed in 4.0 and nothing replaced its rules.
  'analyze/unsafe_pickle': null,
  'analyze/bandit': null,
  'analyze/command_injection': null,
  'analyze/csrf': null,
  'analyze/detect-secrets': null,
  'analyze/hardcoded_config': null,
  'analyze/hardcoded_secrets': null,
  'analyze/information_disclosure': null,
  'analyze/insecure_deserialization': null,
  'analyze/insecure_random': null,
  'analyze/known_malicious_package': null,
  'analyze/missing_auth': null,
  'analyze/path_traversal': null,
  'analyze/pip-audit': null,
  'analyze/pylint': null,
  'analyze/sql_injection': null,
  'analyze/ssrf': null,
  'analyze/unvalidated_redirect': null,
  'analyze/vulnerable_dependency': null,
  'analyze/weak_crypto': null,
  'analyze/xss': null,
  'analyze/xxe_attack': null,
  // `surfaces` runs no code engine, and nothing replaced these.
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

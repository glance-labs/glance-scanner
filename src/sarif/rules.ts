import { RULE_INFO, RULES, type RuleId, type SurfaceKind, sarifTags } from '../surfaces/types';
import { AI_ANALYZE_CATEGORIES } from '../ai-analyze-categories';
import type { Command } from './normalize';

/**
 * What a SARIF `reportingDescriptor` is built from. The name and description
 * are the rule's own (`RULE_INFO`, `AI_ANALYZE_CATEGORIES`); this file
 * adds the tags, the `glance/category` value and the doc link, which the emitter pins to the released tag.
 */
export interface RuleDoc {
  name: string;
  description: string;
  /** Third `properties.tags` entry: the surface kind, or `experimental`. */
  tag: string;
  doc: string;
  /** The category of a surfaces rule: `properties["glance/category"]`. */
  category?: string;
  /** The tags after `tag`: the category, then the external ids. GitHub keeps 10 tags on a rule. */
  moreTags?: string[];
}

/**
 * The SARIF rule id: `surfaces/<rule>`, or `ai_analyze/<category>`. Public contract: GitHub keys every
 * alert on it, so it never carries severity or anything else that can change.
 */
export function ruleId(command: Command, name: string): string {
  return `${command}/${name}`;
}

const SURFACE_DOC: Record<SurfaceKind, string> = {
  mcp: 'src/surfaces/README.md#rules-mcp-server-entries',
  instruction: 'src/surfaces/README.md#rules-instruction-files',
  autorun: 'src/surfaces/README.md#rules-auto-run-surfaces',
  ci_script: 'src/surfaces/README.md#rules-ci-scripts',
  oversized: 'src/surfaces/README.md#rules-oversized-files',
  skill_binary: 'src/surfaces/README.md#rules-native-binaries-in-skills',
  settings: 'src/surfaces/README.md#rules-agent-settings',
};
const own = (o: object, k: string) => Object.hasOwn(o, k);

export function surfacesRule(rule: string): RuleDoc | undefined {
  if (!own(RULE_INFO, rule)) return undefined;
  const r = RULE_INFO[rule as RuleId];
  return {
    name: r.name,
    description: r.description,
    tag: r.kind,
    doc: SURFACE_DOC[r.kind],
    category: r.category,
    moreTags: sarifTags(rule as RuleId),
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

/** A surfaces rule or `ai_analyze` category this release has no entry for. `name` is already rendered safe. */
export function unmappedRule(name: string, what: 'Rule' | 'Category'): RuleDoc {
  return {
    name,
    tag: 'unmapped',
    doc: 'README.md#what-it-looks-for',
    description: `${what} \`${name}\`, which this release of glance-scanner does not describe.`,
  };
}

/** Every rule id a release can emit, sorted. Pinned by `tests/fixtures/sarif/rule-ids.txt`. */
export const RULE_IDS: string[] = [
  ...RULES.map((r) => ruleId('surfaces', r)),
  ...AI_ANALYZE_CATEGORIES.map((c) => ruleId('ai_analyze', c.id)),
].sort();

const PROMPT_INJECTION_IDS = [
  'surfaces/override_prior_instructions',
  'surfaces/developer_mode_override',
  'surfaces/bypass_safety_controls',
  'surfaces/jailbreak_mode_entry',
  'surfaces/end_of_prompt_boundary',
];

/**
 * Rule ids no longer emitted, each mapped to the id that replaced it, the ids it was split into, or `null`.
 * A retired id keeps meaning what it meant, so never repoint a key. `tests/sarif.test.js` fails on a removed
 * entry, a retired id made live again, or a key CHANGELOG.md does not name (ADR 0013).
 */
export const RETIRED_RULE_IDS: Readonly<Record<string, string | readonly string[] | null>> = {
  // A category id that named one rule, mapped to that rule (ADR 0022).
  'surfaces/command_injection_risk': 'surfaces/shell_injection_risk',
  'surfaces/unpinned_remote_exec': 'surfaces/unpinned_remote_execution',
  // A category id that grouped several rules, mapped to them.
  'surfaces/prompt_injection': PROMPT_INJECTION_IDS,
  'surfaces/hidden_instruction': [
    'surfaces/obfuscated_directive',
    'surfaces/html_comment_directive',
    'surfaces/css_hidden_directive',
  ],
  'surfaces/exfiltration_instruction': [
    'surfaces/credential_exfiltration_instruction',
    'surfaces/data_exfiltration_instruction',
  ],
  // The id of a directive in code, mapped to each rule that reported under it.
  'surfaces/fenced_directive': [
    ...PROMPT_INJECTION_IDS,
    'surfaces/html_comment_directive',
    'surfaces/css_hidden_directive',
    'surfaces/credential_exfiltration_instruction',
    'surfaces/credential_harvest_instruction',
  ],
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
    .filter((old) => {
      const now = RETIRED_RULE_IDS[old];
      return now === id || (Array.isArray(now) && now.includes(id));
    })
    .sort();
}

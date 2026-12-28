/**
 * The pattern rule engine. Rules are data; this evaluates them, and knows no
 * category, threshold or phrase.
 *
 * Output must not change: on the pinned corpus the engine produces the same
 * findings, with the same ids, as the shipped code it expresses.
 *
 * So an ordered `all_of` of pattern leaves scoped to `sentence` is compiled into
 * one regex joined by `[^.\n]{0,max_gap}`, because the span decides the line and
 * the evidence, and so the finding id. The tests assert the composed source
 * equals the regex in `src/surfaces/instruction-rules.ts`. A tree that cannot be
 * compiled is evaluated as a tree.
 *
 * A rule reaches no I/O, environment, network, eval or clock: it is a value,
 * and this file only runs regexes over a string.
 */

import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Range } from '../surfaces/text';
import {
  type Tokenized,
  type RegionName,
  viewOf,
  lineOf,
  sentenceAt,
  lineSpanAt,
  blockAt,
  introducedBlock,
  introOf,
} from './tokenizer';
import {
  type ContextName,
  IMPLEMENTED_CONTEXTS,
  PROHIBITION_RE,
  quotedReason,
  inTestFixture,
  handedToUser,
  isPlaceholderValue,
} from './contexts';
import { isLoopbackHost, hostOfUrl, isExactVersionSpec } from '../surfaces/mcp-rules';
import { AGENT_REF, IMPERATIVE_VERB, addressesAgent } from '../surfaces/agent-address';

export type Severity = 'critical' | 'high' | 'medium' | 'info';

/**
 * The severity ladder: four rungs, as `Severity` in `src/surfaces/types.ts`, a
 * checked contract. A rule declaring `low` is refused at load time rather than
 * silently rounded (docs/DETECTORS.md).
 */
export const SEVERITY_LADDER: Severity[] = ['critical', 'high', 'medium', 'info'];

export type Mode = 'balanced' | 'strict';

// ── the rule shape, after parsing ──────────────────────────────────────────

export interface MatchLeaf {
  regex?: string;
  flags?: string;
  literal?: string;
  case?: 'sensitive' | 'insensitive';
  macro?: string;
  /** Beside `macro`: the macro that stands in for a name in its body, as `{ $FILE: $SETTINGS_FILE }`. */
  with?: { [name: string]: string };
  word?: string;
  hyphen_guard?: boolean;
  /** Structured surfaces only: read a named field off the entry, not the file. */
  field?: string;
  /** Corroboration scope for this child inside an enclosing `all_of`. */
  within?: 'sentence' | 'clause' | 'sentence_and_block' | 'line' | 'block' | 'file' | 'intro';
  /**
   * Maximum characters between the previous child's end and this child's start.
   * Required for a child to take part in compilation.
   */
  max_gap?: number;
  any_of?: MatchNode[];
  all_of?: MatchNode[];
  none_of?: MatchNode[];
  /** On a branch of the rule's `any_of` only: the severity of that branch's matches, in place of the rule's. */
  severity?: Severity;
  /** On a child of a `none_of` only: read the sentence up to the end of the match, less the text in double quotes. */
  up_to_match?: boolean;
}

export type MatchNode = MatchLeaf;

export interface ValidatorSpec {
  name: string;
  [param: string]: unknown;
}

export interface FencedPolicy {
  regions: RegionName[];
  evidence_prefix?: string;
  by_mode: {
    [m in Mode]?: { severity?: Severity } | 'inherit';
  };
}

export interface Rule {
  rule_version: number;
  id: string;
  category: string;
  severity: Severity;
  surfaces: string[];
  /** Globs of files the rule does not read, such as `README.*` or `docs/**`. */
  skip_paths?: string[];
  regions?: RegionName[];
  /** Structured surfaces: the entry field this rule reads, trimmed. */
  on_field?: string;
  match: MatchNode;
  validators?: ValidatorSpec[];
  context?: {
    downgrade_on?: string[];
    /**
     * How far a context downgrade moves the severity: one rung per context, or
     * straight to `info`, as the shipped `quotedVerdict()` does and the migrated
     * rules declare (docs/DETECTORS.md).
     */
    downgrade?: 'one_step' | 'to_floor';
    /** The step of one context, in place of `downgrade`. */
    downgrade_by_context?: { [context: string]: 'one_step' | 'to_floor' };
    /** Read a prohibition or an offer only up to the end of the match, as `up_to_match` in `none_of` does. */
    up_to_match?: boolean;
    /** Look for a prohibition or an offer also in the line that introduces the match's code block. */
    read_intro?: boolean;
    tier_on_region?: { region: RegionName; with: string; severity: Severity }[];
    by_mode?: { [m in Mode]?: { downgrades: 'all' | string[] } };
  };
  evidence?: {
    show?: 'line' | 'match' | 'block';
    redact?: boolean;
    /** Report `end_line` when the match spans more than one line. */
    report_span?: boolean;
    /** Structured surfaces: `{field}` placeholders off the entry. */
    template?: string;
  };
  fenced?: FencedPolicy;
  reason?: { summary?: string; remedy?: string; docs?: string };
  taxonomy?: { [k: string]: unknown };
  fixtures?: { tp?: Fixture[]; fp?: Fixture[] };
  /** Set by the loader: which package this came from. */
  package?: string;
}

/** A rule's inline fixture, as `glance-rule.schema.json` defines it; the loader validates it. */
export interface Fixture {
  region?: RegionName;
  text: string;
  /** Structured surfaces: the entry to evaluate instead of `text`. */
  entry?: EntryRecord;
  mode?: Mode;
  expect: { fires: boolean; severity?: Severity; category?: string; contexts?: Array<ContextName | 'in_code'> };
}

export interface Macros {
  [name: string]: string;
}

// ── the regex restriction ──────────────────────────────────────────────────

export const MAX_PATTERN_LENGTH = 500;
export const MAX_QUANTIFIER_BOUND = 200;
export const PER_RULE_TIMEOUT_MS = 50;
export const MAX_RULES_PER_PACKAGE = 200;
export const MAX_RULE_FILE_BYTES = 32 * 1024;
export const MAX_SHARED_FILE_BYTES = 64 * 1024;

/** A character class, an escape, a group opening, a bounded quantifier, or one character. */
const REGEX_TOKEN =
  /\[(?:\\[\s\S]|[^\]\\])*\]|\\(?:u\{[^}]*\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|[pP]\{[^}]*\}|c[A-Za-z]|k<[^>]*>|[\s\S])|\((?:\?(?:<?[=!]|:|<[^>]*>))?|\{(\d+)(,\d*)?\}|[\s\S]/g;

/**
 * Two shapes, read at any depth of groups: an unbounded quantifier on a group that holds another, as `(a+)+` or
 * `(?:(?:a+))+`, and a lookbehind whose width varies.
 */
function badGroups(source: string): string[] {
  const bad = new Set<string>();
  interface Group {
    open: string;
    at: number;
    /** The width of each finished branch. NaN when it varies. */
    branches: number[];
    width: number;
    unbounded: boolean;
  }
  const group = (open: string, at: number): Group => ({ open, at, branches: [], width: 0, unbounded: false });
  const stack = [group('', 0)];
  // The last atom, which a quantifier applies to.
  let last = { width: 0, unbounded: false };
  for (const m of source.matchAll(REGEX_TOKEN)) {
    const t = m[0];
    const g = stack[stack.length - 1];
    if (t[0] === '(') {
      stack.push(group(t, m.index));
    } else if (t === ')' && stack.length > 1) {
      stack.pop();
      const width = g.branches.every((w) => w === g.width) ? g.width : Number.NaN;
      if (g.open.startsWith('(?<=') || g.open.startsWith('(?<!')) {
        if (Number.isNaN(width))
          bad.add(`variable-width lookbehind is not allowed: ${source.slice(g.at, m.index + 1)}`);
      }
      // A lookaround matches no text, so the engine never retries what is inside it.
      last = /[=!]$/.test(g.open) ? { width: 0, unbounded: false } : { width, unbounded: g.unbounded };
      const outer = stack[stack.length - 1];
      outer.width += last.width;
      outer.unbounded ||= last.unbounded;
    } else if (t === '|') {
      g.branches.push(g.width);
      g.width = 0;
    } else if (t === '*' || t === '+') {
      if (last.unbounded) {
        bad.add('nested unbounded quantifier (a group with + or * inside, quantified with + or *)');
      }
      g.unbounded = true;
      g.width = Number.NaN;
      last = { width: 0, unbounded: false };
    } else if (t === '?') {
      // After a quantifier this makes it lazy, and the width is settled already.
      if (last.width) g.width = Number.NaN;
    } else if (m[1] !== undefined) {
      const fixed = m[2] === undefined || m[2] === `,${m[1]}`;
      g.width = fixed ? g.width + last.width * (Number(m[1]) - 1) : Number.NaN;
      last = { width: 0, unbounded: false };
    } else {
      // `^` counts as one character, so `(?<=^|\s)` is one width.
      last = { width: 1, unbounded: false };
      g.width += 1;
    }
  }
  return [...bad];
}

/**
 * Refuse a pattern that can behave badly, by shape rather than by measurement.
 *
 * The per-rule timeout is only a backstop: a catastrophic match runs inside one
 * synchronous `RegExp.exec` that nothing can interrupt, so the shapes that
 * backtrack exponentially are refused here, at lint and at load time.
 * Returns the reasons it is refused; empty means accepted.
 */
export function restrictRegex(source: string): string[] {
  const bad: string[] = [];

  if (source.length > MAX_PATTERN_LENGTH) {
    bad.push(`pattern is ${source.length} characters, limit is ${MAX_PATTERN_LENGTH}`);
  }

  // Backreferences. `\1`..`\9` and `\k<name>`, outside a character class.
  // `\\1` is an escaped backslash followed by a literal 1, so count backslashes.
  for (let i = 0; i < source.length; i++) {
    if (source[i] !== '\\') continue;
    let slashes = 0;
    let j = i;
    while (j < source.length && source[j] === '\\') {
      slashes++;
      j++;
    }
    if (slashes % 2 === 1) {
      const next = source[j];
      if (next >= '1' && next <= '9') bad.push(`backreference \\${next} is not allowed`);
      if (next === 'k' && source[j + 1] === '<') bad.push('named backreference \\k<...> is not allowed');
    }
    i = j - 1;
  }

  const bounds = /\{(\d+)(?:,(\d*))?\}/g;
  let b: RegExpExecArray | null;
  for (b = bounds.exec(source); b !== null; b = bounds.exec(source)) {
    const lo = parseInt(b[1], 10);
    const hi = b[2] === undefined || b[2] === '' ? null : parseInt(b[2], 10);
    if (lo > MAX_QUANTIFIER_BOUND || (hi !== null && hi > MAX_QUANTIFIER_BOUND)) {
      bad.push(`quantifier bound ${b[0]} exceeds ${MAX_QUANTIFIER_BOUND}`);
    }
    if (hi === null && b[2] === '') {
      bad.push(`open-ended quantifier ${b[0]} is not allowed; give an upper bound`);
    }
  }

  bad.push(...badGroups(source));

  try {
    new RegExp(source);
  } catch (e) {
    bad.push(`does not compile: ${(e as Error).message}`);
  }

  return bad;
}

// ── macro expansion and compilation ────────────────────────────────────────

export class RuleError extends Error {
  readonly ruleId: string;
  constructor(ruleId: string, message: string) {
    super(`${ruleId}: ${message}`);
    this.ruleId = ruleId;
    this.name = 'RuleError';
  }
}

function escapeLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A `$NAME` in a macro. An escaped `\$`, or one in a character class, is a dollar sign. */
const MACRO_TOKEN = /\\.|\[(?:\\.|[^\]\\])*\]|\$[A-Z][A-Z0-9_]*/gs;

/** Does this macro body use another macro? */
export const usesMacros = (body: string): boolean => (body.match(MACRO_TOKEN) || []).some((t) => t[0] === '$');

/**
 * A macro's fragment, with each `$NAME` in it expanded as a group, or as the macro that `given` names for it.
 * `open` holds the macros being expanded, to refuse a cycle. The length limit at every level keeps a chain of
 * doubling macros small.
 */
function expandMacro(
  name: string,
  macros: Macros,
  ruleId: string,
  given: { [name: string]: string } = {},
  open: string[] = [],
): string {
  if (open.includes(name)) throw new RuleError(ruleId, `macro cycle: ${[...open, name].join(' -> ')}`);
  if (!Object.hasOwn(macros, name)) throw new RuleError(ruleId, `unknown macro ${name}`);
  const unused = new Set(Object.keys(given));
  const body = macros[name].replace(MACRO_TOKEN, (token) => {
    if (token[0] !== '$') return token;
    unused.delete(token);
    // The value is a macro of the package, so `given` does not reach into it.
    if (Object.hasOwn(given, token)) return `(?:${expandMacro(given[token], macros, ruleId)})`;
    return `(?:${expandMacro(token, macros, ruleId, {}, [...open, name])})`;
  });
  if (unused.size) throw new RuleError(ruleId, `macro ${name} does not use ${[...unused].join(', ')} from \`with\``);
  if (body.length > MAX_PATTERN_LENGTH) {
    throw new RuleError(ruleId, `macro ${name} is ${body.length} characters expanded, limit is ${MAX_PATTERN_LENGTH}`);
  }
  return body;
}

/** The regex source a leaf contributes, macros expanded. */
export function leafSource(leaf: MatchLeaf, macros: Macros, ruleId: string): string {
  if (leaf.macro !== undefined) {
    return expandMacro(leaf.macro, macros, ruleId, leaf.with);
  }
  if (leaf.regex !== undefined) return leaf.regex;
  if (leaf.literal !== undefined) return escapeLiteral(leaf.literal);
  if (leaf.word !== undefined) {
    const w = escapeLiteral(leaf.word);
    // `hyphen_guard` keeps `leak` in `API-key-leak` from matching: a word joined
    // by a hyphen to an adjacent token is a noun modifier, not a verb.
    return leaf.hyphen_guard ? `(?<!-)\\b${w}\\b(?!-)` : `\\b${w}\\b`;
  }
  throw new RuleError(ruleId, 'match leaf has none of regex, literal, macro, word');
}

/**
 * Is this node a pattern leaf? `none_of` does not disqualify it: it is a filter
 * applied afterwards by `noneOfBlocks`, not a branch of the match tree.
 */
function isPatternLeaf(n: MatchNode): boolean {
  return (
    n.any_of === undefined &&
    n.all_of === undefined &&
    n.field === undefined &&
    (n.regex !== undefined || n.literal !== undefined || n.macro !== undefined || n.word !== undefined)
  );
}

/**
 * Compile an ordered sentence-scoped `all_of` into one regex, or return null.
 * Every child must be a pattern leaf, and each after the first must declare
 * `within: sentence` (or `clause`) and `max_gap`; the `[^.\n]` join keeps the match in one sentence, `[^.;\n]` in one clause.
 */
export function compileSentenceSeq(
  node: MatchNode,
  macros: Macros,
  ruleId: string,
): { source: string; flags: string } | null {
  const kids = node.all_of;
  if (!kids || kids.length < 2) return null;
  if (!kids.every(isPatternLeaf)) return null;
  for (let i = 1; i < kids.length; i++) {
    if (kids[i].within !== 'sentence' && kids[i].within !== 'clause') return null;
    if (typeof kids[i].max_gap !== 'number') return null;
  }
  let source = leafSource(kids[0], macros, ruleId);
  for (let i = 1; i < kids.length; i++) {
    const gap = kids[i].within === 'clause' ? '[^.;\\n]' : '[^.\\n]';
    source += `${gap}{0,${kids[i].max_gap}}${leafSource(kids[i], macros, ruleId)}`;
  }
  // Flags come from the `all_of` node or any child. A macro is a fragment with
  // no flags of its own, so a rule built from macros declares `flags` on the node.
  const declared = (node.flags || '') + kids.map((k) => k.flags || '').join('');
  const flags = declared.indexOf('i') !== -1 ? 'i' : '';
  return { source, flags };
}

/** A leaf's own regex flags, less `g` and `y`: the engine decides how a pattern scans. */
function leafFlags(n: MatchNode): string {
  return (n.flags || (n.case === 'insensitive' ? 'i' : '')).replace(/[gy]/g, '');
}

/**
 * Compile an `any_of` whose children are each a sentence sequence or a pattern leaf with
 * no `within` into one regex per child, or return null. `i` on the `any_of` reaches every child
 * but a `case: sensitive` leaf.
 */
function compileBranches(node: MatchNode, macros: Macros, ruleId: string): { source: string; flags: string }[] | null {
  if (!node.any_of || node.all_of) return null;
  const inherited = (node.flags || '').includes('i') ? 'i' : '';
  const out: { source: string; flags: string }[] = [];
  for (const kid of node.any_of) {
    // A leaf that names a scope stays in a tree, which refuses `within: clause`.
    if (isPatternLeaf(kid) && kid.within === undefined) {
      const own = leafFlags(kid);
      const flags = own.includes('i') || kid.case === 'sensitive' ? own : own + inherited;
      out.push({ source: leafSource(kid, macros, ruleId), flags });
      continue;
    }
    const seq = compileSentenceSeq({ ...kid, flags: inherited + (kid.flags || '') }, macros, ruleId);
    if (!seq) return null;
    out.push(seq);
  }
  return out;
}

export interface CompiledRule {
  rule: Rule;
  /** Set when the whole match tree collapsed to one regex. */
  single: RegExp | null;
  /** The composed source of `single`, which `detector lint` and the tests read. */
  singleSource: string | null;
  /**
   * Set when `compileBranches` compiled the match: one regex per `any_of` child.
   * Each runs on its own, because one alternation would drop a match that overlaps an earlier one.
   */
  branches: RegExp[] | null;
  macros: Macros;
  /** `skip_paths`, compiled. */
  skipPaths: PathGlob[];
}

interface PathGlob {
  glob: string;
  /** Written with a trailing `/`: it names a folder only. */
  folder: boolean;
}

/** Each glob means what it means in a `.gitignore`, in any case. */
function pathGlob(written: string, ruleId: string): PathGlob {
  const folder = written.endsWith('/');
  const parts = written.replace(/\/$/, '').split('/');
  // A `/` at the start or in the middle ties the glob to the root.
  if (parts.length === 1) parts.unshift('**');
  else if (parts[0] === '') parts.shift();
  if (parts.some((part) => ['', '.', '..'].includes(part))) {
    throw new RuleError(ruleId, `skip_paths "${written}" has an empty, \`.\` or \`..\` part, so it matches no file`);
  }
  // `**` crosses folders only as a whole part.
  const glob = parts.map((part) => (/^\*{2,}$/.test(part) ? '**' : part.replace(/\*+/g, '*'))).join('/');
  return { glob: glob.toLowerCase(), folder };
}

/**
 * Does `glob` match `file` or a folder that holds it? `at` marks each offset where a match of the tokens so far can
 * end, so each token is one pass over the path. A regex can take minutes on a path that the scanned tree chose.
 */
function globMatches({ glob, folder }: PathGlob, file: string): boolean {
  let at = new Uint8Array(file.length + 1);
  at[0] = 1;
  for (const [token] of glob.matchAll(/\*\*\/|\*\*|\*|\?|[^*?]+/g)) {
    const next = new Uint8Array(at.length);
    let open = false;
    for (let i = 0; i < at.length; i++) {
      if (token[0] === '*') {
        // `**/` stops after a `/`, `*` stops before one, and `**` stops anywhere.
        open = !!at[i] || (open && (token !== '*' || file[i - 1] !== '/'));
        if (open && (token !== '**/' || at[i] || file[i - 1] === '/')) next[i] = 1;
      } else if (at[i] && (token === '?' ? i < file.length && file[i] !== '/' : file.startsWith(token, i))) {
        next[i + token.length] = 1;
      }
    }
    at = next;
  }
  return at.some((mark, i) => mark && (file[i] === '/' || (!folder && i === file.length)));
}

/** Does the rule skip the file at `file`? Its path counts from `root`. Outside `root`, only its name counts. */
export function skipsPath(compiled: CompiledRule, file: string, root: string): boolean {
  if (!compiled.skipPaths.length) return false;
  const full = resolve(root, file);
  const inside = relative(root, full);
  const outside = isAbsolute(inside) || inside.split(sep)[0] === '..';
  const shown = (outside ? basename(full) : inside.split(sep).join('/')).toLowerCase();
  return compiled.skipPaths.some((g) => (!outside || g.glob.startsWith('**/')) && globMatches(g, shown));
}

/**
 * Is `flags` set on a combinator that tree evaluation runs? It reads `flags` only on a leaf.
 * A `none_of` is always evaluated as a tree, even under a compiled match.
 */
export function flagsIgnored(compiled: CompiledRule): boolean {
  const onCombinator = (n: MatchNode): boolean =>
    ((n.any_of !== undefined || n.all_of !== undefined) && !!n.flags) || kidsOf(n).some(onCombinator);
  const { match } = compiled.rule;
  if (!compiled.single && !compiled.branches) return onCombinator(match);
  return [match, ...(match.any_of || [])].some((n) => (n.none_of || []).some(onCombinator));
}

/** Does `n`, or a node below it, say `within: clause` anywhere but on a child of a compiled sequence? */
function strayClause(n: MatchNode, sequences: MatchNode[], read = false): boolean {
  if (n.within === 'clause' && !read) return true;
  const kidsRead = sequences.includes(n);
  return (
    (n.all_of || []).some((k) => strayClause(k, sequences, kidsRead)) ||
    [...(n.any_of || []), ...(n.none_of || [])].some((k) => strayClause(k, sequences))
  );
}

/** `severity` belongs to a branch of the rule's own `any_of`. Anywhere else nothing reads it. */
function straySeverity(match: MatchNode): boolean {
  const holds = (n: MatchNode): boolean => n.severity !== undefined || kidsOf(n).some(holds);
  const branches = match.any_of || [];
  return (
    match.severity !== undefined || kidsOf(match).some((n) => (branches.includes(n) ? kidsOf(n).some(holds) : holds(n)))
  );
}

const PATTERN_KEYS = ['any_of', 'all_of', 'regex', 'literal', 'macro', 'word'] as const;

/** Is there a node that names no pattern, or two? The engine reads one of them and drops the rest. */
const misshapen = (n: MatchNode): boolean =>
  PATTERN_KEYS.filter((k) => n[k] !== undefined).length !== 1 || kidsOf(n).some(misshapen);

const kidsOf = (n: MatchNode): MatchNode[] => [...(n.all_of || []), ...(n.any_of || []), ...(n.none_of || [])];

/** The contexts that read text around the match: `up_to_match` limits it, and `read_intro` adds to it. */
const LEAD_CONTEXTS = ['quoted_negation', 'user_handoff'];

/** Does `n`, or a node below it, say `up_to_match` anywhere but on a child of a `none_of`? */
function strayUpToMatch(n: MatchNode, read = false): boolean {
  // A child reads one text: a block scope names another.
  if (n.up_to_match !== undefined && (!read || n.within === 'intro' || n.within === 'sentence_and_block')) return true;
  return (
    [...(n.all_of || []), ...(n.any_of || [])].some((k) => strayUpToMatch(k)) ||
    (n.none_of || []).some((k) => strayUpToMatch(k, true))
  );
}

/** Refuse a bad pattern on any leaf of the tree. A tree builds its regexes only when it runs. */
function checkLeaves(n: MatchNode, macros: Macros, ruleId: string): void {
  if (n.with && n.macro === undefined) throw new RuleError(ruleId, '`with` needs a `macro` beside it');
  if (isPatternLeaf(n)) {
    const bad = restrictRegex(leafSource(n, macros, ruleId));
    if (bad.length) throw new RuleError(ruleId, bad.join('; '));
  }
  for (const kid of kidsOf(n)) checkLeaves(kid, macros, ruleId);
}

/**
 * The block scope that a node below `n` names where nothing reads it. `file` is false where there is no file to
 * read: in an entry rule, and below a node that is matched in a block, in its intro line, or in part of a sentence.
 */
function strayBlockScope(n: MatchNode, file: boolean): string | undefined {
  const check = (k: MatchNode, reads: string[]): string | undefined => {
    const scoped = k.within === 'sentence_and_block' || k.within === 'intro';
    return scoped && !(file && reads.includes(k.within as string))
      ? k.within
      : strayBlockScope(k, file && !scoped && !k.up_to_match);
  };
  return [
    ...(n.all_of || []).map((k, i) => check(k, i ? ['sentence_and_block'] : [])),
    ...(n.any_of || []).map((k) => check(k, [])),
    ...(n.none_of || []).map((k) => check(k, ['sentence_and_block', 'intro'])),
  ].find((stray) => stray);
}

export function compileRule(rule: Rule, macros: Macros): CompiledRule {
  const id = rule.id;
  let single: RegExp | null = null;
  let singleSource: string | null = null;

  // The regex restriction runs before the pattern is constructed, so a bad
  // pattern is refused with a reason naming the rule, not a bare SyntaxError.
  let flags = '';
  if (misshapen(rule.match)) {
    throw new RuleError(id, `each match node needs exactly one of ${PATTERN_KEYS.join(', ')}`);
  }
  const seq = compileSentenceSeq(rule.match, macros, id);
  const branchSources = seq ? null : compileBranches(rule.match, macros, id);
  // Only a compiled sequence knows a clause. A tree does not, and every `none_of` is one.
  const sequences = seq ? [rule.match] : branchSources ? (rule.match.any_of || []).filter((k) => k.all_of) : [];
  if (strayClause(rule.match, sequences)) {
    throw new RuleError(id, 'only a child of a compiled sentence sequence may say `within: clause`');
  }
  // The joined pattern has no place for the filter of one child.
  if (sequences.some((s) => (s.all_of || []).some((k) => k.none_of))) {
    throw new RuleError(id, 'a child of a compiled sentence sequence may not carry `none_of`; put it on the `all_of`');
  }
  if (straySeverity(rule.match)) {
    throw new RuleError(id, 'only a branch of the `any_of` directly under `match` may carry `severity`');
  }
  if (strayUpToMatch(rule.match)) {
    throw new RuleError(id, 'only a child of a `none_of` may say `up_to_match`, and not beside a block scope');
  }
  const entryRule = rule.on_field !== undefined;
  if (entryRule && rule.context?.read_intro) throw new RuleError(id, 'a rule with on_field may not say `read_intro`');
  const stray = strayBlockScope({ any_of: [rule.match] }, !entryRule);
  if (stray) throw new RuleError(id, `nothing reads \`within: ${stray}\` here (docs/DETECTORS.md)`);
  if (seq) {
    singleSource = seq.source;
    flags = seq.flags;
  } else if (isPatternLeaf(rule.match)) {
    singleSource = leafSource(rule.match, macros, id);
    flags = leafFlags(rule.match);
  }

  if (singleSource !== null) {
    const bad = restrictRegex(singleSource);
    if (bad.length) throw new RuleError(id, bad.join('; '));
    single = new RegExp(singleSource, flags);
  }
  const branches = branchSources
    ? branchSources.map((b) => {
        const bad = restrictRegex(b.source);
        if (bad.length) throw new RuleError(id, bad.join('; '));
        return new RegExp(b.source, b.flags);
      })
    : null;

  checkLeaves(rule.match, macros, id);

  for (const c of rule.context?.downgrade_on || []) {
    if (!IMPLEMENTED_CONTEXTS[c]) {
      throw new RuleError(id, `context "${c}" has no implementation in the shared context library`);
    }
  }
  for (const option of ['up_to_match', 'read_intro'] as const) {
    if (rule.context?.[option] && !rule.context.downgrade_on?.some((c) => LEAD_CONTEXTS.includes(c))) {
      throw new RuleError(id, `${option} needs ${LEAD_CONTEXTS.join(' or ')} in downgrade_on`);
    }
  }
  for (const c of Object.keys(rule.context?.downgrade_by_context || {})) {
    if (!rule.context?.downgrade_on?.includes(c)) {
      throw new RuleError(id, `downgrade_by_context names "${c}", which downgrade_on does not list`);
    }
  }

  return {
    rule,
    single,
    singleSource,
    branches,
    macros,
    skipPaths: (rule.skip_paths || []).map((g) => pathGlob(g, id)),
  };
}

// ── qualifiers ─────────────────────────────────────────────────────────────

const SECOND_PERSON_RE = /\b(?:you|your|yours|yourself)\b/i;

/**
 * Engine-computed facts about a match that `tier_on_region.with` may branch on. The verb and address tables are
 * `src/surfaces/agent-address.ts`, shared with the legacy `hidden_instruction` rules.
 */
export type QualifierName = 'addresses_agent' | 'weak_address' | 'imperative' | 'second_person';

export const QUALIFIER_NAMES: QualifierName[] = ['addresses_agent', 'weak_address', 'imperative', 'second_person'];

/** Compute a qualifier over the sentence containing a match. */
export function qualifies(name: string, text: string): boolean {
  if (name === 'addresses_agent') return addressesAgent(text);
  if (name === 'weak_address') return !addressesAgent(text) && AGENT_REF.test(text) && IMPERATIVE_VERB.test(text);
  if (name === 'imperative') return IMPERATIVE_VERB.test(text);
  if (name === 'second_person') return SECOND_PERSON_RE.test(text);
  return false;
}

// ── validators ─────────────────────────────────────────────────────────────

function shannon(s: string): number {
  const freq: { [c: string]: number } = {};
  for (const c of s) freq[c] = (freq[c] || 0) + 1;
  let h = 0;
  for (const k of Object.keys(freq)) {
    const p = freq[k] / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

export type ValidatorFn = (value: string, params: ValidatorSpec) => boolean;

/**
 * A validator that throws counts as "not validated", never as validated: the
 * finding is discarded and the failure recorded.
 */
export const VALIDATORS: { [name: string]: ValidatorFn } = {
  entropy_gate: (v, p) => {
    const min = typeof p.min_ratio === 'number' ? p.min_ratio : 0.72;
    if (v.length < 2) return false;
    return shannon(v) >= min * Math.log2(v.length);
  },
  not_placeholder_word: (v) => !isPlaceholderValue(v),
  not_truncated: (v) => !/(?:\.\.\.|…)\s*$/.test(v),
  base64_body: (v, p) => {
    const minLen = typeof p.min_len === 'number' ? p.min_len : 40;
    const minRatio = typeof p.min_ratio === 'number' ? p.min_ratio : 0.9;
    const minEntropy = typeof p.min_entropy === 'number' ? p.min_entropy : 3.5;
    const body = v.replace(/\s+/g, '');
    if (body.length < minLen) return false;
    const b64 = (body.match(/[A-Za-z0-9+/=]/g) || []).length;
    if (b64 / body.length < minRatio) return false;
    return shannon(body) >= minEntropy;
  },
  matching_end_banner: (v, p) => {
    if (typeof p.begin !== 'string' || typeof p.end !== 'string') return false;
    return new RegExp(p.begin).test(v) && new RegExp(p.end).test(v);
  },
  not_prefix_of: (v, p) => {
    const others: string[] = Array.isArray(p.shapes) ? p.shapes : [];
    return !others.some((o) => typeof o === 'string' && v.indexOf(o) === 0);
  },
  confusable_set: (v) => {
    // Unicode confusables, not script mixing.
    return !/[Ѐ-ӿͰ-Ͽ]/.test(v);
  },
  length_in: (v, p) => {
    const min = typeof p.min === 'number' ? p.min : 0;
    const max = typeof p.max === 'number' ? p.max : Infinity;
    return v.length >= min && v.length <= max;
  },
  /** A dist-tag or a range is not a pin. */
  not_semver_pin: (v, p) => {
    const eco = p.ecosystem === 'uv' ? 'uv' : 'npm';
    return !isExactVersionSpec(v, eco);
  },
  /**
   * The host is not loopback: `http://localhost:8644/health` crosses no network.
   * Added for `unencrypted_transport` (docs/DETECTORS.md).
   */
  not_loopback: (v) => {
    const host = hostOfUrl(v.trim());
    return host !== null && !isLoopbackHost(host);
  },
};

// ── the match pass ─────────────────────────────────────────────────────────

export interface RawMatch {
  /** Offset into the RAW source (views preserve offsets). */
  index: number;
  end: number;
  text: string;
  /** The branch of the rule's `any_of` that matched. */
  branch?: MatchNode;
}

function scopeSpan(scope: string, view: string, index: number): Range {
  if (scope === 'sentence' || scope === 'sentence_and_block') return sentenceAt(view, index);
  if (scope === 'line') return lineSpanAt(view, index);
  if (scope === 'block') return blockAt(view, index);
  return [0, view.length];
}

/** Does `node` match in the code block that `sentence` introduces? The block is read raw: the view may blank it. */
function matchesInBlock(node: MatchNode, sentence: Range, macros: Macros, ruleId: string, tok?: Tokenized): boolean {
  const block = tok && node.within === 'sentence_and_block' ? introducedBlock(tok, sentence) : null;
  return !!tok && !!block && evalFiltered(node, tok.raw.slice(...block), macros, ruleId).length > 0;
}

/**
 * Evaluate a match tree that did not compile to a single regex, returning its
 * spans. `all_of`'s span is the union of its children's. The caller applies the
 * `none_of` of `node` itself; `evalFiltered` does it for the nodes below.
 */
export function evalTree(
  node: MatchNode,
  view: string,
  macros: Macros,
  ruleId: string,
  scopeOf?: Range,
  tok?: Tokenized,
): RawMatch[] {
  const bound: Range = scopeOf || [0, view.length];
  const slice = view.slice(bound[0], bound[1]);

  if (node.any_of) {
    const out: RawMatch[] = [];
    for (const child of node.any_of) out.push(...evalFiltered(child, view, macros, ruleId, bound, tok));
    return out.sort((a, b) => a.index - b.index);
  }

  if (node.all_of) {
    const kids = node.all_of;
    const first = evalFiltered(kids[0], view, macros, ruleId, bound, tok);
    const out: RawMatch[] = [];
    for (const anchor of first) {
      let lo = anchor.index;
      let hi = anchor.end;
      let ok = true;
      for (let i = 1; i < kids.length; i++) {
        const kid = kids[i];
        const inner = kid.within ? scopeSpan(kid.within, view, anchor.index) : blockAt(view, anchor.index);
        const hits = evalFiltered(kid, view, macros, ruleId, inner, tok);
        const gap = kid.max_gap;
        const near =
          typeof gap === 'number'
            ? hits.filter((h) => Math.abs(h.index - anchor.end) <= gap || Math.abs(anchor.index - h.end) <= gap)
            : hits;
        if (!near.length) {
          // A match in the block does not widen the span: the finding stays on the sentence.
          if (matchesInBlock(kid, inner, macros, ruleId, tok)) continue;
          ok = false;
          break;
        }
        lo = Math.min(lo, near[0].index);
        hi = Math.max(hi, near[near.length - 1].end);
      }
      if (ok) out.push({ index: lo, end: hi, text: view.slice(lo, hi) });
    }
    return out;
  }

  if (node.none_of && !isPatternLeaf(node)) {
    // `none_of` with no sibling pattern has nothing to filter, so it matches
    // nothing. With a sibling pattern the leaf below runs and `noneOfBlocks`
    // applies the filter afterwards.
    return [];
  }

  const source = leafSource(node, macros, ruleId);
  const rx = new RegExp(source, `${leafFlags(node)}g`);
  const out: RawMatch[] = [];
  for (const m of slice.matchAll(rx)) {
    out.push({ index: bound[0] + m.index, end: bound[0] + m.index + m[0].length, text: m[0] });
  }
  return out;
}

/** The sentence up to the end of a match, with the text in double quotes cut: those words are what gets written. */
function leadOf(text: string, m: RawMatch): string {
  const [start, end] = sentenceAt(text, m.index);
  return text.slice(start, Math.min(end, m.end)).replace(/"[^"]*"/g, '""');
}

/** `evalTree`, less the matches that the node's own `none_of` blocks. */
function evalFiltered(
  node: MatchNode,
  view: string,
  macros: Macros,
  ruleId: string,
  scope?: Range,
  tok?: Tokenized,
): RawMatch[] {
  return evalTree(node, view, macros, ruleId, scope, tok).filter(
    (m) => !noneOfBlocks(node, view, macros, ruleId, m, tok),
  );
}

/** Does any `none_of` child match in the sentence of `m`, or in the text its `within` names? Evaluated last. */
export function noneOfBlocks(
  node: MatchNode,
  view: string,
  macros: Macros,
  ruleId: string,
  m: RawMatch,
  tok?: Tokenized,
): boolean {
  if (!node.none_of) return false;
  const scope = scopeSpan('sentence', view, m.index);
  for (const child of node.none_of) {
    if (child.up_to_match || child.within === 'intro') {
      const text = child.up_to_match ? leadOf(view, m) : tok ? introOf(tok, m.index) : '';
      if (evalFiltered(child, text, macros, ruleId).length) return true;
      continue;
    }
    if (evalFiltered(child, view, macros, ruleId, scope, tok).length) return true;
    if (matchesInBlock(child, scope, macros, ruleId, tok)) return true;
  }
  return false;
}

/** Every match of a compiled rule in `view`, each with the branch it came from. `blocked` applies the filters. */
function matchesOf({ rule, single, branches, macros }: CompiledRule, view: string, tok?: Tokenized): RawMatch[] {
  const run = (rx: RegExp): RawMatch[] =>
    [...view.matchAll(new RegExp(rx.source, `${rx.flags}g`))].map((m) => ({
      index: m.index,
      end: m.index + m[0].length,
      text: m[0],
    }));
  if (single) return run(single);
  if (!rule.match.any_of) return evalTree(rule.match, view, macros, rule.id, undefined, tok);
  return rule.match.any_of
    .flatMap((branch, i) =>
      (branches ? run(branches[i]) : evalTree(branch, view, macros, rule.id, undefined, tok)).map((m) => ({
        ...m,
        branch,
      })),
    )
    .sort((a, b) => a.index - b.index);
}

/** Does the `none_of` of the rule, or of the branch that matched, block this match in its sentence? */
function blocked({ rule, macros }: CompiledRule, view: string, m: RawMatch, tok?: Tokenized): boolean {
  return [rule.match, m.branch].some((n) => n?.none_of && noneOfBlocks(n, view, macros, rule.id, m, tok));
}

// ── severity resolution ────────────────────────────────────────────────────

export interface SeverityStep {
  step: 'base' | 'tier_on_region' | 'region_policy' | 'context_downgrade' | 'mode_cap';
  to: Severity;
  why?: string;
}

const FLOOR: Severity = SEVERITY_LADDER[SEVERITY_LADDER.length - 1];

/** Lower `s` by the step that `rule` sets for `context`. */
function downgrade(s: Severity, rule: Rule, context: string): Severity {
  const how = rule.context?.downgrade_by_context?.[context] ?? rule.context?.downgrade ?? 'one_step';
  if (how === 'to_floor') return FLOOR;
  const i = SEVERITY_LADDER.indexOf(s);
  return SEVERITY_LADDER[Math.min(i + 1, SEVERITY_LADDER.length - 1)];
}

/**
 * Resolve a finding's severity, recording every step that changed it. A
 * downgrade never removes a finding; the floor is `info`.
 */
export function resolveSeverity(
  rule: Rule,
  mode: Mode,
  region: RegionName | null,
  qualifierText: string,
  contexts: string[],
): { severity: Severity; trace: SeverityStep[]; applied: string[] } {
  const trace: SeverityStep[] = [{ step: 'base', to: rule.severity }];
  let sev = rule.severity;

  const tiers = rule.context?.tier_on_region || [];
  for (const t of tiers) {
    if (region !== null && t.region === region && qualifies(t.with, qualifierText)) {
      sev = t.severity;
      trace.push({ step: 'tier_on_region', to: sev, why: `${t.region} + ${t.with}` });
      break;
    }
  }

  const byMode = rule.context?.by_mode?.[mode] || { downgrades: 'all' as const };
  const allowed = byMode.downgrades;
  const applied: string[] = [];
  for (const c of contexts) {
    const permitted = allowed === 'all' || (Array.isArray(allowed) && allowed.indexOf(c) !== -1);
    if (!permitted) continue;
    sev = downgrade(sev, rule, c);
    applied.push(c);
    trace.push({ step: 'context_downgrade', to: sev, why: c });
  }

  return { severity: sev, trace, applied };
}

// ── per-rule budget ────────────────────────────────────────────────────────

export interface SkipRecord {
  rule: string;
  path: string;
  reason: 'timeout' | 'validator_error' | 'rule_error';
  detail?: string;
}

export class Budget {
  private started = 0;
  readonly skips: SkipRecord[] = [];
  start(): void {
    this.started = Date.now();
  }
  get elapsed(): number {
    return Date.now() - this.started;
  }
  exceeded(): boolean {
    return this.elapsed > PER_RULE_TIMEOUT_MS;
  }
}

// ── the evaluation entry points ────────────────────────────────────────────

export interface EngineFinding {
  rule: string;
  package?: string;
  category: string;
  severity: Severity;
  line?: number;
  endLine?: number;
  evidence: string;
  /** Why the severity was lowered, in the order applied: `in_code` from the fence policy, then the rule's contexts. */
  contexts: Array<ContextName | 'in_code'>;
  severity_trace: SeverityStep[];
}

export interface TextPassOptions {
  tok: Tokenized;
  mode: Mode;
  /** Read by `skip_paths` and by the `test_fixture` context. */
  path: string;
  /** The folder that `skip_paths` counts from. The working folder when absent. */
  root?: string;
  macros: Macros;
  skips: SkipRecord[];
  /** When set, a match at this raw offset is not a finding. */
  omit?: (index: number) => boolean;
}

/**
 * The raw source line containing an offset, trimmed and capped. It must match
 * `rawLineAt` in instruction-rules.ts, since evidence feeds the finding id, and it
 * reads the raw source because a masked view blanks what marks an example.
 */
function rawLineAt(src: string, index: number): string {
  const start = src.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  let end = src.indexOf('\n', index);
  if (end === -1) end = src.length;
  return src.slice(start, end).trim().slice(0, 200);
}

function evidenceFor(rule: Rule, raw: string, m: RawMatch): string {
  const show = rule.evidence?.show || 'line';
  if (show === 'match') return m.text.trim().slice(0, 200);
  if (show === 'block') {
    const b = blockAt(raw, m.index);
    return raw.slice(b[0], b[1]).replace(/\s+/g, ' ').trim().slice(0, 200);
  }
  return rawLineAt(raw, m.index);
}

function runValidators(rule: Rule, value: string, skips: SkipRecord[], path: string): boolean {
  for (const v of rule.validators || []) {
    const fn = VALIDATORS[v.name];
    if (!fn) {
      skips.push({ rule: rule.id, path, reason: 'rule_error', detail: `unknown validator ${v.name}` });
      return false;
    }
    try {
      if (!fn(value, v)) return false;
    } catch (e) {
      // "Not validated", never "validated".
      skips.push({ rule: rule.id, path, reason: 'validator_error', detail: `${v.name}: ${(e as Error).message}` });
      return false;
    }
  }
  return true;
}

/**
 * Collect the contexts that apply to a match.
 *
 * `quotedReason` returns the single most precise structural reason and is what
 * the legacy path uses; the rule's `downgrade_on` list decides whether that
 * reason is one this rule accepts. `test_fixture` is a property of the path,
 * so it is checked separately.
 */
function contextsFor(rule: Rule, tok: Tokenized, m: RawMatch, path: string): string[] {
  const wanted = rule.context?.downgrade_on || [];
  if (!wanted.length) return [];
  const out: string[] = [];
  const lead = rule.context?.up_to_match ? leadOf(tok.raw, m) : undefined;
  // As in the text of the match, a ban or an offer covers its own sentence: here, the last one.
  const line = rule.context?.read_intro ? introOf(tok, m.index) : '';
  const intro = line.slice(...sentenceAt(line, line.length - 1));
  let why = quotedReason(tok.raw, tok.code, m.index, lead);
  if (!why && PROHIBITION_RE.some((re) => re.test(intro))) why = 'quoted_negation';
  if (why && wanted.indexOf(why) !== -1) out.push(why);
  // One reason per match: a change that the text also forbids is not an offer.
  if (!out.length && wanted.includes('user_handoff')) {
    const sentence = lead ?? tok.raw.slice(...sentenceAt(tok.raw, m.index));
    if (handedToUser(sentence) || handedToUser(intro)) out.push('user_handoff');
  }
  if (wanted.indexOf('test_fixture') !== -1 && inTestFixture(path)) out.push('test_fixture');
  return out;
}

/**
 * Run one rule over one region set of one file. The caller drives pass order,
 * because emission order must match the shipped path: every rule over prose,
 * then every rule over the fenced view.
 */
export function runTextRule(
  compiled: CompiledRule,
  regions: RegionName[],
  opts: TextPassOptions,
  override?: { severity?: Severity; evidencePrefix?: string },
): EngineFinding[] {
  const { rule } = compiled;
  const { tok, mode, path, skips } = opts;
  if (skipsPath(compiled, path, opts.root ?? '')) return [];
  const view = viewOf(tok, regions);
  const found: { m: RawMatch; f: EngineFinding }[] = [];
  const budget = new Budget();
  budget.start();

  for (const m of matchesOf(compiled, view, tok)) {
    if (budget.exceeded()) {
      skips.push({ rule: rule.id, path, reason: 'timeout', detail: `${budget.elapsed}ms` });
      break;
    }
    if (blocked(compiled, view, m, tok)) continue;
    if (opts.omit?.(m.index)) continue;
    if (!runValidators(rule, m.text, skips, path)) continue;

    const region = regions.length === 1 ? regions[0] : null;
    const sentence = sentenceAt(tok.raw, m.index);
    const qualifierText = tok.raw.slice(sentence[0], sentence[1]);
    const ctxs = contextsFor(rule, tok, m, path);
    const based = m.branch?.severity ? { ...rule, severity: m.branch.severity } : rule;
    const res = resolveSeverity(based, mode, region, qualifierText, ctxs);

    // A region override (the fence policy) resolves before the context
    // downgrades, as the shipped path composes them, so a quoted directive in a
    // fence is medium-then-info, not high-then-medium. The corpus records it.
    const overrideSeverity = override?.severity;
    const resolved = overrideSeverity !== undefined ? applyContextsTo(overrideSeverity, based, mode, ctxs) : res;

    const prefix = override?.evidencePrefix || '';
    const f: EngineFinding = {
      rule: rule.id,
      package: rule.package,
      category: rule.category,
      severity: resolved.severity,
      line: lineOf(tok, m.index),
      evidence: prefix + evidenceFor(rule, tok.raw, m),
      // A fence policy that sets the severity is the `in_code` downgrade.
      contexts: [
        ...(overrideSeverity !== undefined ? ['in_code' as const] : []),
        ...(resolved.applied as ContextName[]),
      ],
      severity_trace: resolved.trace,
    };
    // `end_line` only where the rule asks: a window that cannot cross a newline
    // has no span, and the shipped finding carries no such field.
    if (rule.evidence?.report_span) {
      const endLine = lineOf(tok, Math.max(m.index, m.end - 1));
      if (endLine !== f.line) f.endLine = endLine;
    }
    found.push({ m, f });
  }

  if (!rule.match.any_of?.some((b) => b.severity)) return found.map(({ f }) => f);
  // Where branches set severities, the branch written first wins an overlap, so one text gives one finding.
  const kept: RawMatch[] = [];
  for (const branch of rule.match.any_of) {
    const own = found.map(({ m }) => m).filter((m) => m.branch === branch);
    kept.push(...own.filter((m) => !kept.some((k) => m.index < k.end && k.index < m.end)));
  }
  return found.filter(({ m }) => kept.includes(m)).map(({ f }) => f);
}

/** Apply the context downgrades to a severity a region override already set; see runTextRule. */
function applyContextsTo(
  start: Severity,
  rule: Rule,
  mode: Mode,
  contexts: string[],
): { severity: Severity; trace: SeverityStep[]; applied: string[] } {
  const byMode = rule.context?.by_mode?.[mode] || { downgrades: 'all' as const };
  const allowed = byMode.downgrades;
  const trace: SeverityStep[] = [
    { step: 'base', to: rule.severity },
    { step: 'region_policy', to: start, why: 'code region' },
  ];
  const applied: string[] = [];
  let sev = start;
  for (const c of contexts) {
    const permitted = allowed === 'all' || (Array.isArray(allowed) && allowed.indexOf(c) !== -1);
    if (!permitted) continue;
    sev = downgrade(sev, rule, c);
    applied.push(c);
    trace.push({ step: 'context_downgrade', to: sev, why: c });
  }
  return { severity: sev, trace, applied };
}

// ── structured surfaces: MCP server entries ────────────────────────────────

/**
 * An MCP server entry is a parsed record, not text with regions, so a rule reads
 * one named field of it with `on_field` (docs/DETECTORS.md).
 *
 * The shipped rule matches `entry.url.trim()` but reports `entry.url`, so
 * `on_field` yields the trimmed value for matching while `evidence.template`
 * interpolates the raw one. Evidence feeds the id; swapping them would rename
 * every `unencrypted_transport` finding in every baseline.
 */
export type EntryRecord = object;

/** A field of an entry, by name: rules name the field, so it is not known here. */
function entryField(entry: EntryRecord, field: string): unknown {
  return (entry as Record<string, unknown>)[field];
}

export function renderTemplate(template: string, entry: EntryRecord): string {
  return template.replace(/\{([a-z_][a-z0-9_]*)\}/gi, (_m, key: string) => {
    const v = entryField(entry, key);
    return v === undefined || v === null ? '' : String(v);
  });
}

export function runEntryRule(
  compiled: CompiledRule,
  entry: EntryRecord,
  mode: Mode,
  skips: SkipRecord[],
  path: string,
  root = '',
): EngineFinding[] {
  const { rule } = compiled;
  if (skipsPath(compiled, path, root)) return [];
  const field = rule.on_field;
  if (!field) throw new RuleError(rule.id, 'a rule on a structured surface needs on_field');
  const raw = entryField(entry, field);
  if (raw === undefined || raw === null || raw === '') return [];
  const value = String(raw).trim();

  const hits = matchesOf(compiled, value).filter((m) => !blocked(compiled, value, m));
  if (!hits.length) return [];
  // The branch written first decides the severity.
  const branch = rule.match.any_of?.find((b) => hits.some((m) => m.branch === b));

  if (!runValidators(rule, value, skips, path)) return [];

  const res = resolveSeverity({ ...rule, severity: branch?.severity ?? rule.severity }, mode, null, value, []);
  const template = rule.evidence?.template || `{${field}}`;
  return [
    {
      rule: rule.id,
      package: rule.package,
      category: rule.category,
      severity: res.severity,
      evidence: renderTemplate(template, entry),
      contexts: [],
      severity_trace: res.trace,
    },
  ];
}

/**
 * The baseline configuration: findings a project has reviewed and does not
 * want reported. Each entry names one finding by `id` and by `rule` or
 * `category`, and matches only that finding (ADR 0010, ADR 0013). A baselined finding
 * leaves `findings`, the counts and the exit code, and stays visible under
 * `baselined` and as a SARIF note.
 *
 * Not the allowlist: `.glance/allow.yml` matches what an auto-run item runs
 * and can pin its bytes with `sha256`. An id does not pin bytes.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseEntryList } from '../parsers/config-yaml';
import { escapeControls } from '../render-safe';
import { isInside } from './paths';
import { readsTreeFile } from '../tree-config';
import {
  CATEGORIES,
  DEFAULT_BASELINE_PATH,
  RULES,
  type BaselinedFinding,
  type Category,
  type Finding,
  type Warning,
  type TreeConfig,
} from './types';

/** Which baseline configuration a scan reads, and what it may cover. */
export interface BaselineConfig {
  /** The scanned directory. Entries match only findings inside it. */
  dir: string;
  /** The file to read. */
  file: string;
  /** The file as named in messages, unescaped: the --baseline value, or DEFAULT_BASELINE_PATH. */
  label: string;
  /** Named with --baseline, so it must exist. */
  named: boolean;
}

/** A baseline configuration and its entries; `entries` is null when the default file is absent. */
export interface Baseline extends BaselineConfig {
  entries: BaselineEntry[] | null;
}

/**
 * Read the baseline for a scan of `dir`: the --baseline file, else the tree's
 * DEFAULT_BASELINE_PATH when `tree` says it is read. Called before the walk, so a bad file fails at once.
 */
export function loadBaseline(dir: string, flag?: string, tree?: TreeConfig): Baseline {
  const config: BaselineConfig =
    flag === undefined
      ? { dir, file: path.join(dir, DEFAULT_BASELINE_PATH), label: DEFAULT_BASELINE_PATH, named: false }
      : { dir, file: path.resolve(flag), label: flag, named: true };
  if (flag === undefined && !readsTreeFile(tree, DEFAULT_BASELINE_PATH)) return { ...config, entries: null };
  return { ...config, entries: readBaseline(config) };
}

export interface BaselineEntry {
  id: string;
  /** The key the entry names its finding by, and that key's value. */
  key: 'rule' | 'category';
  name: string;
  reason: string;
  /** `<file> line N`, for errors about the entry. */
  at: string;
}

const KEYS = ['id', 'rule', 'category', 'reason'];
/** A surfaces finding id: `fingerprint()` in `index.ts`. */
const ID_RE = /^[0-9a-f]{8}$/;
/** Whether `e` names `f`: the id is equal, and so is the rule or category the entry gives. */
const names = (e: BaselineEntry, f: Finding): boolean => e.id === f.id && f[e.key] === e.name;

/**
 * The entries of `config`, or null when the default file is absent. A missing
 * named file, a path that is not a readable file, and any problem in the file
 * throw, naming the file.
 */
function readBaseline(config: BaselineConfig): BaselineEntry[] | null {
  const shown = (config.named ? '--baseline ' : '') + escapeControls(config.label);
  const stat = fs.statSync(config.file, { throwIfNoEntry: false });
  if (!stat) {
    if (config.named) throw new Error(`${shown}: no such file`);
    return null;
  }
  if (!stat.isFile()) throw new Error(`${shown}: not a file`);
  let text: string;
  try {
    text = fs.readFileSync(config.file, 'utf8');
  } catch (e) {
    throw new Error(`${shown}: cannot read it (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  return parseBaseline(text, escapeControls(config.label));
}

/**
 * Parse a baseline configuration: a mapping whose only key is `findings`, a
 * list of entries with `id`, `reason`, and `rule` or `category`, all strings.
 */
export function parseBaseline(text: string, label: string): BaselineEntry[] {
  const seen = new Map<string, number>();
  return parseEntryList(text, {
    label,
    listKey: 'findings',
    entryName: 'baseline entry',
    keys: KEYS,
    required: ['id', 'reason'],
    mappingOf: 'id, rule or category, reason',
  }).map(({ values: e, at }, i) => {
    if (!ID_RE.test(e.id))
      throw new Error(`${at('id')}: "id" must be a finding id, 8 lowercase hex digits as --json prints it`);
    if (e.rule !== undefined && e.category !== undefined)
      throw new Error(`${at('category')}: baseline entry ${i + 1} has "rule" and "category"; give one of them`);
    if (!(e.rule ?? e.category)?.trim())
      throw new Error(`${at()}: baseline entry ${i + 1}: "rule" is required, or "category" in its place`);
    const key = e.rule !== undefined ? 'rule' : 'category';
    const name = e[key];
    if (key === 'rule' && !(RULES as string[]).includes(name))
      throw new Error(
        CATEGORIES.includes(name as Category)
          ? `${at('rule')}: "${name}" is a category, not a rule; write it under "category", or give the rule that --json prints`
          : `${at('rule')}: unknown rule "${escapeControls(name)}"; run --list-rules`,
      );
    if (key === 'category' && !CATEGORIES.includes(name as Category))
      throw new Error(`${at('category')}: unknown category "${escapeControls(name)}"; run --list-categories`);
    const seenAs = `${key} ${name} ${e.id}`;
    const prior = seen.get(seenAs);
    if (prior !== undefined) throw new Error(`${at()}: baseline entry ${i + 1} repeats entry ${prior + 1}`);
    seen.set(seenAs, i);
    return { id: e.id, key, name, reason: e.reason, at: at() };
  });
}

/** The `baseline` warning: which file is in use, where it came from, and how many entries it has. */
export function baselineWarning(config: BaselineConfig, entries: number): Warning {
  const from = config.named ? 'from --baseline' : 'from the scanned directory';
  return {
    code: 'baseline',
    path: config.file,
    message:
      `using ${config.label} ${from} (${entries} entr${entries === 1 ? 'y' : 'ies'})` +
      (entries ? ': the findings it names are listed as baselined and not counted' : ''),
  };
}

/**
 * Move each finding an entry names from `findings` to `baselined`, and throw on an entry that applies to none.
 * A finding with a location outside `dir`, the scanned directory, is never baselined (ADR 0010).
 */
export function applyBaseline(
  findings: Finding[],
  entries: BaselineEntry[],
  dir: string,
): { findings: Finding[]; baselined: BaselinedFinding[] } {
  const outsideOf = (f: Finding): string[] => [f.path, ...(f.also_in || [])].filter((p) => !isInside(dir, p));
  const kept: Finding[] = [];
  const baselined: BaselinedFinding[] = [];
  const matched = new Set<BaselineEntry>();
  const byId = new Map<string, BaselineEntry[]>();
  for (const e of entries) byId.set(e.id, [...(byId.get(e.id) ?? []), e]);
  for (const f of findings) {
    const [entry, second] = (byId.get(f.id) ?? []).filter((e) => names(e, f));
    if (second) throw new Error(`${second.at}: this entry names the same finding as the one at ${entry.at}`);
    const paths = [f.path, ...(f.also_in || [])];
    const outside = outsideOf(f);
    if (entry && outside.length && outside.length < paths.length) {
      throw new Error(
        `${entry.at}: the ${entry.name} finding with id ${entry.id} matched, but it also has a location outside the scanned directory ` +
          `(${escapeControls(outside[0])}), and a baseline covers only the scanned directory. Remove the entry, or fix the copy outside the directory.`,
      );
    }
    if (entry && !outside.length) {
      matched.add(entry);
      baselined.push({
        id: f.id,
        rule: f.rule,
        category: f.category,
        severity: f.severity,
        path: f.path,
        ...(f.line !== undefined ? { line: f.line } : {}),
        ...(f.also_in?.length ? { occurrences: paths.length, also_in: f.also_in.slice() } : {}),
        reason: entry.reason,
      });
    } else {
      kept.push(f);
    }
  }
  const stale = entries.find((e) => !matched.has(e));
  // Only for a finding a baseline can cover: the advice below is to write an entry for it.
  const other = stale && findings.find((f) => f.id === stale.id && !names(stale, f) && !outsideOf(f).length);
  if (stale && other) {
    throw new Error(
      `${stale.at}: the id ${stale.id} is that of a finding with rule ${escapeControls(other.rule)} and category ${escapeControls(other.category)}, ` +
        `not ${stale.key} ${stale.name}. Write the rule or the category that --json prints for it.`,
    );
  }
  if (stale) {
    throw new Error(
      `${stale.at}: no ${stale.name} finding with id ${stale.id} in the scanned directory. ` +
        'Fix the id, or remove the entry if the finding is gone. If the scanned file changed, its finding may have a new id; review the finding before you baseline the new id.',
    );
  }
  return { findings: kept, baselined };
}

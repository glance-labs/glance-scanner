/**
 * Reads the scanner's own YAML config files, `.glance/allow.yml` and the
 * baseline configuration, with `js-yaml` (ADR 0002).
 *
 * Each is a mapping with one key, a list of entries, each a mapping of strings.
 * Every error names the file and line, and the caller exits 2. A config can be
 * planted by the scanned tree, so anchors, aliases, tags and a second document
 * are refused rather than expanded.
 */
import { constructFromEvents, CORE_SCHEMA, EVENT_ID, getScalarValue, parseEvents, YAMLException } from 'js-yaml';
import type { Event } from 'js-yaml';
import { escapeControls } from '../render-safe';

export interface ConfigEntry {
  /** Every key the entry has, each a string. */
  values: Record<string, string>;
  /** `<label> line N` for the entry, or for one of its keys. */
  at: (key?: string) => string;
}

export interface EntryListShape {
  /** The file as named in errors. */
  label: string;
  /** The one top-level key, e.g. `autorun` or `findings`. */
  listKey: string;
  /** What one entry is called in errors, e.g. `baseline entry`. */
  entryName: string;
  /** The keys an entry may have. */
  keys: readonly string[];
  /** The keys an entry must have, each non-blank. */
  required: readonly string[];
  /** The keys as an error names them to an entry that is not a mapping, when `required` leaves one out. */
  mappingOf?: string;
}

type Path = Array<string | number>;

/**
 * Parse `text` as `{ <listKey>: [ { key: "string", ... }, ... ] }`. An empty
 * file, one with only comments, and `<listKey>: []` give no entries.
 * Anything else throws `<label> line N: ...`.
 */
export function parseEntryList(text: string, shape: EntryListShape): ConfigEntry[] {
  const { label, listKey, entryName, keys, required } = shape;
  const lineStarts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  const lineAt = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const fail = (offset: number, message: string): never => {
    throw new Error(`${label} line ${lineAt(offset)}: ${message}`);
  };

  let index: ReturnType<typeof indexNodes> | undefined;
  let docs: unknown[];
  try {
    const events = parseEvents(text, {});
    index = indexNodes(text, events, fail);
    docs = constructFromEvents(events, { source: text, schema: CORE_SCHEMA, maxAliases: 0 });
  } catch (e) {
    if (!(e instanceof YAMLException)) throw e;
    // The constructor throws this, after the pass above has named every key.
    const reason =
      e.reason === 'duplicated mapping key'
        ? `duplicate key "${escapeControls(index?.keyNames.get(e.mark?.position ?? -1) ?? '')}"`
        : e.reason === 'tab characters must not be used in indentation'
          ? 'tab used for indentation; use spaces'
          : e.reason;
    throw new Error(`${label} line ${e.mark ? e.mark.line + 1 : 1}: ${reason}`);
  }
  const { starts, keyOrder, docStarts } = index;
  // An empty document, such as one a trailing `---` opens, holds nothing.
  const filled = docs.flatMap((doc, i) => (doc === null || doc === undefined ? [] : [i]));
  if (filled.length > 1) fail(docStarts.get(filled[1]) ?? 0, 'multiple documents are not supported');
  if (!filled.length) return [];
  const root = docs[filled[0]];
  const at = (...path: Path): string => JSON.stringify([filled[0], ...path]);
  const startOf = (...path: Path): number => starts.get(at(...path)) ?? 0;

  if (typeof root !== 'object' || Array.isArray(root))
    fail(startOf(), `expected a mapping whose only key is "${listKey}"`);
  // Keys as written and in file order; the object puts integer-like keys first and holds resolved names.
  for (const key of keyOrder.get(at()) ?? []) {
    if (key !== listKey)
      fail(startOf(key), `unknown key "${escapeControls(key)}"; the only top-level key is "${listKey}"`);
  }
  const list = (root as Record<string, unknown>)[listKey];
  if (list === undefined) return [];
  if (!Array.isArray(list)) return fail(startOf(listKey), `"${listKey}" must be a list of entries`);

  return list.map((item, i): ConfigEntry => {
    const n = i + 1;
    const entryStart = startOf(listKey, i);
    if (item === null || typeof item !== 'object' || Array.isArray(item))
      fail(entryStart, `${entryName} ${n} must be a mapping of ${shape.mappingOf ?? required.join(', ')}`);
    const values = item as Record<string, string>;
    const keyLines: Record<string, number> = {};
    for (const key of keyOrder.get(at(listKey, i)) ?? []) {
      const keyStart = startOf(listKey, i, key);
      if (!keys.includes(key))
        fail(
          keyStart,
          `unknown key "${escapeControls(key)}" in ${entryName} ${n}; allowed keys are ${keys.join(', ')}`,
        );
      if (typeof values[key] !== 'string') fail(keyStart, `"${key}" must be a string; quote the value`);
      keyLines[key] = lineAt(keyStart);
    }
    for (const key of required) {
      if (!values[key]?.trim()) fail(entryStart, `${entryName} ${n}: "${key}" is required`);
    }
    return { values, at: (key) => `${label} line ${(key !== undefined && keyLines[key]) || lineAt(entryStart)}` };
  });
}

/**
 * One pass over the events: the start offset of every key and list item by
 * path, each mapping's key names in file order, each key's name by offset (for
 * the duplicate-key message), and where each document starts. Offsets index
 * `text` as given, a leading BOM included. Anchors, aliases, tags and keys that
 * are empty, lists or mappings throw here.
 */
function indexNodes(text: string, events: Event[], fail: (offset: number, message: string) => never) {
  const starts = new Map<string, number>();
  const keyOrder = new Map<string, string[]>();
  const keyNames = new Map<number, string>();
  const docStarts = new Map<number, number>();
  // `keys` is a mapping's entry in `keyOrder`, held here so a key is added without a lookup.
  const stack: Array<{
    path: Path;
    kind: 'document' | 'mapping' | 'sequence';
    start: number;
    n: number;
    key: string;
    keys: string[];
  }> = [];
  const dash = /\n[ \t]*-(?=\s|$)/g;
  let docs = 0;
  let explicit = false;
  let end = 0;
  for (const event of events) {
    if (event.type === EVENT_ID.POP) {
      stack.pop();
      continue;
    }
    if (event.type === EVENT_ID.DOCUMENT) {
      stack.push({ path: [docs++], kind: 'document', start: 0, n: 0, key: '', keys: [] });
      explicit = event.explicitStart;
      continue;
    }
    if (event.type === EVENT_ID.ALIAS || event.anchorStart >= 0)
      fail(event.anchorStart, 'anchors and aliases are not supported');
    if (event.tagStart >= 0) fail(event.tagStart, 'tags are not supported');
    const parent = stack[stack.length - 1];
    const scalar = event.type === EVENT_ID.SCALAR;
    // An empty node (`-` alone, or `key:` with no value) has valueStart -1. An empty
    // list item starts at the list's start if it comes first, else at the next line
    // that starts with `-` after the previous node. Other empty nodes need no start.
    let start: number;
    if (!scalar) start = event.start;
    else if (event.valueStart >= 0) start = event.valueStart;
    else if (parent.kind !== 'sequence') start = -1;
    else if (parent.n === 0) start = parent.start;
    else {
      dash.lastIndex = end;
      start = (dash.exec(text)?.index ?? end - 1) + 1;
    }
    end = !scalar ? event.start : Math.max(end, event.valueEnd, start + 1);
    const path =
      parent.kind === 'document' ? parent.path : [...parent.path, parent.kind === 'sequence' ? parent.n : parent.key];
    if (parent.kind === 'mapping' && parent.n % 2 === 0) {
      if (!scalar) fail(start, 'a key must be a single value, not a list or a mapping');
      if (event.valueStart < 0) fail(parent.start, 'a key cannot be empty');
      parent.key = getScalarValue(text, event);
      path[path.length - 1] = parent.key;
      keyNames.set(start, parent.key);
      parent.keys.push(parent.key);
    }
    // A mapping value is found by its key's line, so only keys and other nodes are recorded.
    if (parent.kind !== 'mapping' || parent.n % 2 === 0) starts.set(JSON.stringify(path), start);
    // A `---` that opens a document starts a line; `-1 + 1` is the file's first line.
    if (parent.kind === 'document') docStarts.set(docs - 1, explicit ? text.lastIndexOf('\n---', start) + 1 : start);
    parent.n++;
    if (!scalar) {
      const keys: string[] = [];
      if (event.type === EVENT_ID.MAPPING) keyOrder.set(JSON.stringify(path), keys);
      stack.push({ path, kind: event.type === EVENT_ID.MAPPING ? 'mapping' : 'sequence', start, n: 0, key: '', keys });
    }
  }
  return { starts, keyOrder, keyNames, docStarts };
}

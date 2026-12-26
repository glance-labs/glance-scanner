/**
 * A strict YAML subset parser, for detector manifests and rule files. Rule
 * files are attacker-adjacent, so it refuses everything outside a closed subset
 * rather than depending on a permissive parser (ADR 0002).
 *
 * What is accepted:
 *   - block mappings (`key: value`), block sequences (`- item`)
 *   - nesting by indentation, SPACES ONLY
 *   - plain, single-quoted and double-quoted scalars
 *   - flow collections: `[a, b]` and `{a: b}`
 *   - block scalars: `|`, `|-`, `>`, `>-`
 *   - comments: `#` at line start, or preceded by whitespace, outside quotes
 *   - `null` / `~` / empty, `true` / `false`, integers, floats
 *
 * What is REFUSED, loudly, with a line number:
 *   - tabs used for indentation
 *   - anchors (`&a`), aliases (`*a`), tags (`!!str`), merge keys (`<<`)
 *   - more than one document
 *
 * Rule files single-quote their regexes: backslash is literal and `''` is the
 * only escape, so a regex full of `\`, `[`, `{`, `:` and `#` passes unchanged.
 */

export class YamlError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(`line ${line}: ${message}`);
    this.line = line;
    this.name = 'YamlError';
  }
}

export type YamlValue = string | number | boolean | null | YamlValue[] | { [k: string]: YamlValue };

interface Line {
  /** 1-based, for error messages. */
  n: number;
  indent: number;
  text: string;
}

/** Strip a trailing comment that is outside quotes. */
function stripComment(s: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inSingle) {
      if (c === "'") {
        if (s[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === '"') inDouble = false;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      continue;
    }
    if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

function parseDoubleQuoted(body: string, line: number): string {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const e = body[++i];
    if (e === undefined) throw new YamlError('trailing backslash in double-quoted scalar', line);
    if (e === 'n') out += '\n';
    else if (e === 't') out += '\t';
    else if (e === 'r') out += '\r';
    else if (e === '0') out += '\0';
    else if (e === '"') out += '"';
    else if (e === '\\') out += '\\';
    else if (e === '/') out += '/';
    else if (e === 'u') {
      const hex = body.slice(i + 1, i + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new YamlError('bad \\u escape', line);
      out += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else {
      throw new YamlError(`unsupported escape \\${e} in double-quoted scalar`, line);
    }
  }
  return out;
}

function parseSingleQuoted(body: string): string {
  // YAML single quotes: backslash is literal, '' is the only escape.
  return body.replace(/''/g, "'");
}

/** A plain (unquoted) scalar, resolved to its type. */
function plainScalar(s: string, line: number): YamlValue {
  const t = s.trim();
  if (t === '' || t === '~' || t === 'null' || t === 'Null' || t === 'NULL') return null;
  if (t === 'true' || t === 'True' || t === 'TRUE') return true;
  if (t === 'false' || t === 'False' || t === 'FALSE') return false;
  if (/^[&*]/.test(t)) throw new YamlError('anchors and aliases are not supported', line);
  if (/^!/.test(t)) throw new YamlError('tags are not supported', line);
  if (/^-?\d+$/.test(t)) return parseInt(t, 10);
  if (/^-?\d*\.\d+(?:[eE][-+]?\d+)?$/.test(t)) return parseFloat(t);
  return t;
}

/** Parse a scalar that may be quoted. Used for values and for flow items. */
function scalar(s: string, line: number): YamlValue {
  const t = s.trim();
  if (t.length >= 2 && t[0] === "'" && t[t.length - 1] === "'") {
    return parseSingleQuoted(t.slice(1, -1));
  }
  if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') {
    return parseDoubleQuoted(t.slice(1, -1), line);
  }
  return plainScalar(t, line);
}

/**
 * Split a flow collection body on commas that are outside quotes and outside
 * nested brackets. A naive `.split(',')` cuts regexes like `{0,40}` in half.
 */
function splitFlow(body: string, line: number): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let cur = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (inSingle) {
      cur += c;
      if (c === "'") {
        if (body[i + 1] === "'") {
          cur += body[++i];
        } else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      cur += c;
      if (c === '\\' && body[i + 1] !== undefined) {
        cur += body[++i];
        continue;
      }
      if (c === '"') inDouble = false;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      cur += c;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      cur += c;
      continue;
    }
    if (c === '[' || c === '{') {
      depth++;
      cur += c;
      continue;
    }
    if (c === ']' || c === '}') {
      depth--;
      cur += c;
      continue;
    }
    if (c === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  if (depth !== 0) throw new YamlError('unbalanced brackets in flow collection', line);
  if (cur.trim() !== '' || parts.length) parts.push(cur);
  return parts;
}

/** Find the index of the `:` separating a flow mapping key from its value. */
function flowColon(s: string): number {
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inSingle) {
      if (c === "'") {
        if (s[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === '"') inDouble = false;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      continue;
    }
    if (c === '[' || c === '{') {
      depth++;
      continue;
    }
    if (c === ']' || c === '}') {
      depth--;
      continue;
    }
    if (c === ':' && depth === 0 && (i + 1 === s.length || /[\s]/.test(s[i + 1]))) return i;
  }
  return -1;
}

function parseFlow(s: string, line: number): YamlValue {
  const t = s.trim();
  if (t[0] === '[') {
    if (t[t.length - 1] !== ']') throw new YamlError('unterminated flow sequence', line);
    const body = t.slice(1, -1).trim();
    if (body === '') return [];
    return splitFlow(body, line).map((p) => parseValueInline(p, line));
  }
  if (t[0] === '{') {
    if (t[t.length - 1] !== '}') throw new YamlError('unterminated flow mapping', line);
    const body = t.slice(1, -1).trim();
    const out: { [k: string]: YamlValue } = {};
    if (body === '') return out;
    for (const p of splitFlow(body, line)) {
      if (p.trim() === '') continue;
      const ci = flowColon(p);
      if (ci === -1) throw new YamlError(`flow mapping entry without a value: ${p.trim()}`, line);
      const k = String(scalar(p.slice(0, ci), line));
      out[k] = parseValueInline(p.slice(ci + 1), line);
    }
    return out;
  }
  throw new YamlError('not a flow collection', line);
}

function parseValueInline(s: string, line: number): YamlValue {
  const t = s.trim();
  if (t[0] === '[' || t[0] === '{') return parseFlow(t, line);
  return scalar(t, line);
}

/** Split a block mapping line into key and the rest. Returns null if not a mapping line. */
function splitKey(text: string, line: number): { key: string; rest: string } | null {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inSingle) {
      if (c === "'") {
        if (text[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === '"') inDouble = false;
      continue;
    }
    if (c === "'") {
      if (i === 0) {
        inSingle = true;
        continue;
      }
      continue;
    }
    if (c === '"') {
      if (i === 0) {
        inDouble = true;
        continue;
      }
      continue;
    }
    if (c === '[' || c === '{') return null; // a flow collection, not a key
    if (c === ':' && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      const key = text.slice(0, i).trim();
      if (key === '') throw new YamlError('empty mapping key', line);
      if (key === '<<') throw new YamlError('merge keys are not supported', line);
      return { key: String(scalar(key, line)), rest: text.slice(i + 1).trim() };
    }
  }
  return null;
}

export function parseYaml(src: string): YamlValue {
  const rawLines = src.split(/\r?\n/);
  const lines: Line[] = [];
  let docSeen = false;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const n = i + 1;
    if (/^\t/.test(raw) || /^ *\t/.test(raw)) {
      throw new YamlError('tab used for indentation; use spaces', n);
    }
    const noComment = stripComment(raw);
    if (noComment.trim() === '') continue;
    if (/^---\s*$/.test(noComment.trim())) {
      if (docSeen) throw new YamlError('multiple documents are not supported', n);
      docSeen = true;
      continue;
    }
    if (/^\.\.\.\s*$/.test(noComment.trim())) continue;
    const indent = noComment.length - noComment.replace(/^ +/, '').length;
    lines.push({ n, indent, text: noComment.slice(indent).replace(/\s+$/, '') });
  }

  if (!lines.length) return null;

  // Shared by the mutually recursive block parsers below.
  let cursor = 0;

  /** Read a block scalar body (`|` / `>`), which is raw text, comments and all. */
  function blockScalar(header: string, parentIndent: number, startLine: number): string {
    const folded = header[0] === '>';
    const chomp = header.indexOf('-') !== -1 ? 'strip' : header.indexOf('+') !== -1 ? 'keep' : 'clip';
    // Block scalar bodies are raw: re-read them from rawLines so a `#` inside
    // the text is content, not a comment.
    const bodyRaw: string[] = [];
    let i = startLine; // 0-based index into rawLines, first body line
    let bodyIndent = -1;
    for (; i < rawLines.length; i++) {
      const r = rawLines[i];
      if (r.trim() === '') {
        bodyRaw.push('');
        continue;
      }
      const ind = r.length - r.replace(/^ +/, '').length;
      if (ind <= parentIndent) break;
      if (bodyIndent === -1) bodyIndent = ind;
      if (ind < bodyIndent) break;
      bodyRaw.push(r.slice(bodyIndent));
    }
    // Advance the block cursor past every line consumed here.
    const lastConsumed = i; // exclusive, 0-based
    while (cursor < lines.length && lines[cursor].n <= lastConsumed) cursor++;

    while (bodyRaw.length && bodyRaw[bodyRaw.length - 1] === '') bodyRaw.pop();
    let out: string;
    if (folded) {
      out = '';
      for (let k = 0; k < bodyRaw.length; k++) {
        const cur = bodyRaw[k];
        out += cur;
        if (k === bodyRaw.length - 1) continue;
        const next = bodyRaw[k + 1];
        out += cur === '' || next === '' || /^\s/.test(next) ? '\n' : ' ';
      }
    } else {
      out = bodyRaw.join('\n');
    }
    if (chomp === 'strip') return out.replace(/\n+$/, '');
    return `${out}\n`;
  }

  function parseBlock(indent: number): YamlValue {
    if (cursor >= lines.length) return null;
    if (lines[cursor].text.startsWith('- ') || lines[cursor].text === '-') return parseSeq(indent);
    return parseMap(indent);
  }

  function parseSeq(indent: number): YamlValue[] {
    const out: YamlValue[] = [];
    while (cursor < lines.length && lines[cursor].indent === indent) {
      const ln = lines[cursor];
      if (!(ln.text.startsWith('- ') || ln.text === '-')) break;
      const rest = ln.text === '-' ? '' : ln.text.slice(2).trim();
      cursor++;
      if (rest === '') {
        // Value is the indented block beneath.
        if (cursor < lines.length && lines[cursor].indent > indent) out.push(parseBlock(lines[cursor].indent));
        else out.push(null);
        continue;
      }
      // `- key: value` opens a mapping whose first key sits on the dash line.
      const kv = splitKey(rest, ln.n);
      if (kv) {
        const itemIndent = indent + 2;
        const map: { [k: string]: YamlValue } = {};
        assign(map, kv, itemIndent, ln.n);
        while (cursor < lines.length && lines[cursor].indent >= itemIndent) {
          if (lines[cursor].indent !== itemIndent) {
            throw new YamlError('unexpected indentation inside a sequence item', lines[cursor].n);
          }
          const k2 = splitKey(lines[cursor].text, lines[cursor].n);
          if (!k2) break;
          const at = lines[cursor];
          cursor++;
          assign(map, k2, itemIndent, at.n);
        }
        out.push(map);
        continue;
      }
      if (rest[0] === '|' || rest[0] === '>') {
        out.push(blockScalar(rest, indent, ln.n));
        continue;
      }
      out.push(parseValueInline(rest, ln.n));
    }
    return out;
  }

  function assign(
    map: { [k: string]: YamlValue },
    kv: { key: string; rest: string },
    indent: number,
    lineNo: number,
  ): void {
    if (Object.hasOwn(map, kv.key)) {
      throw new YamlError(`duplicate key "${kv.key}"`, lineNo);
    }
    if (kv.rest === '') {
      if (cursor < lines.length && lines[cursor].indent > indent) {
        map[kv.key] = parseBlock(lines[cursor].indent);
      } else if (
        cursor < lines.length &&
        lines[cursor].indent === indent &&
        (lines[cursor].text.startsWith('- ') || lines[cursor].text === '-')
      ) {
        // A sequence may sit at the same indentation as its key.
        map[kv.key] = parseSeq(indent);
      } else {
        map[kv.key] = null;
      }
      return;
    }
    if (kv.rest[0] === '|' || kv.rest[0] === '>') {
      map[kv.key] = blockScalar(kv.rest, indent, lineNo);
      return;
    }
    map[kv.key] = parseValueInline(kv.rest, lineNo);
  }

  function parseMap(indent: number): { [k: string]: YamlValue } {
    const map: { [k: string]: YamlValue } = {};
    while (cursor < lines.length && lines[cursor].indent === indent) {
      const ln = lines[cursor];
      if (ln.text.startsWith('- ') || ln.text === '-') break;
      const kv = splitKey(ln.text, ln.n);
      if (!kv) throw new YamlError(`expected "key: value", got: ${ln.text.slice(0, 60)}`, ln.n);
      cursor++;
      assign(map, kv, indent, ln.n);
    }
    return map;
  }

  const root = parseBlock(lines[0].indent);
  if (cursor < lines.length) {
    throw new YamlError('unexpected content after the document root', lines[cursor].n);
  }
  return root;
}

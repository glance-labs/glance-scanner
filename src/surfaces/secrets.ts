/**
 * Literal-secret detection by value shape, not by name. Nearly every MCP
 * config has an `API_KEY`, and nearly all hold a reference such as
 * `${OPENAI_API_KEY}`: a pointer, not a secret. A leak carries the value
 * (`N5_env_reference.json`). Why each shape and gate is as it is:
 * `docs/detection-notes.md#secrets`.
 */

import { eachMatch } from './text';

/** A value that names a variable rather than holding one. */
const REFERENCE_RE = [
  /^\$\{[^}]+\}$/, // ${VAR}
  /^\$[A-Za-z_][A-Za-z0-9_]*$/, // $VAR
  /^\{\{[^}]+\}\}$/, // {{VAR}}
  /^%[A-Za-z_][A-Za-z0-9_]*%$/, // %VAR% (Windows)
  /^env:[A-Za-z_]/i, // env:VAR
  /^\$\(.*\)$/, // $(cmd) -- a reference, though see command rules
];

/** Obvious non-secrets that happen to be long. Shared with the detector engine. */
import { PLACEHOLDER_RE } from '../detectors/contexts';

/**
 * Value shapes that are credentials on sight. Vendor prefixes only; the
 * generic high-entropy rule, the one that can be wrong, is in secretShape.
 *
 * openai is anchored with `(?!ant-)` rather than ordered after anthropic,
 * because findSecretsInText collects every matching shape and would still
 * report a duplicate openai finding. The reachability test catches a
 * shape shadowed into dead code.
 *
 * A body charset that holds `-` ends in `(?![A-Za-z0-9_])`, not `\b`: `\b`
 * needs a word character on its left, so a key ending in `-` would go unlabelled.
 * A `-` after the key still ends the match.
 */
const SECRET_SHAPES: Array<{ name: string; re: RegExp; literal?: boolean }> = [
  { name: 'openai', re: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_])/ },
  { name: 'anthropic', re: /\bsk-ant-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_])/ },
  { name: 'github_pat', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/ },
  { name: 'github_fine', re: /\bgithub_pat_[A-Za-z0-9_]{50,}\b/ },
  { name: 'aws_akid', re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[A-Z0-9]{16}\b/ },
  { name: 'google', re: /\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_])/ },
  { name: 'slack', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9_])/ },
  { name: 'stripe', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/ },
  { name: 'gitlab', re: /\bglpat-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_])/ },
  { name: 'npm', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: 'hf', re: /\bhf_[A-Za-z0-9]{30,}\b/ },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_])/ },
  { name: 'private_key', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/, literal: true },
];

/** The declared shape names, in list order. Exported so a reachability test can
 *  assert every shape is matchable — no shape shadowed into dead code. */
export const SECRET_SHAPE_NAMES: string[] = SECRET_SHAPES.map((s) => s.name);

/**
 * A trailing `...` or `…` is documentation's "not a real value". Vendor
 * charsets exclude `.`, so it ends the value or directly follows the match,
 * across at most the token's own separator.
 */
const TRUNCATION_TAIL = /(?:\.\.\.|…)$/;
const TRUNCATION_AFTER = /^[-_]{0,2}(?:\.\.\.|…)/;

/** True when the value itself ends in a truncation marker. */
function endsInTruncation(value: string): boolean {
  return TRUNCATION_TAIL.test(value.trim());
}

/** True when a match at [index, index+len) is immediately truncated. */
function truncatedAfterMatch(text: string, index: number, len: number): boolean {
  return TRUNCATION_AFTER.test(text.slice(index + len));
}

/** True when the value is a pointer to a secret rather than the secret. */
export function isReference(value: string): boolean {
  const v = value.trim();
  if (!v) return true;
  return REFERENCE_RE.some((re) => re.test(v));
}

function isPlaceholder(value: string): boolean {
  const v = value.trim();
  return PLACEHOLDER_RE.some((re) => re.test(v));
}

/** Shannon entropy in bits per character. */
function entropy(s: string): number {
  const freq: Record<string, number> = {};
  for (const c of s) freq[c] = (freq[c] || 0) + 1;
  let h = 0;
  for (const k of Object.keys(freq)) {
    const p = freq[k] / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * The value's shape name if it looks like a literal credential, else null; a
 * reference or placeholder is always null. `name` is the env var, header or
 * `--flag` the value is assigned to; only the hex rule reads it.
 */
export function secretShape(value: string, name?: string): string | null {
  const v = (value || '').trim();
  if (!v || isReference(v) || isPlaceholder(v)) return null;
  // A value truncated with `...`/`…` is an illustrative stand-in, not a leak,
  // whatever shape its prefix matches.
  if (endsInTruncation(v)) return null;

  for (const s of SECRET_SHAPES) {
    if (s.name === 'private_key') {
      // The BEGIN banner is documentation's shape as much as a key's; the
      // signal is the body between the banners (see privateKeyBodyIsReal).
      const m = new RegExp(s.re.source).exec(v);
      if (m && privateKeyBodyIsReal(v.slice(m.index))) return s.name;
      continue;
    }
    if (s.re.test(v)) return s.name;
  }

  // Hex is a hash as often as a key, and its 4-bit ceiling sits under the
  // generic gate, so only the name can tell them apart.
  const hex = HEX_VALUE.exec(v);
  if (hex) return name && isCredentialName(name) && isHexSecret(hex[1]) ? 'high_entropy' : null;

  // Generic fallback: a long, high-entropy, single-token opaque string with
  // no spaces, no path separators and no dots that would make it a hostname.
  if (
    v.length >= 32 &&
    /^[A-Za-z0-9_\-+/=]+$/.test(v) &&
    /[0-9]/.test(v) &&
    /[A-Za-z]/.test(v) &&
    !GENERIC_PLACEHOLDER_WORD.test(v) &&
    entropy(v) >= ENTROPY_FLOOR * Math.log2(v.length)
  ) {
    return 'high_entropy';
  }
  return null;
}

/** Hex digits, optionally dash-grouped (a UUID), after `0x` or an auth scheme. */
const HEX_VALUE = /^(?:(?:bearer|token)\s+|0x)?([0-9a-f]+(?:-[0-9a-f]+)*)$/i;

/**
 * 32+ undashed hex digits that are not filler. Random hex of 32 characters
 * measured no lower than 2.87 bits in 200,000 draws; `deadbeef` repeated is
 * 2.16. A UUID stays out: its dashes and version digit mark an identifier.
 */
function isHexSecret(h: string): boolean {
  return /^[0-9a-f]{32,}$/i.test(h) && /[0-9]/.test(h) && /[a-f]/i.test(h) && entropy(h) >= 2.5 && !isPeriodic(h);
}

/** `0123456789abcdef` repeated has full hex entropy, so check for a period. */
function isPeriodic(s: string): boolean {
  for (let p = 1; p <= 16 && p < s.length; p++) {
    let i = p;
    while (i < s.length && s[i] === s[i - p]) i++;
    if (i === s.length) return true;
  }
  return false;
}

/** A last word that makes an assigned value a credential. */
const CREDENTIAL_WORDS = new Set([
  'secret',
  'secrets',
  'token',
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'pass',
  'pat',
  'auth',
  'authorization',
  'credential',
  'credentials',
  'key',
  'keys',
]);

/** A credential word written as one compound, such as `apitoken`, keeps its prefix here. */
const COMPOUND =
  /^(?:api|access|auth|secret|private|client|session|refresh|bot|app|master|signing|encryption|hmac|oauth)(?:secret|token|password|key)$/;

/** A key that is public or a cache key is not a secret. */
const KEY_VETO = new Set(['public', 'pub', 'cache']);

/** Words after the credential word that describe its encoding, as in `SECRET_KEY_BASE`. */
const ENCODING_WORDS = new Set(['base', 'hex', 'value']);

/**
 * The last word decides, so `WEBHOOK_REQUEST_SECRET` is a credential and
 * `API_KEY_ID` is not. `PUBKEY` and `MONKEY` are not compounds of a credential.
 */
function isCredentialName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  while (words.length > 1 && ENCODING_WORDS.has(words[words.length - 1])) words.pop();
  const last = words[words.length - 1];
  if (/^keys?$/.test(last) && KEY_VETO.has(words[words.length - 2])) return false;
  return CREDENTIAL_WORDS.has(last) || COMPOUND.test(last ?? '');
}

/**
 * `entropy >= K * log2(len)`: K=0.72 sits between the known false positive
 * (0.706) and the lowest real token (0.764), a thin margin, so
 * GENERIC_PLACEHOLDER_WORD gates too (`docs/detection-notes.md#secrets`).
 */
const ENTROPY_FLOOR = 0.72;

/**
 * A placeholder word inside a credential-shaped token (`FAKE`, `TESTING`).
 * Independent of entropy, so the thin margin above cannot let one through.
 */
const GENERIC_PLACEHOLDER_WORD = /(fake|testing|mock|dummy|sample|example|placeholder|not[-_]?real)/i;

/**
 * A PEM private-key banner is real only when a credential-shaped body sits
 * between BEGIN and END, in a literal multiline PEM or the JSON-escaped
 * form. The smallest real body, Ed25519 PKCS#8, is 64 base64 characters and
 * documentation bodies strip to 0-11, so the floor is 40.
 */
function privateKeyBodyIsReal(fromBegin: string): boolean {
  // A real key has a matching END banner. Without one, a prose mention of the
  // BEGIN banner would sweep the rest of the document into the body.
  const end = fromBegin.slice(0, 8000).search(/-----\s*END[^-]*-----/i);
  if (end === -1) return false;

  const between = fromBegin.slice(0, end).replace(/^-----BEGIN[^-]*-----/i, '');
  // The body between the banners is base64 lines and nothing else. Require it
  // to be PREDOMINANTLY base64 once whitespace (real `\n` or the escaped `\n`)
  // is removed: a real PEM is ~100%, `...` and prose are far below.
  const nonSpace = between.replace(/\s/g, '').replace(/\\n/g, '');
  const body = nonSpace.replace(/[^A-Za-z0-9+/=]/g, '');
  if (!nonSpace.length) return false;
  const base64Ratio = body.length / nonSpace.length;
  return body.length >= 40 && base64Ratio >= 0.9 && entropy(body) >= 3.5;
}

/**
 * A vendor-prefixed token whose body is filler, such as `sk-xxxxxxxxxxxxxxxx`.
 * secretShape refuses placeholders before the shape list; findSecretsInText
 * uses this. Four identical characters in a row almost never occur in a real
 * key: about 1 in 12,000 for 20 base62 characters. `private_key` is gated on
 * its body instead (privateKeyBodyIsReal). `N13_high_entropy_prose.md` pins the
 * same refusal on the shape list.
 */
function isFillerToken(match: string): boolean {
  if (isPlaceholder(match)) return true;
  if (hasFillerRun(match) || hasCountingRun(match)) return true;
  if (/(your|example|placeholder|redacted|changeme|dummy|sample|todo|fixme)/i.test(match)) return true;
  return placeholderBody(match);
}

const FILLER_RUN = /(.)\1{3,}/;

/**
 * Whether 12 characters count up one step at a time, alone or as two interleaved counts. A format
 * example is written so (`AIzaSyA1B2C3…`, `abcdef…`); a random key almost never is. Digits wrap.
 */
function hasCountingRun(match: string): boolean {
  const next = (a: string, b: string) =>
    /\d/.test(a)
      ? b === String((Number(a) + 1) % 10)
      : /[a-y]/i.test(a) && b === String.fromCharCode(a.charCodeAt(0) + 1);
  for (const stride of [1, 2]) {
    let run = stride;
    for (let i = stride; i < match.length; i++) {
      run = next(match[i - stride], match[i]) ? run + 1 : stride;
      if (run >= 12) return true;
    }
  }
  return false;
}

/**
 * Four identical characters in a row. Digits-only segments that vary are skipped
 * when a segment after the prefix has a letter, since Slack's hold such a run 1
 * time in 50; every other segment is checked. Else the whole token is.
 */
function hasFillerRun(match: string): boolean {
  const prefix = SEPARATED_PREFIX.exec(match);
  if (!prefix || /([-_])\1{3,}/.test(match)) return FILLER_RUN.test(match);
  const kept = match
    .slice(prefix[0].length)
    .split(/[-_]/)
    .filter((seg) => !/^\d+$/.test(seg) || /^(.)\1*$/.test(seg));
  if (!kept.some((seg) => /[A-Za-z]/.test(seg))) return FILLER_RUN.test(match);
  return kept.some((seg) => FILLER_RUN.test(seg));
}

/**
 * A body made only of placeholder words, short digit runs and runs of one
 * character, such as `xoxb-qa-invalid-000` or `xoxb-test-qqq-000`. One
 * real-looking segment keeps the match.
 */
function placeholderBody(match: string): boolean {
  const prefix = SEPARATED_PREFIX.exec(match);
  if (!prefix) return false;
  const segments = match.slice(prefix[0].length).split(/[-_]+/).filter(Boolean);
  return segments.length > 0 && segments.every((seg) => PLACEHOLDER_SEGMENT.test(seg) || /^(.)\1*$/.test(seg));
}

/**
 * Vendor prefixes followed by a separator. A shape without one (`AIza`, `AKIA`,
 * `eyJ`) has no body to split, so a short last segment is part of the key.
 */
const SEPARATED_PREFIX =
  /^(?:xox[baprs]|sk-ant|sk(?:-(?:proj|svcacct|admin))?|glpat|gh[pousr]|github_pat|npm|hf|(?:sk|rk)_(?:live|test))[-_]/;

const PLACEHOLDER_SEGMENT =
  /^(qa|test|testing|fake|mock|invalid|demo|dev|local|foo|bar|baz|abc|xyz|token|key|secret|bot|app|user|\d{1,6})$/i;

/**
 * Find literal credentials inside free text (an instruction file), returning the
 * character offset of each. Used by `credential_leak`.
 */
export function findSecretsInText(text: string): Array<{ index: number; match: string; shape: string }> {
  const out: Array<{ index: number; match: string; shape: string }> = [];
  for (const s of SECRET_SHAPES) {
    eachMatch(new RegExp(s.re.source, 'g'), text, (m) => {
      if (s.name === 'private_key') {
        // Gate on the body between the banners, not the banner alone.
        if (!privateKeyBodyIsReal(text.slice(m.index))) return;
      } else if (!s.literal) {
        // A vendor token immediately followed by `...`/`…` is a truncated
        // illustrative value, not a leak.
        if (truncatedAfterMatch(text, m.index, m[0].length)) return;
        if (isFillerToken(m[0])) return;
      }
      out.push({ index: m.index, match: m[0], shape: s.name });
    });
  }
  return out.sort((a, b) => a.index - b.index);
}

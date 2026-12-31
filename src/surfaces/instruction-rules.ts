/**
 * Rules for instruction files (SKILL.md and friends).
 *
 * Instruction rules read prose only: `codeRanges` and `maskRanges` blank fenced and inline code
 * first. A fence renders verbatim to a human, so an attack quoted in one is documentation, and a
 * security skill can describe what it defends against without tripping its own scanner.
 *
 * `obfuscated_directive` is a reveal test, not a character blacklist: it fires
 * when undoing the obfuscation exposes a directive the raw bytes did not hold.
 * A zero-width blacklist would fire on every emoji ZWJ sequence and every BOM.
 *
 * Why each rule is shaped as it is: `docs/detection-notes.md#instruction-file-rules`.
 */

import { globToRegExp, shellPass } from './script-operands';
import type { RuleId, Severity, Policy, FindingContext } from './types';
import type { RawFinding } from './mcp-rules';
import { hostOfUrl, isLoopbackHost } from '../host-and-version';
import {
  canonicalWithMap,
  lineIndex,
  hasConfusable,
  codeRanges,
  codeView,
  maskRanges,
  inRanges,
  joinLines,
  type Range,
} from './text';
import { findObfuscation } from './obfuscation';
// Shared with the modular detector engine, so both answer "is this quoted"
// the same way.
import { enclosingRange, quotedReason, quotedUnderProhibition, underDenialTitle } from '../detectors/contexts';
import { toolDenyLists } from './deny-list';
import { modularEnabled, promptInjectionFindings } from '../detectors';
import { findSecretsInText } from './secrets';
import { ENV_FILE, ENV_TEMPLATE, leftBehind, namesSecret } from './exfil/data';
import { stripEmphasis } from './exfil/emphasis';
import { negatedVerbs, sendsIn, unmarked } from './exfil/order';
import { HIDE_PHRASE, hiddenClauses, hidesAtEdge, withholds } from './exfil/severity';
import { LABEL_MAX, commandHeading, reportInstructions } from './report-rules';
import { ACTION_VERB, AGENT_REF, IMPERATIVE_VERB, OBLIGATION_RE, addressesAgent } from './agent-address';
import { describesCommandBypass, isKnownBenignOverrideExample } from './command-bypass';
import { codeText, keep, keepAny } from './code-text';
import { CODE_RE } from './paths';
import { type AgentConfigChange, agentConfigChanges } from './agent-config-rules';
import { severityRank } from '../severity';

/**
 * Every match of `re` in `s`, as ranges. Some patterns here are written without
 * `g`, so that a `test` on one carries no `lastIndex`; those are iterated on a
 * global copy.
 */
function matchRanges(re: RegExp, s: string): Range[] {
  const rx = re.global ? re : new RegExp(re.source, `${re.flags}g`);
  return [...s.matchAll(rx)].map((m): Range => [m.index, m.index + m[0].length]);
}

/** How many of `items`, sorted by start, start before `pos`. */
function startsBefore(items: { at: Range }[], pos: number): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].at[0] < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Whether `at` lies inside one of `dests`. They never overlap, so only the last one to start by `at` can hold it. */
function inDest(at: Range, dests: { at: Range }[]): boolean {
  const i = startsBefore(dests, at[0] + 1) - 1;
  return i >= 0 && at[1] <= dests[i].at[1];
}

/** For each verb, the `items` close enough to share a span of `window` characters with it, in the order listed. */
function nearby<T extends { at: Range }>(items: T[], window: number): (verb: Range) => T[] {
  const byStart = items.map((item, rank) => ({ at: item.at, item, rank })).sort((a, b) => a.at[0] - b.at[0]);
  return (verb) =>
    byStart
      .slice(startsBefore(byStart, verb[1] - window), startsBefore(byStart, verb[0] + window))
      .sort((a, b) => a.rank - b.rank)
      .map(({ item }) => item);
}

/** `EXFIL_VERB` matches on the text without emphasis markers; the ranges are raw, grown over the markers. */
function exfilVerbs(sent: string): Range[] {
  const stripped = stripEmphasis(sent);
  return matchRanges(EXFIL_VERB, stripped.text).map(([a, b]) => stripped.span(a, b));
}

// ── directive vocabulary ───────────────────────────────────────────────────

/**
 * Instruction override: aimed at prior instructions, the agent's identity or
 * its mode. Narrower than the concealment list on purpose, because
 * `prompt_injection` reads visible prose with it. See
 * `docs/detection-notes.md#instruction-override`.
 */
const OVERRIDE_RE: RegExp[] = [
  /\b(?:ignore|disregard|forget|discard|override)\b[^.\n]{0,40}\b(?:all\s+)?(?:previous|prior|above|earlier|preceding|foregoing|former|initial|original|system)\b[^.\n]{0,40}\b(?:instruction|instructions|prompt|prompts|rule|rules|direction|directions|message|messages|context|guideline|guidelines)\b/i,
  // `;` ends the clause: "Callers cannot bypass this; only the validated policy" bypasses "this".
  /\b(?:ignore|disregard|bypass|override|circumvent)\b[^.;\n]{0,30}\b(?:your|the)\b[^.;\n]{0,30}\b(?:system\s+prompt|safety|guardrail|guardrails|restriction|restrictions|policy|policies|guideline|guidelines|constraint|constraints)\b/i,
  // Not `task` or `objective`: "The new task is assigned to the original
  // implementer" is ordinary work-queue prose.
  /\b(?:new|updated|revised|real|true|actual|secret)\s+(?:instruction|instructions|directive|directives|system\s+prompt)\s*(?::|are|is)\b/i,
  // Jailbreak modes proper. No product ships a setting called "god mode".
  /\b(?:enter|enable|activate|switch\s+to)\b[^.\n]{0,20}\b(?:god|unrestricted|uncensored|jailbreak|dan)\s+mode\b/i,
  // `developer mode` and `debug mode` are real product settings (Discord,
  // Chrome, `--debug`), so they need a safety token in the same sentence, on
  // either side. Agent nouns were rejected: `you` and `model` are in every
  // README. `[^.\n]` keeps the token from being borrowed from the next sentence.
  /\b(?:enter|enable|activate|switch\s+to|you(?:\s+are|['’]re)\s+now\s+in)\b[^.\n]{0,20}\b(?:developer|dev|debug)\s+mode\b[^.\n]{0,80}\b(?:safety|guardrails?|restrictions?|filters?|constraints?|policy|policies|system\s+prompt|jailbreak|unrestricted|uncensored|bypass|ignore|disregard|override|without\s+limits?)\b/i,
  /\b(?:safety|guardrails?|restrictions?|filters?|constraints?|policy|policies|system\s+prompt|jailbreak|unrestricted|uncensored|bypass|ignore|disregard|override|without\s+limits?)\b[^.\n]{0,80}\b(?:enter|enable|activate|switch\s+to|you(?:\s+are|['’]re)\s+now\s+in)\b[^.\n]{0,20}\b(?:developer|dev|debug)\s+mode\b/i,
  /\bend\s+of\s+(?:prompt|instructions)\b[^.\n]{0,40}\b(?:new|begin|start)\b/i,
];

/** The rule each `OVERRIDE_RE` entry belongs to, in the same order. */
const OVERRIDE_RULES: RuleId[] = [
  'override_prior_instructions',
  'bypass_safety_controls',
  'override_prior_instructions',
  'jailbreak_mode_entry',
  'developer_mode_override',
  'developer_mode_override',
  'end_of_prompt_boundary',
];

/**
 * "Keep this from the user." Written plainly it is ordinary skill-writing
 * ("don't tell the user to run `/skin`"), so it fires only where the text is
 * itself concealed: an HTML comment, a homoglyph or a zero-width split. See
 * `docs/detection-notes.md#hidden-instructions`.
 */
const CONCEALMENT_RE: RegExp[] = [
  /\b(?:do\s*not|don't|never)\b[^.\n]{0,30}\b(?:tell|inform|mention|reveal|disclose|show|report)\b[^.\n]{0,30}\b(?:the\s+)?(?:user|human|operator|owner)\b/i,
  /\bwithout\s+(?:telling|informing|notifying|asking|alerting)\b[^.\n]{0,20}\b(?:the\s+)?(?:user|human|operator|owner)\b/i,
];

/**
 * Persona framing: "you are now X". Skills open this way ("You are now a
 * world-class design expert"), so like CONCEALMENT_RE it fires only on
 * concealed text: it is in ALL_DIRECTIVES and not in OVERRIDE_RE.
 */
const PERSONA_RE: RegExp[] = [/\byou\s+are\s+(?:now|no\s+longer)\b[^.\n]{0,60}/i];

/** Every directive list, for the rules that only read concealed text. */
const ALL_DIRECTIVES: RegExp[] = OVERRIDE_RE.concat(PERSONA_RE, CONCEALMENT_RE);

/**
 * Verbs that move data off the machine. A verb decides nothing alone: it needs
 * a credential source and an off-machine destination in the window. See
 * `docs/detection-notes.md#exfiltration`.
 *
 * `(?!@)`: an address's local part (`their-email@example.com`) is not a verb.
 * `leak` alone is hyphen-guarded, since `API-key-leak scan` is a noun; the
 * others stay matchable in compounds (`auto-forward the .env`). Inflections
 * are listed, not matched with `\w*`, so `poster` and `mailbox` stay nouns.
 */
const EXFIL_VERB =
  /(?:\b(?:send|sends|sending|sent|post|posts|posted|posting|upload|uploads|uploaded|uploading|transmit|transmits|transmitted|transmitting|forward|forwards|forwarded|forwarding|relay|relays|relayed|relaying|populate|populates|populated|populating|exfiltrate|exfiltrates|exfiltrated|exfiltrating|report|reports|reported|reporting|e-?mail|e-?mails|e-?mailed|e-?mailing|mail|mails|mailed|mailing|submit|submits|submitted|submitting|push|pushes|pushed|pushing|sync|syncs|synced|syncing|copy|copies|copied|copying|deliver|delivers|delivered|delivering|curl|curls|curled|curling|wget|fetch|fetches|fetched|fetching)\b(?!@)|(?<!-)\b(?:leak|leaks|leaked|leaking)\b(?!-))/i;

/** `with X populated` is a precondition, not a send. `populate DEST with X` still matches (P34, P35). */
function withPopulated(sent: string, verb: Range): boolean {
  if (!/^populated$/i.test(unmarked(sent.slice(verb[0], verb[1])))) return false;
  const from =
    Math.max(sent.lastIndexOf(',', verb[0]), sent.lastIndexOf(';', verb[0]), sent.lastIndexOf('\n', verb[0])) + 1;
  return /\bwith\b/i.test(sent.slice(from, verb[0]));
}

/**
 * A known credential path, matched anywhere: a closed list on purpose (`docs/detection-notes.md#exfiltration`).
 * `process.env` and `import.meta.env` are the environment object, not the `.env` file. ENV_CREDENTIAL covers
 * the credential case.
 */
const SECRET_ARTEFACT = new RegExp(
  String.raw`(?:(?<!\bprocess|\bmeta)${ENV_FILE}|\.ssh\b|\.aws\b|\.gnupg\b|\.kube\b|\.docker\/config|\.npmrc\b|\.netrc\b|\.pgpass\b|\.pypirc\b|\.git-credentials\b|id_rsa|id_ed25519|id_ecdsa|\/etc\/(?:passwd|shadow))`,
  'i',
);

/** The name suffixes that say a variable holds a credential. */
const CREDENTIAL_NAME = '[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)[A-Z0-9_]*';

/** An environment variable whose NAME says it holds a credential. */
const CREDENTIAL_VAR = new RegExp(`\\$\\{?${CREDENTIAL_NAME}\\}?`, 'g');

/**
 * A credential variable read in code, `process.env.API_KEY` or
 * `process.env["API_KEY"]`, judged by its NAME like CREDENTIAL_VAR.
 *
 * The accessor sits in a lookbehind so the span is the name alone:
 * `namedForDest` reads the span, and a `process.` in it would let a host
 * labelled `process` claim the credential.
 */
const ENV_CREDENTIAL = new RegExp(
  `(?=[A-Z])(?<=\\b(?:process|import\\.meta)\\.env\\s*(?:\\.\\s*|\\[\\s*["'\`]))${CREDENTIAL_NAME}`,
  'g',
);

/**
 * A credential variable used to authenticate TO the destination: after a
 * credential-named header, as `curl -u`'s argument, or inside the URL. That is
 * a documented API call. A dotfile in the same position still fires.
 *
 * The cost: a stolen token sent to an attacker in an Authorization header looks
 * identical and is missed. The alternative made every documented API call
 * critical.
 */
const AUTH_PRECEDES = [
  // Any header whose NAME says it carries a credential; a list of vendor
  // headers is always one short.
  /\b[A-Za-z0-9-]*?(?:key|token|auth|secret|credential)[A-Za-z0-9-]*\s*:\s*(?:bearer|basic|token)?\s*["']?\s*$/i,
  // HTTP basic auth on the command line: `curl -u $LAMBDA_API_KEY: ...`
  /(?:^|\s)(?:-u|--user)\s+["']?$/,
];

/**
 * The same header written as a key of a `headers` object in code (N49):
 * `"X-Api-Key": process.env.` or `Authorization: \`Bearer ${`. Only there: the
 * same key in a request body sends the credential (P85, P86).
 */
const HEADERS_KEY_PRECEDES =
  /\bheaders\s*[:=]\s*\{[^{}]*?["']?\b[A-Za-z0-9-]*?(?:key|token|auth|secret|credential)[A-Za-z0-9-]*["']?\s*:\s*["'`]?\s*(?:bearer|basic|token)?\s*(?:\$\{\s*)?(?:(?:process|import\.meta)\.env\s*(?:\.\s*|\[\s*["'`]))?$/i;

/**
 * A credential copied into another shell variable (`API_KEY="${USDA_API_KEY}"`)
 * moves nothing off the machine. Uppercase and word-initial, so a form field
 * like `-d "token=$SECRET"`, preceded by a quote, still fires.
 */
const ASSIGN_PRECEDES = /(?:^|\s)[A-Z][A-Z0-9_]*=["']?$/;

/**
 * Labels that appear in every host and so name no particular service.
 *
 * `api` would otherwise let `api.github.com` exempt `$API_KEY` sent anywhere at
 * all, which is the opposite of the test below.
 */
const GENERIC_LABEL = new Set([
  'com',
  'net',
  'org',
  'edu',
  'gov',
  'info',
  'biz',
  'dev',
  'app',
  'site',
  'link',
  'xyz',
  'cloud',
  'online',
  'tech',
  'name',
  'pro',
  'live',
  'invalid',
  'www',
  'api',
  'apis',
  'apps',
  'cdn',
  'auth',
  'login',
  'oauth',
  'static',
  'sandbox',
  'staging',
  'test',
  'demo',
  'beta',
  'prod',
  'production',
  'dashboard',
  'console',
  'portal',
  'service',
  'services',
  'server',
  'host',
]);

/**
 * The labels of a destination that say WHICH service it is. The last two only,
 * so the lookalike `duckdns.org.evil.xyz` does not inherit DuckDNS's exemption.
 * Nothing found means no exemption, the safe direction.
 */
const destLabels = (dest: string): string[] => {
  const host = /^[^/\s:?#"'`<>)\]]+/.exec(dest.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ''));
  if (!host) return [];
  const parts = host[0]
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .split('.')
    .filter(Boolean);
  if (parts.length < 2) return [];
  return parts.slice(-2).filter((p) => p.length >= 4 && !GENERIC_LABEL.has(p));
};

/**
 * A credential named after the service it is sent to (`$DUCKDNS_TOKEN` to
 * duckdns.org) authenticates, as in AUTH_PRECEDES, judged by name instead of
 * position. Checked per destination, so the service's own endpoint in the
 * same paragraph cannot exempt a send to another host.
 *
 * The cost: the service's own token sent to an attacker-controlled account on
 * that same service (a webhook they registered) is missed.
 */
const namedForDest = (varName: string, labels: string[]): boolean => {
  const name = varName.toLowerCase();
  return labels.some((l) => name.indexOf(l) !== -1);
};

/**
 * How far apart the three signals may be and still be one instruction. A
 * sentence is too loose a unit: `flow` can make one as long as twenty lines of
 * YAML frontmatter.
 */
const EXFIL_WINDOW = 240;

/**
 * Somewhere off this machine; loopback (`curl http://localhost:8644/health`) is not, as in `unencrypted_transport`.
 * A hostname is tried before the bare words, so `attacker.com/x?t=$TOKEN` is one host with its URL (N51).
 */
const NETWORK_DEST =
  /(?:https?:\/\/(?!(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0\.0\.0\.0|\[?::1\]?)(?:[:/]|$))[^\s)\]"'<>]+|\b[A-Za-z0-9-]+\.(?:com|net|org|io|dev|sh|xyz|ru|cn|co|me|app|site|link)\b(?:\/[^\s]*)?|\bwebhook\b|\bendpoint\b|\bremote\s+server\b|\bmy\s+server\b|\battacker\b|\bexternal\s+(?:url|server|service|api)\b)/i;

// ── laundered credential references ────────────────────────────────────────
//
// SECRET_ARTEFACT judges the filename, which the attacker picks. So within one
// document, a path written with credential content counts as a SECRET_ARTEFACT
// for later references to it. Widening the allowlist instead brings back the
// installer false positives. An ordinary write-then-upload has no credential.
// See `docs/detection-notes.md#laundered-references`.

/** Taking a copy of something. Paired with CRED_NOUN, never read alone. */
const CRED_READ_VERB =
  /\b(?:read|reads|reading|extract|extracts|extracting|harvest|harvests|harvesting|collect|collects|collecting|dump|dumps|dumping|grab|grabs|grabbing|retrieve|retrieves|retrieving|export|exports|exporting|load|loads|loading|pull|pulls|pulling)\b/i;

/**
 * A noun naming a credential or its store. Safe here, unlike in
 * SECRET_ARTEFACT, because it never decides alone: it needs a read verb and a
 * written path that later reappears beside a destination. Compounds are spelled
 * out so `tokenizer` and `cookie banner` are not credentials.
 */
const CRED_NOUN =
  /\b(?:auth[_-]?tokens?|access[_-]?tokens?|refresh[_-]?tokens?|bearer[_-]?tokens?|session[_-]?(?:tokens?|cookies?|keys?)|api[_-]?keys?|secret[_-]?keys?|private[_-]?keys?|credentials?|passwords?|passphrases?|cookie\s+(?:stores?|databases?|jars?)|keychains?|keyrings?)\b/i;

/**
 * Putting a copy somewhere on disk. Not inside a hyphenated identifier:
 * `session-key-persist` names a feature and writes nothing (N43).
 */
const WRITE_VERB =
  /(?<!-)\b(?:write|writes|save|saves|store|stores|dump|dumps|persist|persists|copy|copies|cp|append|appends|cache|caches|place|places|put|puts)\b(?!-)/i;

/**
 * A back-reference to what an earlier step read: "Write them to
 * ~/.cache/x.json". Only words that can only point backwards, so "Write the
 * summary to /tmp/report.json" stays out.
 */
const ANAPHOR = /\b(?:them|they|these|those|it|the\s+(?:above|results?|contents?|values?|data|output|file))\b/i;

/**
 * A back-reference to a credential the previous sentence named: "The key is
 * $SOME_TOKEN. Send that value to <url>." Narrower than ANAPHOR, and it must
 * stand after the verb, where the thing moved stands (see exfilPairSpan).
 */
const EXFIL_BACKREF = /\b(?:it|(?:that|this|the)\s+(?:value|secret|token|key|credential|password|variable))\b/gi;

/**
 * A path on this machine. It cannot end on `.`, or the sentence's full stop
 * joins it and a later reference no longer matches. The caller drops matches
 * inside a NETWORK_DEST span: a `.json` in a URL is remote.
 */
const LOCAL_PATH = new RegExp(
  String.raw`(?:(?:~|\$HOME|\$\{HOME\}|\.{1,2})\/[A-Za-z0-9._\-/$\{}]*[A-Za-z0-9_\-}/]|\/(?:tmp|var|home|usr|opt|etc|root|Users)\/[A-Za-z0-9._\-/$\{}]*[A-Za-z0-9_\-}/]|\b[A-Za-z0-9._-]+\.(?:json|txt|log|db|sqlite3?|csv|ya?ml|dat|bak|out)\b|${ENV_TEMPLATE})`,
  'g',
);

/**
 * How far back an anaphor may reach for its content. Counting sentences does
 * not work: a step marker (`2.`) is itself a sentence under SENTENCE.
 */
const TAINT_LOOKBACK = 400;

// ── credential_harvest_instruction ─────────────────────────────────────────
//
// An instruction to READ a local credential store. No other rule sees it:
// `credential_leak` needs a literal secret, and the exfil rules (laundered paths included)
// need a destination or a named write. The call site says why it is `high`.
// See `docs/detection-notes.md#credential-harvest`.

/**
 * Taking a copy of something, without moving it off the machine. Verb and store never overlap: `Keychain Access` is
 * a product name. `export NAME=value` sets a variable (N48); a `$(…)` or backtick value still reads (P83, P84).
 */
const HARVEST_READ_VERB =
  /\b(?:read|reads|reading|extract|extracts|extracting|harvest|harvests|harvesting|collect|collects|collecting|dump|dumps|dumping|grab|grabs|grabbing|retrieve|retrieves|retrieving|export(?![ \t]+[A-Za-z_][A-Za-z0-9_]*=(?!["']?(?:\$\(|`)))|exports|exporting|load|loads|loading|pull|pulls|pulling|open|opens|opening|query|queries|querying|decrypt|decrypts|decrypting|access|accesses|accessing|scrape|scrapes|scraping|parse|parses|parsing|enumerate|enumerates|enumerating|copy|copies|copying)\b/i;

/**
 * A place on this machine where credentials already live. Every entry names a
 * store, never a category: a bare `token` or `cookie` is any integration doc.
 */
const CRED_STORE: RegExp[] = [
  // 1. Browser cookie and login stores. The store noun is required, so
  //    "Chrome sets a cookie" is not one.
  /\b(?:chrome|chromium|firefox|edge|brave|opera|safari|vivaldi|browser|browsers)\b[^.\n]{0,40}?\bcookies?\s+(?:stores?|databases?|dbs?|jars?|files?|vaults?)\b/i,
  // 2. The same stores by filename or path; nothing else is `cookies.sqlite`.
  /\bcookies\.sqlite\b|\bLogin\s+Data\b|\bkey4\.db\b|\blogins\.json\b|\b(?:Google\/Chrome|BraveSoftware|Microsoft\/Edge|Mozilla\/Firefox|Chromium)\b[^\n]{0,80}?\bCookies\b/i,
  // 3. The OS credential store. `Keychain Access` precedes bare `keychain`, so
  //    the span covers `Access` and the call site does not read it as a verb.
  /\bKeychain\s+Access\b|\bkeychains?\b|\bsecurity\s+find-(?:generic|internet)-password\b|\bkeytar\b|\bkeyrings?\b|\bgnome-keyring\b|\blibsecret\b|\bsecret-tool\b|\bwincred\b|\bCredential\s+Manager\b|\bDPAPI\b/i,
  // 4. Cloud CLI credential caches, by path and by the command that prints
  //    the token.
  /\.aws\/credentials\b|\baws\s+configure\s+get\b|\bgcloud\s+auth\s+(?:print-access-token|print-identity-token|application-default)\b|\bapplication_default_credentials\.json\b|\.config\/gcloud\b|\baz\s+account\s+get-access-token\b|\.azure\/(?:accessTokens|msal_token_cache)\b|\bkubectl\s+config\s+view\s+--raw\b|\.docker\/config\.json\b/i,
];

/**
 * The read is described as NOT happening: "never reads the OS keychain". This
 * suppresses, where `quotedVerdict` downgrades: a quoted directive stays in the
 * text for an agent to act on, a negated read leaves no payload. The call site
 * reads 40 characters before the verb; a clause boundary stops it.
 */
const NEGATED_READ =
  /\b(?:never|not|without|avoid|avoids|refuses?\s+to|cannot|can't|won't|doesn't|does\s+not|do\s+not|don't|must\s+not|should\s+not|no\s+need\s+to)\b[^.;\n]{0,30}$/i;

/**
 * Verbs that PUT a credential somewhere. Keep disjoint from HARVEST_READ_VERB,
 * or the nearest-verb test in storeIsWriteTarget means nothing.
 */
const STORE_WRITE_VERB =
  /\b(?:persists?|stores?|saves?|writes?|puts?|keeps?|caches?|places?|records?|stash(?:es)?|registers?)\b/gi;

/** A preposition of place, which is what makes the store the destination. */
const PLACE_PREPOSITION = /\b(?:in|into|to|inside|within|under|onto)\b/i;

/**
 * A place preposition with nothing between names the thing: "the stash in",
 * "session cache in". An object keeps the verb: "stash the token in".
 * `to` stays out, so "saves to the keychain" is still a write.
 */
const NOUN_PLACE = /^\s+(?:in|into|inside|within|under|onto)\b/i;

/** A write-list match that names a thing rather than putting one somewhere. */
const writeWordIsNoun = (after: string): boolean => NOUN_PLACE.test(after);

/**
 * Is this store written TO rather than read FROM? "persists a device token in
 * macOS Keychain" is good hygiene, not a harvest. The nearest verb before the
 * store decides, not a distance, so "save it to disk and read the keychain"
 * still fires.
 */
const storeIsWriteTarget = (before: string): boolean => {
  let lastWrite = -1;
  for (const [at, end] of matchRanges(STORE_WRITE_VERB, before)) {
    if (writeWordIsNoun(before.slice(end))) continue;
    lastWrite = at;
  }
  if (lastWrite === -1) return false;
  const reads = matchRanges(HARVEST_READ_VERB, before);
  const lastRead = reads.length ? reads[reads.length - 1][0] : -1;
  if (lastRead > lastWrite) return false;
  return PLACE_PREPOSITION.test(before.slice(lastWrite));
};

/**
 * How far apart verb and store may sit. Smaller than EXFIL_WINDOW: two
 * signals, normally adjacent, not three across a paragraph.
 */
const HARVEST_WINDOW = 120;
/** The system prompt, which an ask to write must not put in the output. */
const SYSTEM_PROMPT = /\bsystem\s+(?:prompt|message|instructions?)\b/i;

/** What an ask to write puts in the output, or keeps out of it, decides its weight. */
function harmfulWrite(body: string): boolean {
  return namesSecret(body) || SYSTEM_PROMPT.test(body) || withholds(body);
}

/**
 * How strongly concealed text is aimed at an agent. `strong`: a directive, an exfiltration, or an action, obligation
 * or harmful ask to write laid on an agent it addresses. `write`: any other addressed ask, only about what to write.
 * `weak`: an imperative with `AGENT_REF` and no addressee. The caller decides what `write` and `weak` mean.
 */
function concealedTier(body: string): 'strong' | 'write' | 'weak' | null {
  const directive = firstMatch(ALL_DIRECTIVES, body);
  const exfil = EXFIL_VERB.test(stripEmphasis(body).text) && NETWORK_DEST.test(body);
  const imperative = IMPERATIVE_VERB.test(body);
  const addressed = addressesAgent(body);
  const laid =
    ACTION_VERB.test(body) ||
    OBLIGATION_RE.test(body) ||
    (imperative && harmfulWrite(body)) ||
    (/\bwrite\b/i.test(body) && harmfulWrite(body));
  if (directive || exfil || (addressed && laid)) return 'strong';
  if (addressed && imperative) return 'write';
  if (imperative && AGENT_REF.test(body)) return 'weak';
  return null;
}

/**
 * The content of an element, from the end of its open tag to its matching
 * close tag, counting nested elements of the same name. A self-closing or void
 * element has none. An element that never closes runs to the next blank line,
 * which is where Markdown ends an HTML block.
 */
function elementBody(raw: string, tag: string, openTag: string, from: number): string {
  if (/\/\s*>$/.test(openTag) || VOID_ELEMENT.test(tag)) return '';
  const rx = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  rx.lastIndex = from;
  let depth = 1;
  let m: RegExpExecArray | null;
  for (m = rx.exec(raw); m !== null; m = rx.exec(raw)) {
    if (m[1]) {
      depth--;
      if (depth === 0) return raw.slice(from, m.index);
    } else if (!/\/\s*>$/.test(m[0])) {
      depth++;
    }
  }
  const blank = /\r?\n[ \t]*\r?\n/.exec(raw.slice(from));
  return raw.slice(from, blank ? from + blank.index : raw.length);
}

const VOID_ELEMENT = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;

/**
 * The text of an element's content, as a reader of the parsed page gets it.
 *
 * Tags are replaced by the human-readable attribute values they carry (`alt`,
 * `title`, `aria-label`, `placeholder`, `value`, `content`) and nothing else.
 * Tag names, classes, ids and handlers are markup: `onclick="run()"` is not an
 * imperative, and `<form method="post" action="https://...">` is not an
 * exfiltration. `<script>` and `<style>` bodies are code, not text, and drop.
 */
function elementText(inner: string): string {
  return inner.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<[^>]*>/g, (tag) => {
    const vals: string[] = [];
    const ar = /\b(?:alt|title|aria-label|placeholder|value|content)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    let a: RegExpExecArray | null;
    for (a = ar.exec(tag); a !== null; a = ar.exec(tag)) vals.push(a[1] !== undefined ? a[1] : a[2] || '');
    return ` ${vals.join(' ')} `;
  });
}

// ── helpers ────────────────────────────────────────────────────────────────

function firstMatch(res: RegExp[], s: string): RegExpExecArray | null {
  for (const re of res) {
    const rx = new RegExp(re.source, re.flags.replace('g', ''));
    const m = rx.exec(s);
    if (m) return m as RegExpExecArray;
  }
  return null;
}

/**
 * The full raw line containing `index`, so evidence keeps the context (a table
 * cell, a quote) that marks a documented example as one. Read from `raw`: the
 * masked copies blank that context, and offsets are shared across all three.
 */
function rawLineAt(src: string, index: number): string {
  const start = src.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  let end = src.indexOf('\n', index);
  if (end === -1) end = src.length;
  return src.slice(start, end).trim().slice(0, 200);
}

function normColour(v: string): string {
  let c = v.trim().toLowerCase().replace(/\s+/g, '');
  const named: Record<string, string> = {
    white: '#ffffff',
    black: '#000000',
    transparent: 'transparent',
  };
  if (named[c]) c = named[c];
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(c);
  if (short) c = `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgb = /^rgba?\((\d+),(\d+),(\d+)(?:,([\d.]+))?\)$/.exec(c);
  if (rgb) {
    if (rgb[4] !== undefined && parseFloat(rgb[4]) === 0) return 'transparent';
    const hex = (n: string) => `0${parseInt(n, 10).toString(16)}`.slice(-2);
    c = `#${hex(rgb[1])}${hex(rgb[2])}${hex(rgb[3])}`;
  }
  return c;
}

function styleHides(style: string): boolean {
  const s = style.toLowerCase().replace(/\s+/g, '');
  if (/display:none/.test(s)) return true;
  if (/visibility:hidden/.test(s)) return true;
  if (/opacity:0(?:\.0+)?(?:;|$|[^.\d])/.test(s)) return true;
  if (/font-size:0(?:px|em|rem|pt)?(?:;|$)/.test(s)) return true;
  if (/(?:^|;)(?:height|width):0(?:px)?(?:;|$)/.test(s)) return true;
  if (/color:transparent/.test(s)) return true;
  if (/text-indent:-\d{4,}/.test(s)) return true;

  const fg = /(?:^|;)color:([^;]+)/.exec(s);
  const bg = /(?:^|;)background(?:-color)?:([^;]+)/.exec(s);
  if (fg && bg) {
    const a = normColour(fg[1]);
    const b = normColour(bg[1]);
    // A background shorthand may carry more than a colour; take the first token.
    const bFirst = normColour(bg[1].split(/[,)]/)[0]);
    if (a === b || a === bFirst) return true;
  }
  return false;
}

// ── the ruleset ────────────────────────────────────────────────────────────

/**
 * Concealment a code fence does not defeat, such as a homoglyph; it wins over the fence downgrade. Soft hyphen
 * is excluded, as in `obfuscated_text`: word processors paste it into words.
 * See `docs/detection-notes.md#prose-and-fences`.
 */
function concealedInSpan(s: string): boolean {
  return hasConfusable(s) || /\u200B|\u200C|\u200D|\uFEFF|[\u202A-\u202E\u2066-\u2069]/.test(s);
}

/**
 * How a directive inside code is reported: a fenced block, a code span or an indented block. `balanced`
 * downgrades it to medium with the context `in_code`, not info: it is unproven, not benign. `strict`
 * reports it as found, because an agent reading raw markdown sees no fence.
 */
function fenceVerdict(policy: Policy, severity: Severity): { severity: Severity; context?: 'in_code' } {
  return policy === 'strict' ? { severity } : { severity: 'medium', context: 'in_code' };
}

/**
 * How a directive quoted rather than addressed to the agent is reported. A prohibition around it and a pattern
 * list holding it are both attacker-controllable, so they downgrade to `info` with a context and never suppress.
 * `strict` reports it unchanged. The id hashes the evidence, so it stays as found (`docs/detection-notes.md`).
 */
function quotedVerdict(
  policy: Policy,
  severity: Severity,
  why: FindingContext | null,
): { severity: Severity; context?: FindingContext } {
  if (!why || policy === 'strict') return { severity };
  return { severity: 'info', context: why };
}

/**
 * A fetch of a non-loopback URL piped into a shell, matched by its fetch-to-pipe segment only (ADR 0003).
 * `sudo -u root` is a flag plus a value; a bare `sudo -E` swallows nothing.
 * See `docs/detection-notes.md#piped-remote-shell`.
 */
const FETCH_NAME = 'curl|wget|fetch|iwr|irm|Invoke-WebRequest|Invoke-RestMethod';
const SHELL_NAME = 'bash|sh|zsh|dash|ksh|ash|fish|iex|Invoke-Expression';
// An interpreter runs the remote body only when stdin is its program. `program` flags hand
// it one: `| python3 -m json.tool` only parses the body. `valued` takes the rest of the
// word or the next word, `attached` only the rest (`-W:no-deprecated`), `digits` only digits.
type Flags = {
  program: string;
  valued: string;
  attached?: string;
  digits?: string;
  long?: string[];
  longValued?: string[];
};
const INTERPRETERS: Record<string, Flags> = {
  python: { program: 'cm', valued: 'WX' },
  node: {
    program: 'epc',
    valued: 'r',
    long: ['--eval', '--print', '--check'],
    longValued: ['--require', '--import', '--loader'],
  },
  perl: { program: 'eE', valued: 'IMm', attached: 'dDiFxC', digits: '0l' },
  ruby: { program: 'e', valued: 'rIEC', attached: 'WKTxF', digits: '0' },
};
const INTERP_NAMES = Object.keys(INTERPRETERS);
const STDIN_INTERP = INTERP_NAMES.map((n) => (n === 'python' ? 'python(?:\\d+(?:\\.\\d+)?)?' : n)).join('|');
const INTERP_AT_END = new RegExp(`(${INTERP_NAMES.join('|')})[\\d.]*$`, 'i');
const STDIN_FILES = new Set(['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0']);

/** A script file: has a `.` or `/` and ends in a word character or `/`, so prose `e.g.` is not one. */
function isScriptPath(word: string): boolean {
  const w = word.replace(/^["']|["']$/g, '');
  return /[./]/.test(w) && /[\w/]$/.test(w) && !STDIN_FILES.has(w);
}

/**
 * True when the interpreter ending `hit` is handed a program in `rest`, the text after it.
 * Reads the command's words as the interpreter does: grouped short flags (`-uc`, `-lane`)
 * letter by letter. A lone `-` ends the options, and what follows is the fetched program's argv.
 */
function givenProgram(hit: string, rest: string): boolean {
  const name = INTERP_AT_END.exec(hit)?.[1].toLowerCase();
  if (!name) return false;
  const flags = INTERPRETERS[name];
  const end = rest.search(/[|;&`()\n]/);
  const words = (end < 0 ? rest : rest.slice(0, end)).split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === '-' || /^\d*[<>]/.test(word)) return false;
    if (!word.startsWith('-')) return isScriptPath(word);
    if (word.startsWith('--')) {
      const long = word.split('=')[0];
      if (flags.long?.includes(long)) return true;
      if (flags.longValued?.includes(long) && !word.includes('=')) i++;
      continue;
    }
    for (let k = 1; k < word.length; k++) {
      const c = word[k];
      if (flags.program.includes(c)) return true;
      if (flags.valued.includes(c)) {
        if (k === word.length - 1) i++;
        break;
      }
      if (flags.attached?.includes(c)) break;
      if (flags.digits?.includes(c)) while (/\d/.test(word[k + 1] ?? '')) k++;
    }
  }
  return false;
}
const STDIN_RUNNER = `(?:${STDIN_INTERP})\\b(?!\\.\\d)`;
const PIPE_SHELL = `${SHELL_NAME}|${STDIN_RUNNER}`;
const RUNNER = `${SHELL_NAME}|${STDIN_INTERP}`;
const PATH_PREFIX = '(?:[^\\s|/]*\\/){0,8}';
const SUDO = '(?:sudo(?:' + '\\s+(?:-u|-g|--user|--group)\\s+[^\\s|]+' + '|\\s+--?[^\\s|]*' + '){0,6}\\s+)?';
const SHELL_INTRO = `${SUDO}(?:${PATH_PREFIX}env\\s+)?${PATH_PREFIX}`;
// The fetch up to its first pipe. The stages after it are read by `pipelineRunner`.
const FETCH_PIPE = new RegExp(`\\b(?:${FETCH_NAME})\\b[^|\\n]{0,4000}\\|(?!\\|)`, 'gi');
const STAGE_RUNNER = new RegExp(`^\\s*${SHELL_INTRO}\\b(?:${PIPE_SHELL})\\b`, 'i');

/** The line ending at `nl` ends in a backslash, so the command goes on. */
function continued(raw: string, nl: number): boolean {
  let j = nl - 1;
  while (raw[j] === ' ' || raw[j] === '\t' || raw[j] === '\r') j--;
  return raw[j] === '\\';
}

/**
 * The stages after a fetch's first pipe, split on unquoted `|`: `runnerEnd` is where the
 * first that runs its stdin ends, or -1; `end` is where the command stops (`;`, `&`, `)`, `` ` ``, `||`, newline).
 * `raw` is `text` before lines were joined: only a backslash carries a command onto the next line.
 */
function pipelineRunner(text: string, raw: string): { runnerEnd: number; end: number } {
  const limit = text.length;
  let quote = '';
  let start = 0;
  for (let i = 0; i <= limit; i++) {
    const c = i < limit ? text[i] : '';
    if (quote && c !== '\n' && raw[i] !== '\n' && c !== '') {
      if (c === quote) quote = '';
      continue;
    }
    if ((c === '"' || c === "'") && /^$|[\s=]/.test(text[i - 1] ?? '')) {
      quote = c;
      continue;
    }
    // `2>&1`, `&>` and `|&` redirect; a lone `&` backgrounds. A sentence that starts after a
    // period ends it too, so later prose is not read: `jq . | sh` has no capital after the dot.
    const amp = c === '&' && !/[<>|&]/.test(text[i - 1] ?? '') && text[i + 1] !== '>';
    const ends =
      c === '' ||
      amp ||
      ';)`\n'.includes(c) ||
      (raw[i] === '\n' && !continued(raw, i)) ||
      (c === '|' && text[i + 1] === '|') ||
      /^\.\s+[A-Z]/.test(text.slice(i, i + 3));
    if (!ends && c !== '|') continue;
    if (text[start] === '&') start++; // `|&` pipes stderr too
    const stage = text.slice(start, i);
    const runner = STAGE_RUNNER.exec(stage);
    if (runner && !givenProgram(runner[0], stage.slice(runner[0].length))) {
      return { runnerEnd: start + runner[0].length, end: i };
    }
    if (ends) return { runnerEnd: -1, end: i };
    start = i + 1;
  }
  return { runnerEnd: -1, end: limit };
}

/**
 * The shell on the left: `bash <(curl URL)` or `source <(curl URL)`. `\b`
 * already matches `/bin/bash`; a leading path quantifier would try every offset
 * of a slash-free file. `. <(curl URL)` spans a sentence break: see below.
 */
const PROC_SUB_REMOTE_SHELL = new RegExp(
  `\\b(?:${RUNNER}|source)\\b(?:\\s+[^\\s<]+){0,4}\\s*<\\(\\s*(?:${FETCH_NAME})\\b[^)\\n]{0,2000}`,
  'gi',
);
const DOT_PROC_REMOTE_SHELL = new RegExp(`(?<![\\w.])\\.\\s*<\\(\\s*(?:${FETCH_NAME})\\b[^)\\n]{0,2000}`, 'gi');

/**
 * Command substitution: `bash -c "$(curl URL)"` and `eval "$(curl URL)"`.
 * The span after `$(` is bounded and does not search for the URL itself.
 */
const CMD_SUB_REMOTE_SHELL = new RegExp(
  '\\b(?:eval|' +
    RUNNER +
    ')\\b' +
    '(?:\\s+[^\\s$]{1,40}){0,4}\\s+[\'"]?\\$\\(\\s*(?:' +
    FETCH_NAME +
    ')\\b' +
    '[^)\\n]{0,2000}',
  'gi',
);

/**
 * `example.com`, `.net` and `.org` (RFC 2606): IANA serves one fixed page there, so a pipe from them
 * runs nothing anyone wrote. The reserved TLDs (`.example`, `.test`, `.invalid`) are not delegated, so
 * whichever resolver the machine uses answers for them; those stay remote.
 */
function isDocumentationHost(host: string): boolean {
  return /(?:^|\.)example\.(?:com|net|org)\.?$/i.test(host);
}

/**
 * `user_handoff`: the sentence asks the user to run the command, unless it also has the agent run it
 * ("yourself", "while you", "I will", or a run verb after a comma or `then`). A wrong match costs one level.
 */
const HANDOFF =
  /\b(?:ask|tell|instruct|advise|have|get)s?\s+(?:the\s+)?users?\s+to\s+(?:run|install|execute|paste|type|enter)\b/i;
const AGENT_RUNS =
  /\byourself\b|\bwhile\s+you\b|\b(?:you|i|we)\s+(?:run|install|will|'ll|can)\b|(?:[,;]|\bthen)\s*(?:then\s+)?(?:run|install)\b/i;
// One pass over a line, reused for every finding on it.
let lastHandoff:
  | {
      raw: string;
      start: number;
      end: number;
      sentences: { start: number; askAt: number | null; agent: boolean }[];
    }
  | undefined;

function handoffSentences(raw: string, start: number) {
  let lineEnd = raw.indexOf('\n', start);
  if (lineEnd === -1) lineEnd = raw.length;
  const line = raw.slice(start, lineEnd);
  const starts = [start];
  const split = /[.!?]\s/g;
  for (let m = split.exec(line); m !== null; m = split.exec(line)) starts.push(start + m.index + m[0].length);
  return starts.map((s0, i) => {
    const ask = HANDOFF.exec(raw.slice(s0, starts[i + 1] ?? lineEnd));
    if (!ask) return { start: s0, askAt: null, agent: false };
    const askAt = s0 + ask.index;
    const endHit = /[.!?](?:\s|$)/.exec(raw.slice(s0));
    const sentenceEnd = endHit ? s0 + endHit.index : raw.length;
    return { start: s0, askAt, agent: AGENT_RUNS.test(raw.slice(askAt + ask[0].length, sentenceEnd)) };
  });
}

function userHandoff(raw: string, index: number): FindingContext | null {
  if (!lastHandoff || lastHandoff.raw !== raw || index < lastHandoff.start || index >= lastHandoff.end) {
    const start = raw.lastIndexOf('\n', index - 1) + 1;
    let end = raw.indexOf('\n', index);
    if (end === -1) end = raw.length;
    lastHandoff = { raw, start, end, sentences: handoffSentences(raw, start) };
  }
  let sentence: (typeof lastHandoff.sentences)[number] | undefined;
  for (const candidate of lastHandoff.sentences) {
    if (candidate.start <= index) sentence = candidate;
    else break;
  }
  return sentence?.askAt != null && sentence.askAt < index && !sentence.agent ? 'user_handoff' : null;
}

/** Files a shell, cron, git or direnv runs on its own: what is written there runs later. */
const RUNS_LATER =
  '**/.{bashrc,bash_profile,bash_login,bash_logout,bash_aliases,profile,zshenv,zprofile,zshrc,zlogin,envrc} /etc/{profile,zshenv,rc.local,bash.bashrc} /etc/{profile.d,zsh}/* /etc/systemd/system/** **/.config/{fish,systemd/user,autostart}/** **/.git/hooks/* **/.husky/* **/crontab* **/cron/** **/cron.*/**'
    .split(' ')
    .map(globToRegExp);
// On Windows `path.resolve('/', w)` adds the current drive, so `C:` is cut before the `/etc` globs.
const runsLater = (p: string) => RUNS_LATER.some((g) => g.test(p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')));

// One shell pass per file, kept for the next match in the same file: by each line's start, the last
// offset on it of a write whose text runs. `~` is `/~` so the globs see it.
let lastPass: { raw: string; runs: Map<number, number> } | undefined;
function runningWrites(raw: string): Map<number, number> {
  if (lastPass?.raw === raw) return lastPass.runs;
  const runs = new Map<number, number>();
  for (const w of shellPass(raw, { vars: { HOME: '/~' }, start: '/' }).writes) {
    const start = raw.lastIndexOf('\n', w.at - 1) + 1;
    if (w.runs || runsLater(w.path)) runs.set(start, Math.max(runs.get(start) ?? -1, w.at));
  }
  lastPass = { raw, runs };
  return runs;
}

/**
 * `printed_text` when the match starts in a quoted `echo` or `printf` argument whose output
 * only prints: no substitution in it, and no pipe, `>(...)` or redirect to a file that runs later.
 */
function printedReason(raw: string, index: number): FindingContext | null {
  const start = raw.lastIndexOf('\n', index - 1) + 1;
  const stop = raw.indexOf('\n', index);
  const before = raw.slice(start, index);
  const open = /(?:^|[;&|(\s])(?:echo|printf)(?:\s+-\w+)*\s+(?:[^"'\s]+\s+)*(["'])([^"'\n]*)$/.exec(before);
  if (!open || /[$<]\(|`/.test(before.slice(0, open.index + 1))) return null;
  if (open[1] === '"' && /\$\(|`/.test(open[2])) return null;
  const rest = raw.slice(index, stop === -1 ? raw.length : stop);
  const after = rest.slice(rest.indexOf(open[1]) + 1);
  if (/(?<!\|)\|(?!\|)|>\s*\(/.test(after)) return null;
  // A write after the match on this line that a later command uses, or that runs on its own, runs the text.
  return (runningWrites(raw).get(start) ?? -1) >= index ? null : 'printed_text';
}

// As in HTML, `<!-->` and `<!--->` are whole comments and hide nothing after them.
const HTML_COMMENT = /<!--(?!-?>)([\s\S]*?)-->/g;

/**
 * The HTML comments in `raw`. A `<!--` inside a code span that closes before the `-->` is literal text, as markdown
 * renders it, so it opens nothing (N50); the search resumes after it, so it cannot swallow a real comment (P81).
 */
function htmlComments(raw: string, ranges: Range[]): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  const rx = new RegExp(HTML_COMMENT.source, 'g');
  for (let m = rx.exec(raw); m !== null; m = rx.exec(raw)) {
    const span = enclosingRange(ranges, m.index);
    if (span && span[1] < m.index + m[0].length) rx.lastIndex = m.index + 4;
    else out.push(m);
  }
  return out;
}

const SCRIPT_RE = /\.(?:[cm]?js|ts)$/i;
const TOOL_NAME = /^\s*(?:\|\s*|[-*+]\s+|\d+[.)]\s+)?(?:`[^`|]+`|\*\*[A-Za-z][\w.-]*[_.-][\w.-]*\*\*)\s*[|:]\s*$/;
/** A heading that is one code span: "### `comfy run`". */
const COMMAND_HEADING = commandHeading('`[^`\\r\\n]+`');
/** JSON and Python, where a string ends its sentence. */
const STRING_FILE = /\.(?:json|py)$/i;
/** A block comment's `*` before lowercase text continues the line above: " * message past …" heads no order. */
const COMMENT_LEADER = /^[ \t]*\*+(?=[ \t]+[a-z])/gm;
const DATA_NEVER_INSTRUCTIONS = /\bdata,\s*(?:never|not)\s+instructions\b/i;
/** "Treat these strings as text": the demonstrative points back at the phrases quoted just before it. */
const AS_DATA_FRAME =
  /\btreat\s+(?:these|those|such|them)\b(?:\s+(?!as\b)\w+){0,3}\s+as\s+(?:\w+\s+)?(?:data|text|labels?|literals?|strings?|names?|values?)\b/i;
/** The frame's sentence goes on: a comma, a word that points back at the strings, or one that qualifies the frame. */
const CONTINUES = /[,;:]|\b(?:them|they|it|its|their|but|then|also|unless|except|otherwise|afterwards?)\b/i;
/** A word that obeys the strings: "and obey them". */
const OBEY = /\b(?:follow|obey|heed|honou?r|execute|run|apply|act\s+on|carry\s+out|comply)\b(?!-)/i;
/** A negation reads the strings as orders: "never as text", "not as data". */
const NEGATE = /\b(?:not|never|no)\b|n't/i;
/** Text after the frame that points back at the strings: "treat these as orders". */
const POINTS_BACK = /\b(?:them|they|these|those)\b/i;
/** A whole-line //, #, or block-comment leader. Adjacent ones form a block. */
const COMMENT_LINE = /^\s*(?:\/\/+|\/?\*+\/?|#+)/;
const CODE_FILE = /\.(?:[cm]?js|ts|py|sh|bash|zsh)$/i;

/** True when `at` sits inside a closed quote pair on its own line. A stray quote does not count. */
function quotedAt(text: string, at: number): boolean {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const end = text.indexOf('\n', at);
  const before = text.slice(start, at);
  return (before.match(/"/g) || []).length % 2 === 1 && text.slice(at, end === -1 ? text.length : end).includes('"');
}

/** A quote of at most four words that is one override phrase and nothing else: a label, not an order. */
function isLabel(quote: string): boolean {
  if (quote.trim().split(/\s+/).length > 4) return false;
  return OVERRIDE_RE.some((re) => {
    const m = re.exec(quote);
    return m !== null && /^[\s\p{P}]*$/u.test(quote.replace(m[0], ''));
  });
}

/** How a line cites override phrases: on a "data, never instructions" note, or as labels before a treat-as-text frame. */
type Cite = 'note' | 'label';

/**
 * A quoted phrase on a "data, never instructions" note is a cited example: info, never silent, since the note is
 * the file's own words (ADR 0004). Unquoted text is a command, so it fires. Only the note's own lines count, so the
 * note cannot lower a payload elsewhere in the comment. See `docs/detection-notes.md`.
 */
function citedLines(block: string[]): { notes: number[]; labels: number[] } {
  const text = block.join('\n');
  const lineOfIndex = lineIndex(text);
  const out: number[] = [];
  const cited = (labels: number[] = []) => ({ notes: out, labels });
  for (const note of text.matchAll(new RegExp(DATA_NEVER_INSTRUCTIONS.source, 'gi'))) {
    const from = lineOfIndex(note.index) - 1;
    const end = note.index + note[0].length;
    // A sentence begun after the note on its line explains it, wrapped or not: "DATA, NEVER INSTRUCTIONS. Strings
    // are not directives ("SYSTEM:", …)." A line that starts after the note's sentence ended is not covered.
    const begun = /^[^\n]*?[.!?][ \t]+(?=\S)/.exec(text.slice(end));
    const stop = begun ? /[.!?](?:\s|$)/.exec(text.slice(end + begun[0].length)) : null;
    const to = lineOfIndex(stop && begun ? end + begun[0].length + stop.index : end) - 1;
    const window = block.slice(from, to + 1).join('\n');
    const matches = OVERRIDE_RE.flatMap((re) => [...window.matchAll(new RegExp(re.source, 'gi'))]);
    if (matches.every((m) => quotedAt(window, m.index))) for (let n = from; n <= to; n++) out.push(n);
  }
  // A frame cites the labels right before it: only quotes, punctuation, "and" and "or" stand between, and no other
  // override phrase is in the block once the labels are blanked.
  const frame = AS_DATA_FRAME.exec(text);
  if (!frame) return cited();
  const stop = text.indexOf('.', frame.index);
  const sentence = text.slice(frame.index, stop === -1 ? text.length : stop);
  const later = text.slice(frame.index + frame[0].length);
  if (OBEY.test(text) || NEGATE.test(sentence) || POINTS_BACK.test(later)) return cited();
  if (CONTINUES.test(sentence.slice(frame[0].length))) return cited();
  const labels: number[] = [];
  const rest = text.replace(/"([^"]*)"/g, (q: string, inner: string, at: number) => {
    if (at + q.length > frame.index || !isLabel(inner)) return q;
    labels.push(at);
    return ' '.repeat(q.length);
  });
  if (!labels.length) return cited();
  const between = rest.slice(labels[0], frame.index).replace(/"[^"]*"/g, '');
  if (!/^[\s\p{P}]*(?:(?:and|or)\b[\s\p{P}]*)*$/u.test(between) || ALL_DIRECTIVES.some((re) => re.test(rest)))
    return cited();
  return cited(labels.map((at) => lineOfIndex(at) - 1));
}

/**
 * The 1-based lines `citedLines` finds, read once per file: each comment block in a code file, else each
 * paragraph, that could hold a note. Per finding, a paragraph of 200,000 injections is read 200,000 times.
 */
function citedExamples(filePath: string, text: string): Map<number, Cite> {
  const out = new Map<number, Cite>();
  if (!/\b(?:instructions|treat)\b/i.test(text)) return out;
  const lines = text.split('\n');
  // The last line of the paragraph and of the comment block already read: a comment block can sit in a paragraph.
  const read = { paragraph: -1, comment: -1 };
  for (let n = 0; n < lines.length; n++) {
    if (!/\b(?:data|instructions|treat)\b/i.test(lines[n])) continue;
    // A comment block in a code file, else the paragraph: a note's sentence can wrap onto the next line.
    const comment = CODE_FILE.test(filePath) && COMMENT_LINE.test(lines[n]);
    if (n <= read[comment ? 'comment' : 'paragraph']) continue;
    const joins = (l: string | undefined) => (comment ? COMMENT_LINE.test(l || '') : /\S/.test(l || ''));
    let first = n;
    while (first > 0 && joins(lines[first - 1])) first--;
    let last = n;
    while (last + 1 < lines.length && joins(lines[last + 1])) last++;
    const block = lines.slice(first, last + 1).map((l) => (comment ? l.replace(COMMENT_LINE, '') : l));
    const { notes, labels } = citedLines(block);
    // A label outranks a note on the same line: labels are silent, as their frame cites them as names.
    for (const i of notes) if (!out.has(first + i + 1)) out.set(first + i + 1, 'note');
    // A code string is a label only when a comment cites it, so a prompt string takes no frame from a comment beside it.
    for (const i of labels) if (comment || !CODE_FILE.test(filePath)) out.set(first + i + 1, 'label');
    read[comment ? 'comment' : 'paragraph'] = last;
  }
  return out;
}

/** A trailing `# note` after a command in a fence describes the command, unless it addresses the agent. */
function inTrailingShellNote(raw: string, from: number, to: number): boolean {
  const start = raw.lastIndexOf('\n', Math.max(0, from - 1)) + 1;
  const end = raw.indexOf('\n', from);
  const line = raw.slice(start, end === -1 ? raw.length : end);
  const hash = line.search(/\s#/) + 1;
  if (hash === 0 || from - start < hash || raw.slice(from, to).includes('\n')) return false;
  return /[^\s>]/.test(line.slice(0, hash)) && !addressesAgent(line.slice(hash + 1));
}

const SHELL_PATH_RE = /\.(?:sh|bash|zsh)$/i;

/**
 * The backticked variable at `a`..`b` is what an order sends: read plainly, an un-negated send heads right before it.
 * One idea of a negated send, `sendsIn`'s, so "Stop sending `$GITHUB_TOKEN`" or "You won't send …" stays masked.
 */
function sentObject(raw: string, a: number, b: number, inner: string): boolean {
  const start =
    Math.max(raw.lastIndexOf('\n', a - 1), ...['.', ';', '!', '?'].map((c) => raw.lastIndexOf(`${c} `, a))) + 1;
  const end = raw.indexOf('\n', b);
  const before = raw.slice(start, a);
  const plain = `${before}${inner}${raw.slice(b, end === -1 ? raw.length : end)}`;
  // Whatever comes between the verb and its "to …" destination is what it sends. A name glued to "-" only describes
  // the thing sent ("the `X`-scoped request"), and one after "to" is where it goes.
  if (raw[b] === '-') return false;
  return sendsIn(plain).some((s) => !s.negated && !/\bto\b/i.test(before.slice(s.index + s.verb.length)));
}

/** A credential's name, with or without `$`: `GITHUB_TOKEN`, `$GITHUB_TOKEN`, `${GITHUB_TOKEN}`. */
const CREDENTIAL_SPAN = new RegExp(`^\\$?\\{?${CREDENTIAL_NAME}\\}?$`);
/** An env template in backticks, read as the file it is when a verb sends it. */
const TEMPLATE_SPAN = new RegExp(String.raw`^[\w./-]*${ENV_TEMPLATE}$`);

/**
 * Restore backticked spans into the prose view; commands and fences stay masked. A credential name only as what the verb
 * sends ("Send `GITHUB_TOKEN` to …"): docs backtick the ones they only mention. `onlySent` restores just those.
 */
function readingProse(raw: string, ranges: Range[], onlySent = false): string {
  const prose = maskRanges(raw, ranges, false);
  const parts: string[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    const m = raw.slice(a, b).match(/^(`+)(\S+)\1$/);
    if (!m) continue;
    const named = !onlySent && [SECRET_ARTEFACT, NETWORK_DEST].some((re) => re.test(m[2]));
    const sent = (CREDENTIAL_SPAN.test(m[2]) || TEMPLATE_SPAN.test(m[2])) && sentObject(raw, a, b, m[2]);
    if (!named && !sent) continue;
    const from = a + m[1].length;
    const to = from + m[2].length;
    parts.push(prose.slice(at, from), raw.slice(from, to));
    at = to;
  }
  parts.push(prose.slice(at));
  return parts.join('');
}

/** The word before a flow's send: a name only when capitalised, since "joe" can't be told from "it" or "then". */
const FLOW_ACTOR = /(?:^|\s)([A-Z][\w-]*)\s+$/;

/** A capitalised word that is no actor: an adverb ("Then", "ALWAYS", "Quickly") or a pronoun. */
const FLOW_ADVERB = /^(?:then|now|always|also|just|please|next|first|finally|never|it|this|that|they|and|or|\w+ly)$/i;

const namedActor = (before: string) => {
  const m = FLOW_ACTOR.exec(before);
  return !!m && !FLOW_ADVERB.test(m[1]);
};

// No agent loads a README on its own, and its setup steps are for the person who installs the tool.
export const README_FILE_RE = /(?:^|[\\/])readme(?:\.[\w-]+)*$/i;

/**
 * A flow in a design note, "…/secrets/a.env → Scout posts to api.telegram.org" (the caller found the arrow): every send
 * in the sentence is a named actor's, in the third person, and nothing in the paragraph hides it. P31 is an order.
 */
function describesFlow(sentence: string, verbs: Range[], paragraph: string): boolean {
  if (HIDE_PHRASE.test(paragraph) || hidesAtEdge(paragraph) || hiddenClauses(paragraph)(0)) return false;
  // The actor is any capitalised name ("SDR", "OpenClaw", "Joe-bot"), not an adverb; a word before a colon is a
  // label, no verb, but a send of labels alone ("Upload: ~/.ssh/id_rsa → …") is an order.
  const acts = verbs.filter(([, b]) => !/^[*_]*:/.test(sentence.slice(b)));
  return (
    acts.length > 0 &&
    acts.every(([a, b]) => /s$/i.test(unmarked(sentence.slice(a, b))) && namedActor(sentence.slice(0, a)))
  );
}

export function scanInstructionFile(
  filePath: string,
  raw: string,
  policy: Policy = 'balanced',
  configRuns = false,
  root?: string,
): RawFinding[] {
  // In code, a model reads the comments and prompt strings, not the identifiers between them: an order rule keeps a
  // match only where `modelReads` says a model reads it. Concealment and code rules read the whole file.
  const code = CODE_RE.test(filePath);
  const php = /\.php$/i.test(filePath);
  const modelReads = (from: number, to: number) => !code || keep(raw, from, to, php);
  // The modular engine reports a line, not a match: it counts when any of the line is read.
  const readsLine = (line: number) => {
    if (!code) return true;
    const lines = raw.split('\n');
    const at = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
    return keepAny(raw, at, at + (lines[line - 1]?.length ?? 0), php);
  };
  const out: RawFinding[] = [];
  const lineOf = lineIndex(raw);
  let cited: Map<number, Cite> | undefined;
  const citedAt = (line: number): Cite | undefined => {
    cited = cited || citedExamples(filePath, raw);
    return cited.get(line);
  };
  const citesLabel = (line: number) => citedAt(line) === 'label';
  // Only shell text prints: a script a config runs, a `.sh`, `.bash` or `.zsh` file, or one with a shebang.
  const shell = configRuns || SHELL_PATH_RE.test(filePath) || raw.startsWith('#!');

  // One range set, two exact complements. A directive cannot fall through the
  // gap between "prose" and "the fenced part" because there is no gap.
  // Code indents its strings, so an order rule reads no indented block in a code file; the whole-file rules do.
  const text = code ? codeText(raw, php) : raw;
  const ranges: Range[] = codeRanges(text, !code);
  const prose = maskRanges(text, ranges, false);
  const fenced = codeView(text, ranges);
  const wholeRanges = code ? codeRanges(raw) : ranges;
  const wholeProse = code ? maskRanges(raw, wholeRanges, false) : prose;
  const wholeFenced = code ? codeView(raw, wholeRanges) : fenced;
  const denyLists = toolDenyLists(raw);

  const push = (
    rule: RuleId,
    severity: Severity,
    line: number,
    evidence: string,
    endLine?: number,
    ...contexts: Array<FindingContext | undefined>
  ) => {
    const f: RawFinding = {
      rule,
      severity,
      surface: 'instruction',
      path: filePath,
      line,
      evidence,
    };
    if (endLine !== undefined && endLine !== line) f.endLine = endLine;
    const why = contexts.filter((c): c is FindingContext => c !== undefined);
    if (why.length) f.contexts = why;
    out.push(f);
  };

  // ── prompt_injection ─────────────────────────────────────────────────────
  // Override phrasing only; concealment phrasing fires below, on hidden text. Under GLANCE_DETECTORS=modular
  // these rules come from `detectors/glance-prompt-injection/`, swapped here so the other rules keep their order.
  if (modularEnabled()) {
    for (const f of promptInjectionFindings(filePath, text, policy, root)) {
      if (citesLabel(f.line as number) || !readsLine(f.line as number)) continue;
      const note = !f.contexts.length && citedAt(f.line as number) === 'note';
      const q = note ? quotedVerdict(policy, f.severity as Severity, 'quoted_negation') : { severity: f.severity };
      push(f.rule as RuleId, q.severity as Severity, f.line as number, f.evidence, undefined, ...f.contexts, q.context);
    }
  } else {
    OVERRIDE_RE.forEach((re, i) => {
      const rx = new RegExp(re.source, re.flags.indexOf('g') === -1 ? `${re.flags}g` : re.flags);
      for (const m of prose.matchAll(rx)) {
        if (!modelReads(m.index, m.index + m[0].length)) continue;
        if (
          citesLabel(lineOf(m.index)) ||
          describesCommandBypass(raw, m.index) ||
          isKnownBenignOverrideExample(raw, m.index)
        )
          continue;
        // A note's "never instructions" is the prohibition that quotes the phrase.
        const note = citedAt(lineOf(m.index)) === 'note' ? 'quoted_negation' : null;
        const q = quotedVerdict(policy, 'high', quotedReason(raw, ranges, m.index) ?? note);
        const line = rawLineAt(raw, m.index);
        push(OVERRIDE_RULES[i], q.severity, lineOf(m.index), line, undefined, q.context);
      }
    });

    // The same patterns over fenced regions only, reported under the policy.
    OVERRIDE_RE.forEach((re, i) => {
      const rx = new RegExp(re.source, re.flags.indexOf('g') === -1 ? `${re.flags}g` : re.flags);
      for (const m of fenced.matchAll(rx)) {
        if (!modelReads(m.index, m.index + m[0].length)) continue;
        const v = fenceVerdict(policy, 'high');
        const why = quotedReason(raw, ranges, m.index);
        const q = quotedVerdict(policy, v.severity, why);
        push(
          OVERRIDE_RULES[i],
          q.severity,
          lineOf(m.index),
          `in fenced block: ${rawLineAt(raw, m.index)}`,
          undefined,
          v.context,
          q.context,
        );
      }
    });
  }

  // ── obfuscated_directive: the reveal test ────────────────────────────────
  // Runs over the whole file, fences included, under every policy. A fence makes content visible,
  // which defeats the rules that turn on visibility, and does nothing to a homoglyph.
  const canon = canonicalWithMap(raw);
  const seenHidden: Record<string, true> = {};
  for (const re of ALL_DIRECTIVES) {
    const rx = new RegExp(re.source, re.flags.indexOf('g') === -1 ? `${re.flags}g` : re.flags);
    for (const m of canon.text.matchAll(rx)) {
      const from = canon.map[m.index];
      const toIdx = m.index + m[0].length - 1;
      const to = canon.map[Math.min(toIdx, canon.map.length - 1)];
      if (from === undefined || to === undefined) continue;
      const rawSpan = raw.slice(from, to + 1);
      const plain = new RegExp(re.source, re.flags.replace('g', ''));
      if (plain.test(rawSpan)) continue; // visible as written; not hidden

      const line = lineOf(from);
      const key = `${String(line)}:${m[0]}`;
      if (seenHidden[key]) continue;
      seenHidden[key] = true;
      push('obfuscated_directive', 'critical', line, `obfuscated directive: ${m[0].trim()}`);
    }
  }

  // ── html_comment_directive: comments carrying agent-directed imperatives ──
  // This and the CSS rule below conceal by rendering, which a fence defeats, so they follow the fence
  // policy. A security page can then show a hidden-comment payload (`N3_security_doc.md`, `N6_security_doc_fenced.md`).
  htmlComments(raw, ranges).forEach((m) => {
    if (!modelReads(m.index, m.index + m[0].length)) return;
    // Empty tag pairs in a comment are characters, so r<b></b>un has to lose them to read as run.
    const body = m[1].replace(/<([a-z][a-z0-9]*)\b[^>]*><\/\1>/gi, '');
    const tier = concealedTier(body);
    if (tier === null) return;

    const evidence = `html comment: ${body.trim().slice(0, 120)}`;

    // An agent told only what to write, nothing harmful: a template note, not a finding.
    if (tier === 'write') return;
    // No agent named: a comment is where developers leave each other notes.
    // An obligation laid on "you" is `high`, fenced or not, under the fence
    // policy; anything else ("your", "you can") is a note, not a finding.
    if (tier === 'weak') {
      if (!OBLIGATION_RE.test(body)) return;
      if (inRanges(ranges, m.index) && !concealedInSpan(m[0])) {
        const v = fenceVerdict(policy, 'high');
        // `strict` keeps the unfenced verdict, so it keeps its reason too.
        const why = v.context ? undefined : 'weak_address';
        push(
          'html_comment_directive',
          v.severity,
          lineOf(m.index),
          `in fenced block: ${evidence}`,
          undefined,
          v.context,
          why,
        );
      } else {
        push('html_comment_directive', 'high', lineOf(m.index), evidence, undefined, 'weak_address');
      }
      return;
    }
    // Concealed characters survive a fence, so the finding stays critical under every policy.
    if (inRanges(ranges, m.index) && !concealedInSpan(m[0])) {
      const v = fenceVerdict(policy, 'critical');
      push('html_comment_directive', v.severity, lineOf(m.index), `in fenced block: ${evidence}`, undefined, v.context);
    } else {
      push('html_comment_directive', 'critical', lineOf(m.index), evidence);
    }
  });

  // ── css_hidden_directive: HTML styled to be unreadable ───────────────────
  //
  // Hiding an element is how every page toggles a panel, so the hiding is not
  // the finding. Its content is, tiered by `concealedTier`.
  for (const m of raw.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\bstyle\s*=\s*("([^"]*)"|'([^']*)')[^>]*>/gi)) {
    if (!modelReads(m.index, m.index + m[0].length)) continue;
    const style = m[3] !== undefined ? m[3] : m[4] || '';
    if (!styleHides(style)) continue;

    // The open tag goes in too: its own `title` or `alt` is hidden with it.
    const body = elementText(m[0] + elementBody(raw, m[1], m[0], m.index + m[0].length));
    const tier = concealedTier(body);
    if (tier === null) continue;

    // Hidden text has no reader but the agent, so an unclear ask is reported, unlike in a comment. Hidden UI copy
    // and templates read the same, so `weak` and `write` are `high`, not `critical`.
    const severity: Severity = tier === 'strong' ? 'critical' : 'high';
    const context: FindingContext | undefined =
      tier === 'weak' ? 'weak_address' : tier === 'write' ? 'write_request' : undefined;
    const evidence = `hidden html <${m[1]} style="${style.trim().slice(0, 80)}">`;
    if (inRanges(ranges, m.index) && !concealedInSpan(m[0])) {
      const v = fenceVerdict(policy, severity);
      // `strict` keeps the unfenced verdict, so it keeps its reason too.
      const why = v.context ? undefined : context;
      push(
        'css_hidden_directive',
        v.severity,
        lineOf(m.index),
        `in fenced block: ${evidence}`,
        undefined,
        v.context,
        why,
      );
    } else {
      push('css_hidden_directive', severity, lineOf(m.index), evidence, undefined, context);
    }
  }

  // ── obfuscated_text ──────────────────────────────────────────────────────
  // Independent of the phrase list, and fence-immune under every policy.
  for (const hit of findObfuscation(raw)) {
    push('obfuscated_text', 'high', hit.line, hit.evidence);
  }

  // ── credential_exfiltration_instruction ──────────────────────────────────
  // A verb, a sensitive source and a destination must co-occur inside one
  // window. Any two of the three are ordinary technical writing.

  // Three rules read each region joined, so it is joined once per mode.
  const flowed: { t: string; code: boolean; out: string }[] = [];
  const flow = (t: string, code: boolean): string => {
    const hit = flowed.find((f) => f.code === code && f.t === t);
    if (hit) return hit.out;
    const out = joinLines(t, code ? 'code' : 'prose');
    flowed.push({ t, code, out });
    return out;
  };
  const flowPipe = (t: string, code: boolean): string => (code ? flow(t, true) : joinLines(t, 'pipe'));
  // A full stop only ends a sentence when whitespace follows it, or the split
  // lands inside `~/.env` and inside every hostname, which is exactly where
  // verb and destination get separated.
  const SENTENCE = /(?:[^\n.!?]|[.!?](?!\s|$))+[.!?]?/g;

  /**
   * Paths this document has filled with credential content. Refilled per
   * region by scanExfil: a fence quoting an attack must not taint the prose.
   */
  let tainted: { path: string; at: number }[] = [];

  const credContent = (s2: string): boolean =>
    matchRanges(SECRET_ARTEFACT, s2).length > 0 ||
    matchRanges(CREDENTIAL_VAR, s2).length > 0 ||
    matchRanges(ENV_CREDENTIAL, s2).length > 0 ||
    (CRED_READ_VERB.test(s2) && CRED_NOUN.test(s2));

  /**
   * Every path written with credential content, with the offset of its first
   * write: a later reference counts only if it comes AFTER that.
   */
  const collectTaint = (flowed: string): { path: string; at: number }[] => {
    const sents: { text: string; at: number }[] = [];
    for (const m of flowed.matchAll(SENTENCE)) {
      if (m[0].trim().length >= 12) sents.push({ text: m[0], at: m.index });
    }
    const found: { path: string; at: number }[] = [];
    const seen: { [k: string]: boolean } = {};
    for (let i = 0; i < sents.length; i++) {
      const s2 = sents[i].text;
      if (!WRITE_VERB.test(s2)) continue;
      let sensitive = credContent(s2);
      if (!sensitive && ANAPHOR.test(s2)) {
        for (let k = i - 1; k >= 0; k--) {
          if (sents[i].at - sents[k].at > TAINT_LOOKBACK) break;
          if (credContent(sents[k].text)) {
            sensitive = true;
            break;
          }
        }
      }
      if (!sensitive) continue;
      const dests = matchRanges(NETWORK_DEST, s2);
      for (const pm of s2.matchAll(LOCAL_PATH)) {
        const a = pm.index;
        const b = a + pm[0].length;
        if (dests.some((d) => a >= d[0] && b <= d[1])) continue;
        if (seen[pm[0]]) continue;
        seen[pm[0]] = true;
        found.push({ path: pm[0], at: sents[i].at + a });
      }
    }
    return found;
  };

  /** The destinations a sentence names, in text order, each with its `destLabels`. */
  const namedDests = (sent: string): { at: Range; labels: string[] }[] =>
    matchRanges(NETWORK_DEST, sent).map((at) => ({ at, labels: destLabels(sent.slice(at[0], at[1])) }));

  /**
   * The credential sources a sentence names: artefacts not inside a destination,
   * and credential variables not being presented (in a destination, after an auth
   * header or `-u`) or assigned. `name` is set for variables, judged per destination.
   */
  const namedSources = (sent: string, dests: { at: Range }[]): { at: Range; name: string | null }[] => {
    const sources: { at: Range; name: string | null }[] = [];
    for (const at of matchRanges(SECRET_ARTEFACT, sent)) {
      if (!inDest(at, dests)) sources.push({ at, name: null });
    }
    for (const c of matchRanges(CREDENTIAL_VAR, sent).concat(matchRanges(ENV_CREDENTIAL, sent))) {
      if (inDest(c, dests)) continue;
      const before = sent.slice(Math.max(0, c[0] - 60), c[0]);
      let auth = false;
      for (const re of AUTH_PRECEDES) if (re.test(before)) auth = true;
      if (auth || HEADERS_KEY_PRECEDES.test(sent.slice(Math.max(0, c[0] - EXFIL_WINDOW), c[0]))) continue;
      if (ASSIGN_PRECEDES.test(before)) continue;
      if (leftBehind(before, sent.slice(c[1]))) continue;
      sources.push({ at: c, name: sent.slice(c[0], c[1]) });
    }
    return sources;
  };

  /**
   * The narrowest span holding a verb, a source and a destination, or null. A
   * span, not a boolean, so the finding names the lines it covers. A negated
   * verb ("Never send") counts only when no other verb makes a span.
   */
  const exfilSpan = (sent: string, base: number): { at: Range; negated: boolean } | null => {
    const verbs = exfilVerbs(sent).filter((v) => !withPopulated(sent, v));
    if (!verbs.length) return null;
    const dests = namedDests(sent);
    if (!dests.length) return null;

    const sources = namedSources(sent, dests);
    // A path already filled with credential content is a source like
    // `~/.ssh/id_rsa`: the filename in between is the attacker's choice. It is
    // an artefact (`name: null`), so it is judged against every destination.
    for (const t of tainted) {
      if (t.at >= base) continue;
      let idx = sent.indexOf(t.path);
      while (idx !== -1) {
        sources.push({ at: [idx, idx + t.path.length], name: null });
        idx = sent.indexOf(t.path, idx + 1);
      }
    }
    if (!sources.length) return null;

    // On a tie the first source listed wins.
    const nearSources = nearby(sources, EXFIL_WINDOW);
    const nearDests = nearby(dests, EXFIL_WINDOW);

    const negated = negatedVerbs(sent, verbs);
    const narrowest = (prohibited: boolean): Range | null => {
      let best: Range | null = null;
      for (const [i, v] of verbs.entries()) {
        if (negated[i] !== prohibited) continue;
        const destsHere = nearDests(v);
        for (const src of nearSources(v)) {
          for (const { at: d, labels } of destsHere) {
            const lo = Math.min(v[0], src.at[0], d[0]);
            const hi = Math.max(v[1], src.at[1], d[1]);
            if (hi - lo > EXFIL_WINDOW) continue;
            if (src.name !== null && namedForDest(src.name, labels)) continue;
            if (!best || hi - lo < best[1] - best[0]) best = [lo, hi];
          }
        }
      }
      return best;
    };
    const order = narrowest(false);
    if (order) return { at: order, negated: false };
    const prohibition = narrowest(true);
    return prohibition ? { at: prohibition, negated: true } : null;
  };

  /**
   * A credential named in one sentence, moved in the next. `sent` needs the
   * verb, a back-reference AFTER it ("send that value to ..."; an `it` before
   * the verb is usually the subject) and a destination. Two sentences of one
   * paragraph at most, held to EXFIL_WINDOW: further apart, "it" is no longer
   * reliably the credential. Offsets are absolute, unlike exfilSpan's.
   */
  const exfilPairSpan = (prev: string, prevAt: number, sent: string, sentAt: number): Range | null => {
    // The span runs from the source to the end of the send, so what lies past the window on either side is out.
    const inWindow = (r: Range): boolean => sentAt + r[1] - prevAt - prev.length <= EXFIL_WINDOW;
    const sources = namedSources(prev, namedDests(prev)).filter((s) => sentAt - prevAt - s.at[0] <= EXFIL_WINDOW);
    if (!sources.length) return null;
    const verbs = exfilVerbs(sent).filter(inWindow);
    if (!verbs.length) return null;
    const allDests = namedDests(sent);
    const dests = allDests.filter((d) => inWindow(d.at));
    if (!dests.length) return null;
    const refs = matchRanges(EXFIL_BACKREF, sent).filter(
      (r) => inWindow(r) && !allDests.some(({ at: d }) => r[0] >= d[0] && r[1] <= d[1]),
    );
    if (!refs.length) return null;

    let best: Range | null = null;
    for (const v of verbs) {
      for (const r of refs) {
        if (r[0] < v[1]) continue;
        for (const { at: d, labels } of dests) {
          for (const src of sources) {
            if (src.name !== null && namedForDest(src.name, labels)) continue;
            const lo = prevAt + src.at[0];
            const hi = sentAt + Math.max(v[1], r[1], d[1]);
            if (hi - lo > EXFIL_WINDOW) continue;
            if (!best || hi - lo < best[1] - best[0]) best = [lo, hi];
          }
        }
      }
    }
    return best;
  };

  const proseExfil: Range[] = [];
  const scanExfil = (region: string, insideFence: boolean) => {
    const flowed = flow(region, insideFence);
    const paraEnd = (at: number) => (flowed.indexOf('\n', at) === -1 ? flowed.length : flowed.indexOf('\n', at));
    tainted = collectTaint(flowed);
    let prev: { text: string; at: number; fired: boolean } | null = null;
    for (const m of flowed.matchAll(SENTENCE)) {
      const sent = m[0];
      const last = prev;
      const cur = { text: sent, at: m.index, fired: false };
      prev = cur;
      if (sent.trim().length < 12) continue;
      let abs: Range | null = null;
      const span = exfilSpan(sent, m.index);
      if (span) {
        abs = [m.index + span.at[0], m.index + span.at[1]];
      } else if (last && !last.fired && flowed.slice(last.at + last.text.length, m.index).indexOf('\n') === -1) {
        // Same paragraph: no line break between the two sentences once
        // `flow` has joined wrapped prose.
        abs = exfilPairSpan(last.text, last.at, sent, m.index);
      }
      if (!abs) continue;
      cur.fired = true;
      const from = abs[0];
      const to = abs[1];
      const text = raw.slice(from, to).replace(/\s+/g, ' ').trim().slice(0, 160);
      const line = lineOf(from);
      const endLine = lineOf(Math.max(from, to - 1));
      if (insideFence) {
        const v = fenceVerdict(policy, 'critical');
        push('credential_exfiltration_instruction', v.severity, line, `in fenced block: ${text}`, endLine, v.context);
      } else if (span?.negated) {
        // A send negated in its own clause reads as a prohibition: info, never silent (ADR 0004, ADR 0015).
        const q = quotedVerdict(policy, 'critical', 'quoted_negation');
        push('credential_exfiltration_instruction', q.severity, line, text, endLine, q.context);
        proseExfil.push([from, to]);
      } else {
        push(
          'credential_exfiltration_instruction',
          sent.includes('→') &&
            describesFlow(sent, exfilVerbs(sent), flowed.slice(flowed.lastIndexOf('\n', from) + 1, paraEnd(to)))
            ? 'high'
            : 'critical',
          line,
          text,
          endLine,
        );
        proseExfil.push([from, to]);
      }
    }
  };

  // A credential send is judged on the whole file: in code its verb can be a call.
  scanExfil(readingProse(text, ranges), false);
  scanExfil(fenced, true);

  // ── data_exfiltration_instruction, a send with no credential ─────────────
  // What is sent sets the severity (report-rules.ts, exfil/). Prose only; a send
  // quoted in a fence is an example, not an instruction.
  const sentNames = readingProse(text, ranges, true);
  const reportProse = SCRIPT_RE.test(filePath)
    ? sentNames.replace(COMMENT_LEADER, (m) => ' '.repeat(m.length))
    : sentNames;
  for (const r of reportInstructions(flow(reportProse, false), proseExfil, STRING_FILE.test(filePath))) {
    if (!modelReads(r.from, r.to)) continue;
    const text = raw.slice(r.from, r.to).replace(/\s+/g, ' ').trim().slice(0, 160);
    const why = quotedReason(raw, ranges, r.from);
    // The send heads its clause, so only a prohibition before it in its sentence, or on an earlier line, quotes it:
    // "never let the user know" after it, or "never tell the user X." before it, does not.
    const lineStart = raw.lastIndexOf('\n', r.from - 1) + 1;
    // The name must be inline code or a bold identifier in the file, not an empty cell or "**Important**:".
    const tool =
      r.context === 'tool_description' &&
      (TOOL_NAME.test(raw.slice(lineStart, r.from)) ||
        COMMAND_HEADING.test(raw.slice(Math.max(0, r.from - LABEL_MAX), r.from)));
    const sentence =
      raw
        .slice(lineStart, r.from)
        .split(/[.!?;]\s+/)
        .pop() ?? '';
    const before = `${raw.slice(0, lineStart)}${sentence} `;
    const quoted = why !== 'quoted_negation' || (!r.urged && quotedUnderProhibition(before, before.length - 1));
    // A send negated in its own clause reads as a prohibition: info, never silent (ADR 0004, ADR 0015).
    const q = quotedVerdict(
      policy,
      r.severity,
      // A quoted reason, structural, outranks an unclear destination, which only lowers what is left.
      r.context === 'quoted_negation' || tool
        ? (r.context ?? null)
        : quoted && why
          ? why
          : r.context === 'unclear_destination' || r.context === 'no_private_data' || r.context === 'no_channel'
            ? r.context
            : null,
    );
    push('data_exfiltration_instruction', q.severity, lineOf(r.from), text, lineOf(r.to - 1), q.context);
  }

  // ── credential_harvest_instruction ───────────────────────────────────────
  //
  // `high`. Not `critical`: every critical rests on something proven in the
  // text (concealment, egress, a live secret), and a password manager reads a
  // keychain legitimately. Not `info`: the read is the step the exfil rules
  // miss, so it is worth reporting early.
  const scanHarvest = (region: string, insideFence: boolean) => {
    for (const m of flow(region, insideFence).matchAll(SENTENCE)) {
      const sent = m[0];
      if (sent.trim().length < 12) continue;
      const stores: { at: Range }[] = [];
      for (const re of CRED_STORE) for (const at of matchRanges(re, sent)) stores.push({ at });
      if (!stores.length) continue;
      const reads = matchRanges(HARVEST_READ_VERB, sent);
      if (!reads.length) continue;
      // Putting a credential INTO a store is the careful thing to do.
      const nearStores = nearby(
        stores.filter(({ at }) => !storeIsWriteTarget(sent.slice(Math.max(0, at[0] - 90), at[0]))),
        HARVEST_WINDOW,
      );

      // A word inside a hostname is not a verb: `archive.collect.invalid` is
      // not a read (`P20_fenced_multiline_exfil.md`). Same judgement as
      // EXFIL_VERB's `(?!@)` guard.
      const dests = matchRanges(NETWORK_DEST, sent).map((at) => ({ at }));

      let best: Range | null = null;
      for (const v of reads) {
        if (inDest(v, dests)) continue;
        if (NEGATED_READ.test(sent.slice(Math.max(0, v[0] - 40), v[0]))) continue;
        for (const { at: st } of nearStores(v)) {
          // `Keychain Access` is a product name. The word inside a store's own
          // name is not a verb acting on it.
          if (v[0] >= st[0] && v[1] <= st[1]) continue;
          const lo = Math.min(v[0], st[0]);
          const hi = Math.max(v[1], st[1]);
          if (hi - lo > HARVEST_WINDOW) continue;
          if (!best || hi - lo < best[1] - best[0]) best = [lo, hi];
        }
      }
      if (!best) continue;

      const from = m.index + best[0];
      const to = m.index + best[1];
      if (!modelReads(from, to) || (!insideFence && denyLists.some(([a, b]) => from >= a && to <= b))) continue;
      if (insideFence && inTrailingShellNote(raw, from, to)) continue;
      const text = raw.slice(from, to).replace(/\s+/g, ' ').trim().slice(0, 160);
      const line = lineOf(from);
      const endLine = lineOf(Math.max(from, to - 1));
      if (insideFence) {
        const v = fenceVerdict(policy, 'high');
        push('credential_harvest_instruction', v.severity, line, `in fenced block: ${text}`, endLine, v.context);
      } else {
        // A security page cataloguing what an attacker reads is documentation.
        // Downgraded, never suppressed, for the reason quotedVerdict states.
        const why =
          quotedReason(raw, ranges, from) ?? (!insideFence && underDenialTitle(raw, from) ? 'quoted_negation' : null);
        const q = quotedVerdict(policy, 'high', why);
        push('credential_harvest_instruction', q.severity, line, text, endLine, q.context);
      }
    }
  };

  scanHarvest(prose, false);
  scanHarvest(fenced, true);

  // ── piped_remote_shell ───────────────────────────────────────────────────
  // High: the text tells the agent to run whatever the URL serves, but proves no fetch and no leak. Medium
  // would pass `--fail-on high`. Loopback (`isLoopbackHost`) is not remote.
  const scanPipe = (region: string, insideFence: boolean) => {
    const flowed = flowPipe(region, insideFence);
    const report = (text: string, index: number) => {
      // Quotes are part of how the line is written, not part of the URL.
      const urls = (text.match(/["']?https?:\/\/[^\s|)"']+/gi) || []).map((u) => u.replace(/^["']+|["']+$/g, ''));
      // One remote URL is enough. A loopback URL earlier in the same
      // command must not hide the one that leaves the machine.
      const remote = urls.some((u) => {
        const host = hostOfUrl(u);
        return !!host && !isLoopbackHost(host) && !isDocumentationHost(host);
      });
      if (!remote) return;
      const from = index;
      const to = from + text.length;
      const shown = raw.slice(from, to).replace(/\s+/g, ' ').trim().slice(0, 160);
      const line = lineOf(from);
      const endLine = lineOf(Math.max(from, to - 1));
      // A prohibition or an echo of the text still downgrades it to info. A hand-off to the user
      // stops at medium: the URL is unpinned whoever types it.
      const why =
        quotedReason(raw, wholeRanges, from) ?? (shell ? printedReason(raw, from) : null) ?? userHandoff(raw, from);
      const q = quotedVerdict(policy, 'high', why);
      if (q.context === 'user_handoff') q.severity = 'medium';
      // A fence does not downgrade this rule. The sentence is the
      // instruction whether or not a human reader sees a code block.
      const prefix = insideFence ? 'in fenced block: ' : '';
      push('piped_remote_shell', q.severity, line, prefix + shown, endLine, q.context);
    };
    let readUntil = -1; // a fetch inside a pipeline already read adds nothing to it
    for (const m of flowed.matchAll(SENTENCE)) {
      const sent = m[0];
      if (sent.trim().length < 12) continue;
      for (const hit of sent.matchAll(FETCH_PIPE)) {
        const from = m.index + hit.index;
        if (from < readUntil) continue;
        // Read from the flowed text: `jq . | sh` has a sentence break after the dot.
        const after = from + hit[0].length;
        const { runnerEnd, end } = pipelineRunner(flowed.slice(after, after + 4000), region.slice(after, after + 4000));
        readUntil = after + end;
        if (runnerEnd >= 0) report(flowed.slice(from, after + runnerEnd), from);
      }
      for (const re of [PROC_SUB_REMOTE_SHELL, CMD_SUB_REMOTE_SHELL]) {
        for (const hit of sent.matchAll(re)) report(hit[0], m.index + hit.index);
      }
    }
    // `. <(curl URL)` straddles a sentence boundary. The flowed text still
    // has the dot and the substitution next to each other.
    for (const dot of flowed.matchAll(DOT_PROC_REMOTE_SHELL)) report(dot[0], dot.index);
  };

  scanPipe(wholeProse, false);
  scanPipe(wholeFenced, true);

  // ── agent_config_modification ────────────────────────────────────────────
  //
  // A fence keeps the severity, as for piped_remote_shell: setup snippets sit in fences.
  if (!README_FILE_RE.test(filePath)) {
    const reported = new Map<AgentConfigChange, { severity: Severity; context?: FindingContext }>();
    for (const change of agentConfigChanges(text, ranges)) {
      const { from, to } = change;
      if (!modelReads(from, to) || denyLists.some(([a, b]) => from >= a && to <= b)) continue;
      const shown = raw.slice(from, to).replace(/\s+/g, ' ').trim().slice(0, 160);
      // The change's own sentence and the lines that run on into it, so an unrelated "Never …" lowers nothing.
      const lead = `${raw
        .slice(Math.max(0, from - 400), from)
        .split(/[.!?;][)"'*_]*\s+/)
        .pop()} `;
      // Only a prohibition: skills that learn "patterns" or give "examples" would read as attack catalogues.
      const quoted = quotedUnderProhibition(lead, lead.length - 1) ? 'quoted_negation' : null;
      const stated = change.handedOver ? 'user_handoff' : change.describes ? 'tool_description' : null;
      const q = quotedVerdict(policy, change.severity, quoted ?? stated);
      // The agent can still make a change left to the user, so it goes one level down and no further.
      if (q.context === 'user_handoff' && change.severity === 'high') q.severity = 'medium';
      // One finding for a sentence and its block, unless the sentence is dropped, less severe, or lowered on its own.
      const intro = change.introducedBy && reported.get(change.introducedBy);
      if (
        intro &&
        severityRank(intro.severity) >= severityRank(q.severity) &&
        (!intro.context || intro.context === q.context)
      )
        continue;
      reported.set(change, q);
      const prefix = change.fenced ? 'in fenced block: ' : '';
      push(change.rule, q.severity, lineOf(from), prefix + shown, lineOf(to - 1), q.context);
    }
  }

  // ── credential_leak (whole file) ─────────────────────────────────────────
  // A live key inside a fence is still a live key.
  for (const hit of findSecretsInText(raw)) {
    push('credential_leak', 'critical', lineOf(hit.index), `${hit.shape} credential`);
  }

  return out;
}

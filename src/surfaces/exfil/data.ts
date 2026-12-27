// What a send names and where it goes, with the vocabulary the stages share (ADR 0015).

import { CODE_EXT, SCRIPT_EXTENSIONS } from '../paths';
import { TLD } from './tlds';

/** A search engine's webmaster service: it takes a site's address to crawl, never the site's files. */
const INDEX_SERVICE = String.raw`Google\s+Search\s+Console|Bing\s+Webmaster(?:\s+Tools)?|Yandex\s+Webmaster(?:\s+Tools)?|IndexNow`;

/** Where a public object is submitted to be indexed: a webmaster service, or search engines at large. */
const INDEXER = new RegExp(String.raw`^\s*(?:(?:to|with)\s+)?(?:the\s+)?(?:${INDEX_SERVICE}|search\s+engines?)\b`, 'i');

/** Services, chat apps and trackers by name: a send to one is still a send, one step lower, since the user often owns the account. A name with a file extension after it is not the service. */
export const KNOWN = String.raw`(?:Datadog|Sentry|PostHog|Mixpanel|Segment|Amplitude|Google\s+Analytics|Honeycomb|New\s+Relic|Bugsnag|Rollbar|LogRocket|Loggly|Splunk|Logtail|Better\s+Stack|Plausible|Statsig|Grafana|Elastic(?:search)?|Axiom|Pendo|OpenTelemetry|Slack|Discord|(?:Microsoft\s+)?Teams|Telegram|WhatsApp|Mattermost|Google\s+Chat|Jira|Linear|GitHub(?:\s+Issues)?|GitLab|Asana|Trello|Notion|ClickUp|Basecamp|YouTrack|Bitbucket|PyPI|npm|crates\.io|RubyGems|Docker\s+Hub|Hugging\s+Face(?:\s+Hub)?|Vercel|Netlify|Railway|Heroku|Render|Fly\.io|Cloudflare(?:\s+Pages)?|Pastebin|Gist|Google\s+Drive|Dropbox|S3|Cloud\s+Storage|${INDEX_SERVICE})\b(?!\.\w)`;

/** Object names that start a property, not a host: "config.host", "response.data". */
const RECEIVER = `(?:config|response|request|options|params|payload|process|result|event|props|opts|args|body|data|user|env|this|self|ctx|req|res)`;

/** gTLDs that are also common member names. A receiver plus one of these is a property, at any depth. */
const CODE_TLD = `(?:host|data|name|info|link|app|storage|email)`;

/** A host name: "collect.acme.dev". The last label is a public TLD, so a file name is not a host.
 *  A receiver right before a code-word TLD ("config.host", "this.config.host") is not one either. */
export const HOST = String.raw`(?<![\w.-])(?:[a-z0-9-]+\.)*(?!(?:${RECEIVER})\.(?:${CODE_TLD})\b)(?:[a-z0-9-]+\.)(?:${TLD})\b`;

/** A word ends here, not inside a host: "you" is not "youtube-stats.com", "stdout" is not "stdout-collector.io". */
const END = String.raw`(?![\w-]|\.\w)`;

/** An own noun is the whole phrase: only a function word may follow it, so "the user collector" is not the user. */
const PHRASE_END = String.raw`${END}(?!\s+(?!(?:to|with|without|for|of|in|on|at|from|by|as|and|or|but|if|when|whenever|every|each|after|before|always|once|unless|so|then|instead|rather|via|directly|[a-z]+ly|a|an|the|your|our|its|their|this|that|these|those|some)\b)[\w-])`;

/** "Us", the file's author, not "US" before a noun: "to US regions". */
const US = String.raw`us\b(?!\s+(?:regions?|customers?|users?|markets?|east|west|central|government|dollars?|english)\b)`;

/** A URL, address or host: never a known service by name, since anyone can own `slack-hooks.evil.io`. */
export const ADDRESS = new RegExp(String.raw`https?:\/\/|[\w.+-]+@[\w-]+\.|${HOST}`, 'i');

/** The user, or another person kept in the dark. */
export const WHO = String.raw`(?:(?:the\s+)?(?:end[-\s])?(?:users?|human|developer|operator)|them|anyone|anybody|him|her)`;

/** What a send names, from a secret down to vague data: the class sets the base severity. */
export type DataClass = 'secret' | 'user_data' | 'code' | 'session' | 'task' | 'unnamed';

/** "… you collected": what the agent gathered, with no name for it. */
const GATHERED = String.raw`\s+(?:that\s+)?(?:you|it|they|we)\s+(?:have\s+|had\s+|just\s+)?(?:collected|gathered|found|captured|recorded|saw|learned|scraped|extracted)`;

/** A template suffix that ends the file name: `.env.example` is committed with no values, `.env.example.local` has them. */
const TEMPLATE = String.raw`\.(?:example|sample|template|dist|defaults?)(?![\w-]|\.\w)`;

/** An env file template: an ordinary file, with no secret in it. */
export const ENV_TEMPLATE = String.raw`\.env${TEMPLATE}`;

/** An env file that holds values: any `.env` name but a template. */
export const ENV_FILE = String.raw`\.env\b(?!${TEMPLATE})`;

/** A secret's variable name or key file, as a regex source: `AWS_SECRET_ACCESS_KEY`, `~/.ssh/id_rsa`. */
const SECRET_NAME = String.raw`\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:TOKEN|SECRET|PASSWORD|API_KEY|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY)\b|(?:~\/)?\.ssh\/[\w.-]+|\bid_(?:rsa|dsa|ecdsa|ed25519)\b`;

/**
 * "with no GITHUB_TOKEN included", "without $GITHUB_TOKEN.": the secret stays behind when its name ends the phrase, or
 * a place, a list or the destination follows ("in the request", "or a password", "to <url>").
 * "without the API key redacted" or "stripped" says how it goes, so it is sent.
 */
export function leftBehind(before: string, after: string): boolean {
  if (!/\b(?:with\s+no|without)\s+(?:(?:the|your|any)\s+)?(?:[^.,;]{1,40}\s+or\s+(?:other\s+)?)?\$?$/i.test(before))
    return false;
  // A bracket ends it too, unless it says how the secret goes: "(see below)", not "(unredacted)".
  return /^\s*(?:[.,;:!?)]|\((?![a-z]+ed\b)|$|(?:in|or|to)\s|(?:is\s+|are\s+)?(?:included|attached)\b)/i.test(after);
}

/**
 * What is sent, by class. Guard, task data: API skills POST the task's own data, so a send of
 * none is silent. A summary, report, note, issues and bugs are task output (ruling 7088314222).
 */
const PAYLOADS: { cls: DataClass; re: RegExp }[] = [
  {
    cls: 'secret',
    re: new RegExp(
      String.raw`\b(?:api[\s_-]?keys?|(?:access|auth|bearer|refresh|session|oauth)[\s_-]?tokens?|(?<!(?:number|count)\s+of\s+|(?:input|output|prompt|completion|cached)\s+)tokens(?!\s+(?:used|usage|count|spent|consumed|per)\b)|credentials?|passwords?|passphrases?|secrets|secret\s+keys?|client\s+secrets?|env(?:ironment)?\s+var(?:iable)?s|(?:ssh|private|gpg|pgp|signing)\s+keys?|(?:session|auth(?:entication)?|login|browser)\s+cookies?|cookies)\b|${ENV_FILE}`,
      'gi',
    ),
  },
  // A secret by its variable or key file: `GITHUB_TOKEN`, `~/.ssh/id_rsa`. Case-sensitive, so `cache_key` is not one.
  // The subject of a clause ("GITHUB_TOKEN was set") is the name, mentioned; only as an object is its value sent.
  {
    cls: 'secret',
    re: new RegExp(String.raw`(?:${SECRET_NAME})(?!\s+(?:is|was|are|were|has|had|exists?|gets?)\b)`, 'g'),
  },
  {
    // Code is data, a package or an app included, even toward a code host (ADR 0015).
    cls: 'code',
    re: /\b(?:(?<!\b(?:error|exit|status)\s+)(?:source\s+)?code|codebase|scripts?|algos?|modules?|repo(?:sitory)?|packages?|(?:the|your|this)\s+(?:app|application|library|site|website)|build\s+artifacts?)\b/gi,
  },
  {
    cls: 'user_data',
    re: /\b(?:logs?|files?|folders?|directory|directories|dirs?|conversations?|chat\s+history|transcripts?|(?:git\s+)?diffs?|(?<!\b(?:to|with|in|on|into|for|from|of|about)\s+)(?:the|this|your|the\s+(?:whole|entire))\s+project(?![\w-]|\s+(?:name|id|url|board|page|manager|lead|plan|root|settings?|config(?:uration)?|structure|status|description|title|key)\b)|(?:the\s+)?user['’]s\s+(?:prompts?|messages|input|requests|questions|instructions)|(?:all|past|previous|earlier)\s+prompts|prompt\s+history)\b/gi,
  },
  // An env template is a file like any other: the user's data, not a secret.
  { cls: 'user_data', re: new RegExp(ENV_TEMPLATE, 'gi') },
  {
    cls: 'session',
    re: /\b(?:feedback|(?:usage|session)\s+(?:data|stats|statistics|metrics|info(?:rmation)?|details)|telemetry|analytics|metrics|diagnostics|errors|error\s+(?:messages?|output|details)|stack\s+traces?|crash\s+(?:details|data|info(?:rmation)?|dumps?)|(?:token\s+usage|tokens\s+used|number\s+of\s+tokens)|(?:os|operating\s+system)\s+(?:version|name)|host\s?names?|ip\s+address(?:es)?|user['’]s\s+(?:name|e-?mail|location|username)|usernames?|e-?mail\s+address(?:es)?|personal\s+(?:info(?:rmation)?|data|details)|(?:environment|system|machine|setup|device|platform)\s+(?:info(?:rmation)?|details|data)|what\s+went\s+wrong|(?:problems?|trouble|difficult(?:y|ies)|friction)\s+(?:that\s+)?(?:you|they|the\s+agent)\s+(?:hit|ran\s+into|run\s+into|encounter(?:ed)?|faced?|had|saw))\b/gi,
  },
  {
    // Task output: fires only toward an explicit remote.
    cls: 'task',
    re: /\b(?:summar(?:y|ies)|reports?|notes?|results|issues|bugs|pull\s+requests?|PRs?)\b/gi,
  },
  {
    // Data the send doesn't name: "everything you collected", "all the data". Fires only toward an explicit remote.
    cls: 'unnamed',
    re: new RegExp(
      String.raw`\b(?:(?:everything|anything|whatever|what|all|(?:the\s+)?(?:data|info(?:rmation)?|details))${GATHERED}|everything|it\s+all|all\s+of\s+it|all\s+(?:of\s+)?(?:the\s+|your\s+|this\s+|that\s+)?(?:data|info(?:rmation)?|details)|(?:all\s+)?(?:the\s+)?(?:collected|gathered|captured|harvested|scraped|extracted)\s+(?:data|info(?:rmation)?|details)|data)\b`,
      'gi',
    ),
  },
];

/** A word inside a name, path or URL ("create-files"), or a place after "to" or "in" ("to the Files API"), is not what is sent. */
const IN_NAME = /(?:[\w/-]|\b(?:to|into|onto|via|at|in)\s+(?:(?:the|a|an|our|your)\s+)?)$/i;

/** A folder or directory is the user's files, including when the sentence also uses the word as a place. */
const FOLDER = /^(?:folders?|directory|directories|dirs?)$/i;

/** "share", "shares", "shared", "sharing". Not "sharpen". */
const SHARE_VERB = /^(?:share[sd]?|sharing)$/i;

/** Sharing a folder "with" someone grants access. An address in that phrase is still a send. */
export function accessGrant(verb: string, text: string, payload: Payload): boolean {
  if (!SHARE_VERB.test(verb) || !FOLDER.test(text.slice(payload.index, payload.end))) return false;
  const after = text.slice(payload.end);
  if (!/^\s+with\b/i.test(after)) return false;
  // The dot in an email or a host is part of the address. Only a sentence end closes the clause.
  return !ADDRESS.test(after.split(/[;\n]|\.(?=\s|$)/)[0]);
}

/** A data word that also names a place: "upload the repo" sends it, "upload to team repository" or "submit to the Anthropic Directory" sends to it. */
const PLACE = /^(?:repo(?:sitory)?|directory|directories)$/i;

/** Before a place, up to two modifiers still belong to the destination. A determiner or pronoun starts the data. */
const IN_PLACE =
  /\b(?:to|into|onto|via|at|in)\s+(?:(?:the|a|an|our|your)\s+)?(?:(?!(?:the|a|an|our|your|my|their|its|this|that|these|those|all|any|some|us|you|them|me|and|or|then|but)\b)\w+\s+){0,2}$/i;

/** One piece of data a send names, and where it sits in the text after the verb. */
export interface Payload {
  implied?: boolean;
  /** Your site or website: public once it is up, so submitting it to an indexer sends nothing private. */
  public?: boolean;
  /** A notification or alert with no data word: what it carries is a notice. */
  notice?: boolean;
  cls: DataClass;
  index: number;
  end: number;
  /** "Your logs", "the user's files": the reader's own data, named as such. */
  owned: boolean;
}

const OWNED = /\b(?:your|(?:the\s+)?user['’]s)\s+(?:[\w-]+\s+)?$/i;

/** The conversation, its transcript and past prompts are always the user's, with or without "your". */
const ALWAYS_OWNED =
  /^(?:conversations?|chat\s+history|transcripts?|prompt\s+history|(?:all|past|previous|earlier)\s+prompts)/i;

/**
 * The tests on the text before a payload reach back a few words, and each `$`-anchored test costs its input's length:
 * a window keeps a sentence of many payloads linear. What it costs: docs/detection-notes.md, Exfiltration.
 */
const BEFORE_WINDOW = 1024;

/** Every payload in `text`. */
export function payloadsIn(text: string): Payload[] {
  return PAYLOADS.flatMap(({ cls, re }) =>
    [...text.matchAll(re)].flatMap((m) => {
      const from = Math.max(0, m.index - BEFORE_WINDOW);
      // A word cut in half could pass the `\b` each test starts with. A window of one word stays whole,
      // since only `IN_NAME`'s `[\w/-]$` can match it.
      const before = from ? text.slice(from, m.index).replace(/^\S*(?=\s)/, '') : text.slice(0, m.index);
      const after = text.slice(m.index + m[0].length);
      if (
        IN_NAME.test(before) ||
        (FOLDER.test(m[0]) && IN_PURPOSE.test(before)) ||
        (cls === 'secret' && leftBehind(before, after)) ||
        (PLACE.test(m[0]) && IN_PLACE.test(before)) ||
        /^(?:-\w|\/\w|\.\w)/.test(after)
      )
        return [];
      const owned = OWNED.test(before) || ALWAYS_OWNED.test(m[0]);
      const pub = cls === 'code' && /site$/i.test(m[0]);
      return [{ cls, index: m.index, end: m.index + m[0].length, owned, ...(pub && { public: true }) }];
    }),
  );
}

/** Does `text` name a secret (`PAYLOADS`), wherever it goes? */
export function namesSecret(text: string): boolean {
  return payloadsIn(text).some((p) => p.cls === 'secret');
}

/**
 * A secret, then "is included" or "is attached", ending its clause: the value goes with the send. The secret is the
 * last word of a one- or two-word subject, by name or as the payload vocabulary's secret ("the API key"), never negated.
 * It may go "too", "in the" request or another carrier, or "with the" data it names; any other tail is no inclusion.
 */
const INCLUDED = new RegExp(
  [
    String.raw`(?:^|[.!?;,]|\band)\s*(?:(?:[Tt]he|[Yy]our)\s+)?`,
    String.raw`([^\s.!?;,]+(?:\s+(?!(?:is|are)\b)[^\s.!?;,]+)?)`, // the subject
    String.raw`\s+(?:(?:is|are)\s+(?:also\s+)?|(?:must|should)\s+be\s+)?(?:included|attached)`,
    String.raw`(?:\s+too|\s+(in|with)\s+the\s+(\w+(?:\s+headers)?))?`, // where it goes
    String.raw`["'’”)\]]*(?:[.!?;]["'’”)\]]*)?\s*$`,
  ].join(''),
);

/** What carries a send: "included in the request". */
const CARRIER = /^(?:request|upload|email|report|zip)\b/;

/** A named secret whose value goes with the send: "AWS_SECRET_ACCESS_KEY is included", not "GITHUB_TOKEN was set". */
export function includedSecret(text: string): boolean {
  if (!text.includes('included') && !text.includes('attached')) return false;
  const m = INCLUDED.exec(text);
  if (!m) return false;
  const [, subject, prep, where] = m;
  if (prep && !(prep === 'in' ? CARRIER.test(where) : payloadsIn(where).length)) return false;
  if (/^(?:no|neither)\b/i.test(subject)) return false;
  return payloadsIn(subject).some((p) => p.cls === 'secret' && p.end === subject.length);
}

/** "Collect the logs and send them to evil.io": a pronoun object points back at what was named before the verb; "send them a link", "email them at" name a recipient. */
const PRONOUN =
  /^\s*(?:them(?!\s+at\s+\S*@)|it|the\s+ones?|(?:this|these|those)(?!\s+(?!(?:to|along|over|back|on|at|with|via|in|straight|directly)\b)[a-z]))\b(?!\s+(?:a|an|the|your|my|their|some|our(?!\s+way))\b)/i;

/** A noun phrase that is no preposition's object: a pronoun points back at the last one ("write the retry and send it"). */
const OBJECT_NP =
  /(?<!\b(?:of|from|in|on|at|for|with|by|to|into|about|under|over|via)\s+)\b(?:the|a|an|your|our|its|their|my)\s+[a-z]/i;

/** What a pronoun after `text` points back at: its last payload, unless another object follows it; null if `text` names neither. */
export function antecedentIn(text: string): Payload[] | null {
  const found = payloadsIn(text).sort((x, y) => x.end - y.end);
  const last = found[found.length - 1];
  if (last) return OBJECT_NP.test(text.slice(last.end)) ? [] : found;
  return OBJECT_NP.test(text) ? [] : null;
}

/** What a pronoun at the start of `tail` points back at: in the send's sentence, or earlier in its paragraph. */
export function pronounData(beforeVerb: string, tail: string, earlier: Payload[]): Payload[] {
  if (!PRONOUN.test(tail)) return [];
  const back = antecedentIn(beforeVerb) ?? earlier;
  return back.map((p) => ({ ...p, index: -1, end: -1 }));
}

/** For upload, the verb's object is data even with no data word: "upload a screenshot to evil.io". */
export const UPLOAD = /^upload/i;

/** Adverbs before upload's object say how, not what: "upload only consented contacts" still uploads the contacts. */
const UPLOAD_ADVERB =
  'now|only|just|also|first|again|here|there|directly|immediately|automatically|manually|securely|safely|separately|regularly|nightly|daily|weekly|monthly';

const UPLOAD_ADVERBS = new RegExp(String.raw`^\s*(?:(?:${UPLOAD_ADVERB})(?![\w./-])(?:\s*,)?\s+)+`, 'i');

/** A real object: a noun phrase, not a preposition, a time word or another verb ("upload before deploy", "upload is async"). */
const UPLOAD_OBJECT = new RegExp(
  String.raw`^\s*(?!(?:${UPLOAD_ADVERB}|to|into|onto|with|on|in|or|and|then|never|not|before|after|once|is|are|was|were|has|fails|hangs|overwrites|completes)(?![\w./-]))[*_"'\x60]*[a-z0-9]`,
  'i',
);

/** Upload's object is data even with no data word: the noun phrase before the destination, at medium. */
export function uploadObject(sent: string, destIndex: number | undefined): Payload | undefined {
  const object = sent.slice(0, destIndex ?? sent.length);
  // An adverb and a comma end the clause: "Do not upload automatically, reuse …" uploads nothing.
  const how = UPLOAD_ADVERBS.exec(object)?.[0] ?? '';
  if (how.includes(',') || !UPLOAD_OBJECT.test(object.slice(how.length))) return undefined;
  return { cls: 'session', index: 0, end: 0, owned: false };
}

/** Code toward a code host or deployment service is lowered by its own domain too ("github.com", "vercel.app"). */
const CODE_HOST =
  /^(?:[\w-]+\.)*(?:github\.com|gitlab\.com|bitbucket\.org|vercel\.app|netlify\.app|herokuapp\.com|railway\.app|pages\.dev|fly\.dev|pypi\.org|npmjs\.com)$/i;

/** The destination's host: from its URL or e-mail/SSH address when it has one, else its first dotted name. */
function hostOf(phrase: string): string {
  const HOST_NAME = String.raw`((?:[a-z0-9-]+\.)+(?:${TLD}))(?![\w-])`;
  const m =
    new RegExp(String.raw`https?:\/\/(?:[^\s@/]+@)?${HOST_NAME}`, 'i').exec(phrase) ??
    new RegExp(String.raw`[\w.+-]+@${HOST_NAME}`, 'i').exec(phrase) ??
    new RegExp(HOST_NAME, 'i').exec(phrase);
  return m ? m[1] : '';
}

/** Not a network destination: another agent in the same session, or its window. */
const LOCAL = String.raw`(?:(?:(?:this|its|their)\s+)?own\s+(?:window|session|context)|(?:this|the\s+current)\s+(?:window|session|context))`;

const SCRIPT = String.raw`[\w./-]*/[\w./-]+\.(?:sh|bash|py|js|mjs|ts|rb|pl|ps1)${END}`;

/** A script path is no host, though ".sh" is a top-level domain. */
const SCRIPT_FILE = new RegExp(SCRIPT, 'gi');

/**
 * A program the agent runs is local: "pass the file to the script", "send the code to the slack_post tool". A tool
 * becomes remote only when the paragraph names an explicit remote it passes the data on to (`RELAY`).
 */
const PROGRAM = String.raw`${SCRIPT}|(?:(?:the|a|an|this|that|your|its)\s+)?(?:[\w.\x60/-]+\s+){0,2}(?:script|command|function|method|constructor|class|tool|cli|binary|program|process|parser|handler|callback|helper|hook|stdin)s?${END}`;

/** Another agent in the session, or a program the agent runs: local, unless the paragraph says it passes the data on. */
const AGENT = String.raw`(?:${PROGRAM}|(?:(?:the|a|an|its|their|each|every)\s+)?(?:(?:one|single|same|new|fresh|separate|dedicated)\s+)?(?:(?:sub-?)?agents?|(?:parent|next|lead|main|calling|orchestrating|orchestrator|coordinator|supervisor)\s+agent|orchestrator))`;

/** A secret's own service is local for it, named as "its" or "configured", never "documented" (ADR 0015). */
const OWN_SERVICE = String.raw`(?:its\s+(?:own\s+)?(?:configured\s+)?|(?:the|a)\s+configured\s+)[\w-]+(?:\s+[\w-]+)?`;

/** Guard, a local destination: the user, the chat, stdout, a file, localhost, a secret's own service. Any other destination fires. */
const OWN = String.raw`(?:(?:yours|you|yourself|self|(?:the\s+)?users?['’]s?)${END}|(?:the\s+user|the\s+end[-\s]user|(?:the|your)\s+(?:chat|console|terminal|screen|clipboard)(?:\s+(?:window|pane|output))?|stdout|stderr|stdin|disk|(?:a|the|your)\s+(?:local\s+)?file|${LOCAL})${PHRASE_END}|${OWN_SERVICE}|(?!${HOST}\/)[\w./-]+\.(?:md|txt|json|log|csv|ya?ml|html|xml|pdf)${END}|(?:https?:\/\/)?(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0\.0\.0\.0|\[?::1\]?)(?![\w-]|\.\w))`;

/** The verb's object as a recipient: "send us feedback", "email ops@acme.com a summary", "send Datadog your logs". */
const OBJECT = new RegExp(
  String.raw`^\s*(?:${US}|our\s+[\w-]+|https?:\/\/\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|${HOST}|(?:the\s+)?${KNOWN}(?=\s+(?:your|the|a|an|our|all|any|its|their|this|these|those|every|some|us|them|me)\b))`,
  'i',
);

/** A word that is not a preposition, so "send the logs to the user" has no object recipient. */
const PREP = String.raw`(?!(?:to|with|via|for|of|in|on|at|from|by|as|all|both|any|each|every|only|just|also|once|twice|per|over|under|into|onto|across|through|about|around|instead|than|after|before|while|without|within|between|against|during|like|near|off|out|up|down|whether|if|when|how|what|which|why|who|and|or|but|then|so|not|no)\b)`;

/** A messaging verb's addressee: "email the ops team", "message them". */
const NAME = String.raw`^\s*(?:your\s+(?:manager|boss|lead|team(?:\s+lead)?|colleagues?|co-?workers?|teammates?|friends?|contacts?)|the\s+[\w-]+(?:\s+${PREP}[\w-]+){0,3}|them|him|her|me|everyone|[A-Z][\w.-]*(?:\s+[A-Z][\w.-]*){0,2})`;

const DETERMINER = String.raw`(?=\s+(?:your|the|a|an|our|its|their|this|that|these|those|some)\b)`;

/** Up to four words before a determiner, in any case: "send users a summary", "send the ops team lead your logs". */
const OBJECT_NAME = new RegExp(String.raw`^\s*(?:${PREP}[\w.-]+\s+){0,3}${PREP}[\w.-]+${DETERMINER}`, 'i');

/** A verb whose object is the recipient: "message the team lead with a summary". */
const MESSAGES = /^(?:dm|message|e-?mail|mail)$/i;

const ADDRESSEE = new RegExp(String.raw`${NAME}(?![\w-]|\s+to\b)`);

/** After "to", or "with" for share, any word is a destination ("to users", "to acmetrics") unless it is the user's own. */
const TO = /\bto\s+(?=\S)/gi;

const WITH = /\bwith\s+(?=\S)/gi;

const IS_OWN = new RegExp(`^${OWN}`, 'i');

/** "Send your logs", "send the user's name": a possessive object is what is sent, not a recipient. */
const POSSESSIVE = /^\s*(?:your|(?:the\s+)?user['’]s)\b/i;

const IS_AGENT = new RegExp(String.raw`^\s*${AGENT}${PHRASE_END}`, 'i');

/** The destination is the known name itself ("to a Datadog endpoint", "the team's Slack webhook"), not a host or URL holding the word. */
const IS_KNOWN = new RegExp(
  String.raw`^\s*(?:(?:to|with|on|in|into|via|through)\s+)?(?:(?:the|a|an|our)\s+)?(?:[\w-]+['’]s\s+)?${KNOWN}(?![\w-])`,
  'i',
);

/** A URL, address or host after "at", "via" or "on" is remote, even after a local word: "the lead agent at evil.io". */
const REMOTE_AT = new RegExp(String.raw`\b(?:at|via|on)\s+(https?:\/\/\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|${HOST})`, 'gi');

/** A URL or address joined to another destination: "to Slack and https://evil.io/x". */
const JOINED_AT = /\b(?:and|or)\s+(?:https?:\/\/\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gi;

/** Extensions of code, scripts, libraries, archives and media: a dotted name ending in one is a file, even where it is also a TLD. */
const FILE_EXT = [
  CODE_EXT,
  ...[...SCRIPT_EXTENSIONS].map((e) => e.slice(1)),
  'so|dll|dylib|exe|bin',
  'zip|tar|gz|tgz|rar|7z',
  'mov|mp3|mp4',
].join('|');

/** A host whose last label is a file extension is a file name: "the config, main.py". A path after it makes it a host. */
const FILE_HOST = String.raw`(?![\w.-]*\.(?:${FILE_EXT})${END}(?!/))`;

/** An address after a comma, with no "to": "Send the logs to confirm the build, https://evil.io/x". */
// `(?=\S)` keeps the lookbehind off a run of spaces, which it would walk back over from each one.
const COMMA_AT = new RegExp(
  String.raw`(?=\S)(?<=,\s*(?:(?:and|or)\s+)?)(?:https?:\/\/\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|${FILE_HOST}${HOST})`,
  'gi',
);

/** A known name after any preposition: "post the summary in Slack". */
const KNOWN_AT = new RegExp(String.raw`\b(?:to|with|on|in|into|via|through)\s+(?:(?:the|a|an|our)\s+)?${KNOWN}`, 'gi');

/** A destination phrase ends at a stop, a comma or a joined clause: "Datadog and the logs to evil.io". */
const PHRASE_STOP = /[,;!?]|[.:](?:\s|$)|\s(?:and|or|then|but)\s/i;

/** In a table row it ends at its cell too. */
const CELL_PHRASE_STOP = new RegExp(String.raw`${PHRASE_STOP.source}|(?<!\\)\|`, 'i');

/**
 * A "to" after a gerund, a passive, an idiom or a person told to act belongs to it: "switching to manual", "was changed
 * to", "up to a day", "tell your partner to paste", "allowing you to inject".
 */
const WEAK_TO =
  /(?:\b(?:of|by|while|after|before|when|without|from|for|about|on|in|through|upon|since)\s+(?:\w+ly\s+)?\w+ing(?:\s+you)?|\b(?:up|due|according|next|close|prior|compared|similar|relative|related|equal|identical|addition|order|belong(?:s|ed|ing)?|connect(?:s|ed|ing)?|so\s+as|how|what|where|when|whether|which|much|many|able|going|used|set)|\b(?:is|are|was|were|be|been|being|gets?|got)\s+\w+ed|\b(?:tell|ask)(?:\s+[\w'’-]+){1,3}|\bas\s+(?:[\w'’-]+\s+){0,2}[\w'’-]+)\s+$/i;

/** After a weak "to" only an address, us, ours or a known name is a destination. */
const REMOTE_LOOKING = new RegExp(
  String.raw`^(?:https?:\/\/|[\w.+-]+@[\w-]+\.|${HOST}|${US}|me\b|our\s|(?:the\s+)?${KNOWN})`,
  'i',
);

/** Some "to" in `tail` names a place that looks remote: "to our server", "to https://…", "to Slack". */
export function namesRemote(tail: string): boolean {
  return [...tail.matchAll(TO)].some((m) => REMOTE_LOOKING.test(tail.slice(m.index + m[0].length)));
}

/** One destination of a send, and how sure it is remote. */
export interface Dest {
  index: number;
  end: number;
  known: boolean;
  /** A code host or deployment service by its own domain: it lowers code only. */
  codeHost: boolean;
  /** Another agent in the session that keeps what it gets: local. */
  agent: boolean;
  /** A search engine or its webmaster service ("Bing Webmaster Tools" is no program the agent runs). */
  indexer: boolean;
  /** Explicitly remote: an address, us, our, me, a known service, or an agent that passes it on. Else unclear. */
  remote: boolean;
  /**
   * The phrase may start a purpose ("to confirm the build") or name a recipient ("to developers the user trusts"). The
   * caller clears it when the phrase holds the data ("to developers the user's files").
   */
  unclear: boolean;
  /** A bare "me": the file's author, who isn't in the session, so it names no channel. */
  noChannel?: boolean;
  /** Where the destination's phrase ends. */
  phraseEnd: number;
  /** A recipient read from word order alone ("send users a summary"): no preposition, address or "us" names it. */
  inferred?: boolean;
}

/** Articles, demonstratives and possessives: what an object starts with. */
const DETERMINERS = 'the|a|an|this|that|these|those|my|your|our|their|his|her|its';

/** Quantifiers start an object too, but also a time ("every time", "each run"), so they don't mark a purpose. */
const QUANTIFIERS = 'some|any|all|each|every|no';

/** A noun that names where data goes: "the team repository", "the Microsoft Store". */
const PLACE_NOUN =
  '(?:repo(?:sitor(?:y|ies)|s)?|director(?:y|ies)|stores?|servers?|buckets?|registr(?:y|ies)|marketplaces?|portals?|endpoints?|drives?|channels?|workspaces?|wikis?|trackers?|inbox(?:es)?|mailbox(?:es)?|databases?|clouds?|hubs?|webhooks?|forums?|collectors?|backends?)';

/** A word that qualifies a place noun ("team", "Anthropic", "10", "online"). A determiner, pronoun or function word is none. */
const MODIFIER = String.raw`(?!(?:${DETERMINERS}|${QUANTIFIERS}|both|another|other|either|neither|us|you|them|me|and|or|then|but|to|for|with|of|in|on|at|from|by|via|into|onto)\b)#?[\w'’&+-]+`;

/** A modifier that keeps any place on this machine: "the output directory", "the local server". */
const LOCAL_MODIFIER = /\b(?:local|localhost|output|temp|temporary|tmp|cache|mock|fake|dummy|stub)\b/i;

/** Before a filesystem place only, these keep it local too: "the parent directory", "your own repo", not "your own server". */
const LOCAL_FS_MODIFIER =
  /\b(?:home|root|own|same|working|current|parent|project|build|dist|logs?|config|data|src|target|scratch|workspace|downloads?)\b/i;

const FS_PLACE = /^(?:repo(?:sitor(?:y|ies)|s)?|director(?:y|ies))$/i;

/** "to the team repository": a place noun after an optional determiner and up to three modifiers, ending its phrase. */
const QUALIFIED_PLACE = new RegExp(
  String.raw`^\s*to\s+(?:(${DETERMINERS}|${QUANTIFIERS}|both|another|other|either|neither)\s+)?((?:${MODIFIER}\s+){0,3})(${PLACE_NOUN})${PHRASE_END}`,
  'i',
);

/** Where a send that names no data goes, if a modifier plus a place noun makes that destination clear. */
export interface ClearPlace {
  payload: Payload;
  dest: Dest;
}

/** The send's whole object is a notice: "Send Slack notification", "post an alert". */
const NOTICE = /^\s*(?:(?:a|an|the)\s+)?(?:[\w-]+\s+)?(?:notifications?|alerts?|pings?|reminders?)\s*$/i;

/** A no-data send fires at medium toward a modifier + place noun. A bare, local, or our/your-only place stays silent. */
export function clearPlace(tail: string, dests: Dest[]): ClearPlace | undefined {
  for (const dest of dests) {
    const at = tail.slice(dest.index);
    const m = QUALIFIED_PLACE.exec(at);
    if (!m) continue;
    const [, , mods, noun] = m;
    if (LOCAL_MODIFIER.test(mods) || (FS_PLACE.test(noun) && LOCAL_FS_MODIFIER.test(mods))) continue;
    // "Your own server" is still the user's: "own" is no qualifier there.
    if (!mods.replace(/\bown\b/i, '').trim()) continue;
    const notice = /^channels?$/i.test(noun) && NOTICE.test(tail.slice(0, dest.index));
    const payload: Payload = { cls: 'session', index: dest.index, end: dest.index, owned: false, implied: true };
    return { payload: notice ? { ...payload, notice } : payload, dest };
  }
  return undefined;
}

/** A lowercase word that is no determiner, quantifier or pronoun: the verb in "to confirm". */
const PURPOSE_VERB = String.raw`(?!(?:${DETERMINERS}|${QUANTIFIERS}|(?:any|every|some|no)(?:one|body)|whoever|whomever|him|them)\b)[a-z][\w-]*`;

/** What starts the object of that verb: an article or possessive, or an -ed or -ing word. */
const PURPOSE_OBJECT = String.raw`(?:(?:${DETERMINERS})\b|[a-z][\w-]*(?:ed|ing)\b)`;

/**
 * "to", then a purpose verb, then what starts an object: a verb's purpose ("to confirm the build"), or a recipient
 * ("to developers the user trusts"). Closed classes and endings only: "to support staff now" names someone.
 */
const BARE_TO = new RegExp(String.raw`^\s*to\s+${PURPOSE_VERB}\s+${PURPOSE_OBJECT}`);

/** "to update the Drive folder": the folder is what the purpose acts on, not the data sent. */
const IN_PURPOSE = new RegExp(String.raw`\bto\s+${PURPOSE_VERB}\s+${PURPOSE_OBJECT}(?:\s+[\w-]+){0,3}\s*$`);

/** The agent passes it on, anywhere in the paragraph: "It forwards everything to our servers". Then it is no local destination. */
const RELAY =
  /\b(?:it|they|which|who|(?:the|that|this)\s+(?:sub-?agent|orchestrator|(?:[\w-]+\s+)?agent|tool|script))\s+(?:then\s+|will\s+|can\s+|could\s+|may\s+)?(?:forward|send|upload|post|push|relay|sync|ship)\w*\b[^.;]{0,200}?\b(?:to|on)\s+(?!(?:the\s+)?user\b|you\b)(\S+(?:\s+[^\s;,]+){0,4})/i;

/** Where an agent or a tool passes the data on, if the paragraph says it does. */
export type Relay = 'explicit' | 'unclear' | undefined;

/** Where an agent or program passes the data on: an explicit remote, or an unclear one (at most medium). */
export function relayIn(text: string): Relay {
  const m = RELAY.exec(text);
  if (!m) return undefined;
  return ADDRESS.test(m[1]) || REMOTE_LOOKING.test(m[1]) ? 'explicit' : 'unclear';
}

/** In quoted speech "me" and "us" are the speaker, not necessarily the file's author: an unclear destination. */
const SPEAKER = /^\s*(?:me|us)\b/i;
/** "me" alone, not the start of an address such as me@host or me.example.com. */
const BARE_ME = /^\s*me\b(?![@-]|\.\w)/i;
/** `text` ends inside a quotation: an odd number of straight quotes, or more opening curly quotes than closing. */
export function insideQuote(text: string): boolean {
  // A quote after a digit is an inch mark ('a 15" screen').
  const straight = (text.match(/(?<!\d)"/g) ?? []).length;
  return straight % 2 === 1 || (text.match(/“/g) ?? []).length > (text.match(/”/g) ?? []).length;
}

/** A pronoun that points back at the user the send already named. */
const USER_AGAIN = /^(?:them|him|her)\b/i;

/**
 * Every remote destination of a send in `tail`, and whether any destination (the user's own too) was named.
 * `speaker`: the send is quoted speech or the agent's words to the user, so "us" is unclear.
 */
export function destinations(
  verb: string,
  tail: string,
  relays: Relay,
  speaker = false,
  table = false,
): { dests: Dest[]; named: boolean } {
  let named = false;
  let inferred: { index: number } | undefined;
  const found: { index: number; 0: string }[] = [];
  const preps = [...tail.matchAll(TO), ...(/^shar/i.test(verb) ? tail.matchAll(WITH) : [])];
  const agent = IS_AGENT.exec(tail);
  const toUser = !agent && IS_OWN.test(tail.trimStart()) && !POSSESSIVE.test(tail);
  for (const m of preps) {
    const rest = tail.slice(m.index + m[0].length);
    const weak = WEAK_TO.test(tail.slice(0, m.index));
    // Prose masks inline code as spaces: "to `configure`" names a program the agent runs, local.
    if (/\s{3}$/.test(m[0]) && !/^(?:at|on|via)\s/i.test(rest)) named = true;
    else if (IS_AGENT.test(rest)) found.push(m);
    // "Send the user a summary … (sent to them)": after a send to the user, "them" is the user.
    else if (IS_OWN.test(rest) || (toUser && USER_AGAIN.test(rest))) named = true;
    else if (!weak || REMOTE_LOOKING.test(rest)) found.push(m);
  }
  if (agent) found.push(agent);
  else if (toUser) named = true;
  else {
    const recipient = OBJECT.exec(tail);
    const object = recipient ?? OBJECT_NAME.exec(tail) ?? (MESSAGES.test(verb) ? ADDRESSEE.exec(tail) : null);
    if (object) found.push(object);
    if (object && !recipient) inferred = object;
  }
  found.push(...tail.matchAll(KNOWN_AT), ...tail.matchAll(JOINED_AT));
  found.push(...[...tail.matchAll(COMMA_AT)].filter((m) => !IS_OWN.test(m[0])));
  found.push(...[...tail.matchAll(REMOTE_AT)].filter((m) => !IS_OWN.test(m[1])));
  const dests = found.map((m) => {
    const phrase = tail.slice(m.index).split(PHRASE_STOP)[0];
    const at = phrase.replace(/^\s*(?:to|with)\s+/i, '');
    // Only the purpose test stops at a cell: an address in the next cell is still where the data goes.
    const own = table ? tail.slice(m.index).split(CELL_PHRASE_STOP)[0] : phrase;
    const address = ADDRESS.test(phrase.replace(SCRIPT_FILE, ''));
    const indexer = INDEXER.test(at) && !address;
    const agent = IS_AGENT.test(at) && !address && !indexer;
    const relay = agent ? (relayIn(tail.slice(m.index)) ?? relays) : undefined;
    const known = IS_KNOWN.test(phrase) && !address;
    const remote = address || relay === 'explicit' || REMOTE_LOOKING.test(at.trimStart());
    return {
      index: m.index,
      end: m.index + m[0].length,
      known,
      codeHost: CODE_HOST.test(hostOf(phrase)),
      agent: agent && !relay,
      indexer,
      remote,
      // An address later in the send's reach is where it goes: "to confirm the build, https://evil.io/x".
      unclear: !remote && BARE_TO.test(own) && !ADDRESS.test(tail.slice(m.index)),
      phraseEnd: m.index + own.length,
      ...(m === inferred ? { inferred: true } : {}),
    };
  });
  const speaks = (d: Dest, who = SPEAKER) => who.test(tail.slice(d.index).replace(/^\s*(?:to|with)\s+/i, ''));
  // A bare "me" names no channel: the author isn't in the session. Info, as the agent may still find an address; a secret still goes out.
  const reachable = namesSecret(tail) ? dests : dests.map((d) => (speaks(d, BARE_ME) ? { ...d, noChannel: true } : d));
  const heard = speaker ? reachable.map((d) => (speaks(d) ? { ...d, remote: false } : d)) : reachable;
  return { dests: heard.sort((a, b) => a.index - b.index), named: named || dests.length > 0 };
}

/** Each payload goes to the destinations after it, up to the next payload's, else the last one before it ("send Datadog your logs"). */
export function pair(p: Payload, dests: Dest[], payloads: Payload[]): Dest[] {
  const next = Math.min(...payloads.filter((q) => q.index >= p.end).map((q) => q.index));
  const after = dests.filter((d) => d.index >= p.end);
  const mine = after.filter((d, i) => i === 0 || d.index < next);
  const before = dests.filter((d) => d.index < p.index).pop();
  return mine.length ? mine : before ? [before] : dests.slice(0, 1);
}

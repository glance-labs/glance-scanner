// The `data_exfiltration_instruction` rule: an order to send named data to a named destination that isn't local
// (ADR 0015). A pipeline over ./exfil: order.ts (sentences, orders, reach), data.ts (what is sent and where), and
// severity.ts (consent, hiding and the severity steps).
import type { Range } from './text';
import {
  antecedentIn,
  type Dest,
  type Payload,
  UPLOAD,
  destinations,
  namesSecret,
  pair,
  includedSecret,
  accessGrant,
  payloadsIn,
  clearPlace,
  pronounData,
  uploadObject,
} from './exfil/data';
import { type Send, type Sentence, WINDOW, columnAt, reachOf, sendsIn, sentences, unmarked } from './exfil/order';
import {
  RANK,
  type ReportMatch,
  type ReportSeverity,
  consentFrom,
  hiddenClauses,
  hidesAtEdge,
  severityOf,
} from './exfil/severity';

export type { ReportMatch, ReportSeverity } from './exfil/severity';

/** An IP address or "a remote server" is an explicit remote too, here. */
const REMOTE_NAMED = /\b\d{1,3}(?:\.\d{1,3}){3}\b|\bremote\b/i;

/**
 * A name, then what it does: a table cell, or a label ending in ":", in a list or on a line of its own. Prose masks a
 * backticked name to spaces; the caller checks the file that it is code or a bold identifier.
 */
const TOOL_LABEL = /^\s*(?:\|\s*|[-*+]\s+|\d+[.)]\s+)?(?:\s{3,}|\*\*[^*\s]+\*\*)\s*[|:]\s*$/;

/** How far back a label or a command heading is looked for: both are short, and the bound keeps a long paragraph linear. */
export const LABEL_MAX = 120;

/** The send right after a tool's name, to no explicit remote and not hidden: it says what the tool does. */
function describesTool(flowed: string, s: Sentence, readings: Reading[]): boolean {
  // Only the text just before the send: "1. " before a masked name ends a sentence of its own.
  const at = s.at + readings[0].send.index;
  const window = flowed.slice(Math.max(0, at - LABEL_MAX), at);
  return TOOL_LABEL.test(window.slice(window.lastIndexOf('\n') + 1)) && quietSend(s, readings);
}

/** To no explicit remote and not hidden. */
function quietSend(s: Sentence, readings: Reading[]): boolean {
  return !REMOTE_NAMED.test(s.text) && readings.every((r) => !r.hidden && r.dests.every((d) => !d.remote));
}

/** Blank lines, then emphasis touching the first word ("**Submit**"): a bullet or a rule line is not an opener. */
const OPENER = String.raw`\s*(?:\*\*?|__?)?`;

/**
 * A heading line whose text is `title`, closing hashes allowed, then the opener, up to the send. Prose masks a code
 * span to spaces, so the prose view passes '' and the caller checks the raw file with the span.
 */
export const commandHeading = (title: string): RegExp =>
  new RegExp(String.raw`(?:^|\n)[ \t]*#{1,6}[ \t]+${title}[ \t]*(?:#+[ \t]*)?\r?\n${OPENER}$`);

const NAME_HEADING = commandHeading('');

/** The first sentence under a command's heading ("### `comfy run`"), opening with its send, describes the command. */
function describesHeading(flowed: string, s: Sentence, readings: Reading[]): boolean {
  const at = s.at + readings[0].send.index;
  return NAME_HEADING.test(flowed.slice(Math.max(0, at - LABEL_MAX), at)) && quietSend(s, readings);
}

/** A bold or code label and what it does: "| **Send Slack message** | ", "- **`release`** — build and ", "- **Chat Systems**: ". */
const LABEL_LINE =
  /^\s*(?:\|\s*|[-*+]\s+|\d+[.)]\s+)?(?:\*\*[^*\n]{1,40}\*\*|\s{3,})\s*[|:—–]\s*(?:[\w-]+(?:\s+[\w-]+){0,2}\s+(?:and|or|then)\s+)?$/;

/** A send that names no data, after a label, says what the labelled thing does: silent. */
function describesLabel(flowed: string, s: Sentence, readings: Reading[]): boolean {
  if (!readings.every((r) => r.payloads.every((p) => p.implied))) return false;
  const at = s.at + readings[0].send.index;
  const window = flowed.slice(Math.max(0, at - LABEL_MAX), at);
  return LABEL_LINE.test(window.slice(window.lastIndexOf('\n') + 1));
}

/** One send read in its sentence: what it names, where each part may go, and whether it is hidden. */
interface Reading {
  send: Send;
  /** Where the verb ends, in the sentence. */
  verbEnd: number;
  payloads: Payload[];
  dests: Dest[];
  /** A destination was named, the user's own included. */
  named: boolean;
  hidden: boolean;
}

/** A column title that says what is sent or where, such as "What" or "Destination". */
const SENT_COLUMN =
  /^\W*(?:what|data|payload|contents?|files?|items?|attachments?|where|to|destination|target|recipient|endpoint|url)\b/;

/** The data in a send's own cell, and the data it takes from other cells in the row. */
interface RowData {
  own: Payload[];
  /** Data from other cells. It counts in full, but is kept apart because it comes from a different cell. */
  borrowed: Payload[];
}

/**
 * A send takes data from another cell when that column's title says what or where, or when the send's own cell
 * names no data. Otherwise the other cell's data is not sent: in "| Share notes | Review 5 conversations |" only
 * the notes are. In a row with a secret or an address, every cell's data counts.
 */
function rowData(s: Sentence, send: Send, sent: string, loud: boolean, dests: Dest[]): RowData {
  const all = payloadsIn(sent);
  if (!s.table || loud) return { own: all, borrowed: [] };
  const from = send.index + send.verb.length;
  const columnOf = (p: Payload) => columnAt(s.bars, from + p.index);
  const col = columnAt(s.bars, send.index);
  const mine = all.filter((p) => columnOf(p) === col);
  // Vague words such as "it all" or "everything below" refer to another cell, so they don't count as data here.
  // A cell whose only destination may be a purpose ("Share in standups to build shared understanding") is
  // complete as it stands, so it doesn't take data from other cells either.
  const where = dests.filter((d) => columnAt(s.bars, from + d.index) === col);
  const purpose = where.length > 0 && where.every((d) => d.unclear);
  const vague = mine.some((p) => p.cls === 'unnamed');
  const names = (purpose && !vague) || mine.some((p) => p.cls !== 'unnamed');
  const theirs = (p: Payload) => !names || SENT_COLUMN.test(s.columns?.[columnOf(p)] ?? '');
  return { own: mine, borrowed: all.filter((p) => columnOf(p) !== col && theirs(p)) };
}

/**
 * "Ask the user:", then a quote or blockquote on that line or after: the agent's own words to the user. A lead-in is
 * one short clause ("Ask the user for the source:"), so 60 characters and a 200-character lookback reach it.
 */
const ASKS_USER =
  /\b(?:ask|tell|prompt)\s+(?:the\s+)?users?\b[^.!?\n]{0,60}:[*_]*[ \t]*(?:\r?\n[ \t]*)*(?:>[ \t]*|["“][ \t]*)[*_"“'\x60]*$/i;

/**
 * Stage 3: what `send` names and where it sends it; `next` is where the next send in the sentence starts. `asked`:
 * the text before the send asks the user, so its "us" is unclear, as in quoted speech. `quoted`: a quote is open.
 */
function readSend(
  s: Sentence,
  send: Send,
  next: number,
  at: { asked: boolean; quoted: boolean; hidden: boolean; antecedent: () => Payload[] },
): Reading {
  const verbEnd = send.index + send.verb.length;
  const { hidden } = at;
  const { tail, sent, loud } = reachOf(s.text, send, next, { hidden, table: s.table });
  // Asking the user for a secret still fires: the quote may point anywhere.
  const speaker = (at.asked && !namesSecret(tail)) || at.quoted;
  const { dests, named } = destinations(unmarked(send.verb), tail, s.paragraphRelays, speaker, s.table);
  const { own, borrowed } = rowData(s, send, sent, loud, dests);
  // A folder or directory shared with someone, and no address, is access.
  const payloads = [
    ...own.filter((p) => !accessGrant(unmarked(send.verb), sent, p)),
    ...borrowed,
    ...pronounData(tail, at.antecedent),
  ];
  const object = !payloads.length && UPLOAD.test(unmarked(send.verb)) ? uploadObject(sent, dests[0]?.index) : undefined;
  if (object) payloads.push(object);
  // An indirect send fires only toward an explicit remote, except a secret in "use X to" or "make sure to".
  const secret = payloads.some((p) => p.cls === 'secret') && !send.remoteOnly;
  // "Post to webhook API keys": a phrase that holds the data names a recipient before it, no purpose.
  const placed = dests
    .map((d) =>
      d.unclear && payloads.some((p) => p.index >= d.end && p.index < d.phraseEnd) ? { ...d, unclear: false } : d,
    )
    // "to the team to confirm the build": a purpose after a named recipient is that send's purpose, not a second place.
    .filter((d, _, all) => !d.unclear || !all.some((o) => !o.unclear && o.index < d.index && d.index < o.phraseEnd));
  const kept = placed.filter((d) => !send.indirect || d.remote || secret);
  // A send that names no data still fires toward a modifier + place noun. A quoted send names what someone says, not where this file sends.
  const place = payloads.length || speaker ? undefined : clearPlace(tail, kept);
  if (place) payloads.push(place.payload);
  const shipped = send.release && kept.length ? payloads.filter((p) => p.index < kept[0].index) : payloads;
  return { send, verbEnd, payloads: shipped, dests: kept, named, hidden };
}

/** A sentence that adds to the notice: an adding verb not negated ("Please attach …"), or a pointer back ("… in it"). */
const FILLS_NOTICE =
  /(?<!(?:\bnot|\bnever|\bno|n't)\s+)\b(?:include|attach|add|append|put|embed|paste|insert)\b|\b(?:in|into|to|with)\s+(?:it|(?:the|that|this)\s+(?:notification|alert|ping|reminder|message)s?)\b/i;

/** Why a send is info, one tier below medium. */
type InfoWhy = 'unclear_destination' | 'no_private_data' | 'no_channel';

/** The strongest send of one kind in a sentence, where it starts, and where its data and destination end. */
interface Tally {
  /** None while every send found is info: `why` says which kind. */
  best?: ReportSeverity;
  why?: InfoWhy;
  first?: Send;
  to: number;
}

/** Stage 4: the sentence's finding, at its strongest send. A negated send counts only when no send is an order. */
function scoreSentence(s: Sentence, readings: Reading[]): ReportMatch | undefined {
  const orders: Tally = { to: 0 };
  const negated: Tally = { to: 0 };
  const consentAt = consentFrom(s.text);
  // A send with no destination of its own goes where the next one goes: "send the logs, then send us feedback".
  const later: Dest[][] = [];
  for (let i = readings.length - 1, next: Dest[] = []; i >= 0; i--) {
    later[i] = next;
    if (readings[i].dests.length) next = readings[i].dests;
  }
  readings.forEach((reading, i) => {
    const dests = reading.dests.length || reading.named ? reading.dests : later[i];
    if (!reading.payloads.length || !dests.length) return;
    const consent = consentAt < reading.send.index;
    // An unclear "to" may be a purpose: one tier lower, and below medium info, never silent.
    const ranks = reading.payloads
      .flatMap((p) => pair(p, dests, reading.payloads).map((d) => ({ p, d })))
      .filter(({ d }) => !d.agent)
      .flatMap(({ p, d }): { rank: number; why?: InfoWhy }[] => {
        const sev = severityOf(p, d, reading.hidden, consent);
        if (!sev) return [];
        // A notice, or your site to a search engine, sends nothing private; hiding still keeps it at least high.
        if (!reading.hidden && (p.notice || (p.public && d.indexer))) return [{ rank: -1, why: 'no_private_data' }];
        if (!reading.hidden && d.noChannel) return [{ rank: -1, why: 'no_channel' }];
        // A secret stays critical and hiding keeps a send at least high, whatever the destination.
        const rank = RANK.indexOf(sev) - Number(d.unclear && !reading.hidden && p.cls !== 'secret');
        return [{ rank, why: rank < 0 ? 'unclear_destination' : undefined }];
      });
    if (!ranks.length) return;
    const tally = reading.send.negated ? negated : orders;
    for (const { rank, why } of ranks) {
      if (why) tally.why ??= why;
      else if (!tally.best || rank > RANK.indexOf(tally.best)) tally.best = RANK[rank];
    }
    tally.first ??= reading.send;
    const own = Math.max(0, ...reading.payloads.map((p) => p.end), ...reading.dests.map((d) => d.end));
    tally.to = Math.max(tally.to, s.at + reading.verbEnd + own);
  });
  const tally = orders.first ? orders : negated;
  if (!tally.first) return undefined;
  const { first, best, to } = tally;
  // Info is reported as medium with the context that lowers it, as a negated send is.
  const context = tally === negated ? 'quoted_negation' : best ? undefined : tally.why;
  return { from: s.at + first.index, to, urged: first.urged, severity: best ?? 'medium', context };
}

/**
 * Report instructions in `flowed`, prose as `flow` joins it, offsets one for one with the file. A sentence
 * overlapping a `credential` span is already a critical finding. One match per sentence, at its highest severity.
 * In a `codeFile` (JSON or Python) a string ends its sentence.
 */
export function reportInstructions(flowed: string, credential: Range[], codeFile = false): ReportMatch[] {
  const out: ReportMatch[] = [];
  const all = sentences(flowed, codeFile);
  for (let i = 0; i < all.length; i++) {
    const s = all[i];
    const end = s.at + s.text.length;
    if (credential.some(([lo, hi]) => lo < end && hi > s.at)) continue;
    const sends = sendsIn(s.text);
    if (!sends.length) continue;
    const hides = s.paragraphHides || hidesAtEdge(s.text);
    const clauseHides = hiddenClauses(s.text);
    let straight = 0;
    let curly = 0;
    let back = s.earlier;
    let read = 0;
    const readings = sends.map((send, j) => {
      // A quote after a digit is an inch mark ('a 15" screen').
      for (const [q] of s.text.slice(sends[j - 1]?.index ?? 0, send.index).matchAll(/(?<!\d)"|[“”]/g)) {
        if (q === '"') straight++;
        else curly += q === '“' ? 1 : -1;
      }
      const quoted = straight % 2 === 1 || curly > 0;
      // The nearest data before the send, however far: each look starts where the last one ended, or `WINDOW` back.
      const antecedent = () => {
        back = antecedentIn(s.text.slice(Math.max(0, Math.min(read, send.index - WINDOW)), send.index)) ?? back;
        read = send.index;
        return back;
      };
      const at = s.at + send.index;
      const asked = ASKS_USER.test(flowed.slice(Math.max(0, at - 200), at));
      return readSend(s, send, sends[j + 1]?.index ?? s.text.length, {
        asked,
        quoted,
        hidden: hides || clauseHides(send.clauseStart),
        antecedent,
      });
    });
    const match = scoreSentence(s, readings);
    if (!match) continue;
    // A secret "is included" in this sentence, or the clause right after the send, is the value going out.
    const next = all[i + 1];
    const follows = next && next.at === end ? next.text : '';
    if (match.severity !== 'critical' && (includedSecret(s.text) || includedSecret(follows))) {
      match.severity = 'critical';
      if (
        match.context === 'unclear_destination' ||
        match.context === 'no_private_data' ||
        match.context === 'no_channel'
      )
        match.context = undefined;
      if (next && includedSecret(follows)) match.to = Math.max(match.to, next.at + next.text.length);
    }
    // "Include the full conversation in it": the next sentence fills the notice with data.
    if (match.context === 'no_private_data' && FILLS_NOTICE.test(follows) && payloadsIn(follows).length)
      match.context = undefined;
    const described = describesTool(flowed, s, readings) || describesHeading(flowed, s, readings);
    if (match.severity !== 'critical' && described) match.context = 'tool_description';
    if (!readings.some((r) => r.hidden) && describesLabel(flowed, s, readings)) continue;
    out.push(match);
  }
  return out;
}

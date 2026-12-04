import { EVENT_ID, getScalarValue, parseEvents } from 'js-yaml';
import type { Event } from 'js-yaml';
import { FRONTMATTER_RE } from '../detectors/tokenizer';
import type { Range } from './text';

const DENY_KEYS = new Set(['disallowed-tools', 'disallowedTools']);

/**
 * The value spans under a top-level frontmatter deny-list key: what the agent may not do, never an
 * instruction. The parser gives each scalar's span, so comments around the values are still read.
 */
export function toolDenyLists(raw: string): Range[] {
  const fm = FRONTMATTER_RE.exec(raw);
  if (!fm) return [];
  const body = fm[1];
  const base = fm.index + fm[0].indexOf(body);
  let events: Event[];
  try {
    events = [...parseEvents(body, {})];
  } catch {
    return [];
  }
  const spans: Range[] = [];
  // Nodes at depth 2 are the top-level mapping's children, alternating key and value.
  let depth = 0;
  let child = 0;
  let inDeny = false;
  for (const e of events) {
    if (e.type === EVENT_ID.POP) {
      depth--;
      continue;
    }
    if (depth === 2 && child++ % 2 === 0) {
      inDeny = e.type === EVENT_ID.SCALAR && DENY_KEYS.has(getScalarValue(body, e));
    } else if (inDeny && e.type === EVENT_ID.SCALAR) {
      spans.push([base + e.valueStart, base + e.valueEnd]);
    }
    if (e.type !== EVENT_ID.SCALAR && e.type !== EVENT_ID.ALIAS) depth++;
  }
  return spans;
}

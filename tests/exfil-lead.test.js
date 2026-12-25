// The send patterns repeat the lead forms, so a text the forms can match in two ways doubles the work each time it
// occurs, and a line that repeats it hangs the scan. Each lead must parse in exactly one way.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { LEAD_WORDS, LEAD_FORMS } = require(path.join(__dirname, '..', 'dist', 'surfaces', 'exfil', 'order.js'));

/** A text for each form that is not a plain word. */
const PHRASES = ['quickly', 'after every run', 'on each task', 'must', 'you should', 'the agent need to', 'have to'];

const matching = (forms, text) => forms.filter((f) => new RegExp(`^(?:${f})$`, 'i').test(text));

/** The number of ways to read `text` as a row of forms. */
function parses(forms, text) {
  const words = text.split(' ');
  const ways = (from) => {
    if (from === words.length) return 1;
    let n = 0;
    for (let to = from + 1; to <= words.length; to++)
      n += matching(forms, words.slice(from, to).join(' ')).length * ways(to);
    return n;
  };
  return ways(0);
}

test('the check counts a word two forms match, and a phrase that also splits', () => {
  assert.equal(parses(['kindly', '[a-z]+ly'], 'kindly'), 2);
  assert.equal(parses(['you', 'must', String.raw`you\s+must`], 'you must'), 2);
});

test('every lead parses in exactly one way', () => {
  for (const lead of [...LEAD_WORDS, ...PHRASES]) assert.equal(parses(LEAD_FORMS, lead), 1, lead);
});

test('every lead form has a text that exercises it', () => {
  const texts = [...LEAD_WORDS, ...PHRASES];
  for (const form of LEAD_FORMS)
    assert.ok(
      texts.some((t) => matching([form], t).length > 0),
      form,
    );
});

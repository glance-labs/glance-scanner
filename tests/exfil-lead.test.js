// The send patterns repeat the lead forms, so a text the forms can match in two ways doubles the work each time it
// occurs, and a line that repeats it hangs the scan. Each lead must parse in exactly one way.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { LEAD_FORMS } = require(path.join(__dirname, '..', 'dist', 'surfaces', 'exfil', 'order.js'));

const TOKEN = /\(\?!|\(\?:|\\s\+|\\w\+|\\b|\[a-z\]\+|[a-z]+|[|)?]/y;
// `\w+` also stands for a lead, so a form that takes the next lead as its own word shows up.
const SAMPLES = { '\\s+': [' '], '\\w+': ['run', 'kindly'], '[a-z]+': ['quick'], '\\b': [''] };

/** Every text a form stands for: each alternative, with each optional group in and out. Other syntax throws. */
function textsOf(form) {
  TOKEN.lastIndex = 0;
  const next = () => {
    const at = TOKEN.lastIndex;
    const token = TOKEN.exec(form)?.[0];
    if (!token) throw new Error(`cannot expand ${form} at ${at}: teach textsOf this syntax`);
    return token;
  };
  const group = (closed) => {
    const all = [];
    let texts = [''];
    while (closed || TOKEN.lastIndex < form.length) {
      const token = next();
      if (token === ')' && closed) return [...all, ...texts];
      if (token === '|') {
        all.push(...texts);
        texts = [''];
        continue;
      }
      let part = SAMPLES[token] ?? [token];
      if (token === '(?!') {
        group(true);
        part = [''];
      } else if (token === '(?:') {
        part = group(true);
        if (form[TOKEN.lastIndex] === '?') {
          next();
          part = ['', ...part];
        }
      } else if (token === '?' || token === ')') throw new Error(`cannot expand "${token}" in ${form}`);
      texts = texts.flatMap((t) => part.map((p) => t + p));
    }
    return [...all, ...texts];
  };
  return group(false);
}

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

/** The texts of `forms`, alone and two in a row, that do not parse in exactly one way. */
const ambiguous = (forms) => {
  const texts = forms.flatMap(textsOf);
  const rows = [...texts, ...texts.flatMap((a) => texts.map((b) => `${a} ${b}`))];
  return rows.filter((row) => parses(forms, row) !== 1);
};

test('a form expands to every alternative, with each optional part in and out', () => {
  assert.deepEqual(textsOf(String.raw`(?:you\s+)?(?:must|need\s+to)`), ['must', 'need to', 'you must', 'you need to']);
  assert.throws(() => textsOf('(?:very )*now'), /cannot expand/);
});

test('an added lead that overlaps the others is caught', () => {
  const added = [
    '(?:must|really)',
    String.raw`(?:immediately\s+)?(?:after|on)\s+every\s+\w+`,
    String.raw`(?:(?:ideally\s+)?you\s+)?ought\s+to`,
    String.raw`before\s+every(?:\s+\w+)?`,
    String.raw`(?:then|now)\s+you`,
  ];
  for (const form of added) assert.notDeepEqual(ambiguous([...LEAD_FORMS, form]), [], form);
});

test('every lead, and every two in a row, parse in exactly one way', () => {
  assert.deepEqual(ambiguous(LEAD_FORMS), []);
});

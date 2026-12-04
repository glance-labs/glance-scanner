/**
 * Checks for a SARIF report: the OASIS 2.1.0 schema, and the subset of GitHub
 * code scanning's ingestion rules that matter for this tool's output.
 *
 * The schema is vendored (tests/fixtures/sarif, see NOTICE) and draft-04. The
 * in-repo validator speaks 2020-12, so the schema is rewritten mechanically:
 * `definitions` becomes `$defs`, refs follow, and the root `id` is dropped.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA_PATH = path.join(__dirname, '..', 'fixtures', 'sarif', 'sarif-schema-2.1.0.json');
// oasis-tcs/sarif-spec@a560296, sarif-2.1/schema/sarif-schema-2.1.0.json
const SCHEMA_SHA256 = 'c3b4bb2d6093897483348925aaa73af03b3e3f4bd4ca38cef26dcb4212a2682e';

function rewrite(node) {
  if (Array.isArray(node)) return node.map(rewrite);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '$ref' && typeof v === 'string') out.$ref = v.replace('#/definitions/', '#/$defs/');
    else if (k === 'definitions') out.$defs = Object.fromEntries(Object.entries(v).map(([n, s]) => [n, rewrite(s)]));
    else if (k === 'properties' || k === 'patternProperties')
      out[k] = Object.fromEntries(Object.entries(v).map(([n, s]) => [n, rewrite(s)]));
    else out[k] = rewrite(v);
  }
  return out;
}

let validator;
function schemaValidator() {
  if (validator) return validator;
  const bytes = fs.readFileSync(SCHEMA_PATH);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (sha !== SCHEMA_SHA256) throw new Error(`vendored SARIF schema changed: sha256 ${sha}`);
  const schema = rewrite(JSON.parse(bytes.toString('utf8')));
  delete schema.id;
  delete schema.$schema;
  const { SchemaValidator } = require(path.join(__dirname, '..', '..', 'dist', 'detectors', 'jsonschema'));
  validator = new SchemaValidator(schema);
  return validator;
}

/** Schema violations as `pointer: message [keyword]` strings; empty when valid. */
function schemaErrors(log) {
  return schemaValidator()
    .validate(log)
    .map((e) => `${e.path || '<root>'}: ${e.message} [${e.keyword}]`);
}

const SCORE_FOR_LEVEL = { error: [7.0, 10], warning: [4.0, 6.9], note: [0.1, 3.9] };

/** GitHub ingestion rules this output must meet. `category` is the expected automationDetails.id. */
function githubErrors(log, { category } = {}) {
  const errs = [];
  const bad = (m) => errs.push(m);
  if (log.version !== '2.1.0') bad('version is not 2.1.0');
  if (!log.$schema) bad('$schema missing');
  if (!Array.isArray(log.runs) || log.runs.length !== 1) return [...errs, 'expected exactly one run'];
  const run = log.runs[0];
  if (!run.tool?.driver?.name) bad('driver.name missing');
  const rules = run.tool.driver.rules || [];
  if (category !== undefined && run.automationDetails?.id !== category)
    bad(`automationDetails.id ${run.automationDetails?.id} != ${category}`);
  for (const r of rules) {
    if (!r.shortDescription?.text) bad(`${r.id}: shortDescription`);
    if (!r.fullDescription?.text) bad(`${r.id}: fullDescription`);
    if (!r.help?.text || !r.help?.markdown) bad(`${r.id}: help`);
    const tags = r.properties?.tags || [];
    if (!tags.includes('security')) bad(`${r.id}: tags lack security`);
    if (tags.length > 20) bad(`${r.id}: more than 20 tags`);
    if (!r.name || r.name.length > 255) bad(`${r.id}: name`);
    if (r.shortDescription?.text.length > 1024 || r.fullDescription?.text.length > 1024)
      bad(`${r.id}: description over 1024`);
    const s = r.properties?.['security-severity'];
    if (s !== undefined) {
      const n = Number(s);
      const [lo, hi] = SCORE_FOR_LEVEL[r.defaultConfiguration?.level] || [NaN, NaN];
      if (typeof s !== 'string' || !(n > 0 && n <= 10) || n < lo || n > hi)
        bad(`${r.id}: security-severity ${s} for ${r.defaultConfiguration?.level}`);
    }
  }
  const results = run.results || [];
  if (results.length > 25000) bad('over 25,000 results');
  results.forEach((res, i) => {
    const at = `results[${i}]`;
    const rule = rules[res.ruleIndex];
    if (!rule || rule.id !== res.ruleId) bad(`${at}: ruleIndex ${res.ruleIndex} does not resolve to ${res.ruleId}`);
    if (!res.message?.text) bad(`${at}: message.text`);
    if (!Array.isArray(res.locations) || res.locations.length !== 1) {
      bad(`${at}: needs exactly 1 location`);
      return;
    }
    const loc = res.locations[0].physicalLocation;
    const uri = loc?.artifactLocation?.uri;
    if (!uri) bad(`${at}: empty uri`);
    else if (loc.artifactLocation.uriBaseId) {
      if (uri.startsWith('/') || uri.split('/').includes('..') || uri.includes('\\'))
        bad(`${at}: bad relative uri ${uri}`);
    } else if (!uri.startsWith('file:///')) bad(`${at}: absolute uri without file:/// ${uri}`);
    const line = loc?.region?.startLine;
    if (line !== undefined && !(Number.isInteger(line) && line >= 1)) bad(`${at}: startLine ${line}`);
  });
  if (JSON.stringify(log).includes('"snippet"')) bad('snippet present');
  return errs;
}

module.exports = { schemaErrors, githubErrors };

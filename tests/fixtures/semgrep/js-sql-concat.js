// Annotated target for `semgrep --test` against rules/js-sql-concat.yaml.
// Lines marked ruleid must fire and lines marked ok must stay silent.

function concatenated(db, req) {
  // ruleid: glance-js-sql-injection
  return db.query("SELECT * FROM users WHERE id = '" + req.params.id + "'");
}

function concatenatedViaVariable(db, req) {
  const userId = req.params.id;
  const query = "SELECT * FROM users WHERE id = '" + userId + "'";
  // ruleid: glance-js-sql-injection
  return db.all(query);
}

function parameterised(db, req) {
  // ok: glance-js-sql-injection
  return db.query('SELECT * FROM users WHERE id = ?', [req.params.id]);
}

function splicedBoundValue(db, req) {
  // ok: glance-js-sql-injection
  return db.query('SELECT * FROM posts WHERE title LIKE ?', ['%' + req.query.q + '%']);
}

function allowlistedTable(db, req, allowed) {
  const { keyword, table } = req.body;
  if (!allowed.includes(table)) return null;
  // ok: glance-js-sql-injection
  return db.query(`SELECT id, title FROM ${table} WHERE title ILIKE $1 LIMIT 20`, [`%${keyword}%`]);
}

function sanitised(db, req) {
  // ok: glance-js-sql-injection
  return db.query('SELECT * FROM users WHERE id = ' + parseInt(req.params.id, 10));
}

function notADatabase(needle, req) {
  // ok: glance-js-sql-injection
  return needle.get('https://example.com/?q=' + req.query.q);
}

module.exports = {
  concatenated,
  concatenatedViaVariable,
  parameterised,
  splicedBoundValue,
  allowlistedTable,
  sanitised,
  notADatabase,
};

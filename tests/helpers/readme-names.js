/** The names a README text does not hold in backticks, for a rule table that must match its spec. */
function notNamed(text, names) {
  return names.filter((name) => !text.includes(`\`${name}\``));
}

module.exports = { notNamed };

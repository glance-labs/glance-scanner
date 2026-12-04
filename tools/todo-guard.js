// A node:test reporter, used beside spec (see `npm test`): a passing `todo` fails the run.
// Its gap is fixed, so drop `.todo` and it becomes a real test.
module.exports = async function* todoGuard(source) {
  for await (const { type, data } of source) {
    if (type === 'test:pass' && data.todo) {
      process.exitCode = 1;
      yield `todo passes, so drop .todo: ${data.file} ${data.name}\n`;
    }
  }
};

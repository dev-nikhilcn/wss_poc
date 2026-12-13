// Runs work for the same key one after another (two connects for one Loc ID must not race).
const tails = new Map();

function withLock(key, work) {
  const previous = tails.get(key) || Promise.resolve();
  const run = previous.catch(() => {}).then(work);
  const tail = run.catch(() => {});
  tails.set(key, tail);
  tail.then(() => {
    if (tails.get(key) === tail) {
      tails.delete(key);
    }
  });
  return run;
}

module.exports = { withLock };

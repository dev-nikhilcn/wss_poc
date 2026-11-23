const pending = new Map();

function createPending(requestId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(Object.assign(new Error(`Request timed out after ${timeoutMs}ms`), { code: "TIMEOUT" }));
    }, timeoutMs);

    pending.set(requestId, {
      resolve: (value) => {
        clearTimeout(timer);
        pending.delete(requestId);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(error);
      }
    });
  });
}

function resolvePending(requestId, value) {
  const entry = pending.get(requestId);
  if (!entry) {
    return false;
  }
  entry.resolve(value);
  return true;
}

function rejectPending(requestId, error) {
  const entry = pending.get(requestId);
  if (!entry) {
    return false;
  }
  entry.reject(error);
  return true;
}

function rejectAll(error) {
  for (const [requestId, entry] of pending.entries()) {
    entry.reject(error);
    pending.delete(requestId);
  }
}

function size() {
  return pending.size;
}

module.exports = {
  createPending,
  resolvePending,
  rejectPending,
  rejectAll,
  size
};

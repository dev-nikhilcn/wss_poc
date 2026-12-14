// Sliding-window counter in memory (the relay runs as one process).
// hit(key) records an attempt and returns { allowed, retryAfterSeconds }.

function createRateLimiter({ windowMs, limit, maxKeys = 10000 }) {
  const hits = new Map();

  function prune(now) {
    for (const [key, times] of hits) {
      while (times.length && times[0] <= now - windowMs) {
        times.shift();
      }
      if (!times.length) {
        hits.delete(key);
      }
    }
  }

  function hit(key) {
    const now = Date.now();
    if (hits.size > maxKeys) {
      prune(now);
    }
    const times = (hits.get(key) || []).filter((time) => time > now - windowMs);

    if (times.length >= limit) {
      hits.set(key, times);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((times[0] + windowMs - now) / 1000)) };
    }

    times.push(now);
    hits.set(key, times);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  return { hit };
}

module.exports = { createRateLimiter };

const crypto = require("crypto");
const { config } = require("./config");
const portal = require("./portalClient");

// Every location request is checked against the signed-in user's own portal connections, so a user can
// reach only the Loc IDs the portal lists for them. The list is kept for a short time per token.

const MAX_CACHED_USERS = 500;
const cache = new Map(); // sha256(token) → { expiresAt, promise }

function bearerToken(req) {
  const header = String(req.headers.authorization || "");
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : "";
}

function tokenKey(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function sendError(res, status, code, message) {
  res.status(status).json({ ok: false, code, error: message });
}

/** The user's locations, from the cache or the portal. A failed portal call is not cached. */
function userLocations(token) {
  const key = tokenKey(token);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }

  const promise = portal.listLocations(token);
  cache.set(key, { expiresAt: now + config.accessCacheMs, promise });
  promise.catch(() => cache.delete(key));

  if (cache.size > MAX_CACHED_USERS) {
    for (const [entryKey, entry] of cache) {
      if (entry.expiresAt <= now || cache.size > MAX_CACHED_USERS) {
        cache.delete(entryKey);
      }
    }
  }
  return promise;
}

/** Requires a bearer token; attaches req.userToken and req.userLocations. */
async function requireUser(req, res, next) {
  const token = bearerToken(req);
  if (!token) {
    sendError(res, 401, "SIGN_IN_REQUIRED", "Sign in first");
    return;
  }
  try {
    req.userToken = token;
    req.userLocations = await userLocations(token);
    next();
  } catch (error) {
    sendError(res, error.status || 502, error.code || "PORTAL_ERROR", error.message);
  }
}

/** After requireUser: the route's location (param name given) must be one of the user's. */
function requireOwnLocation(paramName) {
  return (req, res, next) => {
    const locId = Number(req.params[paramName]);
    if (!Number.isSafeInteger(locId) || locId <= 0) {
      sendError(res, 400, "BAD_LOC_ID", "Location id must be a positive integer");
      return;
    }
    const location = req.userLocations.find((item) => item.locId === locId);
    if (!location) {
      // Same answer whether the location exists or not.
      sendError(res, 404, "LOCATION_NOT_FOUND", "This location is not in your account");
      return;
    }
    req.locId = locId;
    req.location = location;
    next();
  };
}

module.exports = { requireUser, requireOwnLocation };

const crypto = require("crypto");
const { config } = require("../config");

const AGENT_CLIENT = "datalynkr-agent";
const DEVICE_TYPES = new Set(["desktop", "server"]);
const USER_AGENT_PATTERN = /^DatalynkrAgent\/[\w.\-]+ \(.+\)$/;

function safeEqual(given, expected) {
  if (!given || !expected) {
    return false;
  }
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function normalizeIp(ip) {
  return String(ip || "").replace(/^::ffff:/, "");
}

/** The address Apache saw: the right-most X-Forwarded-For entry (the one Apache itself added). */
function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",").map((part) => part.trim()).filter(Boolean);
  return normalizeIp(forwarded.length ? forwarded[forwarded.length - 1] : req.socket?.remoteAddress);
}

function relayError(res, status, code, message, extraHeaders = {}) {
  res.set({ "X-Relay-Source": "relay", ...extraHeaders });
  res.status(status).json({ ok: false, code, message });
}

/**
 * Backend API guard (§6.1): the relay key, a peer on the allowed list, and no X-Forwarded-For,
 * because Apache adds that header to everything it forwards from the internet.
 */
function requireInternalCaller(req, res, next) {
  const peer = normalizeIp(req.socket?.remoteAddress);
  const allowed = config.apiAllowedIps.map(normalizeIp);

  if (req.headers["x-forwarded-for"] || !allowed.includes(peer)) {
    relayError(res, 403, "NOT_INTERNAL", "This API is only reachable from the backend's server");
    return;
  }

  if (!config.relayKey) {
    relayError(res, 503, "RELAY_KEY_NOT_SET", "RELAY_KEY is not configured on the relay");
    return;
  }

  if (!safeEqual(req.headers["x-relay-key"], config.relayKey)) {
    relayError(res, 401, "BAD_RELAY_KEY", "Missing or wrong X-Relay-Key");
    return;
  }

  next();
}

/**
 * WebSocket upgrade checks (§2.1). Returns null when the request may become a socket,
 * otherwise { status, body } for the plain HTTP refusal.
 */
function checkAgentUpgrade(req) {
  const h = req.headers;

  if (h.origin) {
    return { status: 403, body: { code: "FORBIDDEN_CLIENT", message: "Browsers cannot connect" } };
  }

  const wellFormed = h["x-client"] === AGENT_CLIENT
    && DEVICE_TYPES.has(h["x-device-type"])
    && typeof h["x-os"] === "string" && h["x-os"].length > 0 && h["x-os"].length <= 120
    && typeof h["x-agent-version"] === "string" && /^[\w.\-]{1,40}$/.test(h["x-agent-version"])
    && USER_AGENT_PATTERN.test(String(h["user-agent"] || ""));

  if (!wellFormed) {
    return { status: 403, body: { code: "FORBIDDEN_CLIENT", message: "Not a Datalynkr agent" } };
  }

  if (!config.protocolVersions.includes(Number(h["x-protocol"]))) {
    return { status: 426, body: { code: "PROTOCOL_UNSUPPORTED", supported: config.protocolVersions } };
  }

  if (!/^Bearer \S+$/.test(String(h.authorization || ""))) {
    return { status: 401, body: { code: "TOKEN_MISSING", message: "Authorization header required" } };
  }

  if (config.requireTls && String(h["x-forwarded-proto"] || "").toLowerCase() !== "https") {
    return { status: 403, body: { code: "TLS_REQUIRED", message: "Connect with wss://" } };
  }

  return null;
}

function bearerToken(req) {
  return String(req.headers.authorization || "").replace(/^Bearer\s+/, "");
}

module.exports = {
  requireInternalCaller,
  checkAgentUpgrade,
  bearerToken,
  clientIp,
  relayError,
  safeEqual
};

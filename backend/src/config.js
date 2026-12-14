require("dotenv").config();

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

const config = {
  port: intEnv("PORT", 3000),
  relayHttpUrl: (process.env.RELAY_HTTP_URL || "http://127.0.0.1:8080").replace(/\/$/, ""),
  requestTimeoutMs: intEnv("REQUEST_TIMEOUT_MS", 130000),
  // Shared secret with the relay (docs/relay-protocol.md §6.1, docs/validate-api.md).
  relayKey: process.env.RELAY_KEY || "",
  // Development stub of the main backend's validate API (validateStub.js).
  validateStub: process.env.VALIDATE_STUB === "true",
  stubRecheckSeconds: intEnv("STUB_RECHECK_SECONDS", 86400),
  stubRebindPolicy: process.env.STUB_REBIND_POLICY === "pending" ? "pending" : "approve",
  // Local test controls of the stub (/api/stub/*). Leave off on the server.
  stubControls: process.env.STUB_CONTROLS === "true",
  // Portal used for sign-in and for the list of the user's Tally connections (Loc IDs).
  portalApiBase: (process.env.PORTAL_API_BASE || "https://datalynkr.itcatalystindia.com/api").replace(/\/+$/, ""),
  portalTimeoutMs: intEnv("PORTAL_TIMEOUT_MS", 15000),
  // How long a user's Loc ID list is reused before the portal is asked again.
  accessCacheMs: intEnv("ACCESS_CACHE_MS", 60000)
};

module.exports = { config };

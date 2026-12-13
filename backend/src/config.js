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
  stubRebindPolicy: process.env.STUB_REBIND_POLICY === "pending" ? "pending" : "approve"
};

module.exports = { config };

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
  requestTimeoutMs: intEnv("REQUEST_TIMEOUT_MS", 130000)
};

module.exports = { config };

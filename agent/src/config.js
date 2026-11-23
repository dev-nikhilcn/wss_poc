const path = require("path");
const os = require("os");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

const config = {
  relayWsUrl: process.env.RELAY_WS_URL || "ws://127.0.0.1:8080/ws",
  agentId: process.env.AGENT_ID || `agent-${os.hostname()}`,
  agentToken: process.env.AGENT_TOKEN || "poc-agent-token",
  tallyUrl: process.env.TALLY_URL || "http://127.0.0.1:9000",
  tallyTimeoutMs: intEnv("TALLY_TIMEOUT_MS", 120000),
  pingIntervalMs: intEnv("PING_INTERVAL_MS", 25000),
  reconnectBaseMs: intEnv("RECONNECT_BASE_MS", 1000),
  reconnectMaxMs: intEnv("RECONNECT_MAX_MS", 30000),
  version: "1.0.0"
};

module.exports = { config };

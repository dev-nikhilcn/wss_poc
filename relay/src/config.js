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
  httpPort: intEnv("HTTP_PORT", 8080),
  wsPath: process.env.WS_PATH || "/ws",
  agentToken: process.env.AGENT_TOKEN || "poc-agent-token",
  requestTimeoutMs: intEnv("REQUEST_TIMEOUT_MS", 120000),
  heartbeatIntervalMs: intEnv("HEARTBEAT_INTERVAL_MS", 25000),
  heartbeatMissLimit: intEnv("HEARTBEAT_MISS_LIMIT", 3)
};

module.exports = { config };

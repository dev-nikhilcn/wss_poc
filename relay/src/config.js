require("dotenv").config();

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function listEnv(name, fallback) {
  const raw = process.env[name];
  const text = raw === undefined || raw === "" ? fallback : raw;
  return text.split(",").map((item) => item.trim()).filter(Boolean);
}

const isProduction = process.env.NODE_ENV === "production";

// Every setting is described in docs/relay-protocol.md §8.
const config = {
  isProduction,
  httpPort: intEnv("HTTP_PORT", 6969),
  wsPath: process.env.WS_PATH || "/ws",
  protocolVersions: [1],

  relayKey: process.env.RELAY_KEY || "",
  apiAllowedIps: listEnv("API_ALLOWED_IPS", "127.0.0.1,::1,::ffff:127.0.0.1"),
  // Production agents must arrive over TLS (Apache terminates it and sets X-Forwarded-Proto).
  requireTls: process.env.REQUIRE_TLS ? process.env.REQUIRE_TLS === "true" : isProduction,

  backendValidateUrl: process.env.BACKEND_VALIDATE_URL || "",
  backendTimeoutMs: intEnv("BACKEND_TIMEOUT_MS", 10000),
  recheckGraceHours: intEnv("RECHECK_GRACE_HOURS", 6),
  recheckRetryMs: intEnv("RECHECK_RETRY_MS", 15 * 60 * 1000),
  recheckSpreadMs: intEnv("RECHECK_SPREAD_MS", 30 * 60 * 1000),
  recheckScanMs: intEnv("RECHECK_SCAN_MS", 60 * 1000),
  pendingRetrySeconds: intEnv("PENDING_RETRY_SECONDS", 300),
  tokenReplyTimeoutMs: intEnv("TOKEN_REPLY_TIMEOUT_MS", 30000),
  registerTimeoutMs: intEnv("REGISTER_TIMEOUT_MS", 10000),
  // Registers without a Loc ID (new connection, §2.6): attempts per window, per agent IP and per token.
  provisionWindowMs: intEnv("PROVISION_WINDOW_MS", 10 * 60 * 1000),
  provisionLimitPerIp: intEnv("PROVISION_LIMIT_PER_IP", 10),
  provisionLimitPerToken: intEnv("PROVISION_LIMIT_PER_TOKEN", 5),

  db: {
    host: process.env.DB_HOST || "localhost",
    port: intEnv("DB_PORT", 3306),
    database: process.env.DB_NAME || "",
    user: process.env.DB_USER || "",
    password: process.env.DB_PASSWORD || ""
  },
  eventRetentionDays: intEnv("EVENT_RETENTION_DAYS", 180),
  requestLogRetentionDays: intEnv("REQUEST_LOG_RETENTION_DAYS", 30),

  requestTimeoutMs: intEnv("REQUEST_TIMEOUT_MS", 120000),
  maxRequestTimeoutMs: intEnv("MAX_REQUEST_TIMEOUT_MS", 600000),
  streamIdleTimeoutMs: intEnv("STREAM_IDLE_TIMEOUT_MS", 60000),
  heartbeatIntervalMs: intEnv("HEARTBEAT_INTERVAL_MS", 25000),
  heartbeatMissLimit: intEnv("HEARTBEAT_MISS_LIMIT", 3),
  maxInflightPerAgent: intEnv("MAX_INFLIGHT_PER_AGENT", 16),
  maxStreamsPerAgent: intEnv("MAX_STREAMS_PER_AGENT", 2),
  maxInflightTotal: intEnv("MAX_INFLIGHT_TOTAL", 2000),
  wsMaxPayload: intEnv("WS_MAX_PAYLOAD", 16 * 1024 * 1024),
  maxRequestBodyBytes: intEnv("MAX_REQUEST_BODY_BYTES", 10 * 1024 * 1024),
  streamInitialCredit: intEnv("STREAM_INITIAL_CREDIT", 4 * 1024 * 1024),
  streamCreditStep: intEnv("STREAM_CREDIT_STEP", 1024 * 1024)
};

module.exports = { config };

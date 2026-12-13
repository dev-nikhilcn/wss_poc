const http = require("http");
const express = require("express");
const { config } = require("./config");
const { createApiRouter } = require("./api/routes");
const { attachWebSocketServer } = require("./relay/websocketServer");
const { startRecheckLoop } = require("./relay/recheck");
const { migrate, closePool } = require("./db/database");
const { purgeOldRows } = require("./db/auditLog");
const { logger } = require("./utils/logger");

const DB_RETRY_MS = 10000;
const PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

const app = express();
app.disable("x-powered-by");

// Public and minimal (§6.1).
app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "relay" });
});

app.use(createApiRouter());

app.use((_req, res) => {
  res.status(404).json({ ok: false, code: "NOT_FOUND" });
});

// Optional URL prefix (e.g. /wss_poc/wss_relay) for hosts that forward the full public path.
const basePath = (process.env.BASE_PATH || "").replace(/\/+$/, "");
function stripBasePath(req) {
  if (!basePath) return;
  const url = req.url || "/";
  if (url === basePath || url.startsWith(`${basePath}/`) || url.startsWith(`${basePath}?`)) {
    req.url = url.slice(basePath.length) || "/";
    if (req.url.startsWith("?")) req.url = `/${req.url}`;
  }
}

const server = http.createServer((req, res) => {
  stripBasePath(req);
  app(req, res);
});
const { closeAll } = attachWebSocketServer(server, { stripBasePath });

async function prepareDatabase() {
  for (;;) {
    try {
      await migrate();
      purgeOldRows();
      setInterval(purgeOldRows, PURGE_INTERVAL_MS).unref();
      return;
    } catch (error) {
      logger.error("Database not ready; retrying", { message: error.message, retryInMs: DB_RETRY_MS });
      await new Promise((resolve) => setTimeout(resolve, DB_RETRY_MS));
    }
  }
}

if (!config.relayKey) {
  logger.warn("RELAY_KEY is not set: the backend API answers 503 until it is configured");
}
if (!config.backendValidateUrl) {
  logger.warn("BACKEND_VALIDATE_URL is not set: agents without a stored approval cannot connect");
}

server.listen(config.httpPort, () => {
  logger.info("Relay listening", { httpPort: config.httpPort, wsPath: config.wsPath, production: config.isProduction });
});
prepareDatabase();
startRecheckLoop();

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("Relay shutting down", { signal });
  closeAll();
  server.close();
  closePool().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

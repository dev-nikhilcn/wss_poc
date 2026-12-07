const http = require("http");
const express = require("express");
const cors = require("cors");
const { config } = require("./config");
const { createRouter } = require("./api/routes");
const { attachWebSocketServer } = require("./relay/websocketServer");
const { logger } = require("./utils/logger");

const app = express();
app.use(cors());
app.use(express.json({ limit: "20mb" }));
app.use(express.text({ type: ["text/*", "application/xml"], limit: "20mb" }));
app.use(createRouter());

// Optional URL prefix (e.g. /wss_poc/wss_relay) for hosts like cPanel/Passenger
// that forward the full public path instead of stripping it.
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
// Registered before the WebSocket server so the upgrade URL is rewritten first.
server.on("upgrade", (req) => stripBasePath(req));
attachWebSocketServer(server);

server.listen(config.httpPort, () => {
  logger.info("Relay listening", {
    httpPort: config.httpPort,
    wsPath: config.wsPath,
    wsUrl: `ws://127.0.0.1:${config.httpPort}${config.wsPath}`
  });
});

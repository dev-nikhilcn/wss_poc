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

const server = http.createServer(app);
attachWebSocketServer(server);

server.listen(config.httpPort, () => {
  logger.info("Relay listening", {
    httpPort: config.httpPort,
    wsPath: config.wsPath,
    wsUrl: `ws://127.0.0.1:${config.httpPort}${config.wsPath}`
  });
});

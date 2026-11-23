const { WebSocketServer } = require("ws");
const agentRegistry = require("./agentRegistry");
const requestManager = require("../utils/requestManager");
const { handleAgentMessage, safeSend } = require("./messageHandler");
const { config } = require("../config");
const { logger } = require("../utils/logger");

function attachWebSocketServer(httpServer) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: config.wsPath
  });

  wss.on("connection", (socket) => {
    logger.info("Agent socket connected");

    socket.on("message", (raw) => {
      handleAgentMessage(socket, raw, { agentToken: config.agentToken });
    });

    socket.on("close", () => {
      if (socket.agentId) {
        const removed = agentRegistry.unregister(socket.agentId, socket);
        if (removed) {
          logger.info("Agent unregistered", { agentId: socket.agentId });
        }
      }
    });

    socket.on("error", (error) => {
      logger.warn("Agent socket error", { message: error.message, agentId: socket.agentId });
    });
  });

  const heartbeatTimer = setInterval(() => {
    for (const entry of agentRegistry.allEntries()) {
      if (!entry.socket || entry.socket.readyState !== 1) {
        agentRegistry.unregister(entry.agentId, entry.socket);
        continue;
      }

      entry.missedHeartbeats += 1;
      if (entry.missedHeartbeats > config.heartbeatMissLimit) {
        logger.warn("Closing stale agent socket", { agentId: entry.agentId });
        try {
          entry.socket.close(4002, "heartbeat_timeout");
        } catch {
          // ignore
        }
        agentRegistry.unregister(entry.agentId, entry.socket);
        continue;
      }

      safeSend(entry.socket, { type: "ping", ts: Date.now() });
    }
  }, config.heartbeatIntervalMs);

  heartbeatTimer.unref?.();

  wss.on("close", () => {
    clearInterval(heartbeatTimer);
    requestManager.rejectAll(new Error("Relay shutting down"));
  });

  return wss;
}

module.exports = {
  attachWebSocketServer
};

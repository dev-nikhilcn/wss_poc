const { WebSocketServer } = require("ws");
const { config } = require("../config");
const { logger } = require("../utils/logger");
const registry = require("./agentRegistry");
const { handleRegister } = require("./registration");
const { handleTokenReply } = require("./recheck");
const tunnel = require("./httpTunnel");
const { recordEvent } = require("../db/auditLog");
const { checkAgentUpgrade, bearerToken, clientIp } = require("../security/access");
const { sendJson, closeWith, CLOSE } = require("./socketIo");

function refuseUpgrade(socket, status, body) {
  const text = JSON.stringify(body);
  const reason = { 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 426: "Upgrade Required" }[status] || "Error";
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`
  );
  socket.destroy();
}

function handleAgentMessage(entry, message) {
  switch (message.type) {
    case "pong":
      return;
    case "ping":
      sendJson(entry.socket, { type: "pong", ts: Date.now() });
      return;
    case "token_reply":
      handleTokenReply(entry, message);
      return;
    case "agent_status":
      entry.agentStatus = {
        tally_online: typeof message.tally_online === "boolean" ? message.tally_online : null,
        active_job: message.active_job && typeof message.active_job === "object" ? message.active_job : null,
        updated_at: new Date().toISOString()
      };
      return;
    case "http_response":
      tunnel.onHttpResponse(entry, message);
      return;
    case "http_response_start":
      tunnel.onHttpResponseStart(entry, message);
      return;
    case "http_response_end":
      tunnel.onHttpResponseEnd(entry, message);
      return;
    default:
      logger.warn("Unknown agent message", { locId: entry.locId, type: message.type });
  }
}

function onConnection(socket, req) {
  // The token lives only until registration is decided; the relay never keeps it (§1.5).
  const ctx = { token: bearerToken(req), ip: clientIp(req) };
  let entry = null;
  let registering = false;

  const registerTimer = setTimeout(() => {
    if (!entry && !registering) {
      recordEvent(null, "register_timeout", { ip: ctx.ip });
      closeWith(socket, CLOSE.REGISTER_INVALID, "register_timeout");
    }
  }, config.registerTimeoutMs);

  socket.on("message", (data, isBinary) => {
    if (entry) {
      entry.lastSeenAt = new Date().toISOString();
      entry.missedHeartbeats = 0;
    }

    if (isBinary) {
      if (entry) {
        tunnel.onBodyChunk(entry, data);
      }
      return;
    }

    let message;
    try {
      message = JSON.parse(String(data));
    } catch {
      logger.warn("Invalid JSON from agent", { locId: entry?.locId, ip: ctx.ip });
      return;
    }

    if (entry) {
      handleAgentMessage(entry, message);
      return;
    }

    if (registering) {
      return;
    }

    registering = true;
    clearTimeout(registerTimer);
    handleRegister(socket, ctx, message)
      .then((accepted) => {
        // The socket may have closed while the backend was being asked: do not keep a dead entry.
        if (accepted && socket.readyState !== 1) {
          registry.unregister(accepted.locId, socket);
          return;
        }
        entry = accepted;
      })
      .finally(() => {
        registering = false;
        ctx.token = null;
      });
  });

  socket.on("close", (code) => {
    clearTimeout(registerTimer);
    if (!entry) {
      return;
    }
    tunnel.failAgentRequests(entry);
    for (const resolve of entry.pendingTokens.values()) {
      resolve(null);
    }
    if (registry.unregister(entry.locId, socket)) {
      const device = entry.register.device;
      recordEvent(entry.locId, "disconnected", { machineId: device.machine_id, installId: device.install_id, ip: entry.ip, detail: { code } });
      logger.info("Agent disconnected", { locId: entry.locId, code });
    }
  });

  socket.on("error", (error) => {
    logger.warn("Agent socket error", { locId: entry?.locId, message: error.message });
  });
}

function attachWebSocketServer(httpServer, { stripBasePath } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: config.wsMaxPayload });

  httpServer.on("upgrade", (req, socket, head) => {
    stripBasePath?.(req);
    const pathname = String(req.url || "").split("?")[0];

    if (pathname !== config.wsPath) {
      refuseUpgrade(socket, 404, { code: "NOT_FOUND" });
      return;
    }

    const refusal = checkAgentUpgrade(req);
    if (refusal) {
      recordEvent(null, "upgrade_refused", { ip: clientIp(req), detail: { status: refusal.status, code: refusal.body.code } });
      refuseUpgrade(socket, refusal.status, refusal.body);
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, req));
  });

  const heartbeatTimer = setInterval(() => {
    for (const entry of registry.allEntries()) {
      if (!registry.isLive(entry)) {
        continue;
      }
      entry.missedHeartbeats += 1;
      if (entry.missedHeartbeats > config.heartbeatMissLimit) {
        logger.warn("Closing stale agent socket", { locId: entry.locId });
        closeWith(entry.socket, CLOSE.HEARTBEAT, "heartbeat_timeout");
        continue;
      }
      sendJson(entry.socket, { type: "ping", ts: Date.now() });
    }
  }, config.heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  function closeAll() {
    clearInterval(heartbeatTimer);
    for (const entry of registry.allEntries()) {
      closeWith(entry.socket, CLOSE.GOING_AWAY, "relay_shutting_down");
    }
    wss.close();
  }

  return { wss, closeAll };
}

module.exports = {
  attachWebSocketServer
};

const agentRegistry = require("./agentRegistry");
const requestManager = require("../utils/requestManager");
const { logger } = require("../utils/logger");

function safeSend(socket, payload) {
  if (!socket || socket.readyState !== 1) {
    return false;
  }
  socket.send(JSON.stringify(payload));
  return true;
}

function handleAgentMessage(socket, raw, context) {
  let message;
  try {
    message = JSON.parse(String(raw));
  } catch {
    logger.warn("Invalid JSON from agent socket");
    return;
  }

  const type = message.type;

  if (type === "register") {
    const agentId = String(message.agent_id || "").trim();
    const token = String(message.token || "");

    if (!agentId) {
      safeSend(socket, { type: "register_ack", ok: false, error: "agent_id required" });
      return;
    }

    if (token !== context.agentToken) {
      safeSend(socket, { type: "register_ack", ok: false, error: "invalid token" });
      socket.close(4001, "invalid_token");
      return;
    }

    agentRegistry.register(agentId, socket, {
      hostname: message.hostname || null,
      version: message.version || null
    });
    socket.agentId = agentId;
    logger.info("Agent registered", { agentId });
    safeSend(socket, { type: "register_ack", ok: true, agent_id: agentId });
    return;
  }

  const agentId = socket.agentId;
  if (!agentId) {
    safeSend(socket, { type: "error", error: "register first" });
    return;
  }

  agentRegistry.touch(agentId);

  if (type === "pong" || type === "ping") {
    if (type === "ping") {
      safeSend(socket, { type: "pong", ts: Date.now() });
    }
    return;
  }

  if (type === "tally_response" || type === "tally_status_response") {
    const requestId = String(message.request_id || "");
    if (!requestId) {
      return;
    }

    const resolved = requestManager.resolvePending(requestId, {
      type,
      ok: Boolean(message.ok),
      xml: message.xml || "",
      error: message.error || null,
      durationMs: message.duration_ms || null,
      online: message.online,
      tallyUrl: message.tally_url || null,
      tallyPort: message.tally_port || null,
      agentId
    });

    if (!resolved) {
      logger.warn("Orphan agent response", { type, requestId, agentId });
    }
    return;
  }

  logger.warn("Unknown agent message type", { type, agentId });
}

module.exports = {
  handleAgentMessage,
  safeSend
};

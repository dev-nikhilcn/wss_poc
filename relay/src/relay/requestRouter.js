const { v4: uuidv4 } = require("uuid");
const agentRegistry = require("./agentRegistry");
const requestManager = require("../utils/requestManager");
const { safeSend } = require("./messageHandler");
const { config } = require("../config");
const { logger } = require("../utils/logger");

async function sendToAgent(agentId, payload, options = {}) {
  const entry = agentRegistry.get(agentId);
  if (!entry || !entry.socket || entry.socket.readyState !== 1) {
    const error = new Error(`Agent offline: ${agentId}`);
    error.code = "AGENT_OFFLINE";
    error.status = 404;
    throw error;
  }

  const requestId = options.requestId || payload.request_id || uuidv4();
  const timeoutMs = options.timeoutMs || config.requestTimeoutMs;
  const frame = {
    ...payload,
    request_id: requestId,
    agent_id: agentId
  };

  const pendingPromise = requestManager.createPending(requestId, timeoutMs);
  const sent = safeSend(entry.socket, frame);

  if (!sent) {
    requestManager.rejectPending(requestId, new Error("Failed to send to agent socket"));
    const error = new Error(`Agent socket not writable: ${agentId}`);
    error.code = "AGENT_SOCKET";
    error.status = 502;
    throw error;
  }

  logger.info("Routed agent frame", { agentId, requestId, type: frame.type });

  try {
    return await pendingPromise;
  } catch (error) {
    if (error.code === "TIMEOUT") {
      error.status = 504;
    }
    throw error;
  }
}

async function sendTallyRequest(agentId, xml, options = {}) {
  return sendToAgent(
    agentId,
    {
      type: "tally_request",
      xml: String(xml || "")
    },
    options
  );
}

async function sendTallyStatus(agentId, options = {}) {
  return sendToAgent(
    agentId,
    {
      type: "tally_status"
    },
    {
      ...options,
      timeoutMs: options.timeoutMs || 15000
    }
  );
}

module.exports = {
  sendToAgent,
  sendTallyRequest,
  sendTallyStatus
};

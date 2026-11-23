const { sendTallyRequest, sendTallyStatus } = require("../relay/requestRouter");
const agentRegistry = require("../relay/agentRegistry");
const { logger } = require("../utils/logger");

function getHealth(_req, res) {
  res.json({
    ok: true,
    service: "relay",
    agentsOnline: agentRegistry.list().filter((a) => a.online).length,
    pendingRequests: require("../utils/requestManager").size()
  });
}

function listAgents(_req, res) {
  res.json({
    ok: true,
    agents: agentRegistry.list()
  });
}

async function postTally(req, res) {
  const agentId = String(req.params.id || "").trim();
  const xml =
    typeof req.body === "string"
      ? req.body
      : req.body?.xml || "";

  if (!agentId) {
    res.status(400).json({ ok: false, error: "agent id required" });
    return;
  }

  if (!String(xml).trim()) {
    res.status(400).json({ ok: false, error: "xml body required" });
    return;
  }

  try {
    const result = await sendTallyRequest(agentId, xml);
    if (!result.ok) {
      res.status(502).json({
        ok: false,
        agentId,
        error: result.error || "Tally request failed on agent",
        durationMs: result.durationMs,
        tallyUrl: result.tallyUrl || null
      });
      return;
    }

    res.json({
      ok: true,
      agentId,
      xml: result.xml,
      durationMs: result.durationMs,
      tallyUrl: result.tallyUrl || null
    });
  } catch (error) {
    logger.error("postTally failed", { agentId, message: error.message, code: error.code });
    res.status(error.status || 500).json({
      ok: false,
      agentId,
      error: error.message,
      code: error.code || "RELAY_ERROR"
    });
  }
}

async function getTallyStatus(req, res) {
  const agentId = String(req.params.id || "").trim();
  if (!agentId) {
    res.status(400).json({ ok: false, error: "agent id required" });
    return;
  }

  try {
    const result = await sendTallyStatus(agentId);
    res.json({
      ok: true,
      agentId,
      online: Boolean(result.online),
      tallyUrl: result.tallyUrl || null,
      tallyPort: result.tallyPort || null,
      error: result.error || null,
      durationMs: result.durationMs
    });
  } catch (error) {
    logger.error("getTallyStatus failed", { agentId, message: error.message, code: error.code });
    res.status(error.status || 500).json({
      ok: false,
      agentId,
      online: false,
      error: error.message,
      code: error.code || "RELAY_ERROR"
    });
  }
}

module.exports = {
  getHealth,
  listAgents,
  postTally,
  getTallyStatus
};

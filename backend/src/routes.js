const express = require("express");
const { config } = require("./config");
const relayClient = require("./relayClient");
const { COMPANY_LIST_XML } = require("./companyListXml");
const { parseCompanyListFromTally } = require("./companyListParser");
const { requireUser, requireOwnLocation } = require("./userAccess");

function createRouter() {
  const router = express.Router();

  router.get("/health", async (_req, res) => {
    try {
      const relay = await relayClient.getRelayHealth();
      res.json({
        ok: true,
        service: "backend",
        relayUrl: config.relayHttpUrl,
        relay: relay.payload
      });
    } catch (error) {
      res.status(error.status || 502).json({
        ok: false,
        service: "backend",
        relayUrl: config.relayHttpUrl,
        error: error.message,
        code: error.code
      });
    }
  });

  // Signed-in users see only the agents of their own locations.
  router.get("/agents", requireUser, async (req, res) => {
    try {
      const relay = await relayClient.listAgents();
      if (relay.status === 200) {
        const own = new Set(req.userLocations.map((location) => String(location.locId)));
        relay.payload.agents = relay.payload.agents.filter((agent) => own.has(agent.agentId));
      }
      res.status(relay.status).json(relay.payload);
    } catch (error) {
      res.status(error.status || 502).json({
        ok: false,
        error: error.message,
        code: error.code
      });
    }
  });

  router.get("/agents/:id/tally-status", requireUser, requireOwnLocation("id"), async (req, res) => {
    const agentId = String(req.params.id || "").trim();
    if (!agentId) {
      res.status(400).json({ ok: false, error: "agent id required" });
      return;
    }

    try {
      const relay = await relayClient.getTallyStatus(agentId);
      res.status(relay.status).json(relay.payload);
    } catch (error) {
      res.status(error.status || 502).json({
        ok: false,
        agentId,
        online: false,
        error: error.message,
        code: error.code
      });
    }
  });

  router.get("/agents/:id/companies", requireUser, requireOwnLocation("id"), async (req, res) => {
    const agentId = String(req.params.id || "").trim();
    if (!agentId) {
      res.status(400).json({ ok: false, error: "agent id required" });
      return;
    }

    try {
      const relay = await relayClient.postTally(agentId, COMPANY_LIST_XML);
      if (!relay.payload?.ok) {
        res.status(relay.status || 502).json({
          ok: false,
          agentId,
          error: relay.payload?.error || "Company list request failed",
          durationMs: relay.payload?.durationMs,
          tallyUrl: relay.payload?.tallyUrl || null
        });
        return;
      }

      let companies;
      try {
        companies = parseCompanyListFromTally(relay.payload.xml || "");
      } catch (parseError) {
        res.status(502).json({
          ok: false,
          agentId,
          error: parseError.message || "Failed to parse company list",
          durationMs: relay.payload.durationMs,
          tallyUrl: relay.payload.tallyUrl || null
        });
        return;
      }

      res.json({
        ok: true,
        agentId,
        count: companies.length,
        companies,
        durationMs: relay.payload.durationMs,
        tallyUrl: relay.payload.tallyUrl || null
      });
    } catch (error) {
      res.status(error.status || 502).json({
        ok: false,
        agentId,
        error: error.message,
        code: error.code
      });
    }
  });

  router.post("/agents/:id/tally", requireUser, requireOwnLocation("id"), async (req, res) => {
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
      const relay = await relayClient.postTally(agentId, xml);
      res.status(relay.status).json(relay.payload);
    } catch (error) {
      res.status(error.status || 502).json({
        ok: false,
        agentId,
        error: error.message,
        code: error.code
      });
    }
  });

  return router;
}

module.exports = { createRouter };

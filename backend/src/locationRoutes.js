const express = require("express");
const portal = require("./portalClient");
const relayClient = require("./relayClient");
const { requireUser, requireOwnLocation } = require("./userAccess");

// Test portal API: sign in, list your locations, and reach your own agent's database through the relay.

function sendError(res, error) {
  res.status(error.status || 502).json({ ok: false, code: error.code || "ERROR", error: error.message });
}

function createLocationRouter() {
  const router = express.Router();

  router.post("/auth/login", async (req, res) => {
    const email = String(req.body?.email || "").trim();
    const password = String(req.body?.password || "");
    if (!email || !password) {
      res.status(400).json({ ok: false, code: "BAD_REQUEST", error: "Email and password are required" });
      return;
    }
    try {
      const session = await portal.login(email, password);
      res.json({ ok: true, ...session });
    } catch (error) {
      sendError(res, error);
    }
  });

  // Your locations, each with its agent's connection state from the relay.
  router.get("/me/locations", requireUser, async (req, res) => {
    let online = new Map();
    let relayOk = true;
    try {
      const relay = await relayClient.listAgents();
      if (relay.status === 200) {
        online = new Map(relay.payload.agents.map((agent) => [Number(agent.agentId), agent]));
      } else {
        relayOk = false;
      }
    } catch {
      relayOk = false;
    }
    res.json({
      ok: true,
      relayOk,
      locations: req.userLocations.map((location) => {
        const agent = online.get(location.locId);
        return {
          ...location,
          agentOnline: Boolean(agent?.online),
          tallyOnline: agent?.meta?.tallyOnline ?? null,
          hostname: agent?.meta?.hostname || null
        };
      })
    });
  });

  const own = [requireUser, requireOwnLocation("locId")];

  router.get("/locations/:locId/agent", own, async (req, res) => {
    try {
      const relay = await relayClient.getAgent(req.locId);
      res.status(relay.status).json({ ...relay.payload, name: req.location.name });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.get("/locations/:locId/sync/status", own, async (req, res) => {
    try {
      const relay = await relayClient.agentJson(req.locId, "/sync/status");
      res.status(relay.status).json(relay.payload);
    } catch (error) {
      sendError(res, error);
    }
  });

  // The full database, zstd-compressed, streamed from the agent (reference GET /download-stream).
  router.get("/locations/:locId/download", own, (req, res) => {
    relayClient.pipeFromAgent(req.locId, "/download-stream", req, res);
  });

  // Patches since the browser's version (reference GET /sync/update?since=N).
  router.get("/locations/:locId/sync/update", own, (req, res) => {
    const since = Number(req.query.since);
    if (!Number.isSafeInteger(since) || since < 0) {
      res.status(400).json({ ok: false, code: "BAD_REQUEST", error: "since must be a whole number" });
      return;
    }
    relayClient.pipeFromAgent(req.locId, `/sync/update?since=${since}`, req, res);
  });

  return router;
}

module.exports = { createLocationRouter };

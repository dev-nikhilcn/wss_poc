const express = require("express");
const registry = require("../relay/agentRegistry");
const bindings = require("../db/bindingStore");
const { recordEvent } = require("../db/auditLog");
const { handleTunnelRequest } = require("../relay/httpTunnel");
const { closeWith, CLOSE } = require("../relay/socketIo");
const { requireInternalCaller, relayError } = require("../security/access");
const { logger } = require("../utils/logger");

function parseLocId(req, res) {
  const locId = Number(req.params.locId);
  if (!Number.isSafeInteger(locId) || locId <= 0) {
    relayError(res, 400, "BAD_LOC_ID", "Location id must be a positive integer");
    return null;
  }
  return locId;
}

function bindingView(binding) {
  if (!binding) {
    return null;
  }
  return {
    status: binding.status,
    reason_code: binding.reason_code,
    message: binding.message,
    machine_id: binding.machine_id,
    mac: binding.mac,
    hostname: binding.hostname,
    device_type: binding.device_type,
    agent_version: binding.agent_version,
    user_id: binding.user_id,
    org_id: binding.org_id,
    approved_at: binding.approved_at,
    approved_until: binding.recheck_due_at,
    grace_until: binding.grace_until,
    last_validated_at: binding.last_validated_at,
    last_connected_at: binding.last_connected_at
  };
}

function asyncRoute(handler) {
  return (req, res) => {
    handler(req, res).catch((error) => {
      logger.error("API error", { path: req.path, message: error.message });
      if (!res.headersSent) {
        relayError(res, 500, "RELAY_ERROR", "The relay could not complete the request");
      }
    });
  };
}

/** Backend-only API (docs/relay-protocol.md §6). Mounted before any body parser: the tunnel reads raw bodies. */
function createApiRouter() {
  const router = express.Router();
  router.use(requireInternalCaller);

  router.get("/agents", (_req, res) => {
    res.json({ ok: true, agents: registry.list() });
  });

  router.get("/agents/:locId", asyncRoute(async (req, res) => {
    const locId = parseLocId(req, res);
    if (locId === null) {
      return;
    }
    const entry = registry.get(locId);
    const binding = await bindings.getBinding(locId);
    res.json({ ok: true, connected: registry.isLive(entry), agent: entry ? registry.describe(entry) : null, binding: bindingView(binding) });
  }));

  router.all("/agents/:locId/http/*", (req, res) => {
    handleTunnelRequest(req, res).catch((error) => {
      logger.error("Tunnel error", { message: error.message });
      if (!res.headersSent) {
        relayError(res, 500, "RELAY_ERROR", "The relay could not forward the request");
      }
    });
  });

  router.post("/admin/agents/:locId/revoke", asyncRoute(async (req, res) => {
    const locId = parseLocId(req, res);
    if (locId === null) {
      return;
    }
    const changed = await bindings.setStatus(locId, "revoked", "REVOKED", "Access to this location was revoked.");
    const entry = registry.get(locId);
    if (registry.isLive(entry)) {
      closeWith(entry.socket, CLOSE.REVOKED, "revoked", {
        status: "rejected",
        reason_code: "REVOKED",
        message: "Access to this location was revoked. Contact your administrator."
      });
    }
    recordEvent(locId, "revoked", { detail: { by: "backend" } });
    res.json({ ok: true, binding_found: changed, disconnected: registry.isLive(entry) });
  }));

  router.post("/admin/agents/:locId/release", asyncRoute(async (req, res) => {
    const locId = parseLocId(req, res);
    if (locId === null) {
      return;
    }
    const removed = await bindings.deleteBinding(locId);
    const entry = registry.get(locId);
    if (registry.isLive(entry)) {
      closeWith(entry.socket, CLOSE.REVOKED, "released", {
        status: "rejected",
        reason_code: "RELEASED",
        message: "This location was released from this computer."
      });
    }
    recordEvent(locId, "released", { detail: { by: "backend" } });
    res.json({ ok: true, binding_found: removed, disconnected: registry.isLive(entry) });
  }));

  return router;
}

module.exports = { createApiRouter };

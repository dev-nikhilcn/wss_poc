const express = require("express");
const { config } = require("./config");

/**
 * DEVELOPMENT STUB of the Datalynkr backend's validate API (docs/validate-api.md).
 * Only mounted when VALIDATE_STUB=true. The real API lives in the main backend.
 *
 * Default answers:
 *   wrong X-Relay-Key          → 403 BAD_RELAY_KEY
 *   token "expired…"           → 401 TOKEN_EXPIRED
 *   token "invalid…" or empty  → 401 TOKEN_INVALID
 *   missing fields             → 400 BAD_REQUEST
 *   rebind                     → STUB_REBIND_POLICY: "approve" (default) or "pending"
 *   everything else            → approved (recheck after STUB_RECHECK_SECONDS)
 * Per-location overrides and a simulated outage are set through /stub/* below (tests only).
 */
const overrides = new Map();
let outage = null;
const calls = [];

function sendReason(res, status, reasonCode, message) {
  res.status(status).json({ reason_code: reasonCode, message });
}

function validRequest(body) {
  const device = body?.device;
  return ["connect", "recheck", "rebind"].includes(body?.request_type)
    && Number.isSafeInteger(Number(body.tally_loc_id))
    && typeof body.tally_serial_no === "string"
    && typeof body.username === "string"
    && device && typeof device.machine_id === "string" && typeof device.install_id === "string";
}

function createValidateStubRouter() {
  const router = express.Router();

  router.post("/agent-relay/validate", (req, res) => {
    const token = String(req.get("authorization") || "").replace(/^Bearer\s+/, "");
    calls.push({ at: new Date().toISOString(), request_type: req.body?.request_type, loc_id: req.body?.tally_loc_id });
    if (calls.length > 500) {
      calls.shift();
    }

    if (outage) {
      if (outage === "timeout") {
        return; // never answer: the relay's 10 s timeout applies
      }
      res.status(503).json({ message: "stub outage" });
      return;
    }
    if (!config.relayKey || req.get("x-relay-key") !== config.relayKey) {
      sendReason(res, 403, "BAD_RELAY_KEY", "Missing or wrong X-Relay-Key");
      return;
    }
    if (!token || token.startsWith("invalid")) {
      sendReason(res, 401, "TOKEN_INVALID", "Token not valid");
      return;
    }
    if (token.startsWith("expired")) {
      sendReason(res, 401, "TOKEN_EXPIRED", "Token expired");
      return;
    }
    if (!validRequest(req.body)) {
      sendReason(res, 400, "BAD_REQUEST", "Missing or invalid fields");
      return;
    }

    const locId = Number(req.body.tally_loc_id);
    const override = overrides.get(locId);
    if (override) {
      res.json(override);
      return;
    }

    if (req.body.request_type === "rebind" && config.stubRebindPolicy === "pending") {
      res.json({ status: "pending", reason_code: "AWAITING_ADMIN", message: "Waiting for admin approval to move this location" });
      return;
    }

    res.json({
      status: "approved",
      user_id: 1,
      org_id: 1,
      recheck_after_seconds: config.stubRecheckSeconds,
      message: "OK (stub)"
    });
  });

  // Test controls: off unless STUB_CONTROLS=true (never on the server), and then only from this machine,
  // never through a proxy (Apache/Passenger add forwarding headers; the peer address alone can look local).
  router.use("/stub", (req, res, next) => {
    const ip = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    const proxied = Boolean(req.headers["x-forwarded-for"] || req.headers["x-forwarded-host"] || req.headers["x-real-ip"]);
    if (!config.stubControls || proxied || (ip !== "127.0.0.1" && ip !== "::1")) {
      res.status(403).json({ ok: false });
      return;
    }
    next();
  });
  router.post("/stub/locations/:locId", (req, res) => {
    overrides.set(Number(req.params.locId), req.body);
    res.json({ ok: true });
  });
  router.delete("/stub/locations/:locId", (req, res) => {
    overrides.delete(Number(req.params.locId));
    res.json({ ok: true });
  });
  router.post("/stub/outage", (req, res) => {
    outage = req.body?.mode || null;
    res.json({ ok: true, outage });
  });
  router.get("/stub/calls", (_req, res) => {
    res.json({ ok: true, calls });
  });
  router.delete("/stub/calls", (_req, res) => {
    calls.length = 0;
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createValidateStubRouter };

const crypto = require("crypto");
const { config } = require("../config");
const { logger } = require("../utils/logger");
const { withLock } = require("../utils/keyedLock");
const registry = require("./agentRegistry");
const bindings = require("../db/bindingStore");
const { recordEvent } = require("../db/auditLog");
const { validateWithBackend } = require("./backendValidate");
const { sendJson, closeWith, CLOSE } = require("./socketIo");
const { createRateLimiter } = require("../utils/rateLimit");

const HEX64 = /^[0-9a-f]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(value, max) {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

/** Shape check of the register message (§2.2). Returns a clean copy, or null. */
function parseRegister(message) {
  const device = message?.device;
  // No Loc ID yet (§2.6): allowed only for "connect"; the backend creates or finds the location.
  const provisioning = message?.request_type === "connect" && message?.tally_loc_id == null;
  const locId = provisioning ? null : Number(message?.tally_loc_id);
  const port = Number(message?.tally_port);

  const valid = message?.type === "register"
    && (message.request_type === "connect" || message.request_type === "rebind")
    && (provisioning || (Number.isSafeInteger(locId) && locId > 0))
    && text(message.tally_serial_no, 40)
    && (message.tally_account_id == null || text(message.tally_account_id, 190) || message.tally_account_id === "")
    && Number.isInteger(port) && port > 0 && port < 65536
    && text(message.username, 190)
    && device && typeof device === "object"
    && HEX64.test(String(device.machine_id || ""))
    && UUID.test(String(device.install_id || ""))
    && (device.device_type === "desktop" || device.device_type === "server")
    && text(device.os, 120) && text(device.hostname, 120) && text(device.agent_version, 40);

  if (!valid) {
    return null;
  }

  return {
    request_type: message.request_type,
    tally_loc_id: locId,
    tally_serial_no: message.tally_serial_no,
    tally_account_id: message.tally_account_id || null,
    tally_port: port,
    username: message.username,
    device: {
      machine_id: device.machine_id.toLowerCase(),
      mac: typeof device.mac === "string" ? device.mac.slice(0, 32) : null,
      install_id: device.install_id.toLowerCase(),
      device_type: device.device_type,
      os: device.os,
      hostname: device.hostname,
      windows_user: typeof device.windows_user === "string" ? device.windows_user.slice(0, 120) : null,
      rdp_session: Boolean(device.rdp_session),
      agent_version: device.agent_version
    }
  };
}

function eventMeta(register, ip, detail = null) {
  return { machineId: register.device.machine_id, installId: register.device.install_id, ip, detail };
}

function describeOtherConnection(entry) {
  const device = entry.register.device;
  const who = [device.hostname, device.windows_user].filter(Boolean).join(", user ");
  return `This Tally location is already connected from ${who || "another agent"}. Only one agent per location can be connected.`;
}

function graceAllows(binding, register) {
  if (!binding || binding.status !== "approved" || binding.machine_id !== register.device.machine_id || !binding.recheck_due_at) {
    return null;
  }
  const graceUntil = new Date(binding.recheck_due_at).getTime() + config.recheckGraceHours * 3600 * 1000;
  return Date.now() < graceUntil ? graceUntil : null;
}

/**
 * Accepts the socket as the live agent for its Loc ID. Called with the Loc ID lock held.
 * Returns the registry entry.
 */
async function accept(socket, ctx, register, binding, { graceUntil = null } = {}) {
  const locId = register.tally_loc_id;
  const previous = registry.get(locId);

  if (registry.isLive(previous) && previous.socket !== socket) {
    if (previous.register.device.install_id === register.device.install_id) {
      closeWith(previous.socket, CLOSE.REPLACED, "replaced_by_new_connection");
    } else {
      // Only a rebind may push another install off; plain connects were refused earlier.
      closeWith(previous.socket, CLOSE.DEVICE_MISMATCH, "location_moved_to_another_computer", {
        status: "rejected",
        reason_code: "DEVICE_MISMATCH",
        message: `This Tally location was moved to ${register.device.hostname}.`,
        can_rebind: true
      });
    }
  }

  const recheckDueAt = binding.recheck_due_at ? new Date(binding.recheck_due_at).getTime() : Date.now();
  const entry = registry.register(locId, {
    locId,
    socket,
    sessionId: crypto.randomUUID(),
    register,
    ip: ctx.ip,
    connectedAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    missedHeartbeats: 0,
    agentStatus: null,
    inflight: new Map(),
    streams: 0,
    recheckDueAt,
    graceUntil,
    spreadOffsetMs: Math.floor(Math.random() * config.recheckSpreadMs),
    recheckBusy: false,
    nextRetryAt: 0,
    pendingTokens: new Map()
  });
  socket.locId = locId;

  if (binding.mac && register.device.mac && binding.mac !== register.device.mac) {
    recordEvent(locId, "mac_changed", eventMeta(register, ctx.ip, { old: binding.mac, new: register.device.mac }));
  }

  await bindings.markConnected(locId, register, ctx.ip);
  if (graceUntil) {
    await bindings.setGraceUntil(locId, new Date(graceUntil));
  }
  recordEvent(locId, "connected", eventMeta(register, ctx.ip, graceUntil ? { grace_until: new Date(graceUntil).toISOString() } : null));

  sendJson(socket, {
    type: "register_result",
    status: "approved",
    session_id: entry.sessionId,
    recheck_after_seconds: Math.max(0, Math.round((recheckDueAt - Date.now()) / 1000)),
    message: binding.message || "OK"
  });
  logger.info("Agent connected", { locId, hostname: register.device.hostname, ip: ctx.ip });
  return entry;
}

async function applyDecision(socket, ctx, register, decision, previousMachineId) {
  const locId = register.tally_loc_id;
  const saved = await bindings.saveDecision(locId, register, decision, ctx.ip);
  recordEvent(locId, decision.status, eventMeta(register, ctx.ip, {
    request_type: register.request_type,
    reason_code: decision.reason_code,
    previous_machine_id: previousMachineId
  }));

  if (decision.status === "approved") {
    return accept(socket, ctx, register, saved);
  }

  if (decision.status === "pending") {
    closeWith(socket, CLOSE.PENDING, "pending_approval", {
      status: "pending",
      reason_code: decision.reason_code || "AWAITING_ADMIN",
      message: decision.message || "Waiting for approval",
      retry_after_seconds: config.pendingRetrySeconds
    });
    return null;
  }

  closeWith(socket, CLOSE.REJECTED, "rejected", {
    status: "rejected",
    reason_code: decision.reason_code || null,
    message: decision.message || "This agent was not approved."
  });
  return null;
}

/** The decision order of docs/relay-protocol.md §2.3. Resolves to the registry entry, or null. */
async function decide(socket, ctx, register) {
  const locId = register.tally_loc_id;
  const live = registry.get(locId);
  const isRebind = register.request_type === "rebind";

  // 2. Another install is connected for this Loc ID.
  if (registry.isLive(live) && live.socket !== socket && live.register.device.install_id !== register.device.install_id && !isRebind) {
    recordEvent(locId, "already_connected", eventMeta(register, ctx.ip, { connected_install_id: live.register.device.install_id }));
    closeWith(socket, CLOSE.ALREADY_CONNECTED, "already_connected", {
      status: "rejected",
      reason_code: "ALREADY_CONNECTED",
      message: describeOtherConnection(live)
    });
    return null;
  }

  const binding = await bindings.getBinding(locId);
  const boundElsewhere = binding && binding.status === "approved" && binding.machine_id && binding.machine_id !== register.device.machine_id;

  // 5. Bound to another machine and this is not a rebind.
  if (boundElsewhere && !isRebind) {
    recordEvent(locId, "device_mismatch", eventMeta(register, ctx.ip, { bound_machine_id: binding.machine_id }));
    closeWith(socket, CLOSE.DEVICE_MISMATCH, "device_mismatch", {
      status: "rejected",
      reason_code: "DEVICE_MISMATCH",
      message: `This Tally location is linked to another computer (${binding.hostname || "unknown"}). Choose "Use this PC" to move it here.`,
      can_rebind: true
    });
    return null;
  }

  // 6. Valid approval for this machine: no backend call.
  if (!isRebind && binding && binding.status === "approved" && !boundElsewhere
      && binding.recheck_due_at && new Date(binding.recheck_due_at).getTime() > Date.now()) {
    return accept(socket, ctx, register, binding);
  }

  // 7. Ask the backend (new, expired, earlier pending/rejected/revoked, or rebind).
  const requestType = isRebind && boundElsewhere ? "rebind" : "connect";
  const previousMachineId = requestType === "rebind" ? binding.machine_id : null;
  const result = await validateWithBackend({ requestType, token: ctx.token, register, previousMachineId, agentIp: ctx.ip });

  if (result.kind === "token") {
    recordEvent(locId, "token_refused", eventMeta(register, ctx.ip, { reason_code: result.reason_code, backend: result.backend }));
    closeWith(socket, CLOSE.TOKEN, "token_refused", {
      status: "rejected",
      reason_code: result.reason_code,
      message: "Your login has expired. Please sign in again."
    });
    return null;
  }

  if (result.kind === "decision") {
    return applyDecision(socket, ctx, register, result, previousMachineId);
  }

  // Backend unavailable or refusing the call: an approval that expired recently still holds (grace).
  const graceUntil = requestType === "connect" ? graceAllows(binding, register) : null;
  recordEvent(locId, "validate_unavailable", eventMeta(register, ctx.ip, {
    reason: result.reason || `HTTP ${result.httpStatus} ${result.reason_code || ""}`.trim(),
    grace: Boolean(graceUntil),
    backend: result.backend
  }));
  logger.warn("Validate API unavailable", { locId, reason: result.reason || result.httpStatus, backend: result.backend });

  if (graceUntil) {
    return accept(socket, ctx, register, binding, { graceUntil });
  }

  closeWith(socket, CLOSE.BACKEND_UNAVAILABLE, "backend_unavailable", {
    status: "pending",
    reason_code: "BACKEND_UNAVAILABLE",
    message: "The Datalynkr server could not confirm this agent right now. Retrying shortly.",
    retry_after_seconds: 60
  });
  return null;
}

// ---------------------------------------------------------------- new connection (§2.6)

const provisionByIp = createRateLimiter({ windowMs: config.provisionWindowMs, limit: config.provisionLimitPerIp });
const provisionByToken = createRateLimiter({ windowMs: config.provisionWindowMs, limit: config.provisionLimitPerToken });

function closeProvisionFailed(socket, register, ip, reason, backend = null) {
  recordEvent(null, "validate_unavailable", eventMeta(register, ip, { reason, provisioning: true, backend }));
  logger.warn("Validate API unavailable (new connection)", { reason, backend });
  closeWith(socket, CLOSE.BACKEND_UNAVAILABLE, "backend_unavailable", {
    status: "pending",
    reason_code: "BACKEND_UNAVAILABLE",
    message: "The Datalynkr server could not create this connection right now. Retrying shortly.",
    retry_after_seconds: 60
  });
  return null;
}

/** The backend's answer for a new location, with the Loc ID lock held. Never keeps the socket. */
async function applyProvisionDecision(socket, ctx, register, decision) {
  const locId = decision.tally_loc_id;
  const forLoc = { ...register, tally_loc_id: locId };

  if (decision.status === "approved") {
    // The backend may hand back an existing location: the usual one-PC and one-agent rules still hold.
    const live = registry.get(locId);
    if (registry.isLive(live) && live.register.device.install_id !== register.device.install_id) {
      recordEvent(locId, "already_connected", eventMeta(register, ctx.ip, { connected_install_id: live.register.device.install_id, provisioning: true }));
      closeWith(socket, CLOSE.ALREADY_CONNECTED, "already_connected", {
        status: "rejected", tally_loc_id: locId, reason_code: "ALREADY_CONNECTED", message: describeOtherConnection(live)
      });
      return null;
    }

    const binding = await bindings.getBinding(locId);
    if (binding && binding.status === "approved" && binding.machine_id && binding.machine_id !== register.device.machine_id) {
      recordEvent(locId, "device_mismatch", eventMeta(register, ctx.ip, { bound_machine_id: binding.machine_id, provisioning: true }));
      closeWith(socket, CLOSE.DEVICE_MISMATCH, "device_mismatch", {
        status: "rejected",
        tally_loc_id: locId,
        reason_code: "DEVICE_MISMATCH",
        message: `This Tally location is linked to another computer (${binding.hostname || "unknown"}). Choose "Use this PC" to move it here.`,
        can_rebind: true
      });
      return null;
    }
  }

  if (locId) {
    await bindings.saveDecision(locId, forLoc, decision, ctx.ip);
  }
  recordEvent(locId, decision.status, eventMeta(register, ctx.ip, {
    request_type: "connect",
    provisioning: true,
    reason_code: decision.reason_code
  }));

  if (decision.status === "approved") {
    // The agent saves its setup with this Loc ID and reconnects; step 6 then approves without a backend call.
    logger.info("New connection approved", { locId, hostname: register.device.hostname, ip: ctx.ip });
    closeWith(socket, CLOSE.NORMAL, "provisioned", {
      status: "approved",
      tally_loc_id: locId,
      message: decision.message || "OK"
    });
    return null;
  }

  if (decision.status === "pending") {
    closeWith(socket, CLOSE.PENDING, "pending_approval", {
      status: "pending",
      ...(locId ? { tally_loc_id: locId } : {}),
      reason_code: decision.reason_code || "AWAITING_ADMIN",
      message: decision.message || "Waiting for approval",
      retry_after_seconds: config.pendingRetrySeconds
    });
    return null;
  }

  closeWith(socket, CLOSE.REJECTED, "rejected", {
    status: "rejected",
    ...(locId ? { tally_loc_id: locId } : {}),
    reason_code: decision.reason_code || null,
    message: decision.message || "This agent was not approved."
  });
  return null;
}

async function provision(socket, ctx, register) {
  const tokenKey = crypto.createHash("sha256").update(String(ctx.token || "")).digest("hex");
  const byIp = provisionByIp.hit(ctx.ip || "unknown");
  const byToken = byIp.allowed ? provisionByToken.hit(tokenKey) : { allowed: true };

  if (!byIp.allowed || !byToken.allowed) {
    const retryAfter = Math.max(byIp.retryAfterSeconds || 0, byToken.retryAfterSeconds || 0, 60);
    recordEvent(null, "provision_rate_limited", eventMeta(register, ctx.ip, { by: byIp.allowed ? "token" : "ip" }));
    closeWith(socket, CLOSE.PENDING, "rate_limited", {
      status: "pending",
      reason_code: "RATE_LIMITED",
      message: "Too many attempts to create a connection. Please wait a few minutes and try again.",
      retry_after_seconds: retryAfter
    });
    return null;
  }

  const result = await validateWithBackend({ requestType: "connect", token: ctx.token, register, agentIp: ctx.ip });

  if (result.kind === "token") {
    recordEvent(null, "token_refused", eventMeta(register, ctx.ip, { reason_code: result.reason_code, provisioning: true, backend: result.backend }));
    closeWith(socket, CLOSE.TOKEN, "token_refused", {
      status: "rejected",
      reason_code: result.reason_code,
      message: "Your login has expired. Please sign in again."
    });
    return null;
  }

  if (result.kind !== "decision") {
    return closeProvisionFailed(socket, register, ctx.ip, result.reason || `HTTP ${result.httpStatus} ${result.reason_code || ""}`.trim(), result.backend);
  }

  if (!result.tally_loc_id) {
    if (result.status === "approved") {
      return closeProvisionFailed(socket, register, ctx.ip, "approved without a valid Loc ID", result.backend);
    }
    return applyProvisionDecision(socket, ctx, register, result);
  }

  return withLock(result.tally_loc_id, async () => {
    if (socket.readyState !== 1) {
      return null;
    }
    return applyProvisionDecision(socket, ctx, register, result);
  });
}

/** Entry point for the first message on a socket. */
async function handleRegister(socket, ctx, message) {
  const register = parseRegister(message);

  if (!register) {
    recordEvent(null, "register_invalid", { ip: ctx.ip });
    closeWith(socket, CLOSE.REGISTER_INVALID, "register_invalid");
    return null;
  }

  try {
    if (register.tally_loc_id === null) {
      // One new-connection attempt per PC at a time.
      return await withLock(`provision:${register.device.machine_id}`, async () => {
        if (socket.readyState !== 1) {
          return null;
        }
        return provision(socket, ctx, register);
      });
    }

    return await withLock(register.tally_loc_id, async () => {
      if (socket.readyState !== 1) {
        return null;
      }
      return decide(socket, ctx, register);
    });
  } catch (error) {
    logger.error("Registration failed", { locId: register.tally_loc_id, message: error.message });
    closeWith(socket, CLOSE.BACKEND_UNAVAILABLE, "relay_error", {
      status: "pending",
      reason_code: "RELAY_ERROR",
      message: "The relay could not register this agent right now. Retrying shortly.",
      retry_after_seconds: 60
    });
    return null;
  }
}

module.exports = {
  handleRegister,
  parseRegister
};

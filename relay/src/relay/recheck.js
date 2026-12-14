const crypto = require("crypto");
const { config } = require("../config");
const { logger } = require("../utils/logger");
const registry = require("./agentRegistry");
const bindings = require("../db/bindingStore");
const { recordEvent } = require("../db/auditLog");
const { validateWithBackend } = require("./backendValidate");
const { sendJson, closeWith, CLOSE } = require("./socketIo");

const TOKEN_RETRY_DELAY_MS = 5000;

/** Asks the agent for its current portal token (§3.2). Resolves to the token, or null. */
function requestToken(entry) {
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      entry.pendingTokens.delete(requestId);
      resolve(null);
    }, config.tokenReplyTimeoutMs);
    entry.pendingTokens.set(requestId, (token) => {
      clearTimeout(timer);
      entry.pendingTokens.delete(requestId);
      resolve(typeof token === "string" && token ? token : null);
    });
    if (!sendJson(entry.socket, { type: "token_request", request_id: requestId })) {
      clearTimeout(timer);
      entry.pendingTokens.delete(requestId);
      resolve(null);
    }
  });
}

function handleTokenReply(entry, message) {
  const resolve = entry.pendingTokens.get(String(message.request_id || ""));
  if (resolve) {
    resolve(message.token);
  }
}

function meta(entry, detail) {
  const device = entry.register.device;
  return { machineId: device.machine_id, installId: device.install_id, ip: entry.ip, detail };
}

function closeForToken(entry) {
  recordEvent(entry.locId, "recheck_failed", meta(entry, { reason: "no_token" }));
  closeWith(entry.socket, CLOSE.TOKEN, "token_needed", {
    status: "rejected",
    reason_code: "TOKEN_EXPIRED",
    message: "Your login has expired. Please sign in again."
  });
}

async function validateWithFreshToken(entry) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await requestToken(entry);
    if (!token) {
      return { kind: "no_token" };
    }
    const result = await validateWithBackend({ requestType: "recheck", token, register: entry.register, agentIp: entry.ip });
    if (result.kind !== "token") {
      return result;
    }
    // The agent renews its token on its own 401s; give it a moment, then ask once more.
    await new Promise((resolve) => setTimeout(resolve, TOKEN_RETRY_DELAY_MS));
  }
  return { kind: "no_token" };
}

async function handleUnavailable(entry, reason) {
  const now = Date.now();
  if (!entry.graceUntil) {
    entry.graceUntil = entry.recheckDueAt + config.recheckGraceHours * 3600 * 1000;
    await bindings.setGraceUntil(entry.locId, new Date(entry.graceUntil));
    recordEvent(entry.locId, "grace_started", meta(entry, { reason, grace_until: new Date(entry.graceUntil).toISOString() }));
    logger.warn("Recheck: backend unavailable, grace period started", { locId: entry.locId, reason });
  }

  if (now >= entry.graceUntil) {
    recordEvent(entry.locId, "recheck_failed", meta(entry, { reason: "grace_expired" }));
    closeWith(entry.socket, CLOSE.BACKEND_UNAVAILABLE, "grace_expired", {
      status: "pending",
      reason_code: "BACKEND_UNAVAILABLE",
      message: "The Datalynkr server could not confirm this agent. Retrying shortly.",
      retry_after_seconds: 60
    });
    return;
  }

  entry.nextRetryAt = now + config.recheckRetryMs;
}

async function recheck(entry) {
  const result = await validateWithFreshToken(entry);

  if (!registry.isLive(entry) || registry.get(entry.locId) !== entry) {
    return;
  }

  if (result.kind === "no_token") {
    closeForToken(entry);
    return;
  }

  if (result.kind === "unavailable" || result.kind === "refused") {
    const said = result.backend?.message ? `: ${result.backend.message}` : "";
    await handleUnavailable(entry, `${result.reason || `HTTP ${result.httpStatus} ${result.reason_code || ""}`.trim()}${said}`.slice(0, 400));
    return;
  }

  if (result.status === "approved") {
    await bindings.extendApproval(entry.locId, result);
    entry.recheckDueAt = Date.now() + result.recheckAfterMs;
    entry.graceUntil = null;
    entry.nextRetryAt = 0;
    recordEvent(entry.locId, "recheck_ok", meta(entry, null));
    sendJson(entry.socket, { type: "status", state: "approved", recheck_after_seconds: Math.round(result.recheckAfterMs / 1000) });
    return;
  }

  await bindings.saveDecision(entry.locId, entry.register, result, entry.ip);
  recordEvent(entry.locId, `recheck_${result.status}`, meta(entry, { reason_code: result.reason_code }));

  if (result.status === "pending") {
    closeWith(entry.socket, CLOSE.PENDING, "pending_approval", {
      status: "pending",
      reason_code: result.reason_code || "AWAITING_ADMIN",
      message: result.message || "Waiting for approval",
      retry_after_seconds: config.pendingRetrySeconds
    });
    return;
  }

  closeWith(entry.socket, CLOSE.REJECTED, "rejected", {
    status: "rejected",
    reason_code: result.reason_code || null,
    message: result.message || "This agent is no longer approved."
  });
}

function scan() {
  const now = Date.now();
  for (const entry of registry.allEntries()) {
    const due = entry.recheckDueAt + entry.spreadOffsetMs;
    if (!registry.isLive(entry) || entry.recheckBusy || now < due || now < entry.nextRetryAt) {
      continue;
    }
    entry.recheckBusy = true;
    recheck(entry)
      .catch((error) => {
        logger.error("Recheck failed", { locId: entry.locId, message: error.message });
        entry.nextRetryAt = Date.now() + config.recheckRetryMs;
      })
      .finally(() => {
        entry.recheckBusy = false;
      });
  }
}

function startRecheckLoop() {
  const timer = setInterval(scan, config.recheckScanMs);
  timer.unref?.();
  return timer;
}

module.exports = {
  startRecheckLoop,
  handleTokenReply,
  scan
};

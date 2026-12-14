const crypto = require("crypto");
const { config } = require("../config");

const DECISIONS = new Set(["approved", "pending", "rejected"]);

/**
 * The Loc ID in the answer, for a register sent without one (§2.6). The backend may name the
 * field tally_loc_id, tally_locid, loc_id or id: the first one holding a positive integer wins.
 */
const LOC_ID_FIELDS = ["tally_loc_id", "tally_locid", "loc_id", "id"];

function answeredLocId(payload) {
  for (const name of LOC_ID_FIELDS) {
    const raw = payload[name];
    if (raw === undefined || raw === null || !/^\d+$/.test(String(raw).trim())) {
      continue;
    }
    const value = Number(raw);
    if (Number.isSafeInteger(value) && value > 0) {
      return value;
    }
  }
  return null;
}

/**
 * Calls the backend's validate API (docs/validate-api.md). Resolves to one of:
 *   { kind: "decision", status, reason_code, message, user_id, org_id, recheckAfterMs }
 *   { kind: "token", reason_code }            401: the agent must renew its token
 *   { kind: "unavailable", reason }           5xx, timeout, network, bad answer: grace rules apply
 *   { kind: "refused", httpStatus, reason_code }   400/403: a configuration problem, not a decision
 * Every result also carries `backend`: what the backend said, for agent_events and the log
 * (request_id, http_status, reason_code, message; never the token).
 */
const TOKEN_LIKE = /(Bearer\s+)?[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;

/** A short, token-free summary of the backend's answer. */
function describeAnswer(requestId, response, payload, text) {
  const summary = { request_id: requestId, http_status: response ? response.status : null };
  if (payload && typeof payload === "object") {
    if (payload.reason_code) summary.reason_code = String(payload.reason_code).slice(0, 60);
    const message = payload.message ?? payload.error ?? payload.errors;
    if (message !== undefined) {
      summary.message = (typeof message === "string" ? message : JSON.stringify(message)).replace(TOKEN_LIKE, "[token]").slice(0, 300);
    }
    summary.fields = Object.keys(payload).slice(0, 20);
  } else if (text) {
    summary.body = String(text).replace(TOKEN_LIKE, "[token]").slice(0, 300);
  }
  return summary;
}

async function validateWithBackend({ requestType, token, register, previousMachineId = null, agentIp }) {
  if (!config.backendValidateUrl) {
    return { kind: "unavailable", reason: "BACKEND_VALIDATE_URL not set" };
  }

  const body = {
    request_type: requestType,
    tally_loc_id: register.tally_loc_id,
    tally_serial_no: register.tally_serial_no,
    tally_account_id: register.tally_account_id ?? null,
    tally_port: register.tally_port,
    username: register.username,
    device: register.device,
    previous_machine_id: previousMachineId,
    agent_ip: agentIp || null
  };

  const requestId = crypto.randomUUID();
  let response;
  try {
    response = await fetch(config.backendValidateUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Relay-Key": config.relayKey,
        "X-Request-Id": requestId,
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.backendTimeoutMs)
    });
  } catch (error) {
    return {
      kind: "unavailable",
      reason: error.name === "TimeoutError" ? "timeout" : error.message,
      backend: describeAnswer(requestId, null, null, null)
    };
  }

  let text = "";
  let payload = null;
  try {
    text = await response.text();
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  const backend = describeAnswer(requestId, response, payload, text);

  if (response.status === 401) {
    return { kind: "token", reason_code: payload?.reason_code || "TOKEN_INVALID", backend };
  }

  if (response.status >= 500) {
    return { kind: "unavailable", reason: `HTTP ${response.status}`, backend };
  }

  if (response.status !== 200) {
    return { kind: "refused", httpStatus: response.status, reason_code: payload?.reason_code || null, backend };
  }

  if (!payload || !DECISIONS.has(payload.status)) {
    return { kind: "unavailable", reason: "answer without a valid status", backend };
  }

  const recheckSeconds = Number(payload.recheck_after_seconds);
  return {
    kind: "decision",
    backend,
    tally_loc_id: answeredLocId(payload),
    status: payload.status,
    reason_code: payload.reason_code || null,
    message: payload.message || null,
    user_id: Number.isFinite(Number(payload.user_id)) ? Number(payload.user_id) : null,
    org_id: Number.isFinite(Number(payload.org_id)) ? Number(payload.org_id) : null,
    recheckAfterMs: (Number.isFinite(recheckSeconds) && recheckSeconds > 0 ? recheckSeconds : 86400) * 1000
  };
}

module.exports = {
  validateWithBackend
};

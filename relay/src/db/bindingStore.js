const { query } = require("./database");
const { logger } = require("../utils/logger");

// agent_bindings: one row per Tally Loc ID (docs/relay-protocol.md §7).

async function getBinding(locId) {
  const rows = await query("SELECT * FROM agent_bindings WHERE tally_loc_id = ?", [locId]);
  return rows[0] || null;
}

function deviceColumns(register) {
  const device = register.device || {};
  return {
    machine_id: device.machine_id,
    install_id: device.install_id,
    mac: device.mac || null,
    tally_serial_no: register.tally_serial_no || null,
    tally_account_id: register.tally_account_id || null,
    username: register.username || null,
    hostname: device.hostname || null,
    os: device.os || null,
    device_type: device.device_type || null,
    agent_version: device.agent_version || null
  };
}

/** Writes the backend's decision. An approval also (re)binds the Loc ID to this machine. */
async function saveDecision(locId, register, decision, ip) {
  const now = new Date();
  const columns = {
    status: decision.status,
    reason_code: decision.reason_code || null,
    message: decision.message ? String(decision.message).slice(0, 500) : null,
    ...deviceColumns(register),
    user_id: decision.user_id ?? null,
    org_id: decision.org_id ?? null,
    approved_at: decision.status === "approved" ? now : null,
    recheck_due_at: decision.status === "approved" ? new Date(now.getTime() + decision.recheckAfterMs) : null,
    grace_until: null,
    last_validated_at: now,
    last_ip: ip || null
  };

  // A pending or rejected answer must not move an existing approved binding to another machine.
  const existing = await getBinding(locId);
  if (existing && existing.status === "approved" && decision.status !== "approved" && existing.machine_id !== columns.machine_id) {
    logger.warn("Not overwriting approved binding with a decision for another machine", { locId, status: decision.status });
    return existing;
  }

  const names = Object.keys(columns);
  await query(
    `INSERT INTO agent_bindings (tally_loc_id, ${names.join(", ")}) VALUES (?, ${names.map(() => "?").join(", ")})
     ON DUPLICATE KEY UPDATE ${names.map((name) => `${name} = VALUES(${name})`).join(", ")}`,
    [locId, ...names.map((name) => columns[name])]
  );
  return getBinding(locId);
}

async function markConnected(locId, register, ip) {
  const device = register.device || {};
  await query(
    `UPDATE agent_bindings SET last_connected_at = ?, last_ip = ?, mac = ?, install_id = ?, hostname = ?, os = ?,
       device_type = ?, agent_version = ?, username = ?, tally_account_id = COALESCE(?, tally_account_id)
     WHERE tally_loc_id = ?`,
    [new Date(), ip || null, device.mac || null, device.install_id, device.hostname || null, device.os || null,
      device.device_type || null, device.agent_version || null, register.username || null,
      register.tally_account_id || null, locId]
  );
}

async function extendApproval(locId, decision) {
  const now = new Date();
  await query(
    `UPDATE agent_bindings SET status = 'approved', reason_code = NULL, message = ?, user_id = COALESCE(?, user_id),
       org_id = COALESCE(?, org_id), recheck_due_at = ?, grace_until = NULL, last_validated_at = ? WHERE tally_loc_id = ?`,
    [decision.message || null, decision.user_id ?? null, decision.org_id ?? null,
      new Date(now.getTime() + decision.recheckAfterMs), now, locId]
  );
}

async function setGraceUntil(locId, graceUntil) {
  await query("UPDATE agent_bindings SET grace_until = ? WHERE tally_loc_id = ?", [graceUntil, locId]);
}

async function setStatus(locId, status, reasonCode, message) {
  const result = await query(
    "UPDATE agent_bindings SET status = ?, reason_code = ?, message = ?, recheck_due_at = NULL, grace_until = NULL WHERE tally_loc_id = ?",
    [status, reasonCode || null, message || null, locId]
  );
  return result.affectedRows > 0;
}

async function deleteBinding(locId) {
  const result = await query("DELETE FROM agent_bindings WHERE tally_loc_id = ?", [locId]);
  return result.affectedRows > 0;
}

module.exports = {
  getBinding,
  saveDecision,
  markConnected,
  extendApproval,
  setGraceUntil,
  setStatus,
  deleteBinding
};

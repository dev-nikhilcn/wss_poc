const { query } = require("./database");
const { config } = require("../config");
const { logger } = require("../utils/logger");

// Audit writes never block or break a connection: failures are logged and dropped.

function recordEvent(locId, event, { machineId = null, installId = null, ip = null, detail = null } = {}) {
  query(
    "INSERT INTO agent_events (tally_loc_id, event, machine_id, install_id, ip, detail) VALUES (?, ?, ?, ?, ?, ?)",
    [locId ?? null, event, machineId, installId, ip, detail ? JSON.stringify(detail) : null]
  ).catch((error) => logger.warn("Audit event not saved", { event, message: error.message }));
}

function recordRequest(entry) {
  query(
    `INSERT INTO request_log (request_id, tally_loc_id, method, path, status, source, bytes, duration_ms, requested_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [entry.requestId, entry.locId, entry.method, String(entry.path).slice(0, 200), entry.status ?? null,
      entry.source || null, entry.bytes ?? null, entry.durationMs ?? null, entry.requestedBy ?? null]
  ).catch((error) => logger.warn("Request log not saved", { message: error.message }));
}

async function purgeOldRows() {
  try {
    await query("DELETE FROM agent_events WHERE created_at < (UTC_TIMESTAMP(3) - INTERVAL ? DAY)", [config.eventRetentionDays]);
    await query("DELETE FROM request_log WHERE created_at < (UTC_TIMESTAMP(3) - INTERVAL ? DAY)", [config.requestLogRetentionDays]);
  } catch (error) {
    logger.warn("Retention clean-up failed", { message: error.message });
  }
}

module.exports = {
  recordEvent,
  recordRequest,
  purgeOldRows
};

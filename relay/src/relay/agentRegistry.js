// Live agent connections, one per Tally Loc ID. Memory only: one relay process (PM2 fork mode, 1 instance).
const agents = new Map();

function register(locId, entry) {
  agents.set(locId, entry);
  return entry;
}

function get(locId) {
  return agents.get(locId) || null;
}

function isLive(entry) {
  return Boolean(entry && entry.socket && entry.socket.readyState === 1);
}

/** Removes the entry only if it still belongs to this socket (a newer connection may have replaced it). */
function unregister(locId, socket) {
  const entry = agents.get(locId);
  if (!entry || (socket && entry.socket !== socket)) {
    return false;
  }
  agents.delete(locId);
  return true;
}

function allEntries() {
  return Array.from(agents.values());
}

function describe(entry) {
  const device = entry.register.device || {};
  return {
    loc_id: entry.locId,
    status: isLive(entry) ? "connected" : "closing",
    session_id: entry.sessionId,
    connected_at: entry.connectedAt,
    last_seen_at: entry.lastSeenAt,
    hostname: device.hostname || null,
    windows_user: device.windows_user || null,
    device_type: device.device_type || null,
    agent_version: device.agent_version || null,
    tally_serial_no: entry.register.tally_serial_no || null,
    tally_online: entry.agentStatus?.tally_online ?? null,
    active_job: entry.agentStatus?.active_job ?? null,
    inflight: entry.inflight.size,
    streams: entry.streams,
    approved_until: entry.recheckDueAt ? new Date(entry.recheckDueAt).toISOString() : null,
    grace_until: entry.graceUntil ? new Date(entry.graceUntil).toISOString() : null
  };
}

function list() {
  return allEntries().map(describe);
}

function inflightTotal() {
  let total = 0;
  for (const entry of agents.values()) {
    total += entry.inflight.size;
  }
  return total;
}

module.exports = {
  register,
  get,
  isLive,
  unregister,
  allEntries,
  describe,
  list,
  inflightTotal
};

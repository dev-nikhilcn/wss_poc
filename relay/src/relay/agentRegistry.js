const agents = new Map();

function register(agentId, socket, meta = {}) {
  const existing = agents.get(agentId);
  if (existing && existing.socket !== socket && existing.socket.readyState === 1) {
    try {
      existing.socket.close(4000, "replaced_by_new_connection");
    } catch {
      // ignore
    }
  }

  const entry = {
    agentId,
    socket,
    connectedAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    missedHeartbeats: 0,
    meta
  };
  agents.set(agentId, entry);
  return entry;
}

function touch(agentId) {
  const entry = agents.get(agentId);
  if (!entry) {
    return null;
  }
  entry.lastSeenAt = new Date().toISOString();
  entry.missedHeartbeats = 0;
  return entry;
}

function unregister(agentId, socket) {
  const entry = agents.get(agentId);
  if (!entry) {
    return false;
  }
  if (socket && entry.socket !== socket) {
    return false;
  }
  agents.delete(agentId);
  return true;
}

function get(agentId) {
  return agents.get(agentId) || null;
}

function list() {
  return Array.from(agents.values()).map((entry) => ({
    agentId: entry.agentId,
    connectedAt: entry.connectedAt,
    lastSeenAt: entry.lastSeenAt,
    missedHeartbeats: entry.missedHeartbeats,
    online: entry.socket && entry.socket.readyState === 1,
    meta: entry.meta || {}
  }));
}

function allEntries() {
  return Array.from(agents.values());
}

module.exports = {
  register,
  touch,
  unregister,
  get,
  list,
  allEntries
};

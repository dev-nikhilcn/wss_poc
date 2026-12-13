// Small helpers for writing to an agent socket.

function sendJson(socket, payload) {
  if (!socket || socket.readyState !== 1) {
    return false;
  }
  socket.send(JSON.stringify(payload));
  return true;
}

/** Sends a final register_result (if given) and closes with a protocol close code (§2.5). */
function closeWith(socket, code, reason, result = null) {
  if (!socket || socket.readyState > 1) {
    return;
  }
  if (result) {
    sendJson(socket, { type: "register_result", ...result });
  }
  // Close reasons are limited to 123 bytes.
  socket.close(code, String(reason || "").slice(0, 120));
}

const CLOSE = {
  NORMAL: 1000,
  GOING_AWAY: 1001,
  TOKEN: 4001,
  HEARTBEAT: 4002,
  DEVICE_MISMATCH: 4004,
  ALREADY_CONNECTED: 4005,
  REJECTED: 4006,
  PENDING: 4007,
  REGISTER_INVALID: 4008,
  REVOKED: 4009,
  PROTOCOL: 4010,
  REPLACED: 4011,
  BACKEND_UNAVAILABLE: 4012
};

module.exports = {
  sendJson,
  closeWith,
  CLOSE
};

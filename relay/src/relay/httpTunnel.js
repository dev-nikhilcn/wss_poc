const crypto = require("crypto");
const { config } = require("../config");
const { logger } = require("../utils/logger");
const registry = require("./agentRegistry");
const { sendJson } = require("./socketIo");
const { relayError } = require("../security/access");
const { recordRequest } = require("../db/auditLog");

// docs/relay-protocol.md §5.4: the engine routes the backend may call. Exact paths.
const ALLOWLIST = [
  ["GET", "/download", { stream: true }],
  ["GET", "/download-stream", { stream: true }],
  ["GET", "/sync/status"],
  ["GET", "/sync/changes"],
  ["GET", "/sync/update", { stream: true }],
  ["GET", "/sync/patches"],
  ["GET", /^\/sync\/patches\/[1-9]\d{0,15}$/, { stream: true }],
  ["POST", "/query"],
  ["POST", "/create_view"],
  ["POST", "/others-data"],
  ["GET", "/ui/sync-config"],
  ["POST", "/ui/sync-start"],
  ["POST", "/download/global"],
  ["GET", "/download/global/status"],
  ["GET", "/download/job-status"],
  ["GET", "/sync/companies/download-status"],
  ["GET", "/status"],
  ["GET", "/health"],
  ["POST", "/tally"],
  ["GET", "/tally/status"]
];

const FORWARDED_REQUEST_HEADERS = ["content-type", "accept", "accept-encoding"];
const PASSED_RESPONSE_HEADERS = /^(content-type|content-length|content-disposition|retry-after|x-database-[\w-]+|x-sync-[\w-]+|x-schema-version)$/i;
const FRAME_BODY_CHUNK = 0x01;
const FRAME_HEADER_BYTES = 17;

// request_id -> pending request (one map for the whole relay; request ids are UUIDs).
const pending = new Map();

function findRoute(method, path) {
  for (const [routeMethod, routePath, options = {}] of ALLOWLIST) {
    if (routeMethod !== method) {
      continue;
    }
    if (typeof routePath === "string" ? routePath === path : routePath.test(path)) {
      return { stream: Boolean(options.stream) };
    }
  }
  return null;
}

function uuidToBytes(id) {
  return Buffer.from(id.replace(/-/g, ""), "hex");
}

function bytesToUuid(buffer) {
  const hex = buffer.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("Body too large"), { code: "BODY_TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    let ended = false;
    req.on("end", () => {
      ended = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
    // The caller went away before sending its whole body: free the slot.
    req.on("close", () => {
      if (!ended) {
        reject(Object.assign(new Error("Caller closed the request"), { code: "CLIENT_CLOSED" }));
      }
    });
  });
}

function encodeBody(buffer, contentType) {
  if (!buffer.length) {
    return { body_encoding: null, body: null };
  }
  const textual = /json|text|xml|x-www-form-urlencoded/i.test(String(contentType || ""));
  return textual
    ? { body_encoding: "utf8", body: buffer.toString("utf8") }
    : { body_encoding: "base64", body: buffer.toString("base64") };
}

function applyResponseHeaders(res, request, status, headers) {
  for (const [name, value] of Object.entries(headers || {})) {
    if (PASSED_RESPONSE_HEADERS.test(name) && value != null) {
      res.setHeader(name, String(value));
    }
  }
  res.setHeader("X-Relay-Source", "agent");
  res.setHeader("X-Relay-Request-Id", request.requestId);
  res.statusCode = Number.isInteger(status) && status >= 100 && status < 600 ? status : 502;
}

function finish(request, { status = null, source = null, error = null } = {}) {
  if (request.done) {
    return;
  }
  request.done = true;
  clearTimeout(request.startTimer);
  clearTimeout(request.idleTimer);
  pending.delete(request.requestId);

  // The entry the request was counted on (a reconnect creates a new entry with its own counters).
  const entry = request.entry;
  entry.inflight.delete(request.requestId);
  if (request.streaming || request.reservedStream) {
    entry.streams = Math.max(0, entry.streams - 1);
  }

  recordRequest({
    requestId: request.requestId,
    locId: request.locId,
    method: request.method,
    path: request.path,
    status: status ?? request.res.statusCode,
    source,
    bytes: request.bytes,
    durationMs: Date.now() - request.startedAt,
    requestedBy: request.requestedBy
  });

  if (error) {
    logger.warn("Tunnel request ended with error", { locId: request.locId, path: request.path, requestId: request.requestId, error });
  }
}

function cancelOnAgent(request, reason) {
  const entry = registry.get(request.locId);
  if (entry && entry.socket === request.socket) {
    sendJson(entry.socket, { type: "http_cancel", request_id: request.requestId, reason });
  }
}

function failBeforeStart(request, status, code, message, extraHeaders) {
  if (!request.res.headersSent) {
    relayError(request.res, status, code, message, { "X-Relay-Request-Id": request.requestId, ...extraHeaders });
  } else {
    request.res.destroy();
  }
  finish(request, { status, source: "relay", error: code });
}

function armIdleTimer(request) {
  clearTimeout(request.idleTimer);
  request.idleTimer = setTimeout(() => {
    cancelOnAgent(request, "idle_timeout");
    request.res.destroy(new Error("stream idle timeout"));
    finish(request, { source: "agent", error: "STREAM_IDLE_TIMEOUT" });
  }, config.streamIdleTimeoutMs);
}

/** Express handler for ANY /agents/:locId/http/* (§5.1). */
async function handleTunnelRequest(req, res) {
  const locId = Number(req.params.locId);
  const path = `/${req.params[0] || ""}`.replace(/\/+$/, "") || "/";
  const method = req.method.toUpperCase();
  const queryIndex = req.originalUrl.indexOf("?");
  const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex + 1) : "";

  if (!Number.isSafeInteger(locId) || locId <= 0) {
    relayError(res, 400, "BAD_LOC_ID", "Location id must be a positive integer");
    return;
  }

  const route = findRoute(method, path);
  if (!route) {
    relayError(res, 403, "PATH_NOT_ALLOWED", `${method} ${path} is not allowed through the relay`);
    return;
  }

  const entry = registry.get(locId);
  if (!registry.isLive(entry)) {
    relayError(res, 404, "AGENT_OFFLINE", `No agent connected for location ${locId}`);
    return;
  }

  if (entry.inflight.size >= config.maxInflightPerAgent || registry.inflightTotal() >= config.maxInflightTotal
      || (route.stream && entry.streams >= config.maxStreamsPerAgent)) {
    relayError(res, 429, "AGENT_BUSY", "The agent is busy; try again shortly", { "Retry-After": "5" });
    return;
  }

  const requestedTimeout = Number(req.headers["x-relay-timeout-ms"]);
  const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.min(requestedTimeout, config.maxRequestTimeoutMs)
    : config.requestTimeoutMs;
  const requestedBy = Number(req.headers["x-request-user"]);

  // Reserve the slot before any await, so simultaneous requests cannot all pass the limit check.
  const request = {
    requestId: crypto.randomUUID(),
    locId,
    entry,
    socket: entry.socket,
    method,
    path,
    res,
    startedAt: Date.now(),
    requestedBy: Number.isSafeInteger(requestedBy) ? requestedBy : null,
    streaming: false,
    reservedStream: route.stream,
    done: false,
    bytes: 0,
    received: 0,
    granted: config.streamInitialCredit,
    owedCredit: 0,
    waitingDrain: false,
    startTimer: null,
    idleTimer: null
  };
  pending.set(request.requestId, request);
  entry.inflight.set(request.requestId, request);
  if (route.stream) {
    entry.streams += 1;
  }

  let body;
  try {
    body = await readRawBody(req, config.maxRequestBodyBytes);
  } catch (error) {
    const tooLarge = error.code === "BODY_TOO_LARGE";
    failBeforeStart(request, tooLarge ? 413 : 400, tooLarge ? "BODY_TOO_LARGE" : "BAD_BODY", error.message);
    return;
  }

  // The agent may have gone while the body was read.
  if (request.done || !registry.isLive(entry) || registry.get(locId) !== entry) {
    if (!request.done) {
      failBeforeStart(request, 502, "AGENT_DISCONNECTED", "The agent disconnected");
    }
    return;
  }

  const headers = {};
  for (const name of FORWARDED_REQUEST_HEADERS) {
    if (req.headers[name]) {
      headers[name] = req.headers[name];
    }
  }

  res.on("close", () => {
    if (!request.done) {
      cancelOnAgent(request, "client_closed");
      finish(request, { source: request.streaming ? "agent" : "relay", error: "CLIENT_CLOSED" });
    }
  });

  request.startTimer = setTimeout(() => {
    cancelOnAgent(request, "timeout");
    failBeforeStart(request, 504, "AGENT_TIMEOUT", `The agent did not answer within ${timeoutMs} ms`);
  }, timeoutMs);

  const sent = sendJson(entry.socket, {
    type: "http_request",
    request_id: request.requestId,
    method,
    path,
    query,
    headers,
    ...encodeBody(body, headers["content-type"]),
    timeout_ms: timeoutMs,
    requested_by: request.requestedBy != null ? { user_id: request.requestedBy } : null
  });

  if (!sent) {
    failBeforeStart(request, 502, "AGENT_DISCONNECTED", "The agent disconnected");
  }
}

function pendingFor(entry, requestId) {
  const request = pending.get(String(requestId || ""));
  // Only the agent the request was sent to may answer it.
  return request && !request.done && request.socket === entry.socket ? request : null;
}

function onHttpResponse(entry, message) {
  const request = pendingFor(entry, message.request_id);
  if (!request || request.streaming) {
    return;
  }
  clearTimeout(request.startTimer);
  const body = message.body == null
    ? Buffer.alloc(0)
    : Buffer.from(String(message.body), message.body_encoding === "base64" ? "base64" : "utf8");
  applyResponseHeaders(request.res, request, message.status, message.headers);
  request.res.removeHeader("content-length");
  request.bytes = body.length;
  request.res.end(body);
  finish(request, { status: request.res.statusCode, source: "agent" });
}

function onHttpResponseStart(entry, message) {
  const request = pendingFor(entry, message.request_id);
  if (!request || request.streaming) {
    return;
  }
  clearTimeout(request.startTimer);
  if (!request.reservedStream) {
    // A non-stream route chose to stream: count it now (limits were checked against the reserve list).
    entry.streams += 1;
  }
  request.streaming = true;
  request.reservedStream = false;
  applyResponseHeaders(request.res, request, message.status, message.headers);
  request.res.flushHeaders();
  armIdleTimer(request);
}

function grantCredit(request) {
  if (request.owedCredit <= 0 || request.waitingDrain) {
    return;
  }
  const bytes = request.owedCredit;
  request.owedCredit = 0;
  request.granted += bytes;
  sendJson(request.socket, { type: "http_credit", request_id: request.requestId, bytes });
}

function onBodyChunk(entry, frame) {
  if (frame.length < FRAME_HEADER_BYTES || frame[0] !== FRAME_BODY_CHUNK) {
    return;
  }
  const request = pendingFor(entry, bytesToUuid(frame.subarray(1, FRAME_HEADER_BYTES)));
  if (!request || !request.streaming) {
    return;
  }
  const payload = frame.subarray(FRAME_HEADER_BYTES);
  request.received += payload.length;

  if (request.received > request.granted) {
    // The agent ignored flow control: stop the stream rather than buffer without limit.
    cancelOnAgent(request, "credit_exceeded");
    request.res.destroy(new Error("agent exceeded flow-control credit"));
    finish(request, { source: "agent", error: "CREDIT_EXCEEDED" });
    return;
  }

  armIdleTimer(request);
  request.bytes += payload.length;
  request.owedCredit += payload.length;
  const flushed = request.res.write(payload);

  if (!flushed) {
    // One drain listener per backpressure episode, however many chunks arrive meanwhile.
    if (request.waitingDrain) {
      return;
    }
    request.waitingDrain = true;
    request.res.once("drain", () => {
      request.waitingDrain = false;
      grantCredit(request);
    });
  } else if (request.owedCredit >= config.streamCreditStep) {
    grantCredit(request);
  }
}

function onHttpResponseEnd(entry, message) {
  const request = pendingFor(entry, message.request_id);
  if (!request || !request.streaming) {
    return;
  }
  if (message.error) {
    // Headers are out: break the connection so the backend never mistakes a short body for a full one.
    request.res.destroy(new Error(String(message.error)));
    finish(request, { source: "agent", error: String(message.error) });
    return;
  }
  request.res.end();
  finish(request, { status: request.res.statusCode, source: "agent" });
}

/** The agent's socket closed: every request still waiting on it fails (§5.5). */
function failAgentRequests(entry) {
  for (const request of Array.from(entry.inflight.values())) {
    if (request.socket !== entry.socket) {
      continue;
    }
    if (request.streaming) {
      request.res.destroy(new Error("agent disconnected"));
      finish(request, { source: "agent", error: "AGENT_DISCONNECTED" });
    } else {
      failBeforeStart(request, 502, "AGENT_DISCONNECTED", "The agent disconnected before answering");
    }
  }
}

function pendingCount() {
  return pending.size;
}

module.exports = {
  handleTunnelRequest,
  onHttpResponse,
  onHttpResponseStart,
  onHttpResponseEnd,
  onBodyChunk,
  failAgentRequests,
  pendingCount,
  uuidToBytes,
  findRoute
};

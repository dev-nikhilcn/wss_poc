const { Readable } = require("stream");
const { config } = require("./config");

// Calls the relay's backend API (docs/relay-protocol.md §6) with the relay key.
// The agent id used by this demo is the agent's Tally Loc ID.
async function relayFetch(pathname, options = {}) {
  const timeoutMs = options.timeoutMs || config.requestTimeoutMs;

  let response;
  try {
    response = await fetch(`${config.relayHttpUrl}${pathname}`, {
      method: options.method || "GET",
      headers: { "X-Relay-Key": config.relayKey, ...(options.headers || {}) },
      body: options.body,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    if (error.name === "TimeoutError") {
      throw Object.assign(new Error(`Relay timeout after ${timeoutMs}ms`), { status: 504, code: "RELAY_TIMEOUT" });
    }
    throw Object.assign(new Error(`Relay unreachable: ${error.message}`), { status: 502, code: "RELAY_UNREACHABLE" });
  }

  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : { ok: response.ok, raw: await response.text() };

  return { status: response.status, payload, source: response.headers.get("x-relay-source") };
}

function agentPath(agentId, path) {
  return `/agents/${encodeURIComponent(agentId)}/http${path}`;
}

function relayFailure(relay, agentId) {
  return {
    status: relay.status,
    payload: { ok: false, agentId, error: relay.payload?.message || relay.payload?.error || "Relay request failed", code: relay.payload?.code || null }
  };
}

function getRelayHealth() {
  return relayFetch("/health");
}

async function listAgents() {
  const relay = await relayFetch("/agents");
  if (relay.status !== 200) {
    return relayFailure(relay, null);
  }
  return {
    status: 200,
    payload: {
      ok: true,
      agents: (relay.payload.agents || []).map((agent) => ({
        agentId: String(agent.loc_id),
        online: agent.status === "connected",
        connectedAt: agent.connected_at,
        lastSeenAt: agent.last_seen_at,
        meta: { hostname: agent.hostname, version: agent.agent_version, tallyOnline: agent.tally_online }
      }))
    }
  };
}

/** POST /tally on the agent: { xml } → { ok, xml, error, duration_ms, tally_url }. */
async function postTally(agentId, xml) {
  const relay = await relayFetch(agentPath(agentId, "/tally"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ xml })
  });
  if (relay.source !== "agent") {
    return relayFailure(relay, agentId);
  }
  const body = relay.payload || {};
  return {
    status: relay.status,
    payload: {
      ok: Boolean(body.ok),
      agentId,
      xml: body.xml || "",
      error: body.error || null,
      durationMs: body.duration_ms ?? null,
      tallyUrl: body.tally_url || null
    }
  };
}

/** GET /tally/status on the agent: { online, tally_url, tally_port, error, duration_ms }. */
async function getTallyStatus(agentId) {
  const relay = await relayFetch(agentPath(agentId, "/tally/status"), { timeoutMs: 20000 });
  if (relay.source !== "agent") {
    return { status: relay.status, payload: { ...relayFailure(relay, agentId).payload, online: false } };
  }
  const body = relay.payload || {};
  return {
    status: relay.status,
    payload: {
      ok: relay.status === 200,
      agentId,
      online: Boolean(body.online),
      tallyUrl: body.tally_url || null,
      tallyPort: body.tally_port || null,
      error: body.error || null,
      durationMs: body.duration_ms ?? null
    }
  };
}

/** GET /agents/{loc_id} on the relay: is the agent connected, and what it last reported. */
async function getAgent(locId) {
  const relay = await relayFetch(`/agents/${encodeURIComponent(locId)}`, { timeoutMs: 10000 });
  if (relay.status !== 200) {
    return relayFailure(relay, String(locId));
  }
  const agent = relay.payload.agent;
  const binding = relay.payload.binding;
  return {
    status: 200,
    payload: {
      ok: true,
      locId: Number(locId),
      online: relay.payload.connected === true,
      agent: agent
        ? {
            hostname: agent.hostname,
            agentVersion: agent.agent_version,
            deviceType: agent.device_type,
            connectedAt: agent.connected_at,
            lastSeenAt: agent.last_seen_at,
            tallyOnline: agent.tally_online,
            activeJob: agent.active_job,
            approvedUntil: agent.approved_until,
            graceUntil: agent.grace_until
          }
        : null,
      approval: binding
        ? { status: binding.status, reasonCode: binding.reason_code, message: binding.message, lastConnectedAt: binding.last_connected_at }
        : null
    }
  };
}

/** A JSON route on the agent (e.g. /sync/status). Relay refusals and agent answers both pass through. */
async function agentJson(locId, path) {
  const relay = await relayFetch(agentPath(locId, path), { timeoutMs: 30000 });
  if (relay.source !== "agent") {
    return relayFailure(relay, String(locId));
  }
  return { status: relay.status, payload: relay.payload };
}

const STREAM_HEADERS = /^(content-type|content-length|content-disposition|retry-after|x-database-.+|x-sync-.+|x-schema-version|x-relay-source)$/i;
const STREAM_START_TIMEOUT_MS = 120000;

/**
 * Streams an agent's reply (the database download or an update bundle) to the browser as it arrives.
 * Only the start is timed out; the browser closing the request cancels the download on the agent.
 */
async function pipeFromAgent(locId, path, req, res) {
  const controller = new AbortController();
  const startTimer = setTimeout(() => controller.abort(new Error("start timeout")), STREAM_START_TIMEOUT_MS);
  const onClientClose = () => {
    if (!res.writableFinished) {
      controller.abort(new Error("client closed"));
    }
  };
  res.on("close", onClientClose);

  let response;
  try {
    response = await fetch(`${config.relayHttpUrl}${agentPath(locId, path)}`, {
      headers: { "X-Relay-Key": config.relayKey, "X-Relay-Timeout-Ms": String(STREAM_START_TIMEOUT_MS) },
      signal: controller.signal
    });
  } catch (error) {
    clearTimeout(startTimer);
    res.off("close", onClientClose);
    if (!res.headersSent && !res.destroyed) {
      const timedOut = String(controller.signal.reason?.message || "") === "start timeout";
      res.status(timedOut ? 504 : 502).json({
        ok: false,
        code: timedOut ? "RELAY_TIMEOUT" : "RELAY_UNREACHABLE",
        error: timedOut ? "The agent did not start sending in time" : "The relay could not be reached"
      });
    }
    return;
  }
  clearTimeout(startTimer);

  res.status(response.status);
  for (const [name, value] of response.headers) {
    if (STREAM_HEADERS.test(name)) {
      res.setHeader(name, value);
    }
  }
  if (!response.body) {
    res.end();
    return;
  }


  const body = Readable.fromWeb(response.body);
  body.on("error", () => {
    // The agent or relay broke off mid-stream: end the browser's connection abruptly, never with a short 200.
    res.destroy();
  });
  body.pipe(res);
}

module.exports = {
  getRelayHealth,
  listAgents,
  postTally,
  getTallyStatus,
  getAgent,
  agentJson,
  pipeFromAgent
};

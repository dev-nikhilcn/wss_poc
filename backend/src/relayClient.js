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

module.exports = {
  getRelayHealth,
  listAgents,
  postTally,
  getTallyStatus
};

const { config } = require("./config");

async function relayFetch(pathname, options = {}) {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || config.requestTimeoutMs;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${config.relayHttpUrl}${pathname}`, {
      method: options.method || "GET",
      headers: options.headers,
      body: options.body,
      signal: controller.signal
    });

    const contentType = response.headers.get("content-type") || "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : { ok: response.ok, raw: await response.text() };

    return {
      status: response.status,
      payload
    };
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error(`Relay timeout after ${timeoutMs}ms`);
      timeoutError.status = 504;
      timeoutError.code = "RELAY_TIMEOUT";
      throw timeoutError;
    }

    const networkError = new Error(`Relay unreachable: ${error.message}`);
    networkError.status = 502;
    networkError.code = "RELAY_UNREACHABLE";
    throw networkError;
  } finally {
    clearTimeout(timer);
  }
}

function getRelayHealth() {
  return relayFetch("/health");
}

function listAgents() {
  return relayFetch("/agents");
}

function postTally(agentId, xml) {
  return relayFetch(`/agents/${encodeURIComponent(agentId)}/tally`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ xml })
  });
}

function getTallyStatus(agentId) {
  return relayFetch(`/agents/${encodeURIComponent(agentId)}/tally-status`, {
    timeoutMs: 20000
  });
}

module.exports = {
  getRelayHealth,
  listAgents,
  postTally,
  getTallyStatus
};

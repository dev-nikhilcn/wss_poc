const { postXmlToTally, checkTallyOnline } = require("./tallyClient");
const { getRuntimeSettings } = require("./runtimeSettings");

function createMessageHandler({ queue, send, onStatus }) {
  async function handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }

    const type = message.type;

    if (type === "ping") {
      send({ type: "pong", ts: Date.now() });
      onStatus?.({ lastPingAt: new Date().toISOString() });
      return;
    }

    if (type === "pong") {
      onStatus?.({ lastPongAt: new Date().toISOString() });
      return;
    }

    if (type === "register_ack") {
      onStatus?.({
        registered: Boolean(message.ok),
        registerError: message.ok ? null : message.error || "register failed"
      });
      return;
    }

    if (type === "tally_status") {
      const requestId = String(message.request_id || "");
      if (!requestId) {
        return;
      }

      const result = await queue.enqueue(() => checkTallyOnline({ timeoutMs: 5000 }));
      const settings = getRuntimeSettings();

      send({
        type: "tally_status_response",
        request_id: requestId,
        ok: true,
        online: Boolean(result.online),
        tally_url: settings.tallyUrl,
        tally_port: settings.tallyPort,
        error: result.error || null,
        duration_ms: result.durationMs
      });

      onStatus?.({
        tallyOnline: Boolean(result.online),
        tallyUrl: settings.tallyUrl,
        lastError: result.online ? null : result.error || null
      });
      return;
    }

    if (type === "tally_request") {
      const requestId = String(message.request_id || "");
      if (!requestId) {
        return;
      }

      onStatus?.({ lastRequestId: requestId, lastRequestAt: new Date().toISOString() });

      const result = await queue.enqueue(() => postXmlToTally(message.xml || ""));

      send({
        type: "tally_response",
        request_id: requestId,
        ok: result.ok,
        xml: result.xml || "",
        error: result.error || null,
        duration_ms: result.durationMs,
        tally_url: result.tallyUrl || getRuntimeSettings().tallyUrl
      });

      onStatus?.({
        lastResponseAt: new Date().toISOString(),
        lastDurationMs: result.durationMs,
        lastError: result.ok ? null : result.error || null,
        tallyUrl: result.tallyUrl || getRuntimeSettings().tallyUrl
      });
    }
  }

  return { handleMessage };
}

module.exports = { createMessageHandler };

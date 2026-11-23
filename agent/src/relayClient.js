const os = require("os");
const WebSocket = require("ws");
const { config } = require("./config");
const { getRuntimeSettings } = require("./runtimeSettings");
const { RequestQueue } = require("./requestQueue");
const { createMessageHandler } = require("./messageHandler");

function jitter(ms) {
  const spread = Math.floor(ms * 0.2);
  return ms + Math.floor(Math.random() * (spread + 1)) - Math.floor(spread / 2);
}

function createRelayClient({ onStatus } = {}) {
  const queue = new RequestQueue();
  let socket = null;
  let pingTimer = null;
  let reconnectTimer = null;
  let stopped = false;
  let attempt = 0;
  let status = {
    connected: false,
    registered: false,
    agentId: config.agentId,
    relayWsUrl: config.relayWsUrl,
    tallyUrl: config.tallyUrl,
    queueSize: 0,
    lastError: null,
    lastPingAt: null,
    lastPongAt: null
  };

  function publish(partial = {}) {
    const runtime = getRuntimeSettings();
    status = {
      ...status,
      ...partial,
      queueSize: queue.size(),
      agentId: config.agentId,
      relayWsUrl: config.relayWsUrl,
      tallyUrl: runtime.tallyUrl,
      tallyPort: runtime.tallyPort,
      tallyHost: runtime.tallyHost
    };
    onStatus?.(status);
  }

  function send(payload) {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    socket.send(JSON.stringify(payload));
    return true;
  }

  const { handleMessage } = createMessageHandler({
    queue,
    send,
    onStatus: (partial) => publish(partial)
  });

  function clearTimers() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect() {
    if (stopped) {
      return;
    }
    clearTimers();
    const delay = jitter(
      Math.min(config.reconnectMaxMs, config.reconnectBaseMs * 2 ** attempt)
    );
    attempt += 1;
    publish({
      connected: false,
      registered: false,
      lastError: `Reconnecting in ${delay}ms (attempt ${attempt})`
    });
    reconnectTimer = setTimeout(connect, delay);
  }

  function connect() {
    if (stopped) {
      return;
    }

    clearTimers();

    try {
      socket = new WebSocket(config.relayWsUrl);
    } catch (error) {
      publish({ connected: false, registered: false, lastError: error.message });
      scheduleReconnect();
      return;
    }

    socket.on("open", () => {
      attempt = 0;
      publish({ connected: true, lastError: null });
      send({
        type: "register",
        agent_id: config.agentId,
        token: config.agentToken,
        hostname: os.hostname(),
        version: config.version
      });

      pingTimer = setInterval(() => {
        const ok = send({ type: "ping", ts: Date.now() });
        if (ok) {
          publish({ lastPingAt: new Date().toISOString() });
        }
      }, config.pingIntervalMs);
      pingTimer.unref?.();
    });

    socket.on("message", (raw) => {
      handleMessage(raw).catch((error) => {
        publish({ lastError: error.message });
      });
    });

    socket.on("close", () => {
      publish({ connected: false, registered: false });
      scheduleReconnect();
    });

    socket.on("error", (error) => {
      publish({ lastError: error.message });
    });
  }

  function start() {
    stopped = false;
    connect();
  }

  function stop() {
    stopped = true;
    clearTimers();
    if (socket) {
      try {
        socket.close();
      } catch {
        // ignore
      }
      socket = null;
    }
    publish({ connected: false, registered: false });
  }

  function getStatus() {
    return { ...status, queueSize: queue.size() };
  }

  return {
    start,
    stop,
    getStatus
  };
}

module.exports = { createRelayClient };

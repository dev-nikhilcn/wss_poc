const fs = require("fs");
const path = require("path");
const { app } = require("electron");
const { config } = require("./config");

function parsePort(value, fallback) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

function parseTallyUrl(url) {
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname || "127.0.0.1",
      port: parsePort(parsed.port, 9000)
    };
  } catch {
    return { host: "127.0.0.1", port: 9000 };
  }
}

function buildTallyUrl(host, port) {
  return `http://${host}:${port}`;
}

function settingsPath() {
  return path.join(app.getPath("userData"), "agent-settings.json");
}

function loadPersisted() {
  try {
    const raw = fs.readFileSync(settingsPath(), "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function savePersisted(data) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(data, null, 2), "utf8");
}

const fromEnv = parseTallyUrl(config.tallyUrl);
let state = {
  tallyHost: fromEnv.host,
  tallyPort: fromEnv.port
};

function initRuntimeSettings() {
  const persisted = loadPersisted();
  if (persisted.tallyHost) {
    state.tallyHost = String(persisted.tallyHost);
  }
  if (persisted.tallyPort != null) {
    state.tallyPort = parsePort(persisted.tallyPort, state.tallyPort);
  }
  syncConfig();
  return getRuntimeSettings();
}

function syncConfig() {
  config.tallyHost = state.tallyHost;
  config.tallyPort = state.tallyPort;
  config.tallyUrl = buildTallyUrl(state.tallyHost, state.tallyPort);
}

function getRuntimeSettings() {
  return {
    tallyHost: state.tallyHost,
    tallyPort: state.tallyPort,
    tallyUrl: buildTallyUrl(state.tallyHost, state.tallyPort)
  };
}

function setTallyPort(portInput) {
  const nextPort = parsePort(portInput, null);
  if (nextPort == null) {
    const error = new Error("Port must be an integer between 1 and 65535");
    error.code = "INVALID_PORT";
    throw error;
  }

  state.tallyPort = nextPort;
  syncConfig();
  savePersisted({
    tallyHost: state.tallyHost,
    tallyPort: state.tallyPort
  });
  return getRuntimeSettings();
}

module.exports = {
  initRuntimeSettings,
  getRuntimeSettings,
  setTallyPort,
  buildTallyUrl,
  parsePort
};

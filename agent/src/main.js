const path = require("path");
const { app, BrowserWindow, ipcMain } = require("electron");
const { config } = require("./config");
const {
  initRuntimeSettings,
  getRuntimeSettings,
  setTallyPort
} = require("./runtimeSettings");
const { checkTallyOnline } = require("./tallyClient");
const { createRelayClient } = require("./relayClient");

let mainWindow = null;
let relayClient = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 540,
    height: 680,
    title: "WSS POC Agent",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
}

function pushStatus(status) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("agent:status", {
      ...status,
      ...getRuntimeSettings()
    });
  }
}

function publicConfig() {
  const runtime = getRuntimeSettings();
  return {
    agentId: config.agentId,
    relayWsUrl: config.relayWsUrl,
    pingIntervalMs: config.pingIntervalMs,
    ...runtime
  };
}

app.whenReady().then(() => {
  initRuntimeSettings();
  createWindow();

  relayClient = createRelayClient({
    onStatus: pushStatus
  });
  relayClient.start();

  ipcMain.handle("agent:get-status", () => ({
    ...relayClient.getStatus(),
    ...getRuntimeSettings()
  }));

  ipcMain.handle("agent:get-config", () => publicConfig());

  ipcMain.handle("agent:set-tally-port", (_event, port) => {
    try {
      const runtime = setTallyPort(port);
      pushStatus({
        ...relayClient.getStatus(),
        ...runtime
      });
      return { ok: true, ...runtime };
    } catch (error) {
      return { ok: false, error: error.message || "Invalid port" };
    }
  });

  ipcMain.handle("agent:test-tally", async () => {
    const result = await checkTallyOnline({ timeoutMs: 5000 });
    pushStatus({
      ...relayClient.getStatus(),
      tallyOnline: result.online,
      lastError: result.online ? null : result.error
    });
    return result;
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  relayClient?.stop();
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  relayClient?.stop();
});

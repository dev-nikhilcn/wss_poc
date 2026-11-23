const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("agentApi", {
  getStatus: () => ipcRenderer.invoke("agent:get-status"),
  getConfig: () => ipcRenderer.invoke("agent:get-config"),
  setTallyPort: (port) => ipcRenderer.invoke("agent:set-tally-port", port),
  testTally: () => ipcRenderer.invoke("agent:test-tally"),
  onStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("agent:status", listener);
    return () => ipcRenderer.removeListener("agent:status", listener);
  }
});

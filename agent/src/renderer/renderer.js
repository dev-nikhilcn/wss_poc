function badge(ok, yesLabel, noLabel) {
  const label = ok ? yesLabel : noLabel;
  const cls = ok ? "on" : "off";
  return `<span class="badge ${cls}">${label}</span>`;
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) {
    el.textContent = value == null || value === "" ? "-" : String(value);
  }
}

function setHtml(id, html) {
  const el = document.getElementById(id);
  if (el) {
    el.innerHTML = html;
  }
}

function setMessage(text, ok) {
  const el = document.getElementById("portMessage");
  if (!el) return;
  el.textContent = text || "";
  el.className = `msg ${ok ? "ok" : "bad"}`;
}

function renderStatus(status) {
  setHtml("connected", badge(Boolean(status.connected), "online", "offline"));
  setHtml("registered", badge(Boolean(status.registered), "yes", "no"));

  if (status.tallyOnline === true || status.tallyOnline === false) {
    setHtml("tallyOnline", badge(Boolean(status.tallyOnline), "online", "offline"));
  } else {
    setText("tallyOnline", "unknown");
  }

  setText("agentId", status.agentId);
  setText("relayWsUrl", status.relayWsUrl);
  setText("tallyUrl", status.tallyUrl);
  setText("tallyUrlPreview", status.tallyUrl);
  setText("queueSize", status.queueSize);
  setText("lastPingAt", status.lastPingAt);
  setText("lastPongAt", status.lastPongAt);
  setText("lastError", status.lastError || status.registerError);

  const portInput = document.getElementById("tallyPort");
  if (portInput && status.tallyPort != null && document.activeElement !== portInput) {
    portInput.value = String(status.tallyPort);
  }
}

async function boot() {
  const config = await window.agentApi.getConfig();
  renderStatus({
    connected: false,
    registered: false,
    ...config,
    queueSize: 0
  });

  const status = await window.agentApi.getStatus();
  renderStatus(status);
  window.agentApi.onStatus(renderStatus);

  document.getElementById("savePortBtn").addEventListener("click", async () => {
    const port = document.getElementById("tallyPort").value;
    const result = await window.agentApi.setTallyPort(port);
    if (!result.ok) {
      setMessage(result.error || "Failed to set port", false);
      return;
    }
    setMessage(`Applied port ${result.tallyPort}`, true);
    renderStatus({ ...(await window.agentApi.getStatus()), ...result });
  });

  document.getElementById("testTallyBtn").addEventListener("click", async () => {
    setMessage("Testing Tally…", true);
    try {
      const result = await window.agentApi.testTally();
      if (result.online) {
        setMessage(`Tally online at ${result.tallyUrl}`, true);
      } else {
        setMessage(result.error || "Tally offline", false);
      }
      renderStatus(await window.agentApi.getStatus());
    } catch (error) {
      setMessage(error.message || "Test failed", false);
    }
  });
}

boot();

export default function AgentStatus({
  health,
  agents,
  selectedAgentId,
  onSelect,
  onRefresh,
  loading
}) {
  const backendOk = Boolean(health?.ok);
  const relayOk = Boolean(health?.relay?.ok);
  const onlineAgents = (agents || []).filter((agent) => agent.online);

  return (
    <section className="panel">
      <h2>Connection status</h2>
      <div className="meta-row">
        <span className={`pill ${backendOk ? "ok" : "bad"}`}>
          Backend <strong>{backendOk ? "up" : "down"}</strong>
        </span>
        <span className={`pill ${relayOk ? "ok" : "bad"}`}>
          Relay <strong>{relayOk ? "up" : "down"}</strong>
        </span>
        <span className="pill">
          Agents online <strong>{onlineAgents.length}</strong>
        </span>
        <button className="secondary" type="button" onClick={onRefresh} disabled={loading}>
          Refresh
        </button>
      </div>

      <div className="agent-list">
        {onlineAgents.length === 0 ? (
          <p className="error-text">No agents online. Start the Electron agent and wait for register.</p>
        ) : (
          onlineAgents.map((agent) => (
            <button
              key={agent.agentId}
              type="button"
              className={`agent-item ${selectedAgentId === agent.agentId ? "active" : ""}`}
              onClick={() => onSelect(agent.agentId)}
            >
              <div className="id">{agent.agentId}</div>
              <div className="sub">
                last seen {agent.lastSeenAt || "-"}
                {agent.meta?.hostname ? ` · ${agent.meta.hostname}` : ""}
              </div>
            </button>
          ))
        )}
      </div>
    </section>
  );
}

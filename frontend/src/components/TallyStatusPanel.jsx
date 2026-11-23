export default function TallyStatusPanel({
  agentId,
  status,
  loading,
  error,
  onRefresh
}) {
  const online = status?.online === true;
  const known = status?.online === true || status?.online === false;

  return (
    <section className="panel">
      <h2>Tally status</h2>
      <div className="meta-row">
        <span className={`pill ${known ? (online ? "ok" : "bad") : ""}`}>
          Tally <strong>{known ? (online ? "online" : "offline") : "unknown"}</strong>
        </span>
        <span className="pill">
          URL <strong>{status?.tallyUrl || "-"}</strong>
        </span>
        <span className="pill">
          Port <strong>{status?.tallyPort || "-"}</strong>
        </span>
        <span className="pill">
          Check <strong>{status?.durationMs != null ? `${status.durationMs} ms` : "-"}</strong>
        </span>
        <button
          className="secondary"
          type="button"
          onClick={onRefresh}
          disabled={!agentId || loading}
        >
          {loading ? "Checking…" : "Refresh status"}
        </button>
      </div>
      {error ? <p className="error-text">{error}</p> : null}
      {!agentId ? <p className="error-text">Select an online agent first.</p> : null}
    </section>
  );
}

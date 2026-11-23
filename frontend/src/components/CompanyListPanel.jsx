export default function CompanyListPanel({
  agentId,
  companies,
  count,
  loading,
  error,
  durationMs,
  onRefresh
}) {
  return (
    <section className="panel">
      <h2>Tally companies</h2>
      <div className="meta-row">
        <span className="pill">
          Count <strong>{count != null ? count : "-"}</strong>
        </span>
        <span className="pill">
          Duration <strong>{durationMs != null ? `${durationMs} ms` : "-"}</strong>
        </span>
        <button
          className="secondary"
          type="button"
          onClick={onRefresh}
          disabled={!agentId || loading}
        >
          {loading ? "Loading…" : "Refresh companies"}
        </button>
      </div>

      {error ? <p className="error-text">{error}</p> : null}

      <div className="agent-list">
        {!agentId ? (
          <p className="error-text">Select an online agent first.</p>
        ) : loading ? (
          <p className="error-text">Fetching company list through relay…</p>
        ) : (companies || []).length === 0 ? (
          <p className="error-text">No companies returned. Check Tally is online and a company is accessible.</p>
        ) : (
          companies.map((company) => (
            <div key={`${company.guid || company.name}`} className="agent-item" style={{ cursor: "default" }}>
              <div className="id">{company.name}</div>
              <div className="sub">
                {company.guid ? `guid ${company.guid}` : "no guid"}
                {company.tallySerialNumber ? ` · serial ${company.tallySerialNumber}` : ""}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

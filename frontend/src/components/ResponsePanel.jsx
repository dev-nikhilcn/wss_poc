export default function ResponsePanel({ result, error }) {
  return (
    <section className="panel">
      <h2>Response</h2>
      <div className="meta-row">
        <span className="pill">
          Duration <strong>{result?.durationMs != null ? `${result.durationMs} ms` : "-"}</strong>
        </span>
        <span className={`pill ${result?.ok ? "ok" : error || result ? "bad" : ""}`}>
          Status <strong>{result?.ok ? "ok" : error || result ? "error" : "-"}</strong>
        </span>
      </div>

      {error ? <p className="error-text">{error}</p> : null}
      {!error && result?.error ? <p className="error-text">{result.error}</p> : null}

      <pre className="pre">{result?.xml || "Send a request to see the Tally XML response."}</pre>
    </section>
  );
}

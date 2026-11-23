export default function RequestPanel({
  agentId,
  xml,
  onXmlChange,
  onSend,
  onLoadSample,
  sending,
  disabled
}) {
  return (
    <section className="panel">
      <h2>Request</h2>
      <label htmlFor="agent-id">Selected agent</label>
      <input id="agent-id" value={agentId || ""} readOnly placeholder="Select an online agent" />

      <div style={{ height: 12 }} />

      <label htmlFor="xml">Tally XML</label>
      <textarea
        id="xml"
        value={xml}
        onChange={(event) => onXmlChange(event.target.value)}
        spellCheck={false}
      />

      <div className="actions">
        <button type="button" onClick={onSend} disabled={disabled || sending}>
          {sending ? "Sending…" : "Send XML"}
        </button>
        <button className="secondary" type="button" onClick={onLoadSample}>
          Load sample
        </button>
      </div>
    </section>
  );
}

import { useEffect, useState } from "react";
import { localDb } from "../localdb/localDb.js";
import { formatNumber } from "../format.js";

const PAGE_SIZES = [25, 50, 100, 200];
const MAX_CELL = 120;

function Cell({ value }) {
  if (value === null || value === undefined) {
    return <span className="null">NULL</span>;
  }
  if (typeof value === "object" && value.blob != null) {
    return <span className="null">[binary, {formatNumber(value.blob)} bytes]</span>;
  }
  const text = String(value);
  if (text.length > MAX_CELL) {
    return <span title={text}>{text.slice(0, MAX_CELL)}…</span>;
  }
  return text;
}

export default function DataViewer({ locId }) {
  const [tables, setTables] = useState(null);
  const [table, setTable] = useState("");
  const [filter, setFilter] = useState("");
  const [pageSize, setPageSize] = useState(50);
  const [pageIndex, setPageIndex] = useState(0);
  const [sort, setSort] = useState({ column: "", desc: false });
  const [page, setPage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [jump, setJump] = useState("");

  useEffect(() => {
    let active = true;
    localDb
      .tables(locId)
      .then((list) => {
        if (!active) return;
        setTables(list);
        const first = list.find((item) => item.name === "voucher") || list.find((item) => item.rowCount > 0) || list[0];
        setTable(first?.name || "");
      })
      .catch((err) => active && setError(err.message));
    return () => {
      active = false;
    };
  }, [locId]);

  useEffect(() => {
    if (!table) {
      setPage(null);
      return;
    }
    let active = true;
    setLoading(true);
    localDb
      .page({ locId, table, offset: pageIndex * pageSize, limit: pageSize, orderBy: sort.column, desc: sort.desc })
      .then((result) => {
        if (!active) return;
        setPage(result);
        setError("");
      })
      .catch((err) => active && setError(err.message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [locId, table, pageIndex, pageSize, sort]);

  function chooseTable(name) {
    setTable(name);
    setPageIndex(0);
    setSort({ column: "", desc: false });
  }

  function toggleSort(column) {
    setPageIndex(0);
    setSort((current) => (current.column === column ? (current.desc ? { column: "", desc: false } : { column, desc: true }) : { column, desc: false }));
  }

  const total = page?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const visibleTables = (tables || []).filter((item) => item.name.toLowerCase().includes(filter.toLowerCase()));

  function goTo(index) {
    setPageIndex(Math.min(Math.max(index, 0), pageCount - 1));
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Data</h2>
        {tables ? <span className="muted small-text">{tables.length} tables</span> : null}
      </div>
      {error ? <p className="error-text">{error}</p> : null}
      <div className="viewer">
        <div className="table-list">
          <input placeholder="Find a table" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <div className="table-items">
            {visibleTables.map((item) => (
              <button
                key={item.name}
                type="button"
                className={`table-item ${table === item.name ? "active" : ""}`}
                onClick={() => chooseTable(item.name)}
              >
                <span className="name">{item.name}</span>
                <span className="count">{formatNumber(item.rowCount)}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="table-view">
          {page ? (
            <>
              <div className="grid-scroll">
                <table className="data-grid">
                  <thead>
                    <tr>
                      <th className="rownum">#</th>
                      {page.columns.map((column) => (
                        <th key={column} onClick={() => toggleSort(column)} title="Sort">
                          {column}
                          {sort.column === column ? (sort.desc ? " ▼" : " ▲") : ""}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {page.rows.map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        <td className="rownum">{formatNumber(page.offset + rowIndex + 1)}</td>
                        {row.map((value, columnIndex) => (
                          <td key={columnIndex}>
                            <Cell value={value} />
                          </td>
                        ))}
                      </tr>
                    ))}
                    {!page.rows.length ? (
                      <tr>
                        <td className="muted" colSpan={page.columns.length + 1}>
                          No rows
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>

              <div className="pager">
                <span className="muted small-text">
                  {total ? `Rows ${formatNumber(page.offset + 1)}–${formatNumber(page.offset + page.rows.length)} of ${formatNumber(total)}` : "0 rows"}
                  {loading ? " · loading…" : ""}
                </span>
                <div className="pager-buttons">
                  <label className="inline">
                    Rows per page
                    <select
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setPageIndex(0);
                      }}
                    >
                      {PAGE_SIZES.map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button className="secondary small" type="button" onClick={() => goTo(0)} disabled={pageIndex === 0}>
                    « First
                  </button>
                  <button className="secondary small" type="button" onClick={() => goTo(pageIndex - 1)} disabled={pageIndex === 0}>
                    ‹ Prev
                  </button>
                  <form
                    className="jump"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const number = Number(jump);
                      if (Number.isFinite(number)) goTo(number - 1);
                      setJump("");
                    }}
                  >
                    <input value={jump} onChange={(e) => setJump(e.target.value)} placeholder={String(pageIndex + 1)} inputMode="numeric" />
                    <span className="muted small-text">of {formatNumber(pageCount)}</span>
                  </form>
                  <button className="secondary small" type="button" onClick={() => goTo(pageIndex + 1)} disabled={pageIndex >= pageCount - 1}>
                    Next ›
                  </button>
                  <button className="secondary small" type="button" onClick={() => goTo(pageCount - 1)} disabled={pageIndex >= pageCount - 1}>
                    Last »
                  </button>
                </div>
              </div>
            </>
          ) : (
            <p className="muted">{tables && !tables.length ? "The database has no tables." : "Loading…"}</p>
          )}
        </div>
      </div>
    </section>
  );
}

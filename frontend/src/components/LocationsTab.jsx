import { useCallback, useEffect, useState } from "react";
import { fetchMyLocations } from "../api.js";
import { isSupported, localDb } from "../localdb/localDb.js";
import { formatBytes } from "../format.js";
import LocationDetail from "./LocationDetail.jsx";

const REFRESH_MS = 10000;

export default function LocationsTab() {
  const [locations, setLocations] = useState([]);
  const [relayOk, setRelayOk] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(null);
  const [localCopies, setLocalCopies] = useState(new Map());
  const [storage, setStorage] = useState(null);
  const [clearing, setClearing] = useState(false);
  const supported = isSupported();

  const refreshLocations = useCallback(async () => {
    try {
      const { data } = await fetchMyLocations();
      if (!data.ok) {
        setError(data.error || "Could not load your locations");
        return;
      }
      setError("");
      setRelayOk(data.relayOk !== false);
      setLocations(data.locations);
      setSelected((current) => current ?? data.locations.find((item) => item.agentOnline)?.locId ?? data.locations[0]?.locId ?? null);
    } catch {
      setError("The backend could not be reached");
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshLocal = useCallback(async () => {
    if (!supported) {
      return;
    }
    try {
      const [list, estimate] = await Promise.all([localDb.list(), localDb.storage()]);
      setLocalCopies(new Map(list.map((item) => [item.locId, item])));
      setStorage(estimate);
    } catch {
      // shown in the location's own panel
    }
  }, [supported]);

  useEffect(() => {
    refreshLocations();
    refreshLocal();
    const timer = setInterval(refreshLocations, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshLocations, refreshLocal]);

  async function handleClearAll() {
    if (!window.confirm("Delete every location's database from this browser? The agents are not affected.")) {
      return;
    }
    setClearing(true);
    try {
      await localDb.clearAll();
    } catch (err) {
      window.alert(err.message);
    } finally {
      setClearing(false);
      refreshLocal();
    }
  }

  const selectedLocation = locations.find((item) => item.locId === selected) || null;

  return (
    <div className="locations-layout">
      <aside className="panel location-list">
        <div className="panel-head">
          <h2>My locations</h2>
          <button className="secondary small" type="button" onClick={refreshLocations}>
            Refresh
          </button>
        </div>
        {!relayOk ? <p className="error-text">The relay is not answering: agent status is unknown.</p> : null}
        {error ? <p className="error-text">{error}</p> : null}
        {loading ? <p className="muted">Loading…</p> : null}
        {!loading && !locations.length && !error ? <p className="muted">No locations in your account.</p> : null}
        <div className="agent-list tall">
          {locations.map((location) => {
            const local = localCopies.get(location.locId);
            return (
              <button
                key={location.locId}
                type="button"
                className={`agent-item ${selected === location.locId ? "active" : ""}`}
                onClick={() => setSelected(location.locId)}
              >
                <div className="id">
                  <span className={`dot ${location.agentOnline ? "on" : "off"}`} />
                  {location.name}
                </div>
                <div className="sub">
                  Loc ID {location.locId} · agent {location.agentOnline ? "online" : "offline"}
                  {location.agentOnline && location.tallyOnline != null ? ` · Tally ${location.tallyOnline ? "online" : "offline"}` : ""}
                </div>
                {local ? <div className="sub">Local copy v{local.syncVersion} · {formatBytes(local.sizeBytes)}</div> : null}
              </button>
            );
          })}
        </div>
        {supported ? (
          <div className="storage-box">
            <div className="muted small-text">
              Browser storage used: {storage ? `${formatBytes(storage.usage)} of ${formatBytes(storage.quota)}` : "-"}
            </div>
            <button className="danger small" type="button" onClick={handleClearAll} disabled={clearing || !localCopies.size}>
              {clearing ? "Clearing…" : "Clear all local data"}
            </button>
          </div>
        ) : null}
      </aside>

      <section className="location-main">
        {!supported ? (
          <div className="panel">
            <p className="error-text">This browser cannot store databases (OPFS). Use a current Chrome, Edge, Firefox or Safari.</p>
          </div>
        ) : selectedLocation ? (
          <LocationDetail key={selectedLocation.locId} location={selectedLocation} onLocalChanged={refreshLocal} />
        ) : (
          <div className="panel">
            <p className="muted">Choose a location.</p>
          </div>
        )}
      </section>
    </div>
  );
}

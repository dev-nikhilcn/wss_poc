import { useCallback, useEffect, useRef, useState } from "react";
import { downloadUrl, endSession, fetchLocationAgent, fetchLocationSyncStatus, sessionToken, updateUrl } from "../api.js";
import { localDb } from "../localdb/localDb.js";
import { formatBytes, formatNumber, formatTime } from "../format.js";
import DataViewer from "./DataViewer.jsx";

const REFRESH_MS = 10000;

const FULL_DOWNLOAD_REASONS = {
  PATCH_HISTORY_MISSING: "the agent no longer has the changes since your copy",
  SCHEMA_CHANGED: "the agent's database layout changed",
  TOO_MANY_PATCHES: "there are too many changes since your copy"
};

function describeError(error) {
  const code = error.code || "";
  if (code === "AGENT_OFFLINE") return "The agent is offline.";
  if (code === "SYNC_IN_PROGRESS") return "The agent is updating its data right now. Try again shortly.";
  if (code === "UI_DOWNLOAD_IN_PROGRESS") return "Another download from this agent is running. Try again after it finishes.";
  if (code === "AGENT_BUSY" || error.status === 429) return "The agent is busy with other requests. Try again in a few seconds.";
  if (code === "AGENT_TIMEOUT") return "The agent did not answer in time.";
  if (code === "AGENT_DISCONNECTED") return "The agent disconnected during the request.";
  if (code === "CANCELLED") return "Cancelled.";
  return error.message || "Something went wrong.";
}

function JobProgress({ job }) {
  if (!job) {
    return null;
  }
  const p = job.progress || {};
  if (job.kind === "download") {
    const percent = p.totalBytes ? Math.min(100, Math.round((p.writtenBytes / p.totalBytes) * 100)) : null;
    return (
      <div className="progress-box">
        <div className="progress-label">
          {p.phase === "finishing"
            ? "Finishing…"
            : `Downloading: ${formatBytes(p.writtenBytes || 0)}${p.totalBytes ? ` of ${formatBytes(p.totalBytes)}` : ""} (${formatBytes(p.receivedBytes || 0)} received compressed)`}
        </div>
        <div className="progress">
          <div className={`bar ${percent == null ? "indeterminate" : ""}`} style={percent == null ? undefined : { width: `${percent}%` }} />
        </div>
      </div>
    );
  }
  return (
    <div className="progress-box">
      <div className="progress-label">
        Updating from v{p.since ?? "…"}
        {p.patches ? ` · ${p.patches} patches applied` : ""}
      </div>
      <div className="progress">
        <div className="bar indeterminate" />
      </div>
    </div>
  );
}

export default function LocationDetail({ location, onLocalChanged }) {
  const locId = location.locId;
  const [agent, setAgent] = useState(null);
  const [agentError, setAgentError] = useState("");
  const [agentSync, setAgentSync] = useState(null);
  const [local, setLocal] = useState(null);
  const [localError, setLocalError] = useState("");
  const [job, setJob] = useState(null);
  const [message, setMessage] = useState(null); // { kind: "ok" | "bad" | "info", text }
  const [viewerKey, setViewerKey] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refreshAgent = useCallback(async () => {
    try {
      const { data } = await fetchLocationAgent(locId);
      if (!mounted.current) return;
      if (!data.ok) {
        setAgentError(data.error || "Could not read the agent status");
        setAgent(null);
        return;
      }
      setAgentError("");
      setAgent(data);
      if (data.online) {
        const sync = await fetchLocationSyncStatus(locId);
        if (mounted.current) setAgentSync(sync.status === 200 ? sync.data : null);
      } else {
        setAgentSync(null);
      }
    } catch {
      if (mounted.current) setAgentError("The backend could not be reached");
    }
  }, [locId]);

  const refreshLocal = useCallback(async () => {
    try {
      const status = await localDb.status(locId);
      if (mounted.current) {
        setLocal(status);
        setLocalError("");
      }
    } catch (error) {
      if (mounted.current) setLocalError(error.message);
    }
  }, [locId]);

  useEffect(() => {
    refreshAgent();
    refreshLocal();
    const timer = setInterval(refreshAgent, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshAgent, refreshLocal]);

  function handleJobError(error) {
    if (error.status === 401) {
      endSession(error.message);
      return;
    }
    setMessage({ kind: error.code === "CANCELLED" ? "info" : "bad", text: describeError(error) });
  }

  async function finishJob() {
    setJob(null);
    await refreshLocal();
    setViewerKey((key) => key + 1);
    onLocalChanged();
    refreshAgent();
  }

  async function handleDownload() {
    if (local?.exists && !window.confirm("Replace this browser's copy with a fresh full download?")) {
      return;
    }
    setMessage(null);
    setJob({ kind: "download", progress: { phase: "download", writtenBytes: 0, receivedBytes: 0 } });
    try {
      const result = await localDb.download(locId, downloadUrl(locId), sessionToken(), (progress) => {
        if (mounted.current) setJob({ kind: "download", progress });
      });
      setMessage({ kind: "ok", text: `Downloaded: version ${result.syncVersion}, ${formatBytes(result.sizeBytes)}.` });
    } catch (error) {
      handleJobError(error);
    } finally {
      await finishJob();
    }
  }

  async function handleUpdate() {
    setMessage(null);
    setJob({ kind: "update", progress: { since: local?.syncVersion } });
    try {
      const result = await localDb.update(locId, updateUrl(locId), sessionToken(), (progress) => {
        if (mounted.current) setJob({ kind: "update", progress });
      });
      if (result.result === "upToDate") {
        setMessage({ kind: "ok", text: `Already up to date (version ${result.toVersion}).` });
      } else if (result.result === "updated") {
        const c = result.conflicts;
        const conflictCount = c.data + c.notFound + c.conflict;
        setMessage({
          kind: "ok",
          text: `Updated from version ${result.fromVersion} to ${result.toVersion}: ${result.patches} patches (${formatBytes(result.bytes)} compressed)${conflictCount ? `, ${conflictCount} rows already differed and were taken from the agent` : ""}.`
        });
      } else if (result.result === "fullDownloadNeeded") {
        const reason = FULL_DOWNLOAD_REASONS[result.reason] || result.reason || "the agent asked for it";
        const partly = result.patches ? ` ${result.patches} patches were applied first (now version ${result.toVersion}).` : "";
        setMessage({ kind: "info", text: `A full download is needed: ${reason}.${partly}` });
      }
    } catch (error) {
      handleJobError(error);
    } finally {
      await finishJob();
    }
  }

  async function handleCancel() {
    await localDb.cancel(locId);
  }

  async function handleClear() {
    if (!window.confirm(`Delete ${location.name}'s database from this browser? The agent is not affected.`)) {
      return;
    }
    try {
      await localDb.clear(locId);
      setMessage({ kind: "info", text: "Local copy deleted." });
    } catch (error) {
      setMessage({ kind: "bad", text: error.message });
    }
    await finishJob();
  }

  const online = Boolean(agent?.online);
  const info = agent?.agent;
  const behind = local?.exists && agentSync?.syncVersion != null ? Number(agentSync.syncVersion) - Number(local.syncVersion) : null;

  return (
    <div className="grid">
      <section className="panel">
        <div className="panel-head">
          <h2>
            {location.name} <span className="muted">· Loc ID {locId}</span>
          </h2>
          <button className="secondary small" type="button" onClick={refreshAgent}>
            Refresh
          </button>
        </div>
        {agentError ? <p className="error-text">{agentError}</p> : null}
        <div className="meta-row">
          <span className={`pill ${agent ? (online ? "ok" : "bad") : ""}`}>
            Agent <strong>{agent ? (online ? "online" : "offline") : "…"}</strong>
          </span>
          {online ? (
            <span className={`pill ${info?.tallyOnline === true ? "ok" : info?.tallyOnline === false ? "bad" : ""}`}>
              Tally <strong>{info?.tallyOnline === true ? "online" : info?.tallyOnline === false ? "offline" : "unknown"}</strong>
            </span>
          ) : null}
          {online && info?.activeJob ? (
            <span className="pill">
              Agent job <strong>{info.activeJob.kind === "full" ? "full download from Tally" : info.activeJob.kind === "update" ? "syncing from Tally" : info.activeJob.kind}</strong>
            </span>
          ) : null}
          {agentSync?.syncVersion != null ? (
            <span className="pill">
              Agent data version <strong>{agentSync.syncVersion}</strong>
            </span>
          ) : null}
          {agentSync?.dbSourceBytes != null ? (
            <span className="pill">
              Agent database <strong>{formatBytes(agentSync.dbSourceBytes)}</strong>
            </span>
          ) : null}
        </div>
        {info ? (
          <div className="kv">
            <div>Computer</div>
            <div>{info.hostname || "-"}</div>
            <div>Agent version</div>
            <div>{info.agentVersion || "-"}</div>
            <div>Connected since</div>
            <div>{formatTime(info.connectedAt)}</div>
            <div>Approved until</div>
            <div>{formatTime(info.approvedUntil)}</div>
          </div>
        ) : agent?.approval ? (
          <p className="muted">
            Last connected {formatTime(agent.approval.lastConnectedAt)}
            {agent.approval.status && agent.approval.status !== "approved" ? ` · approval ${agent.approval.status}` : ""}
            {agent.approval.message ? ` · ${agent.approval.message}` : ""}
          </p>
        ) : agent ? (
          <p className="muted">This location's agent has never connected to the relay.</p>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Database in this browser</h2>
        </div>
        {localError ? <p className="error-text">{localError}</p> : null}
        <div className="meta-row">
          {local?.exists ? (
            <>
              <span className="pill ok">
                Version <strong>{local.syncVersion}</strong>
              </span>
              <span className="pill">
                Size <strong>{formatBytes(local.sizeBytes)}</strong>
              </span>
              <span className="pill">
                Downloaded <strong>{formatTime(local.downloadedAt)}</strong>
              </span>
              <span className="pill">
                Last update <strong>{formatTime(local.updatedAt)}</strong>
              </span>
              {behind != null ? (
                <span className={`pill ${behind > 0 ? "bad" : "ok"}`}>
                  <strong>{behind > 0 ? `${formatNumber(behind)} versions behind` : "Up to date"}</strong>
                </span>
              ) : null}
            </>
          ) : local ? (
            <span className="pill">
              <strong>No copy yet</strong>
            </span>
          ) : null}
        </div>

        <JobProgress job={job} />
        {message ? <p className={`message ${message.kind}`}>{message.text}</p> : null}

        <div className="actions">
          <button type="button" onClick={handleDownload} disabled={!online || Boolean(job)}>
            Full download
          </button>
          <button type="button" onClick={handleUpdate} disabled={!online || Boolean(job) || !local?.exists}>
            Update
          </button>
          {job ? (
            <button className="secondary" type="button" onClick={handleCancel}>
              Cancel
            </button>
          ) : null}
          <button className="danger" type="button" onClick={handleClear} disabled={Boolean(job) || !local?.exists}>
            Clear this location
          </button>
        </div>
        {!online && agent ? <p className="muted small-text">The agent must be online to download or update.</p> : null}
      </section>

      {local?.exists && !job ? <DataViewer key={`${locId}-${viewerKey}`} locId={locId} /> : null}
    </div>
  );
}

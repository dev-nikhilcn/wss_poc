import { useEffect, useState } from "react";
import AgentStatus from "./components/AgentStatus.jsx";
import CompanyListPanel from "./components/CompanyListPanel.jsx";
import RequestPanel from "./components/RequestPanel.jsx";
import ResponsePanel from "./components/ResponsePanel.jsx";
import TallyStatusPanel from "./components/TallyStatusPanel.jsx";
import {
  SAMPLE_XML,
  fetchAgents,
  fetchCompanies,
  fetchHealth,
  fetchTallyStatus,
  sendTallyXml
} from "./api.js";

export default function App() {
  const [health, setHealth] = useState(null);
  const [agents, setAgents] = useState([]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [xml, setXml] = useState(SAMPLE_XML);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);

  const [tallyStatus, setTallyStatus] = useState(null);
  const [tallyStatusLoading, setTallyStatusLoading] = useState(false);
  const [tallyStatusError, setTallyStatusError] = useState("");

  const [companies, setCompanies] = useState([]);
  const [companyCount, setCompanyCount] = useState(null);
  const [companyDurationMs, setCompanyDurationMs] = useState(null);
  const [companiesLoading, setCompaniesLoading] = useState(false);
  const [companiesError, setCompaniesError] = useState("");

  async function refresh() {
    setLoading(true);
    try {
      const [healthResult, agentsResult] = await Promise.all([fetchHealth(), fetchAgents()]);
      setHealth(healthResult.data);

      const list = agentsResult.data?.agents || [];
      setAgents(list);

      let nextSelected = selectedAgentId;
      if (selectedAgentId && !list.some((agent) => agent.agentId === selectedAgentId && agent.online)) {
        nextSelected = "";
        setSelectedAgentId("");
      }

      if (!nextSelected) {
        const firstOnline = list.find((agent) => agent.online);
        if (firstOnline) {
          nextSelected = firstOnline.agentId;
          setSelectedAgentId(firstOnline.agentId);
        }
      }
    } catch (err) {
      setHealth({ ok: false });
      setAgents([]);
      setError(err.message || "Failed to refresh status");
    } finally {
      setLoading(false);
    }
  }

  async function refreshTallyStatus(agentId = selectedAgentId) {
    if (!agentId) {
      setTallyStatus(null);
      setTallyStatusError("");
      return;
    }

    setTallyStatusLoading(true);
    setTallyStatusError("");
    try {
      const { data } = await fetchTallyStatus(agentId);
      setTallyStatus(data);
      if (!data.ok && data.error) {
        setTallyStatusError(data.error);
      }
    } catch (err) {
      setTallyStatus(null);
      setTallyStatusError(err.message || "Failed to check Tally status");
    } finally {
      setTallyStatusLoading(false);
    }
  }

  async function refreshCompanies(agentId = selectedAgentId) {
    if (!agentId) {
      setCompanies([]);
      setCompanyCount(null);
      setCompanyDurationMs(null);
      setCompaniesError("");
      return;
    }

    setCompaniesLoading(true);
    setCompaniesError("");
    try {
      const { data } = await fetchCompanies(agentId);
      if (!data.ok) {
        setCompanies([]);
        setCompanyCount(0);
        setCompanyDurationMs(data.durationMs ?? null);
        setCompaniesError(data.error || "Failed to load companies");
        return;
      }
      setCompanies(data.companies || []);
      setCompanyCount(data.count ?? (data.companies || []).length);
      setCompanyDurationMs(data.durationMs ?? null);
    } catch (err) {
      setCompanies([]);
      setCompanyCount(null);
      setCompaniesError(err.message || "Failed to load companies");
    } finally {
      setCompaniesLoading(false);
    }
  }

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!selectedAgentId) {
      setTallyStatus(null);
      setCompanies([]);
      setCompanyCount(null);
      setCompaniesError("");
      setTallyStatusError("");
      return;
    }
    refreshTallyStatus(selectedAgentId);
    refreshCompanies(selectedAgentId);
  }, [selectedAgentId]);

  async function handleSend() {
    if (!selectedAgentId) {
      setError("Select an online agent first");
      return;
    }

    setSending(true);
    setError("");
    setResult(null);

    try {
      const { data } = await sendTallyXml(selectedAgentId, xml);
      setResult(data);
      if (!data.ok) {
        setError(data.error || "Request failed");
      }
    } catch (err) {
      setError(err.message || "Request failed");
    } finally {
      setSending(false);
      refresh();
      refreshTallyStatus(selectedAgentId);
    }
  }

  return (
    <div className="app">
      <header>
        <h1>Tally Reverse WebSocket Relay POC</h1>
        <p>UI → backend → relay → Electron agent → local Tally</p>
      </header>

      <div className="grid">
        <AgentStatus
          health={health}
          agents={agents}
          selectedAgentId={selectedAgentId}
          onSelect={setSelectedAgentId}
          onRefresh={refresh}
          loading={loading}
        />

        <TallyStatusPanel
          agentId={selectedAgentId}
          status={tallyStatus}
          loading={tallyStatusLoading}
          error={tallyStatusError}
          onRefresh={() => refreshTallyStatus(selectedAgentId)}
        />

        <CompanyListPanel
          agentId={selectedAgentId}
          companies={companies}
          count={companyCount}
          loading={companiesLoading}
          error={companiesError}
          durationMs={companyDurationMs}
          onRefresh={() => refreshCompanies(selectedAgentId)}
        />

        <div className="grid grid-main">
          <RequestPanel
            agentId={selectedAgentId}
            xml={xml}
            onXmlChange={setXml}
            onSend={handleSend}
            onLoadSample={() => setXml(SAMPLE_XML)}
            sending={sending}
            disabled={!selectedAgentId}
          />
          <ResponsePanel result={result} error={error} />
        </div>
      </div>
    </div>
  );
}

async function parseJson(response) {
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

const API_BASE = String(import.meta.env.VITE_API_BASE || "/api").replace(/\/$/, "");

function apiUrl(path) {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE}${suffix}`;
}

export async function fetchHealth() {
  const response = await fetch(apiUrl("/health"));
  return parseJson(response);
}

export async function fetchAgents() {
  const response = await fetch(apiUrl("/agents"));
  return parseJson(response);
}

export async function fetchTallyStatus(agentId) {
  const response = await fetch(apiUrl(`/agents/${encodeURIComponent(agentId)}/tally-status`));
  return parseJson(response);
}

export async function fetchCompanies(agentId) {
  const response = await fetch(apiUrl(`/agents/${encodeURIComponent(agentId)}/companies`));
  return parseJson(response);
}

export async function sendTallyXml(agentId, xml) {
  const response = await fetch(apiUrl(`/agents/${encodeURIComponent(agentId)}/tally`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ xml })
  });
  return parseJson(response);
}

export { COMPANY_LIST_XML as SAMPLE_XML } from "./companyListXml.js";

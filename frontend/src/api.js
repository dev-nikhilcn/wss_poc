const API_BASE = String(import.meta.env.VITE_API_BASE || "/api").replace(/\/$/, "");
const SESSION_KEY = "wss_poc_session";

function apiUrl(path) {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE}${suffix}`;
}

/** Full URL, for the database worker (a relative URL there would resolve against the worker's own file). */
export function absoluteApiUrl(path) {
  return new URL(apiUrl(path), window.location.href).href;
}

// ---------- session ----------

let onSessionEnded = () => {};

export function setSessionEndedHandler(handler) {
  onSessionEnded = handler;
}

/** For callers outside authFetch (the database worker) that got a 401. */
export function endSession(message) {
  onSessionEnded(message || "Your session has ended. Sign in again.");
}

export function loadSession() {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
  } catch {
    return null;
  }
}

export function saveSession(session) {
  if (session) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } else {
    sessionStorage.removeItem(SESSION_KEY);
  }
}

export function sessionToken() {
  return loadSession()?.token || "";
}

async function parseJson(response) {
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

async function authFetch(path, options = {}) {
  const response = await fetch(apiUrl(path), {
    ...options,
    headers: { ...(options.headers || {}), Authorization: `Bearer ${sessionToken()}` }
  });
  const result = await parseJson(response);
  if (response.status === 401) {
    // The portal no longer accepts the token: sign out; the user signs in again.
    onSessionEnded(result.data?.error || "Your session has ended. Sign in again.");
  }
  return result;
}

export async function login(email, password) {
  const response = await fetch(apiUrl("/auth/login"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  return parseJson(response);
}

// ---------- locations ----------

export function fetchMyLocations() {
  return authFetch("/me/locations");
}

export function fetchLocationAgent(locId) {
  return authFetch(`/locations/${encodeURIComponent(locId)}/agent`);
}

export function fetchLocationSyncStatus(locId) {
  return authFetch(`/locations/${encodeURIComponent(locId)}/sync/status`);
}

export const downloadUrl = (locId) => absoluteApiUrl(`/locations/${encodeURIComponent(locId)}/download`);
export const updateUrl = (locId) => absoluteApiUrl(`/locations/${encodeURIComponent(locId)}/sync/update`);

// ---------- Tally XML tester ----------

export async function fetchHealth() {
  const response = await fetch(apiUrl("/health"));
  return parseJson(response);
}

export function fetchAgents() {
  return authFetch("/agents");
}

export function fetchTallyStatus(agentId) {
  return authFetch(`/agents/${encodeURIComponent(agentId)}/tally-status`);
}

export function fetchCompanies(agentId) {
  return authFetch(`/agents/${encodeURIComponent(agentId)}/companies`);
}

export function sendTallyXml(agentId, xml) {
  return authFetch(`/agents/${encodeURIComponent(agentId)}/tally`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ xml })
  });
}

export { COMPANY_LIST_XML as SAMPLE_XML } from "./companyListXml.js";

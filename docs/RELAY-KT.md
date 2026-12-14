# Datalynkr Agent Relay: Knowledge Transfer

How the desktop agent, the relay, the backend and the browser talk to each other: every connection, message and API, what security is in place, and what the real backend still has to build.

| | |
|---|---|
| **Status** | POC, running on `datalynkr.com` (relay on the dev database) |
| **Code** | repo `wss_poc`: `relay/`, `backend/` (demo wss_backend), `frontend/` (test portal), `poc_agent/` (desktop agent) |
| **Detailed specs** | [relay-protocol.md](relay-protocol.md) (every field and code), [validate-api.md](validate-api.md) (the API the real backend must build) |

This document explains the flows. Where it gives fewer details than the specs, the specs are right.

---

## Contents

1. [The big picture](#1-the-big-picture)
2. [Words used here](#2-words-used-here)
3. [Flow 1: the agent connects and gets approved](#3-flow-1-the-agent-connects-and-gets-approved)
4. [Flow 2: the daily re-check](#4-flow-2-the-daily-re-check)
5. [Flow 3: moving to a new PC ("Use this PC")](#5-flow-3-moving-to-a-new-pc-use-this-pc)
6. [Flow 4: the backend asks the agent something](#6-flow-4-the-backend-asks-the-agent-something)
7. [Flow 5: the browser downloads and updates a database](#7-flow-5-the-browser-downloads-and-updates-a-database)
8. [The agent (poc_agent)](#8-the-agent-poc_agent)
9. [The relay](#9-the-relay)
10. [Relay HTTP API (for the backend)](#10-relay-http-api-for-the-backend)
11. [Validate API (built by the real backend)](#11-validate-api-built-by-the-real-backend)
12. [Test portal API (demo wss_backend)](#12-test-portal-api-demo-wss_backend)
13. [Security: what is in place](#13-security-what-is-in-place)
14. [Security: known gaps and risks](#14-security-known-gaps-and-risks)
15. [What the real backend must build](#15-what-the-real-backend-must-build)
16. [Deployment as it runs today](#16-deployment-as-it-runs-today)
17. [Testing done](#17-testing-done)
18. [Open items](#18-open-items)

---

## 1. The big picture

The customer's PC runs Tally and the Datalynkr agent. The portal needs Tally data from that PC, but the PC is behind the customer's router and cannot be reached from the internet. So **the agent connects out** to the relay over a WebSocket and keeps that connection open. The backend sends its requests to the relay, and the relay passes them down that open connection.

```
 Customer PC                                  datalynkr.com server
┌───────────────────────────┐               ┌──────────────────────────────────────────────┐
│ Tally  ◄── XML ──┐         │               │ Apache (443)                                  │
│                  │         │   wss://      │   /apps/6969/*  ──► Relay 127.0.0.1:6969 (PM2)│
│ Agent (Electron) │         │ ────────────► │                        │      │               │
│  ├ relay client ─┘         │  outbound     │                        │      └─► MySQL       │
│  └ engine 127.0.0.1:5066   │  only         │                        │          (bindings,  │
│     (SQLite DB, sync)      │               │                        │           logs)      │
└───────────────────────────┘               │   http://127.0.0.1:6969 ▲   │ https           │
                                             │                        │   ▼                 │
 Browser (portal / test page)                │   Backend (wss_backend / real backend)       │
 ─── https ─────────────────────────────────►│     /api/...   +  /api/agent-relay/validate  │
                                             └──────────────────────────────────────────────┘
```

| Part | Runs where | Talks to |
|---|---|---|
| **Agent** (`poc_agent`) | Customer PC, Electron app with a tray icon | Relay (`wss://datalynkr.com/apps/6969/ws`), Tally (localhost), its own engine (`127.0.0.1:5066`), portal API |
| **Relay** (`relay/`) | Server, Node under PM2, port 6969 | Agents (WebSocket), backend validate API (HTTPS), MySQL |
| **Backend** (`backend/` for now; later the real Datalynkr backend) | Server | Relay (`http://127.0.0.1:6969`, local only), portal (sign-in, the user's locations) |
| **Browser** (`frontend/` test portal; later the real portal) | User's browser | Backend only, never the relay |

**The relay is a gate and a pipe:**
- **Gate:** it decides which agents may connect (headers, then the backend's approval, then device binding).
- **Pipe:** it carries HTTP-style requests from the backend to the agent and streams the answers back unchanged.

It has no business logic about Tally data.

---

## 2. Words used here

| Word | Meaning |
|---|---|
| **Loc ID** (`tally_loc_id`) | A Tally location in the portal (`/tally/connections/all` → `id`). **One agent per Loc ID.** |
| **Portal token** | The token the portal's `/login` returns. The agent uses it for the relay too, and the relay passes it to the backend to identify the user |
| **Engine** | The sync engine inside the agent (the reference TestingAgent code). It keeps the local SQLite database and serves routes such as `/download-stream`, `/sync/update`, `/query` on `127.0.0.1` |
| **machine_id** | sha256 of Windows' `MachineGuid`: the same PC always gives the same value. **The device binding uses this** |
| **install_id** | A random UUID made once per agent install (and Windows user) |
| **Binding** | The relay's record that a Loc ID is approved for one `machine_id` (MySQL `agent_bindings`) |
| **Relay key** | Shared secret (`RELAY_KEY`) between the relay and the backend, sent as `X-Relay-Key` |
| **Validate API** | `POST /api/agent-relay/validate` on the backend: the relay asks "may this PC serve this Loc ID?" |

---

## 3. Flow 1: the agent connects and gets approved

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent (customer PC)
    participant R as Relay
    participant DB as Relay MySQL
    participant B as Backend (validate API)

    A->>R: WebSocket upgrade wss://…/apps/6969/ws<br/>Authorization: Bearer <portal token><br/>X-Client, X-Device-Type, X-OS, X-Agent-Version,<br/>X-Protocol: 1, User-Agent: DatalynkrAgent/…
    Note over R: Header checks (no Origin, desktop headers,<br/>protocol, token present). Fail = HTTP 4xx, no socket
    R-->>A: 101 Switching Protocols
    A->>R: {"type":"register", tally_loc_id, tally_serial_no,<br/>tally_account_id, tally_port, username, device{…}}
    R->>DB: read binding for this Loc ID
    alt approved binding, same machine, not yet due
        Note over R: accept, no backend call
    else new Loc ID / approval expired / pending / rebind
        R->>B: POST /api/agent-relay/validate<br/>X-Relay-Key, Authorization: Bearer <token>
        B-->>R: 200 {status: approved | pending | rejected, reason_code, message,<br/>user_id, org_id, recheck_after_seconds}
        R->>DB: save decision (binding, event)
    end
    R-->>A: {"type":"register_result","status":"approved",…}
    loop every 25 s
        R->>A: ping
        A-->>R: pong
    end
```

**The relay's decision, in order** (spec §2.3):

| # | Situation | Result |
|---|---|---|
| 1 | No valid `register` within 10 s | close `4008` |
| 2 | Another install is already live for this Loc ID, and this is not a rebind | rejected `ALREADY_CONNECTED`, close `4005`. **The first agent keeps running** |
| 3 | The same install reconnects (overtaking its old socket) | old socket closed `4011`, continue |
| 4 | Bound to a **different** machine and this is a normal connect | rejected `DEVICE_MISMATCH`, close `4004` (agent shows "Use this PC") |
| 5 | Approved, same machine, re-check not yet due | **approved with no backend call** |
| 6 | Everything else | ask the validate API and act on its answer |

- **Backend down at step 6:** if this machine's approval expired less than 6 h ago, it's accepted under grace. Otherwise close `4012`, and the agent retries after 60 s.
- **MAC address:** a changed MAC is only logged (`mac_changed`); it never blocks.

**Close codes the agent acts on:**

| Code | Meaning | Agent does |
|---|---|---|
| 1000 / 1001 | normal close / relay restarting | reconnect with backoff (1 s → 60 s, ±20 % jitter) |
| 4001 | token expired or invalid | renew the token once and reconnect; if that fails, **sign out** (never logs in by itself) |
| 4002 | missed heartbeats | reconnect |
| 4004 | device mismatch | stop, show "Use this PC" |
| 4005 | another agent is live for this Loc ID | stop, show message |
| 4006 | rejected by backend | stop, show the backend's message |
| 4007 | pending admin approval | retry after `retry_after_seconds` (300) |
| 4008 | bad register | reconnect (this is a bug: log it) |
| 4009 | revoked / released by admin | stop |
| 4010 | protocol not supported | "Please update the agent" |
| 4011 | replaced by newer socket of same install | nothing |
| 4012 | backend unreachable, no valid approval | retry after 60 s |

---

## 4. Flow 2: the daily re-check

An approval lasts `recheck_after_seconds` (24 h). The relay **does not store tokens**, so when the re-check is due it asks the agent for its current one:

```mermaid
sequenceDiagram
    participant A as Agent
    participant R as Relay
    participant B as Backend
    R->>A: {"type":"token_request","request_id":"…"}
    A-->>R: {"type":"token_reply","request_id":"…","token":"<current token>"}
    R->>B: POST validate (request_type: "recheck")
    alt approved
        B-->>R: approved
        R->>A: {"type":"status","state":"approved"}  (approval extended)
    else rejected
        B-->>R: rejected
        R->>A: register_result rejected, close 4006
    else backend down / 5xx
        Note over R: keep the connection, grace = due + 6 h,<br/>retry every 15 min, close 4012 when grace ends
    end
```

- `token: null` (signed out) or no reply within 30 s → close `4001`.
- Re-checks are spread over a random 0–30 min, so a relay restart doesn't send every agent's re-check to the backend at once.
- A `401` from validate → the relay asks the agent for a fresh token once (5 s later) before giving up.

---

## 5. Flow 3: moving to a new PC ("Use this PC")

A Loc ID is bound to one `machine_id`. When the customer installs the agent on another PC:

1. **New PC connects:** the relay answers `rejected DEVICE_MISMATCH` (`4004`) with `can_rebind: true` and the old PC's name.
2. **The user clicks "Use this PC":** the agent reconnects with `request_type: "rebind"` and `previous_machine_id`.
3. **The relay calls validate** with `request_type: "rebind"`. The backend decides; it may approve, or answer `pending` for an admin.
4. **Approved:** the binding moves to the new machine, and the **old PC's connection is closed with `4004`**.

**Admin actions** (relay API, §10): `revoke` disconnects the agent and forces a fresh validate on the next connect. `release` deletes the binding, so the next PC is treated as new.

---

## 6. Flow 4: the backend asks the agent something

The backend makes a normal HTTP call to the relay; the relay turns it into a message on the agent's socket.

```
Backend:  GET http://127.0.0.1:6969/agents/42/http/sync/status
          X-Relay-Key: <key>
```

```mermaid
sequenceDiagram
    participant B as Backend
    participant R as Relay
    participant A as Agent
    participant E as Engine (127.0.0.1:5066)
    B->>R: GET /agents/42/http/sync/status  (X-Relay-Key)
    Note over R: key + internal-caller check, allowlist,<br/>agent online?, in-flight limits
    R->>A: {"type":"http_request","request_id","method","path","query","headers","body",…}
    Note over A: allowlist checked again on the agent,<br/>adds X-Agent-Token itself
    A->>E: GET /sync/status
    E-->>A: 200 JSON
    A-->>R: {"type":"http_response","status":200,"headers",…,"body":…}  (≤ 256 KiB)
    R-->>B: 200 JSON  + X-Relay-Source: agent
```

### Large answers (database download, patch bundles): streamed

```
agent → relay  {"type":"http_response_start","request_id","status":200,"headers":{…}}
agent → relay  binary frame: 0x01 | 16-byte request_id | ≤ 256 KiB payload   (× N)
agent → relay  {"type":"http_response_end","request_id","bytes":…}
               (or {"…","error":"engine stream failed"} → the relay aborts the backend's connection)
```

**Flow control:**
- The agent may have at most **4 MiB** unacknowledged per stream.
- The relay sends `{"type":"http_credit","bytes":…}` as the backend actually reads.
- A 5 GB database never sits in the relay's memory, however slowly the backend reads.

**Cancel:** if the backend disconnects or times out, the relay sends `{"type":"http_cancel","request_id","reason"}` and the agent stops reading from its engine.

**A broken stream is never a "short 200".** If the agent fails mid-download, the backend's connection is aborted, so it can tell the file is incomplete.

### Allowed agent paths (exact match; everything else → `403 PATH_NOT_ALLOWED`)

| Method | Path | What it is |
|---|---|---|
| GET | `/download`, `/download-stream` | Full database, zstd, live stream. `409 SYNC_IN_PROGRESS` while the agent is writing |
| GET | `/sync/status` | `{syncVersion, schemaVersion, dbSourceBytes, …}` |
| GET | `/sync/changes`, `/sync/patches` | `?since=N` |
| GET | `/sync/update` | `?since=N` → zstd patch bundle, or JSON "up to date", or `409 recommendFullDownload` |
| GET | `/sync/patches/{version}` | One patch blob |
| POST | `/query` | Read-only SQL, paged |
| POST | `/create_view`, `/others-data` | As in the reference agent |
| GET | `/ui/sync-config` / POST `/ui/sync-start` | Sync configuration / start |
| POST | `/download/global` | Start a full download / update run |
| GET | `/download/global/status`, `/download/job-status`, `/sync/companies/download-status` | Run status |
| GET | `/status`, `/health` | Agent / engine health |
| POST | `/tally` | **Agent addition:** `{"xml":"<ENVELOPE>…"}` → `{ok, xml, duration_ms, tally_url}` (200) or `{ok:false,error}` (502) |
| GET | `/tally/status` | **Agent addition:** `{online, tally_url, tally_port, error, duration_ms}` |

**Never allowed** (only the agent's own screen may call them): `/setup/*`, `/download/*/clear`, `/download/clear-all`, `POST /sync/schedule`, `/debug/*`.

**Headers:**
- **To the agent:** only `content-type`, `accept` and `accept-encoding` are passed on. `Authorization`, cookies and `X-Relay-Key` never reach the agent.
- **Back to the backend:** `content-type`, `content-length`, `content-disposition`, `retry-after`, `x-database-*`, `x-sync-*` and `x-schema-version` are passed on. The relay adds `X-Relay-Source: agent|relay` and `X-Relay-Request-Id`.

### Many users, one agent

| Limit | Default | Over the limit |
|---|---|---|
| Requests in flight per agent | 16 | `429 AGENT_BUSY`, `Retry-After: 5` |
| Downloads (streams) at once per agent | 2 | `429 AGENT_BUSY` |
| Requests in flight on the whole relay | 2000 | `429` |
| Request body | 10 MiB | `413 BODY_TOO_LARGE` |
| Time until the agent starts answering | 120 s (up to 600 s via `X-Relay-Timeout-Ms`) | `504 AGENT_TIMEOUT` |
| Silence in the middle of a stream | 60 s | connection aborted |

- **Small answers don't wait behind downloads:** because chunks are 256 KiB, a query is answered while a download runs on the same socket.
- **The relay doesn't queue;** the agent and its engine keep their own rules, such as one sync run at a time and the download lease.

---

## 7. Flow 5: the browser downloads and updates a database

This is the test portal (`frontend/` + `backend/`), and it's the model for the real portal.

```mermaid
sequenceDiagram
    participant U as Browser
    participant B as Backend
    participant P as Portal API
    participant R as Relay
    participant A as Agent
    U->>B: POST /api/auth/login {email, password}
    B->>P: POST /login
    P-->>B: {token, email, name}
    B-->>U: {ok, token, email, name}   (kept in sessionStorage)
    U->>B: GET /api/me/locations  (Bearer token)
    B->>P: GET /tally/connections/all  (cached 60 s per token)
    B->>R: GET /agents
    B-->>U: your Loc IDs + agent online / Tally online
    U->>B: GET /api/locations/42/download  (Bearer)
    Note over B: Loc ID 42 must be in this user's list, else 404
    B->>R: GET /agents/42/http/download-stream
    R->>A: http_request …
    A-->>R: streamed zstd database
    R-->>B: stream
    B-->>U: stream (decompressed in the browser, written to OPFS)
    U->>B: GET /api/locations/42/sync/update?since=5
    B->>R: GET /agents/42/http/sync/update?since=5
    R-->>B: zstd bundle (X-Sync-Version: 7, maybe X-Sync-Has-More)
    B-->>U: bundle → patches applied in the browser's SQLite
```

**In the browser:**
- **Storage:** the database lives in the browser's private storage (OPFS) and is opened with SQLite compiled to WebAssembly. It runs in a Web Worker, so the page stays responsive.
- **Full download:** the zstd stream is decompressed as it arrives and written straight to storage, so it's never held whole in memory. The version is read from the database's `sync_meta` table (row 1 = data version, row 2 = schema version).
- **Bundle layout** (as the reference builds it):
  - the bytes `TPCH`;
  - a 4-byte length;
  - the JSON manifest: `{syncVersion, since, patches:[{syncVersion, byteSize, …}], schemaVersion, hasMore?}`;
  - then the patch blobs, one after another.
- **Patches:** each patch is a **SQLite session patchset**, applied with `sqlite3changeset_apply`.
  - All patches in one reply and the new version number are saved in **one transaction**.
  - If `hasMore` is true, the browser asks again from the new version.
- **Schema version changed**, or the agent answers `409 recommendFullDownload` → the user is told a full download is needed.
- **A failed or cancelled download** keeps the previous copy; a new copy only replaces it once complete.

---

## 8. The agent (poc_agent)

| Topic | How it works |
|---|---|
| **Install** | NSIS installer `Datalynkr-POC-Agent-Setup-1.0.0.exe`, per user (no admin). Uninstall closes the app and engine, removes files, registry entry and shortcuts, and asks whether to delete the data in `%APPDATA%\datalynkr-poc-agent` |
| **Sign-in** | Portal `/login`. The engine keeps the token and renews it with the portal's `/regenerate-token`. If renewal fails, the user is signed out and signs in again themselves |
| **Identity** | `machine_id` = sha256(`HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`). `install_id` = UUID in `relay-install.json` in userData. `mac` = first physical adapter (display only) |
| **Register data** | Loc ID, Tally serial (from Tally's licence), Tally account ID (may be `null`), Tally port, username, device fields; read from the engine (`/poc/relay-context`) |
| **Waits for Tally** | Until the Tally serial number is known, the client stays in `waiting_tally` and doesn't connect |
| **States shown in its UI** | `off`, `signed_out`, `waiting_tally`, `connecting`, `online`, `pending`, `offline`, `device_mismatch`, `already_connected`, `rejected`, `revoked`, `update_required` |
| **Relay address** | `wss://datalynkr.com/apps/6969/ws` by default. **It refuses `ws://` (unencrypted) to anything but this PC** |
| **Heartbeat** | Answers pings; reconnects if nothing arrives for 90 s |
| **Tunnel** | Checks the allowlist **again** (it doesn't rely on the relay), forwards to the engine on `127.0.0.1` with the engine's random per-start `X-Agent-Token`, and honours credit and cancel |
| **Status to relay** | `{"type":"agent_status","tally_online", "active_job"}` when a run starts or ends; checks Tally every 60 s |

---

## 9. The relay

**Code map** (`relay/src/`):

| File | Job |
|---|---|
| `index.js` | Express app, `/health`, API router, upgrade handling, MySQL migrate with retry, daily purge, re-check loop, clean shutdown |
| `security/access.js` | Upgrade header checks; backend API guard (`X-Relay-Key` + internal caller) |
| `relay/websocketServer.js` | Sockets, first-message register, heartbeat, message dispatch |
| `relay/registration.js` | Register validation and the decision table (§3) |
| `relay/backendValidate.js` | Calls the validate API (10 s timeout) |
| `relay/recheck.js` | 24-hour re-check, token request, grace |
| `relay/httpTunnel.js` | Backend request ↔ agent message, streaming, credit, cancel, limits, allowlist |
| `relay/agentRegistry.js` | Live connections (memory, one per Loc ID) |
| `db/*.js` | MySQL pool, bindings, audit events, request log |

**Storage (MySQL):**

| Table | What | Kept |
|---|---|---|
| `agent_bindings` | One row per Loc ID: status, machine, install, user/org, approval and re-check times | until released |
| `agent_events` | connected, approved, rejected, device_mismatch, mac_changed, revoked, grace_started, … | 180 days |
| `request_log` | Each backend → agent request: path (no query), status, source, bytes, duration | 30 days |

- **Tokens are never stored or logged.**
- Live sockets are held in memory, so the relay must run as **exactly one process**; approvals and bindings survive restarts in MySQL.
- Tables are created automatically on start.

---

## 10. Relay HTTP API (for the backend)

Base: `http://127.0.0.1:6969`. **Only from the same server.**

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Public. `{"ok":true,"service":"relay"}` only |
| GET | `/agents` | All connected agents: `loc_id`, `status`, `connected_at`, `last_seen_at`, `hostname`, `device_type`, `agent_version`, `tally_online`, `active_job`, `inflight`, `streams`, `approved_until` |
| GET | `/agents/{loc_id}` | `{connected, agent, binding}`: the live agent and its stored binding |
| ANY | `/agents/{loc_id}/http/{path}` | The tunnel (§6) |
| POST | `/admin/agents/{loc_id}/revoke` | Disconnect (`4009`) and force a fresh validate next time |
| POST | `/admin/agents/{loc_id}/release` | Delete the binding (next PC treated as new) |

**Every call except `/health` needs:**
- `X-Relay-Key: <RELAY_KEY>`, compared in constant time;
- a caller on `API_ALLOWED_IPS` (default `127.0.0.1, ::1`);
- **no** `X-Forwarded-For` header. Apache adds it to everything from the internet, so the API is unreachable through `https://datalynkr.com/apps/6969/…`.

**Optional request headers:** `X-Relay-Timeout-Ms` (start timeout, up to 600000), `X-Request-User` (portal user id, for logs).

**Relay errors** have the body `{"ok":false,"code":"…","message":"…"}` and the header `X-Relay-Source: relay`. The agent's own answers carry `X-Relay-Source: agent`. Always check this header: `404` from the relay means "agent offline", but `404` from the agent means "not found in the data".

| Code | HTTP |
|---|---|
| `BAD_RELAY_KEY` | 401 |
| `NOT_INTERNAL`, `PATH_NOT_ALLOWED` | 403 |
| `AGENT_OFFLINE` | 404 |
| `BODY_TOO_LARGE` | 413 |
| `AGENT_BUSY` | 429 (+ `Retry-After`) |
| `AGENT_DISCONNECTED` | 502 |
| `RELAY_KEY_NOT_SET` | 503 |
| `AGENT_TIMEOUT` | 504 |

---

## 11. Validate API (built by the real backend)

Full spec: [validate-api.md](validate-api.md). Summary:

```
POST {BACKEND}/api/agent-relay/validate
X-Relay-Key: <shared key>
Authorization: Bearer <user's portal token>
X-Request-Id: <uuid>

{ "request_type": "connect" | "recheck" | "rebind",
  "tally_loc_id": 42, "tally_serial_no": "777123", "tally_account_id": "…" | null,
  "tally_port": 9000, "username": "demo@example.com",
  "device": { "machine_id", "mac", "install_id", "device_type", "os", "hostname",
              "windows_user", "rdp_session", "agent_version" },
  "previous_machine_id": null, "agent_ip": "203.0.113.7" }
```

**Answers:**

| Answer | Body |
|---|---|
| `200` approved | `{ "status": "approved", "reason_code": null, "message", "user_id", "org_id", "recheck_after_seconds": 86400 }` |
| `200` pending | `{ "status": "pending", "reason_code": "AWAITING_ADMIN", "message", … }` |
| `200` rejected | `{ "status": "rejected", "reason_code": "LOC_NOT_OWNED", "message": "shown to the user", … }` |
| errors | `401 TOKEN_EXPIRED` / `TOKEN_INVALID`, `403 BAD_RELAY_KEY`, `400 BAD_REQUEST`. Any `5xx` or timeout means "backend down", and the relay applies grace |

**Reason codes:** `LOC_NOT_OWNED`, `SERIAL_MISMATCH`, `ACCOUNT_MISMATCH` (only when `tally_account_id` isn't null), `SUBSCRIPTION_INACTIVE`, `DEVICE_NOT_ALLOWED`, `USER_BLOCKED`, `AWAITING_ADMIN`.

**Rules:** answer within 10 s; the same request twice must give the same answer; check the relay key in constant time; never log the token.

**Until this exists:** the demo backend has a **stub** (`VALIDATE_STUB=true`) that approves every valid token. **It must be switched off when the real API is live.**

---

## 12. Test portal API (demo wss_backend)

Base: `https://datalynkr.com/wss_poc/wss_backend/api`. The real portal should offer the same behaviour.

| Method | Path | Auth | What |
|---|---|---|---|
| POST | `/auth/login` | – | `{email,password}` → portal `/login` → `{ok, token, email, name}` |
| GET | `/me/locations` | Bearer | The user's Loc IDs (portal `/tally/connections/all`) + `agentOnline`, `tallyOnline`, `hostname` |
| GET | `/locations/{loc}/agent` | Bearer + own Loc ID | Relay `/agents/{loc}`: online, computer, version, Tally, job, approval |
| GET | `/locations/{loc}/sync/status` | Bearer + own | Agent `/sync/status` |
| GET | `/locations/{loc}/download` | Bearer + own | Agent `/download-stream`, streamed through |
| GET | `/locations/{loc}/sync/update?since=N` | Bearer + own | Agent `/sync/update`, streamed through |
| GET | `/agents`, `/agents/{loc}/tally-status`, `/agents/{loc}/companies`; POST `/agents/{loc}/tally` | Bearer + own | Tally XML tester |
| GET | `/health` | – | Backend + relay liveness |
| POST | `/agent-relay/validate` | `X-Relay-Key` | **Stub** of the validate API (§11) |

- **"Own Loc ID":** every location route checks that the Loc ID is in the user's portal list, cached 60 s per token. Otherwise `404 LOCATION_NOT_FOUND`, the same answer whether the location exists or not.
- **Expired token:** a `401` from the portal → `401 SESSION_EXPIRED`, and the page signs the user out.
- **The backend only calls the portal's `/login` and `/tally/connections/all`.**

---

## 13. Security: what is in place

**Who can connect as an agent**

| Layer | Stops |
|---|---|
| Desktop headers + `User-Agent` format + **no `Origin`** | Browsers (they always send `Origin`), Postman and casual scripts. *Not a secret; a speed bump only* |
| Portal token on the upgrade (`Authorization`) | Anyone without a portal account |
| **Backend approval** (validate API) | Users who don't own the Loc ID, wrong Tally serial or account, inactive subscription, blocked users |
| **Device binding** (`machine_id`) | A second PC taking over a Loc ID without "Use this PC" + the backend's approval |
| One live agent per Loc ID | Two PCs serving the same location |
| 24-hour re-check | Access continuing after the portal changes its mind (subscription ended, user blocked) |
| Admin revoke / release | Immediate cut-off |

**Who can send requests to agents**
- **Only the backend:** the relay API needs the relay key **and** a local caller **and** no `X-Forwarded-For`, so it's unreachable from the internet even with the key.
- **Allowlist checked twice:** at the relay and again on the agent. Setup, clear and debug routes can never be called remotely.
- **Credentials stay out of the tunnel:** `Authorization`, cookies and `X-Relay-Key` are never forwarded to the agent, and the engine's own token never leaves the PC.

**Who can see which data (test portal)**
- **Users reach only their own Loc IDs,** checked on every request against the portal's list.
- **The browser never talks to the relay.**

**Robustness**
- Per-agent and global limits; credit flow control (the relay holds ≤ 4 MiB per download); timeouts.
- A broken stream is aborted, never truncated silently.
- Logs and the database never contain tokens. Events and request logs give an audit trail.
- The agent only connects out; no port is opened on the customer's PC.
- Port 6969 is closed to the internet (firewall); the relay is reachable only through Apache.

---

## 14. Security: known gaps and risks

| # | Gap | Risk | Fix |
|---|---|---|---|
| 1 | **The relay can't enforce TLS on this server.** Apache doesn't send `X-Forwarded-Proto`, and serves `http://datalynkr.com/apps/6969` without redirecting, so `REQUIRE_TLS=false` is set | An agent *could* connect unencrypted. Ours refuses to (it only uses `wss://` to remote hosts), so the risk is limited to modified or other clients | Hosting: add `RequestHeader set X-Forwarded-Proto https` to the 443 proxy, and redirect port 80 → 443 for `/apps/6969`. Then set `REQUIRE_TLS=true` |
| 2 | **Validate stub approves everyone** | Any portal user could bind any Loc ID | Build the real validate API (§15), set `BACKEND_VALIDATE_URL` to it, and set `VALIDATE_STUB=false` |
| 3 | Refused upgrades (bad headers, TLS, protocol) are **not logged** | Hard to debug connection problems; no trace of probing | Small relay change: log refusals with reason and IP |
| 4 | The relay listens on all interfaces (port closed only by the firewall) | If the firewall changes, the relay is reachable directly | Bind to `127.0.0.1` (one-line change) |
| 5 | `install_id` is stored in plain JSON (`relay-install.json`), not encrypted as the spec says | Low: it isn't a secret, the binding uses `machine_id` | Encrypt with Electron `safeStorage`, or correct the spec |
| 6 | Desktop headers can be copied by a script | Low: the real gate is token + approval + binding | By design. Don't treat headers as authentication |
| 7 | `machine_id` can be faked by a modified client | Someone with a valid token *and* approval could impersonate a bound PC | Accept for now; stronger options later (device key pair registered at approval) |
| 8 | Test portal keeps the portal token in `sessionStorage` | Readable by injected scripts (XSS) | Real portal: use its own session handling (httpOnly cookie) |
| 9 | Installer is **not code-signed** | Windows SmartScreen warning; users can't verify the publisher | Buy a code-signing certificate before customer rollout |
| 10 | Relay runs on the **dev** database today | Dev and prod data mixed | Switch `DB_*` in `relay/.env` to `datalynkr_relay_prod` and restart |
| 11 | Exactly one relay process (state in memory) | No horizontal scaling; restart drops all sockets (agents reconnect within seconds) | Fine for now. Scaling later needs shared state (e.g. Redis) and sticky routing |
| 12 | Relay key is one shared secret | If leaked, anyone **on the server** could call the relay API | Keep it in env only (`chmod 600`), rotate when people leave |

---

## 15. What the real backend must build

**Must have**
1. **Validate API** exactly as [validate-api.md](validate-api.md) specifies: connect, recheck and rebind; the reason codes; within 10 s; the same answer for a repeated request.
   - Check that the user owns the Loc ID.
   - Check the Tally serial, and the account ID when it isn't null.
   - Check that the subscription is active.
   - Apply the device and rebind policy (auto-approve or `AWAITING_ADMIN`).
2. **Ownership check on every data call:** before calling the relay for Loc ID X, verify that the signed-in user may access X. Never trust a Loc ID from the browser. The demo's `userAccess.js` shows the pattern.
3. **Call the relay only from the server** (`http://127.0.0.1:6969`), with `X-Relay-Key` from env. If the backend moves to another machine, add its IP to the relay's `API_ALLOWED_IPS`.
4. **Stream downloads through; don't buffer them.**
   - Pipe the relay's response to the browser as it arrives.
   - Abort the relay request when the browser disconnects.
   - Use a start timeout only, never a total timeout.
   - See `pipeFromAgent` in `backend/src/relayClient.js`.
5. **Handle relay answers properly:**
   - Use `X-Relay-Source` to tell relay errors from agent answers.
   - Retry after `Retry-After` on `429`.
   - Show "agent offline" on `404 AGENT_OFFLINE`.
   - Pass the agent's `409 SYNC_IN_PROGRESS` / `recommendFullDownload` on to the client.
6. **Expose download headers** to the portal (`X-Database-*`, `X-Sync-*`, `X-Schema-Version`), including in CORS `exposedHeaders` if the portal is on another origin.

**Should have**
7. Admin screens using `/agents`, `/agents/{loc}`, `revoke` and `release`. Call `revoke` when the portal changes a decision (user blocked, subscription ended), rather than waiting for the 24-hour re-check.
8. Send `X-Request-User: <user_id>` on relay calls, so the relay's `request_log` shows who asked.
9. Rate-limit sign-in and the location routes.

**Settings the backend needs**

| Setting | Value |
|---|---|
| `RELAY_HTTP_URL` | `http://127.0.0.1:6969` |
| `RELAY_KEY` | same as the relay's |
| `PORTAL_API_BASE` | portal API base (sign-in, connections) |

---

## 16. Deployment as it runs today

| Part | Where | How it runs | Settings |
|---|---|---|---|
| Relay | `~/wss_poc/relay` (git clone of `main`) | PM2 app `wss_relay`, port 6969 | `~/wss_poc/relay/.env` (chmod 600): `NODE_ENV=production`, `RELAY_KEY`, `REQUIRE_TLS=false` (see §14 #1), `BACKEND_VALIDATE_URL`, `DB_*` (dev database for now) |
| Apache | `https://datalynkr.com/apps/6969/*` → `127.0.0.1:6969` | – | agents use `wss://datalynkr.com/apps/6969/ws` |
| Demo backend | `~/wss_poc/backend` | cPanel Node.js app `backend_wss`, URL `/wss_poc/wss_backend` | cPanel environment variables: `BASE_PATH`, `RELAY_HTTP_URL`, `RELAY_KEY`, `VALIDATE_STUB=true`, `STUB_CONTROLS=false`, `PORTAL_API_BASE`, `ACCESS_CACHE_MS` |
| Test portal | `public_html/wss_poc/` | static files (`frontend/dist`) | `.htaccess`: `AddType application/wasm .wasm` |
| MySQL | cPanel, MySQL 8.0 | `datalynkr_relay_dev`, `datalynkr_relay_prod` | tables created by the relay on start |
| Agent | customer PC | NSIS installer from `poc_agent` (`npm run dist:win`) | relay URL built in; data in `%APPDATA%\datalynkr-poc-agent` |

**Updating the relay:**
```bash
cd ~/wss_poc && git pull
cd relay && npm ci --omit=dev && pm2 restart wss_relay && pm2 logs wss_relay --lines 20 --nostream
```
**Updating the demo backend:** `git pull`, then **Restart** in cPanel → Setup Node.js App.

**Updating the test portal:** build `frontend` (`npm run build`), then upload `dist/` (`index.html` + `assets/`) to `public_html/wss_poc/`.

**Quick health checks (on the server):**
```bash
curl -s https://datalynkr.com/apps/6969/health                                   # {"ok":true,"service":"relay"}
curl -s -o /dev/null -w "%{http_code}\n" https://datalynkr.com/apps/6969/agents   # 403 (API not reachable from internet)
curl -s https://datalynkr.com/wss_poc/wss_backend/api/health                     # backend + relay ok
K=$(grep '^RELAY_KEY=' ~/wss_poc/relay/.env | cut -d= -f2-); curl -s -H "X-Relay-Key: $K" http://127.0.0.1:6969/agents; unset K
```

---

## 17. Testing done

| Test | Result |
|---|---|
| Relay end-to-end (fake agents, real MySQL) | **26/26 passed**: header refusals, register and decision table, rebind, pending / rejected / expired token, backend down + grace, re-check, API access rules, tunnel (query, 409 pass-through, allowlist, timeout, 40 MB download byte-identical, cancel, mid-stream failure), limits (16 in flight, 2 streams), 50 agents at once, status, revoke / release, heartbeat, audit logs, no token in logs |
| Joint test with the real poc_agent (on one PC) | **25/25 passed**: `/download-stream` byte-identical to the engine (sha256), `/sync/update` identical, Tally XML and status, `/query`, refusals, rebind, pending, logout, credit and cancel |
| Test portal in headless Chrome (fake portal, real relay + MySQL, real SQLite data, bundles built with the reference engine's code) | **23/23 passed**: sign-in, ownership, cache, full download (every row compared), viewer and pagination, update across 2 replies (every row compared), up to date, full-download-needed, busy, mid-stream failure, cancel, reload, XML tester, clear, session end |
| Installer | install, run, uninstall while running: app closed, files, registry and shortcuts removed |
| Server checks | health, API blocked from the internet, backend ↔ relay, key match, stub controls blocked |

---

## 18. Open items

| # | Item | Owner |
|---|---|---|
| 1 | Real validate API; then switch the relay to it and turn the stub off | backend team |
| 2 | Real portal: ownership check + relay calls + browser download / update (the test portal is the reference) | backend / portal team |
| 3 | TLS at Apache (`X-Forwarded-Proto`, http → https for `/apps/6969`); then `REQUIRE_TLS=true` | hosting |
| 4 | Switch relay to the production database | ops |
| 5 | Relay: log refused upgrades; bind to `127.0.0.1` | relay |
| 6 | Agent: encrypt `install_id` or correct the spec; code-sign the installer | agent |
| 7 | Stream credit is fixed at 4 MiB on both sides: changing `STREAM_INITIAL_CREDIT` on the relay alone would break downloads. Fix it as a constant, or send it in `http_request` | relay + agent |
| 8 | Run progress: the portal polls `/download/global/status` for now; live push is a later option | backend |
| 9 | Push the `poc_agent` branch (`poc-agent-safe-point`) to GitHub and merge into `main` | agent |

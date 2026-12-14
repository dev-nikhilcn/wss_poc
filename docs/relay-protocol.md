# Agent ↔ Relay ↔ Backend protocol (v1, reviewed against the engine)

This is the shared contract for three parties:
- **the desktop agent** (`poc_agent`);
- **the relay** (`wss_poc/relay`);
- **the Datalynkr backend**.

The backend's validate API is specified separately in [validate-api.md](validate-api.md).

```
Desktop agent ──wss──► Apache ──► Relay :6969 ◄──http (127.0.0.1)── Datalynkr backend
 (poc_agent)                       │  MySQL: bindings, audit
 engine on 127.0.0.1               └──https──► backend /api/agent-relay/validate
```

| Who | Connects to |
|---|---|
| Agent | `wss://datalynkr.com/apps/6969/ws` (production), `ws://127.0.0.1:6969/ws` (development) |
| Backend | `http://127.0.0.1:6969` (same server; never through Apache) |
| Relay | Validate API: `BACKEND_VALIDATE_URL` |

---

## 1. Principles

1. **The agent always connects out.** No port is opened on the customer's PC.
2. **The relay is a gate and a pipe.**
   - As a gate, it decides who may connect: headers, then approval, then device binding.
   - As a pipe, it carries HTTP-style requests from the backend to the agent's engine and streams the replies back unchanged.
3. **Same answers as the reference agent.** The agent hands each request to its local engine, which serves the reference TestingAgent's routes. Status codes, headers and bodies (for example `409 SYNC_IN_PROGRESS`, zstd downloads, patch bundles) are byte-for-byte the reference's.
4. **One agent per Loc ID.** One live connection per Loc ID, bound to one machine.
5. **The token stays out of the logs.** Neither the relay nor the agent writes the portal token to a log or the database.

---

## 2. Connecting

### 2.1 WebSocket upgrade request (agent → relay)

| Header | Value | Required |
|---|---|---|
| `Authorization` | `Bearer <portal token>` (the token from `/login`, renewed by `/regenerate-token`) | yes |
| `X-Client` | `datalynkr-agent` | yes |
| `X-Device-Type` | `desktop` \| `server` | yes |
| `X-OS` | e.g. `Windows 11 Pro 10.0.26300` | yes |
| `X-Agent-Version` | e.g. `0.1.0` | yes |
| `X-Protocol` | `1` | yes |
| `User-Agent` | `DatalynkrAgent/<version> (Electron <v>; <os>)` | yes |
| `Origin` | **must not be sent** | – |

**What the relay checks before accepting the socket** (HTTP error, no WebSocket):

| Check | Answer |
|---|---|
| `X-Client`, `X-Device-Type`, `X-OS`, `X-Agent-Version` and `User-Agent` present and well-formed | otherwise `403` |
| `Origin` absent (browsers always send it, so pages cannot connect) | otherwise `403` |
| `X-Protocol` supported | otherwise `426` with `{"supported":[1]}` |
| `Authorization` present | otherwise `401` |
| Production: the original request was TLS (`X-Forwarded-Proto: https` from Apache) | otherwise `403` |

These headers keep out browsers, Postman and casual scripts. They are not a secret; real access control is the token, the backend's approval and the device binding.

### 2.2 Register (agent → relay, first message, within 10 s)

```json
{
  "type": "register",
  "request_type": "connect",
  "tally_loc_id": 42,
  "tally_serial_no": "777123",
  "tally_account_id": "accounts@demo.in",
  "tally_port": 9000,
  "username": "demo@example.com",
  "device": {
    "machine_id": "9f2c…(64 hex)",
    "mac": "A4-BB-6D-12-34-56",
    "install_id": "3b1d6c2e-8f4a-4e1b-9c7d-2a5f6e8b0c1d",
    "device_type": "desktop",
    "os": "Windows 11 Pro 10.0.26300",
    "hostname": "OFFICE-PC",
    "windows_user": "accounts",
    "rdp_session": false,
    "agent_version": "0.1.0"
  },
  "previous_machine_id": null
}
```

- `request_type`: `connect` normally; `rebind` when the user chose **"Use this PC"** (then `previous_machine_id` is the bound machine).
- `tally_loc_id`: a positive integer, or **`null` only with `request_type: "connect"`**, when the account has no Tally connection yet. The backend then creates (or finds) the location; see §2.6.
- `tally_account_id` is read from Tally (CP_GetAccID) when connecting; it is `null` if Tally is closed or the licence is educational.
- `machine_id` = sha256 of the Windows `MachineGuid`. `install_id` is created at first start and stored encrypted.

### 2.3 What the relay decides, in order

| # | Condition | Result |
|---|---|---|
| 1 | Register missing or malformed within 10 s | close `4008` |
| 1a | `tally_loc_id` is `null` (`connect` only) | new connection: §2.6 instead of steps 2–7 |
| 2 | Loc ID has a live connection from **another** `install_id`, and this is not a `rebind` | `rejected ALREADY_CONNECTED`, close `4005` (the existing agent keeps running) |
| 3 | Loc ID has a live connection from the **same** `install_id` (a reconnect overtaking the old socket) | the old socket is closed `4011`; continue |
| 4 | Binding is `revoked` | treated like no approval: step 7 asks the backend again (revoke is used after the backend changed its own decision) |
| 5 | Binding exists, `machine_id` differs, `request_type` = `connect` | `rejected DEVICE_MISMATCH`, close `4004` (the agent offers "Use this PC") |
| 6 | Binding is `approved`, same `machine_id`, `recheck_due_at` in the future | **approved**, with no backend call |
| 7 | Otherwise (new Loc ID, approval expired, previously pending, rejected or revoked, or `rebind`) | call the validate API (§4) and act on its answer |

- **Backend unavailable at step 7:** if this machine's approval expired less than `RECHECK_GRACE_HOURS` ago, the agent is accepted under grace (same rule as §3.2). Otherwise the relay closes with `4012`.
- **An approved `rebind`** moves the binding and closes the old computer's connection, if still open, with `4004`.

When the `mac` differs from the stored one, the relay logs a `mac_changed` event; the connection is not blocked.

### 2.4 Register result (relay → agent)

```json
{ "type": "register_result", "status": "approved", "session_id": "c0a8…", "recheck_after_seconds": 86400, "message": "OK" }
{ "type": "register_result", "status": "pending",  "reason_code": "AWAITING_ADMIN", "message": "Waiting for admin approval", "retry_after_seconds": 300 }
{ "type": "register_result", "status": "rejected", "reason_code": "DEVICE_MISMATCH", "message": "This Tally is linked to another computer (OFFICE-PC).", "can_rebind": true }
```

After `pending` or `rejected` the relay closes the socket with the matching code (§2.5). Only `approved` keeps it open, except for a new connection (§2.6), whose results carry `tally_loc_id`:

```json
{ "type": "register_result", "status": "approved", "tally_loc_id": 990100, "message": "OK" }
{ "type": "register_result", "status": "pending",  "tally_loc_id": 990100, "reason_code": "AWAITING_ADMIN", "message": "Waiting for admin approval", "retry_after_seconds": 300 }
```

### 2.5 Close codes and what the agent does

| Code | Meaning | Agent |
|---|---|---|
| `1000` | Normal close (agent logout, relay restart). Reason `provisioned`: a new connection was created (§2.6) | reconnect with backoff unless signed out. After `provisioned`: save the setup with the new `tally_loc_id`, then connect normally |
| `1001` | Relay shutting down | reconnect with backoff |
| `4001` | Token expired or invalid | renew the token (`/regenerate-token`) and reconnect once; if renewal fails, sign out (no automatic login) |
| `4002` | Heartbeat timeout | reconnect with backoff |
| `4004` | Device mismatch | stop; show the message and the "Use this PC" button |
| `4005` | Another agent is connected for this Loc ID | stop; show the message; the user can retry manually |
| `4006` | Rejected by the backend | stop; show `message`; the user can retry manually |
| `4007` | Pending approval | reconnect after `retry_after_seconds` (default 300) |
| `4008` | Register missing or invalid | reconnect with backoff (log it: this is a bug) |
| `4009` | Revoked | stop; show the message |
| `4010` | Protocol version not supported | stop; show "Please update the agent" |
| `4011` | Replaced by a newer connection from the same install | do nothing (the newer socket is the live one) |
| `4012` | Backend could not be reached and there is no valid approval | reconnect after 60 s |

**Backoff:** 1 s, 2 s, 4 s … up to 60 s, with ±20 % jitter, reset after 60 s connected.

### 2.6 New connection (account without a Loc ID)

For a user whose account has no Tally connection yet:

1. The user enters the Tally port in the agent; the agent reads the Tally serial number and account ID from Tally.
2. The agent connects with the usual headers (§2.1) and sends the register with `"request_type": "connect"` and `"tally_loc_id": null`. `previous_machine_id` is `null`.
3. **Rate limit:** at most `PROVISION_LIMIT_PER_IP` (10) such registers per agent IP and `PROVISION_LIMIT_PER_TOKEN` (5) per token in `PROVISION_WINDOW_MS` (10 min). Over the limit: `pending RATE_LIMITED` with `retry_after_seconds`, close `4007`. The validate API is not called.
4. The relay calls validate (§4) with `request_type: "connect"` and `tally_loc_id: null`. The backend finds or creates the location and returns its ID in `tally_loc_id`, `tally_locid`, `loc_id` or `id`. The relay checks them in that order and uses the first one that holds a positive integer.
5. The relay acts on the answer:

| Answer | Relay |
|---|---|
| `approved` with a Loc ID | Saves the binding for that Loc ID with this `machine_id` (event `approved`, `detail.provisioning: true`), sends `register_result approved` with `tally_loc_id`, closes `1000` `provisioned`. The socket is not kept: the agent saves its setup and reconnects normally, and step 6 of §2.3 approves it with no backend call |
| `approved` with a Loc ID that is bound to another PC, or connected from another install | `rejected DEVICE_MISMATCH` (`4004`) or `ALREADY_CONNECTED` (`4005`), with `tally_loc_id`; the binding is not changed |
| `approved` with no valid Loc ID | treated as a backend error: close `4012` |
| `pending` | `register_result pending` (with `tally_loc_id` when given; the agent saves it), close `4007` |
| `rejected` | close `4006`, as now |
| `401` | close `4001`, as now |
| No answer / `5xx` / `400` / `403` | close `4012` (no grace: there is no earlier approval) |

Two new-connection attempts from the same PC are handled one after the other.

---

## 3. While connected

### 3.1 Heartbeat

- **Relay → agent:** `{"type":"ping","ts":…}` every 25 s. The agent answers `{"type":"pong","ts":…}`.
- **Three missed pongs:** the relay closes with `4002`.
- **Agent side:** if nothing arrives from the relay for 90 s, the agent closes and reconnects.

### 3.2 Token renewal and the 24-hour re-check

The relay needs a current token for the re-check. It asks instead of keeping one:

```json
relay → agent  { "type": "token_request", "request_id": "…" }
agent → relay  { "type": "token_reply",   "request_id": "…", "token": "<current token>" }
agent → relay  { "type": "token_reply",   "request_id": "…", "token": null }   // signed out
```

- `token: null`, or no reply within 30 s: the relay closes with `4001`.
- When `recheck_due_at` passes, the relay asks for the token and calls validate with `request_type: "recheck"`. Re-checks are spread out with a random 0–30 min offset.

| Validate answer | Relay |
|---|---|
| `approved` | extends `recheck_due_at`, sends `{"type":"status","state":"approved"}` |
| `rejected`, or `401` again after one token renewal | sends `register_result` `rejected`, closes `4006` (or `4001`) |
| `pending` | closes `4007` |
| No answer, or `5xx` | keeps the connection; `grace_until` = due + 6 h; retries every 15 min; when `grace_until` passes, closes `4012` |

**Logout:** the agent closes the socket with `1000` / `"logout"` and stays disconnected until sign-in.

### 3.3 Agent status (agent → relay, optional, on change)

```json
{ "type": "agent_status", "tally_online": true, "active_job": { "kind": "update", "started_at": "…" } }
```

`active_job` comes from the engine's `/download/job-status`; `kind` is the engine's job mode, `full` or `update` (or `null` when idle). The relay keeps the latest status in memory for `GET /agents/{loc_id}`.

---

## 4. Calling the validate API

As in [validate-api.md](validate-api.md):
- The relay sends `X-Relay-Key`, the agent's token as `Authorization`, `X-Request-Id`, and the register fields, plus `agent_ip`.
- `agent_ip`: the right-most address in `X-Forwarded-For`, the one Apache added.
- Timeout 10 s. One retry for `401` after a token renewal (§3.2). No retry for `4xx` decisions.
- The relay stores `approved`, `pending` and `rejected` together with `reason_code` and `message` (§7).

---

## 5. Requests from the backend to the agent

### 5.1 The general request

The backend calls the relay with a normal HTTP request. The relay wraps it in one message, the agent passes it to its local engine (`127.0.0.1`) and streams the engine's answer back unchanged.

```
Backend:  GET http://127.0.0.1:6969/agents/42/http/download-stream
            X-Relay-Key: …
            X-Request-User: 123            (optional; portal user, for the agent's activity log)
Relay → agent (text frame):
  {
    "type": "http_request",
    "request_id": "6f1c0d7e-…",
    "method": "GET",
    "path": "/download-stream",
    "query": "",
    "headers": { "accept": "*/*" },
    "body_encoding": null,
    "body": null,
    "timeout_ms": 120000,
    "requested_by": { "user_id": 123 }
  }
```

| Field | Notes |
|---|---|
| `path` | The part after `/agents/{loc_id}/http`. Must be on the allowlist (§5.4) |
| `query` | Raw query string without `?` (for example `since=17`) |
| `headers` | Only `content-type`, `accept` and `accept-encoding` are passed on. Hop-by-hop headers, `authorization`, `cookie`, `x-relay-key` and `x-forwarded-*` are dropped. The agent adds whatever the engine needs (for example `X-Agent-Token`) itself |
| `body_encoding` | `null` (no body), `"utf8"` (JSON or text) or `"base64"` |
| `body` | Up to 10 MiB. Larger request bodies get `413` from the relay |

### 5.2 The answer

**Small answer, one message** (the agent may use this when the engine's whole response is ≤ 256 KiB):

```json
{ "type": "http_response", "request_id": "6f1c…", "status": 200,
  "headers": { "content-type": "application/json" },
  "body_encoding": "utf8", "body": "{\"rows\":[…]}" }
```

**Streamed answer** (downloads, patch bundles, anything large):

```
agent → relay  { "type": "http_response_start", "request_id": "6f1c…", "status": 200,
                 "headers": { "content-type": "application/zstd", "x-database-compression": "zstd", … } }
agent → relay  <binary frames> × N
agent → relay  { "type": "http_response_end", "request_id": "6f1c…", "bytes": 52428800 }
or
agent → relay  { "type": "http_response_end", "request_id": "6f1c…", "error": "engine stream failed" }
```

**Binary frame layout:**

| Bytes | Content |
|---|---|
| 0 | `0x01` = body chunk |
| 1–16 | `request_id` as 16 raw UUID bytes |
| 17… | payload, at most 256 KiB |

The relay copies `status` and `headers` to the backend's HTTP response, writes each chunk as it arrives, and ends the response at `http_response_end`. If `http_response_end` carries an `error` after the headers have gone out, the relay aborts the backend's connection, so the backend sees a broken download, never a silently short one.

**Allowed response headers:**
- `content-type`, `content-length`, `content-disposition`;
- the reference's `x-database-*`, `x-sync-*` and `x-schema-version` headers;
- `retry-after`.

The relay adds `X-Relay-Request-Id`. `/sync/update` and `/sync/patches/{version}` send a `content-length`; `/download` and `/download-stream` are live streams without one. Engine error bodies are JSON (`{error|message, …}`) and pass through unchanged.

### 5.3 Flow control (large downloads must not fill the relay's memory)

- Each stream starts with **4 MiB of credit**. The agent may send body bytes only while it has credit.
- The relay sends more credit as the backend actually reads the data:
  ```json
  { "type": "http_credit", "request_id": "6f1c…", "bytes": 1048576 }
  ```
- The relay holds at most about 4 MiB per stream, however big the database is and however slow the backend reads.

**Cancel** (backend disconnected, timeout, or agent disconnected):
```json
{ "type": "http_cancel", "request_id": "6f1c…", "reason": "client_closed" }
```
The agent stops reading from the engine and frees the request. The engine's own clean-up (for example releasing the download lease) runs as it does for an aborted HTTP download.

### 5.4 Allowlist (checked against the engine, reference commit 1a954b0)

The relay refuses other paths with `403 PATH_NOT_ALLOWED`. The agent checks again, so it does not depend on the relay alone. Paths are exact matches, except `{version}`.

| Method | Path | Reference behaviour |
|---|---|---|
| GET | `/download` | zstd database, live stream; `409 SYNC_IN_PROGRESS` possible |
| GET | `/download-stream` | same as `/download` |
| GET | `/sync/status` | sync status JSON |
| GET | `/sync/changes` | `?since=` |
| GET | `/sync/update` | `?since=`; `200` zstd patch bundle, or `409` with `recommendFullDownload` |
| GET | `/sync/patches` | `?since=` |
| GET | `/sync/patches/{version}` | one patch blob (`{version}` = positive integer) |
| POST | `/query` | read-only SQL, paged |
| POST | `/create_view` | create a view from DDL |
| POST | `/others-data` | POST only, this exact path |
| GET | `/ui/sync-config` | sync configuration |
| POST | `/ui/sync-start` | `{companies:[{guid,name,approve}], …}`: approves companies, updates the schedule and starts the global download; `202` when it starts now, `200` otherwise |
| POST | `/download/global` | start a full download / update (the engine allows one job; a second gets the engine's own error, passed through) |
| GET | `/download/global/status` | global job status |
| GET | `/download/job-status` | active job |
| GET | `/sync/companies/download-status` | per-company download state |
| GET | `/status` | agent status |
| GET | `/health` | engine health |
| POST | `/tally` | **agent addition (relay client, not an engine route):** XML to Tally, queued with runs. Request JSON `{"xml":"<ENVELOPE>…"}`. Answer JSON `{"ok":true,"xml":"<Tally reply>","duration_ms":120,"tally_url":"http://127.0.0.1:9000"}` with `200`, or `{"ok":false,"error":"Tally is not running","duration_ms":…}` with `502` |
| GET | `/tally/status` | **agent addition:** answer JSON `{"online":true,"tally_url":"http://127.0.0.1:9000","tally_port":9000,"error":null,"duration_ms":15}` with `200` |

**Never allowed** (local UI only): everything under `/setup/*`, `/download/*/clear`, `/download/clear-all`, `POST /sync/schedule` and its reset, `/debug/*`.

**Engine token:** the engine checks `X-Agent-Token` on `/download`, `/download-stream`, `/query` and `/create_view`. `poc_agent` runs the engine on `127.0.0.1` with a random `AGENT_API_TOKEN` generated at each start; the agent's relay client adds the header itself. The backend never sees or sends it.

### 5.5 Timeouts and errors the relay itself returns

| Situation | HTTP to the backend | Body `code` |
|---|---|---|
| Missing or wrong `X-Relay-Key` | 401 | `BAD_RELAY_KEY` |
| Request reached the API through Apache, or from an address not allowed (§6.1) | 403 | `NOT_INTERNAL` |
| Path not on the allowlist | 403 | `PATH_NOT_ALLOWED` |
| No connected agent for the Loc ID | 404 | `AGENT_OFFLINE` |
| Agent already has the maximum number of requests in flight | 429 | `AGENT_BUSY` (with `Retry-After: 5`) |
| Request body > 10 MiB | 413 | `BODY_TOO_LARGE` |
| No `http_response` / `http_response_start` within `timeout_ms` (default 120 s, max 600 s via `X-Relay-Timeout-Ms`) | 504 | `AGENT_TIMEOUT` |
| No chunk for 60 s during a stream | connection aborted | – |
| Agent disconnected before the answer started | 502 | `AGENT_DISCONNECTED` |

Error body: `{"ok":false,"code":"AGENT_OFFLINE","message":"No agent connected for location 42"}`.

Answers from the engine itself (including its own 4xx/5xx) pass through unchanged and carry the header `X-Relay-Source: agent`. The relay's own errors carry `X-Relay-Source: relay`. This tells the backend apart "the agent said 409" from "the relay said 404".

### 5.6 Many users, one agent

| Limit | Default | Setting |
|---|---|---|
| Requests in flight per agent | 16 | `MAX_INFLIGHT_PER_AGENT` |
| Streamed answers at once per agent | 2 | `MAX_STREAMS_PER_AGENT` |
| Requests in flight across the relay | 2000 | `MAX_INFLIGHT_TOTAL` |
| Largest WebSocket message | 16 MiB | `WS_MAX_PAYLOAD` |

- **The relay does not queue;** over the limit it answers `429`. Queuing and ordering happen on the agent: Tally requests and runs share one queue, and the engine enforces one run at a time and the reference's lease rules.
- **Chunks of 256 KiB** let small answers (queries, status) interleave with a running download on the same socket.
- **Requests are independent:** replies may arrive in any order, and `request_id` matches them.

---

## 6. Relay HTTP API (for the backend)

### 6.1 Access

Every endpoint except `/health` requires both of these:
1. **`X-Relay-Key`** equal to `RELAY_KEY` (constant-time compare).
2. **An internal request:**
   - the TCP peer is in `API_ALLOWED_IPS` (default `127.0.0.1,::1`), **and**
   - the request has **no** `X-Forwarded-For` header.

   Apache adds that header to everything it forwards from the internet, so the API is unreachable through `https://datalynkr.com/apps/6969/…` even with the key.

`/health` stays public but returns only `{"ok":true,"service":"relay"}`.

### 6.2 Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness (public, minimal) |
| GET | `/agents` | Connected agents: `loc_id`, `status`, `connected_at`, `last_seen_at`, `hostname`, `device_type`, `agent_version`, `tally_online`, `active_job` |
| GET | `/agents/{loc_id}` | One agent: as above, plus the stored binding (`machine_id`, `approved_until`, `last_validated_at`) |
| ANY | `/agents/{loc_id}/http/{path}` | The general request (§5) |
| POST | `/admin/agents/{loc_id}/revoke` | Disconnect now (`4009`) and mark the binding `revoked` |
| POST | `/admin/agents/{loc_id}/release` | Clear the device binding; the next PC is validated as new |

The POC routes `/agents/:id/tally` and `/agents/:id/tally-status` are replaced by `/agents/{loc_id}/http/tally` and `/agents/{loc_id}/http/tally/status`. The demo backend in `wss_poc/backend` is updated to match.

---

## 7. Relay storage (MySQL 8.0)

```sql
CREATE TABLE agent_bindings (
  tally_loc_id        BIGINT UNSIGNED  NOT NULL PRIMARY KEY,
  status              ENUM('approved','pending','rejected','revoked') NOT NULL,
  reason_code         VARCHAR(40)      NULL,
  message             VARCHAR(500)     NULL,
  machine_id          CHAR(64)         NULL,
  install_id          CHAR(36)         NULL,
  mac                 VARCHAR(32)      NULL,
  tally_serial_no     VARCHAR(40)      NULL,
  tally_account_id    VARCHAR(190)     NULL,
  username            VARCHAR(190)     NULL,
  user_id             BIGINT UNSIGNED  NULL,
  org_id              BIGINT UNSIGNED  NULL,
  hostname            VARCHAR(120)     NULL,
  os                  VARCHAR(120)     NULL,
  device_type         ENUM('desktop','server') NULL,
  agent_version       VARCHAR(40)      NULL,
  approved_at         DATETIME(3)      NULL,
  recheck_due_at      DATETIME(3)      NULL,
  grace_until         DATETIME(3)      NULL,
  last_validated_at   DATETIME(3)      NULL,
  last_connected_at   DATETIME(3)      NULL,
  last_ip             VARCHAR(45)      NULL,
  created_at          DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_recheck (status, recheck_due_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE agent_events (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tally_loc_id  BIGINT UNSIGNED NULL,
  event         VARCHAR(40)     NOT NULL,   -- connected, approved, pending, rejected, device_mismatch, already_connected,
                                            -- recheck_ok, recheck_failed, grace_started, revoked, released, mac_changed, disconnected
  machine_id    CHAR(64)        NULL,
  install_id    CHAR(36)        NULL,
  ip            VARCHAR(45)     NULL,
  detail        JSON            NULL,       -- reason_code, close code, old/new mac … (never the token)
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_loc_time (tally_loc_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE request_log (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id    CHAR(36)        NOT NULL,
  tally_loc_id  BIGINT UNSIGNED NOT NULL,
  method        VARCHAR(8)      NOT NULL,
  path          VARCHAR(200)    NOT NULL,   -- without query string
  status        SMALLINT        NULL,
  source        ENUM('agent','relay') NULL,
  bytes         BIGINT UNSIGNED NULL,
  duration_ms   INT UNSIGNED    NULL,
  requested_by  BIGINT UNSIGNED NULL,
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_loc_time (tally_loc_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
```

- **Connected sockets are kept in memory only.** Approvals and bindings survive a relay restart. After a restart, agents reconnect and are accepted from `agent_bindings` with no backend call while their approval is valid.
- **Retention:** `agent_events` 180 days, `request_log` 30 days (the relay deletes older rows once a day).
- **Run in production:** exactly one relay process (PM2, fork mode, one instance). The connection registry is per process.

---

## 8. Relay settings (`relay/.env`)

| Name | Example | Notes |
|---|---|---|
| `HTTP_PORT` | `6969` | |
| `WS_PATH` | `/ws` | |
| `NODE_ENV` | `production` | production requires TLS on the agent side (§2.1) |
| `RELAY_KEY` | 64 hex chars | the same value in the backend |
| `API_ALLOWED_IPS` | `127.0.0.1,::1` | add the backend's LAN IP if it runs on another machine |
| `BACKEND_VALIDATE_URL` | `https://…/api/agent-relay/validate` | dev: the stub in `wss_poc/backend` |
| `BACKEND_TIMEOUT_MS` | `10000` | |
| `RECHECK_GRACE_HOURS` | `6` | |
| `PROVISION_WINDOW_MS` / `PROVISION_LIMIT_PER_IP` / `PROVISION_LIMIT_PER_TOKEN` | `600000` / `10` / `5` | registers without a Loc ID (§2.6) |
| `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` | | production: `localhost` |
| `REQUEST_TIMEOUT_MS` | `120000` | default for §5 |
| `HEARTBEAT_INTERVAL_MS` / `HEARTBEAT_MISS_LIMIT` | `25000` / `3` | |
| `MAX_INFLIGHT_PER_AGENT` / `MAX_STREAMS_PER_AGENT` / `MAX_INFLIGHT_TOTAL` | `16` / `2` / `2000` | |
| `WS_MAX_PAYLOAD` | `16777216` | |

---

## 9. Open points

| # | Question | Owner |
|---|---|---|
| 1 | ~~Exact allowlist~~ settled in §5.4 | done |
| 2 | ~~Engine header~~ settled in §5.4: the agent adds `X-Agent-Token` itself | done |
| 3 | Does the main backend run on the relay's server (calls `127.0.0.1`) or on another machine (its IP goes in `API_ALLOWED_IPS`)? | user |
| 4 | Should the agent push run progress to the relay (for a live view in the portal), or does the backend poll `/download/global/status`? v1: poll | user / backend |

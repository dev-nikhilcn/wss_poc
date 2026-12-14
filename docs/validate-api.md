# Agent Relay: Validate API (v1)

The **relay** calls this backend API to decide whether a Datalynkr desktop agent may connect.
It is a server-to-server call: agents never call it directly.

```
Desktop agent ──(WebSocket)──► Relay ──(HTTPS: this API)──► Datalynkr backend
                                 │
                                 └─ stores the approval and the device binding
```

The backend decides. The relay stores the result and enforces it:
- **one agent per Loc ID**;
- **one PC per Loc ID** (the device binding);
- **a re-check every 24 hours**.

---

## 1. When the relay calls it

| `request_type` | When |
|---|---|
| `connect` | An agent connects for a Loc ID that has no valid approval at the relay (first time, or after an earlier rejection) |
| `recheck` | Every 24 hours for each approved agent, to confirm it is still allowed (see section 7) |
| `rebind` | The user moves the connection to a new PC ("Use this PC") |

Reconnects within the 24 hours (PC restart, network drop) do **not** call the API. The relay uses its stored approval.

---

## 2. Request

```
POST {BACKEND_BASE}/api/agent-relay/validate
```

### Headers

| Header | Value | Notes |
|---|---|---|
| `X-Relay-Key` | shared secret | The same long random value in the backend's and relay's `.env`. Proves the caller is the relay |
| `Authorization` | `Bearer <token>` | The **user's portal token**: the same token `/login` returns and the agent already uses for `/data_cache/...` calls. Verify it as for any other portal API |
| `X-Request-Id` | uuid | For matching log lines on both sides |
| `Content-Type` | `application/json` | |

### Body

```json
{
  "request_type": "connect",
  "tally_loc_id": 42,
  "tally_serial_no": "777123",
  "tally_account_id": "accounts@demo.in",
  "tally_port": 9000,
  "username": "demo@example.com",
  "device": {
    "machine_id": "9f2c1e7a0b4d5c6e8f9a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6a",
    "mac": "A4-BB-6D-12-34-56",
    "install_id": "3b1d6c2e-8f4a-4e1b-9c7d-2a5f6e8b0c1d",
    "device_type": "desktop",
    "os": "Windows 11 Pro 10.0.26300",
    "hostname": "OFFICE-PC",
    "windows_user": "accounts",
    "rdp_session": false,
    "agent_version": "0.1.0"
  },
  "previous_machine_id": null,
  "agent_ip": "203.0.113.7"
}
```

### Fields

| Field | Type | Required | Description |
|---|---|---|---|
| `request_type` | `"connect"` \| `"recheck"` \| `"rebind"` | yes | See section 1 |
| `tally_loc_id` | integer \| null | yes, may be `null` | The Tally location the agent is configured for (from `/tally/connections/all`). **`null` only with `connect`**, when the account has no Tally connection yet: see section 3a |
| `tally_serial_no` | string | yes | Tally serial number, read from Tally's licence |
| `tally_account_id` | string \| null | yes, may be `null` | Tally account ID from the licence. `null` when Tally is closed at connect time or the licence is educational. Do not reject only because it is `null`; check it when present |
| `tally_port` | integer | yes | Port Tally listens on |
| `username` | string | yes | The email the user logged in with |
| `device.machine_id` | string, 64 hex chars | yes | sha256 of the Windows MachineGuid. **The device binding uses this value** |
| `device.mac` | string | yes | MAC of the main network card. For logs and display; can change (Wi-Fi vs cable) and does not block |
| `device.install_id` | string (uuid) | yes | Random ID per agent install and Windows user |
| `device.device_type` | `"desktop"` \| `"server"` | yes | `server` when the agent runs on Windows Server |
| `device.os` | string | yes | Windows edition and version |
| `device.hostname` | string | yes | Computer name |
| `device.windows_user` | string | yes | Windows user running the agent |
| `device.rdp_session` | boolean | yes | `true` when running in a Remote Desktop session |
| `device.agent_version` | string | yes | Agent version |
| `previous_machine_id` | string \| null | only for `rebind` | The `machine_id` of the PC being replaced |
| `agent_ip` | string | yes | The agent's public IP as the relay sees it |

---

## 3. Response

Always JSON. **Use HTTP 200 for a decision** (approved, pending or rejected), and other status codes only for errors.

### 200: approved

```json
{
  "status": "approved",
  "user_id": 123,
  "org_id": 45,
  "recheck_after_seconds": 86400,
  "message": "OK"
}
```

| Field | Type | Description |
|---|---|---|
| `status` | `"approved"` | Connection allowed |
| `user_id` | integer | Portal user, saved by the relay for logs |
| `org_id` | integer | Portal organisation, saved by the relay for logs |
| `recheck_after_seconds` | integer | When the relay must ask again. Use `86400` (24 h) unless the backend wants a different interval |
| `message` | string | Free text |

### 200: pending

```json
{
  "status": "pending",
  "reason_code": "AWAITING_ADMIN",
  "message": "Waiting for admin approval"
}
```

The agent shows `message` and retries every 5 minutes. **Not connected.**

### 200: rejected

```json
{
  "status": "rejected",
  "reason_code": "SERIAL_MISMATCH",
  "message": "This Tally (serial 777123) is not registered for location 42."
}
```

**Not connected.** The relay closes the connection and the agent shows `message` to the user exactly as written, so it should be clear to a non-technical user.

### 3a. Register without a Loc ID (`tally_loc_id: null`)

Sent only with `request_type: "connect"`, when the user's account has no Tally connection yet. The backend runs the usual checks (section 4, without the Loc ID ownership check) and then **finds or creates** the location for this Tally (`tally_serial_no`, `tally_account_id`, `tally_port`). It returns the Loc ID with the decision:

```json
{
  "status": "approved",
  "tally_loc_id": 990100,
  "user_id": 123,
  "org_id": 45,
  "recheck_after_seconds": 86400,
  "message": "OK"
}
```

- The field may be named `tally_loc_id`, `tally_locid`, `loc_id` or `id`. The relay checks them in that order and uses the first one that holds a positive integer.
- `approved` without a valid Loc ID is treated as a backend error, and the agent retries later.
- `pending` may carry the Loc ID too; the agent saves it and retries.
- **Required: the same `tally_serial_no` always returns the same Loc ID.** A repeat call (retry after a timeout, network drop, double click, agent closed before saving setup) must find the location created earlier, not create another one. Confirmed by the backend team.

### Errors

| HTTP | Body | Relay does |
|---|---|---|
| `401` | `{"reason_code":"TOKEN_EXPIRED","message":"..."}` | Asks the agent to renew its token, then calls again once |
| `401` | `{"reason_code":"TOKEN_INVALID","message":"..."}` | Same as above; if the second call also fails, the agent is rejected and the user must sign in again |
| `403` | `{"reason_code":"BAD_RELAY_KEY"}` | Logs an alarm; the agent is not connected |
| `400` | `{"reason_code":"BAD_REQUEST","message":"tally_loc_id missing"}` (on `recheck` / `rebind`) | Logs it; the agent is not connected |
| `5xx` / no answer within 10 s | any | Backend unavailable (see section 7) |

### `reason_code` values

| Code | Use with | Meaning |
|---|---|---|
| `LOC_NOT_OWNED` | rejected | The user has no access to this Loc ID |
| `SERIAL_MISMATCH` | rejected | The Tally serial is not the one registered for this Loc ID |
| `ACCOUNT_MISMATCH` | rejected | The Tally account ID does not match the Loc ID |
| `SUBSCRIPTION_INACTIVE` | rejected | The organisation's subscription is not active |
| `DEVICE_NOT_ALLOWED` | rejected | Device not allowed by policy (for example `device_type: server` when servers are not allowed) |
| `USER_BLOCKED` | rejected | The user's account is disabled |
| `AWAITING_ADMIN` | pending | An admin must approve first (new location or move to a new PC, depending on policy) |
| `TOKEN_EXPIRED` | 401 | Token expired |
| `TOKEN_INVALID` | 401 | Token not valid |
| `BAD_RELAY_KEY` | 403 | Wrong or missing `X-Relay-Key` |
| `BAD_REQUEST` | 400 | Missing or invalid fields |

New codes may be added later; the relay treats an unknown code by its `status`.

---

## 4. What the backend checks, in order

1. **`X-Relay-Key`** equals the configured secret. If not: `403 BAD_RELAY_KEY`.
2. **Body** has all required fields with the right types. If not: `400 BAD_REQUEST`.
3. **Token** is valid and not expired, which gives the user. If not: `401 TOKEN_EXPIRED` / `TOKEN_INVALID`.
4. **User** is active. If not: `rejected USER_BLOCKED`.
5. **The user has access to `tally_loc_id`.** If not: `rejected LOC_NOT_OWNED`.
6. **`tally_serial_no` matches**, and **`tally_account_id` matches when it is not `null`**, what the portal has for that Loc ID. If not: `SERIAL_MISMATCH` / `ACCOUNT_MISMATCH`.
   If the portal has no serial for the Loc ID yet, the backend may save it on the first `connect` and approve.
7. **Subscription** is active. If not: `rejected SUBSCRIPTION_INACTIVE`.
8. **Policy:**
   - `connect`: `approved`, or `pending AWAITING_ADMIN` if new locations need an admin's approval.
   - `recheck`: `approved` if all checks above pass.
   - `rebind`: `approved`, or `pending AWAITING_ADMIN` until an admin approves the move in the portal.

---

## 5. Device binding (enforced by the relay, explained here for context)

- After `approved`, the relay stores `tally_loc_id → machine_id`.
- **Same `machine_id` connects again:** accepted with no API call while the approval is valid.
- **Different `machine_id` for the same Loc ID:** rejected by the relay ("This Tally is linked to another computer"). The user can choose "Use this PC" in the agent, which sends `rebind`.
- **A second agent for the same Loc ID while one is already connected** (for example another Remote Desktop user on the same server): rejected by the relay.
- **`mac` changes:** logged, not blocked.

---

## 6. Rules for the implementation

- **Response time:** answer within **10 seconds** (aim for under 1 s). The relay times out after 10 s.
- **Safe to repeat:** the same request may arrive more than once (retries after timeouts). Return the same decision and create no duplicates.
- **Only `approved` lets an agent in.**
- **HTTPS only** in production.
- **Logging (recommended):** save each decision with `X-Request-Id`, `request_type`, `tally_loc_id`, `user_id`, `machine_id`, `status`, `reason_code` and the time. This is what an admin screen would show later.
- **Do not log the token.**

---

## 7. The 24-hour re-check and backend downtime

1. When `recheck_after_seconds` has passed, the relay asks the connected agent for its current token (the agent renews its own token every few hours) and calls the API with `request_type: "recheck"`.
2. The relay acts on the answer:

| Answer | Result |
|---|---|
| `approved` | Valid for another `recheck_after_seconds`. The user notices nothing |
| `rejected` / `401` after a token renewal | The agent is disconnected and the user sees `message` |
| No answer / `5xx` | The existing approval stays valid for up to **6 more hours** while the relay retries every 15 minutes. It disconnects only if the backend still has not answered by then |

The relay spreads re-checks out, so the API sees a steady trickle rather than all agents at once.

---

## 8. Relay endpoints the backend can call (optional; for admin screens later)

Both require the header `X-Relay-Key`. They are reachable only from the backend's server.

| Endpoint | Effect |
|---|---|
| `POST {RELAY}/admin/agents/{tally_loc_id}/revoke` | Disconnects the agent now and blocks the Loc ID until it is approved again (the next `connect` calls this API) |
| `POST {RELAY}/admin/agents/{tally_loc_id}/release` | Clears the device binding so another PC can connect (still validated by this API) |

Response: `{"ok": true}` or `{"ok": false, "error": "..."}`.

Without these, a change made in the portal takes effect at the next re-check, within 24 hours at most.

---

## 9. Example calls for testing

```bash
# approved
curl -X POST "$BACKEND_BASE/api/agent-relay/validate" \
  -H "X-Relay-Key: $RELAY_KEY" \
  -H "Authorization: Bearer $USER_TOKEN" \
  -H "X-Request-Id: 6f1c0d7e-1111-4a2b-9c3d-000000000001" \
  -H "Content-Type: application/json" \
  -d '{"request_type":"connect","tally_loc_id":42,"tally_serial_no":"777123","tally_account_id":"accounts@demo.in","tally_port":9000,"username":"demo@example.com","device":{"machine_id":"9f2c1e7a0b4d5c6e8f9a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6a","mac":"A4-BB-6D-12-34-56","install_id":"3b1d6c2e-8f4a-4e1b-9c7d-2a5f6e8b0c1d","device_type":"desktop","os":"Windows 11 Pro 10.0.26300","hostname":"OFFICE-PC","windows_user":"accounts","rdp_session":false,"agent_version":"0.1.0"},"previous_machine_id":null,"agent_ip":"203.0.113.7"}'
```

Cases the backend should handle (the relay's tests will cover them):

| # | Input | Expected |
|---|---|---|
| 1 | Valid token, user owns Loc ID, serial matches | `200 approved` |
| 2 | Missing or wrong `X-Relay-Key` | `403 BAD_RELAY_KEY` |
| 3 | Expired token | `401 TOKEN_EXPIRED` |
| 4 | Garbage token | `401 TOKEN_INVALID` |
| 5 | Loc ID of another organisation | `200 rejected LOC_NOT_OWNED` |
| 6 | Wrong serial for the Loc ID | `200 rejected SERIAL_MISMATCH` |
| 7 | Subscription inactive | `200 rejected SUBSCRIPTION_INACTIVE` |
| 8 | `rebind` with admin approval required | `200 pending AWAITING_ADMIN` |
| 9 | `rebind` after the admin approved | `200 approved` |
| 10 | Same request sent twice | Same answer both times |
| 11 | `tally_loc_id` missing on `recheck` or `rebind` | `400 BAD_REQUEST` |
| 12 | `connect` with `tally_loc_id: null`, new Tally serial | `200 approved` with a new Loc ID |
| 13 | Case 12 sent again | Same Loc ID as case 12 |

---

## 10. Configuration needed on the backend

| Setting | Example | Notes |
|---|---|---|
| `RELAY_KEY` | 64 random characters | Same value as the relay's. Generate with `openssl rand -hex 32` |
| `RELAY_BASE_URL` | `https://<relay-host>/wss_poc` | Only needed for section 8 and for the later Tally/download calls through the relay |

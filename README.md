# Tally Reverse WebSocket Relay POC

Connectivity POC:

```text
UI (React) → backend (Node) → relay (Node) → agent (Electron) → Tally
```

The Electron agent opens a **persistent outbound** WebSocket to the relay, pings on an interval (~25s), reconnects with backoff, and serializes Tally XML requests to local Tally. No port forwarding / Cloudflare Tunnel.

## Packages

| Folder | Role |
|--------|------|
| `relay/` | WS registry + `request_id` routing + HTTP for backend |
| `backend/` | UI-facing Express API (`/api/*`) that calls the relay |
| `agent/` | Electron agent (outbound WS + queue + local Tally POST) |
| `frontend/` | Lightweight React tester |
| `deployment/` | Example Caddyfile (after local works) |

## Local ports

| Process | URL |
|---------|-----|
| Relay HTTP + WS | `http://127.0.0.1:8080` · `ws://127.0.0.1:8080/ws` |
| Backend | `http://127.0.0.1:3000` |
| Frontend | `http://127.0.0.1:5173` (Vite proxies `/api` → backend) |
| Tally | local URL from agent port GUI / `TALLY_URL` (often `8118` or `9000`) |

Default shared token: `poc-agent-token`  
Default agent id: `agent-local-1`

## Agent Tally port (GUI)

In the Electron agent window, set the local Tally port → **Apply**.  
It updates immediately and persists to Electron `userData/agent-settings.json`. Use **Test** to probe local Tally.

## Frontend panels

- Backend / relay / agents
- Tally online/offline for selected agent (`GET /api/agents/:id/tally-status`)
- Company list (`GET /api/agents/:id/companies`) via `CP_CompanyList` TDL XML
- Existing raw XML request / response panel

## Message types (agent ↔ relay)

- `register` / `register_ack`
- `ping` / `pong`
- `tally_request` / `tally_response`
- `tally_status` / `tally_status_response`

## Install (once per package)

From repo root `wss_poc`:

```powershell
cd relay
npm install

cd ..\backend
npm install

cd ..\agent
npm install

cd ..\frontend
npm install
```

`.env` files are already present (copied from the examples). Adjust `TALLY_URL` if your Tally port is not `9000` (TestingAgent often uses `8118`).

## Run locally (4 terminals)

Start in this order:

**1. Relay**

```powershell
cd c:\Users\ADMIN\Desktop\project_poc\wss_poc\relay
npm start
```

**2. Backend**

```powershell
cd c:\Users\ADMIN\Desktop\project_poc\wss_poc\backend
npm start
```

**3. Frontend**

```powershell
cd c:\Users\ADMIN\Desktop\project_poc\wss_poc\frontend
npm run dev
```

Open: http://127.0.0.1:5173

**4. Agent (Electron)**

```powershell
cd c:\Users\ADMIN\Desktop\project_poc\wss_poc\agent
npm start
```

Confirm the agent window shows **online** + **registered**.

**5. Tally**

Have Tally running with XML HTTP enabled on the URL in `agent/.env`.

In the UI: select the agent → Send sample XML → inspect response + duration.

## Deploy (datalynkr.itcatalystindia.com)

Public paths are prefixes. Node listens on localhost. The site reverse proxy must strip the prefix and forward the WebSocket upgrade.

| Public URL | Local process |
|------------|----------------|
| `https://datalynkr.itcatalystindia.com/wss_backend/api/...` | backend `127.0.0.1:9696` |
| `https://datalynkr.itcatalystindia.com/wss_relay/health` | relay `127.0.0.1:6969` |
| `wss://datalynkr.itcatalystindia.com/wss_relay/ws` | same relay, path `/ws` after the strip |
| `https://www.datalynkr.com/Development/wss_poc/` | contents of `frontend/dist` |

Env files to copy on the server: `deployment/backend.env`, `deployment/relay.env`. Customer PCs use `deployment/agent.env` (unique `AGENT_ID` per PC, same `AGENT_TOKEN` as the relay).

`npm run build` in `frontend` uses base `/Development/wss_poc/` and API `https://datalynkr.itcatalystindia.com/wss_backend/api`. Local `npm run dev` still uses `/api` via Vite.

### Order

1. **Backend.** Copy `backend/`, `npm install`, copy `deployment/backend.env` to `backend/.env`, `npm start`.
2. **Relay.** Copy `relay/`, `npm install`, copy `deployment/relay.env` to `relay/.env`, `npm start`.
3. **Reverse proxy** on the existing site: `/wss_backend/*` → `127.0.0.1:9696`, `/wss_relay/*` → `127.0.0.1:6969`, prefix stripped, WebSocket upgrade enabled on `/wss_relay/ws`.
4. **Checks:** `http://127.0.0.1:6969/health`, `http://127.0.0.1:9696/api/health`, then the same paths on `https://datalynkr.itcatalystindia.com`.
5. **Frontend.** `npm run build` in `frontend`, upload everything inside `dist/` to the `Development/wss_poc` web folder.
6. **Agent.** Copy `deployment/agent.env` to `agent/.env` on the Tally PC, `npm start`, set the Tally port in the window, then open the page.

## Smoke checks without the UI

```powershell
curl http://127.0.0.1:8080/health
curl http://127.0.0.1:3000/api/health
curl http://127.0.0.1:3000/api/agents
```

## Out of scope (intentionally)

SQLite/Redis, Cloudflare Tunnel, sync/DB, chunking/gzip frames, Windows proxy, multi-relay Redis routing, production auth.

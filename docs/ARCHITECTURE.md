# Architecture

Ranch-Geek Billing is a **LAN-first desktop suite** built from three independent
processes. Each component has its own Python environment and its own UI, so a customer
PC never needs the admin or server packages installed, and the admin can be restarted
without touching the server.

```mermaid
flowchart LR
  subgraph ServerHost["Server / cashier machine"]
    direction TB
    Admin["Administrador<br/>WebView2 + local FastAPI host"]
    API["Server<br/>FastAPI REST + WebSocket"]
    DB[("SQLite<br/>cybercafe.db")]
    Assets["assets / static<br/>uploads · media"]
    API --- DB
    API --- Assets
  end
  subgraph ClientHost["Each customer PC"]
    Client["Cliente UI<br/>WebView2 lockscreen / panel"]
    Host["Native host<br/>kiosk · capture · printing · commands"]
    Client --- Host
  end
  Phone["Customer portal<br/>mobile browser"] --> API
  Admin -->|HTTP / WebSocket :8060| API
  Client -->|HTTP / WebSocket :8060| API
  Admin -.->|UDP discovery :34290| Host
  Admin -.->|TCP commands :10099| Host
  Admin -.->|GET /frame :9987| Host
```

## Components

### Server (`Server/`)

- **FastAPI** application (`backend/main.py`) with lifespan startup running database
  migrations and seed data.
- **SQLAlchemy async** models; default database is SQLite (`backend/models/database.py`)
  created next to the server files. Alembic is included for explicit migrations.
- **REST** routes under `backend/routes/` (stations, clients, dashboard, users, config,
  tariffs, lockscreen, promotions, codes, printing, game metadata/accounts, cash, cash
  shift, cafeteria, backup, updates, local file system, support, remote, reservations,
  portal, rewards) and a **WebSocket** route (`ws.py`) via a connection manager.
- **Services** (`backend/services/`): session/billing engine (`crud.py`), pricing
  (`pricing.py` / `PricingService`), background monitor (`background_tasks.py`),
  cashier/cash logic, permissions and helpers.
- **Shared** (`shared/`): Pydantic schemas, constants and utilities shared by routes.
- Uploaded and generated media are served from `Server/assets` and `Server/static`.

**Threads/loops in the server process**

1. HTTP/WebSocket server (uvicorn).
2. Background task loop: expiry/limits monitor, periodic maintenance, notification
   dispatchers and LAN beacon.
3. Any request handlers.

### Administrador (`Administrador/`)

- **Python host** (`host/`): starts a local FastAPI app that serves the static UI and
  proxies `/api` + WS to the selected server; opens a native WebView2 window with
  `pywebview` (or the system browser with `--browser`).
- **UI** (`ui/`): vanilla HTML/CSS/ES modules. Each screen is an HTML fragment under
  `ui/screens`, its JS module under `ui/js`, styles under `ui/css`; the router mounts
  them into the app shell. Translation files live under `ui/lang`.
- Host-specific helpers: XLSX reader/writer, file pickers, config store, tray icon,
  firewall port opener, hardware view (`estaciones_hardware.js`) and screen previews.
- The **mock API** (`host/mock_api.py`, `demo_*.json`) powers the demo mode with no
  server and no database access.

### Cliente (`Cliente/`)

- **Python host** (`host/`): local UI server, WebView2 window and a set of native
  Windows capabilities. On normal start it enables kiosk hardening; `--dev` and
  `--browser` are safe development modes.
- **UI** (`ui/`): lock screen, session panel, pause overlay, games menu (`ui/menu`),
  language packs. The same ES-module conventions as the admin.
- The host reads the window mode pushed by the admin/tray and calls an injected JS hook
  (`window.__rgWindowMode`) so the compact/mini layouts sync immediately; a polling
  fallback exists as well.

### Native integrations (client)

| Area | Files | Notes |
|---|---|---|
| Kiosk | `host/kiosk.py`, `hardening.py`, `inactivity.py`, `content_guard.py`, `power.py`, `input_ctl.py` | Window styles, keyboard hooks, shortcut blocking, top-most, inactivity coverage, restarts/shutdowns. |
| Screen capture | `host/capture.py`, `frame.py`, `frame_server.py` | MSS + OpenCV/Pillow capture on demand; HTTP `GET /frame` returns the latest JPEG; no frame → 503. Frames are only generated while an admin requests them. |
| Hardware | `host/hardware.py`, `monitor.py` | CPU, RAM, GPU, temperatures and network telemetry. |
| Commands | `host/commands.py` | Remote file listing/transfer, volume, running tasks, app launch, script/batch jobs and power actions. |
| Printing | `host/print_engine.py`, `print_jobs.py`, `print_analyzer.py`, `print_pricing.py`, `_print_system.py` | PDF/HTML/text/image parsing, page coverage pricing, GDI+ print via pythonnet, spool job tracking. |
| Games | `host/games.py`, `menu_bridge.py`, `robot_engine.py` | Catalog, launch arguments, external store URIs, game accounts with encrypted passwords (Fernet) and login robot steps. |

## Billing model

### Session lifecycle

```
start → ACTIVE ⇄ PAUSED → COMPLETED
                    ↘ CANCELLED (finalize without charge)
```

- `sessions` stores station, customer (nullable = public/guest), rate snapshot,
  `minutes_limit`, `money_limit`, timestamps, elapsed seconds, cost, status and payment
  method.
- Starting a station checks for an existing active/paused session first and returns it
  (idempotent start). If the station row is stale (`in_use` without a session), it is
  reset and the start proceeds.
- `end` accepts `already_charged` and `operator_id`: the admin first records the cash
  movement / balance debit, then closes without creating a second movement.
- `settle_session` / `close_session` accept a `cap_total` used by automatic limits.
- `convert` changes between limited and open modes; `add-time`, `add-money` and rate
  changes update the running session while keeping the previous rate history.

### Limits

The background monitor (`backend/services/background_tasks.py`) wakes frequently (every
5 s) and looks at active limited sessions. For each one it computes elapsed time and:

- **minutes limit** → reached when `elapsed ≥ minutes_limit × 60`;
- **money limit** → `money_seconds = money_limit / rate_per_hour × 3600` when the rate
  is positive; reached when elapsed passes those seconds (with a fallback comparison on
  the calculated amount if the rate is zero).

At the limit it settles the session with a **cap** equal to the configured total
(the money limit, or the minutes limit converted to money at the rate), trims the stored
duration to the limit for money-based sessions, marks the station `available`, broadcasts
`session_limit_reached` and `session_ended`, and never creates a duplicate cash movement.

The admin and client show the same arithmetic as a countdown: the smaller of the
minutes limit and the money-derived seconds. The server is still authoritative.

### Pricing

- Monetary maths uses `Decimal` in `PricingService`.
- Rates can come from a station, an assigned tariff, or a group tariff (fallback to the
  global default rate).
- Rules support blocks, priority by group/time and caps; packages/presets provide
  fixed-price time; presets are configured in `system_config` (`station_presets_json`,
  `quick_time_buttons_json`, `quick_amount_buttons_json`).
- The admin's price for a time preset is requested from the server (per group/plan), so
  it matches checkout; money presets display the equivalent time computed from the
  selected effective rate.

## Real-time updates

- **WebSocket** connections from admin and clients; the server's manager sends events
  (`session_started`, `session_ended`, `session_limit_reached`, station changes, chat
  messages, café orders…).
- Clients have periodic HTTP fallback (snapshot refresh); the admin displays a
  real-time connection indicator and falls back to polling if needed.
- Admin and client UI timers compute between server events but resynchronise with the
  server snapshot.
- Chat/order refresh has a 15-second fallback in the admin; WebSocket is primary.

## Networking and ports

| Port | Protocol | Side | Used for |
|---:|---|---|---|
| 8060 | TCP | server | Main API + WebSocket. |
| 34290 | UDP | server | Discovery beacon (broadcast on LAN). |
| 10099 | TCP | client host | Admin ↔ client native command channel. |
| 9987 | TCP | client host | `/frame` JPEG preview for the admin "Vista" wall. |
| 8765 | TCP | admin host | Fixed localhost admin UI port (packaged default). |
| ephemeral | TCP | admin/client host | Local UI server fallback; always bound to 127.0.0.1. |

The Windows installer opens firewall rules for the LAN-facing ports; the admin's
Network configuration has an "Open firewall ports" helper that runs an elevated script.

## Configuration and storage

| Item | Location | Notes |
|---|---|---|
| Server environment | `Server/.env` (create from `.env.example`) | `SECRET_KEY`, CORS origins, default rate, ports, default currency. **Never committed.** |
| Server database | `Server/cybercafe.db` (or `RANCHGEEK_HOME`) | Live data. Use backups; not in the repository. |
| Server media | `Server/assets`, `Server/static` | Uploaded images/video, product images and defaults. |
| Server settings | `system_config` table + route `config.py` | Business/brand, presets, kiosk dashboard config, portal, integrations. |
| Admin config | `Administrador/config/admin.json` | Server URL, allow LAN scan, operator label. |
| Client config | `Cliente/config/cliente.json` | Server URL, station name/id, monitor port, capture options, kiosk flags. |
| Local app data | `%LOCALAPPDATA%/RanchGeekBilling` | Per-machine cache (last server, secret for local server installs). |
| Backups | `Server/backups` + optional secondary path | SQLite `.backup` API, integrity check, restore with `pre-restore` copy. |

### Database notes

- SQLite in WAL-compatible mode; connection via SQLAlchemy async + aiosqlite.
- Startup runs lightweight column migrations (`ensure_session_billing_columns`,
  `ensure_hardware_reading_columns`, support-chat columns) so an older database upgrades
  in place. Alembic scripts are also present for controlled migrations.
- `tests/test_charging_golden.py` holds golden cases that compare quote simulation and
  session billing; `tests/test_backups.py` covers backup/restore behaviour.

## Security model and trust boundaries

- Designed for a **trusted LAN**. The API runs on plain HTTP: TLS termination and a
  reverse proxy are the operator's responsibility if remote access is ever needed.
- Authentication uses JWT (python-jose) with a secret from `SECRET_KEY` or a locally
  generated secret file. Default development credentials must be changed before use.
- The admin UI is served only on localhost by its Python host; browsers should not be
  exposed to the LAN.
- Client hosts accept native commands from the admin; put the LAN behind a router or
  isolated VLAN and restrict who can reach ports 10099/9987/8060.
- Secret material (`.env`, customer database, backups, logs) is excluded from this
  repository.

## Repository conventions

- Language: source identifiers and comments are Spanish-first; new documentation is
  English. UI translations live in `ui/lang`.
- Python line endings/encoding: UTF-8. Windows-first paths are handled in the hosts.
- No build output is committed (`*.pyc`, `.venv`, `installer/build`, `Server/updates`,
  logs, databases).

## Where to look in the code

| To change… | Look at |
|---|---|
| Session start/stop/convert/extensions | `Server/backend/routes/stations.py` |
| Automatic limit closing | `Server/backend/services/background_tasks.py`, `services/crud.py` |
| Pricing and tariffs | `Server/backend/services/pricing.py`, `routes/tariffs.py` |
| Cash, POS, café, clients, reports | `Server/backend/routes/{cash,cash_shift,cafeteria,clients,reports}.py` |
| Admin screen UI | `Administrador/ui/js/<screen>.js`, `ui/css`, `ui/screens` |
| Station board, charge dialog | `Administrador/ui/js/estaciones.js` |
| Client panel, compact view | `Cliente/ui/js/panel.js`, `ui/css/panel.css`, `ui/screens/panel.html` |
| Client host / kiosk | `Cliente/host/kiosk.py`, `host/server.py`, `host/main.py` |
| Installer | `installer/RanchGeek.iss`, `installer/build_*.ps1` |

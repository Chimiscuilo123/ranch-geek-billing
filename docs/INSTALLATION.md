# Installation and development guide

This guide covers a manual developer installation from source. For end users, the
project is distributed as a Windows installer (`RanchGeek-Setup.exe`) built from the
`installer/` scripts.

## 1. Requirements

| Machine | What to install |
|---|---|
| **Server / cashier PC** (one) | Python 3.11+, `Server/` and `Administrador/` |
| **Each customer PC** (N) | Python 3.11+, `Cliente/` only |
| All PCs | Windows 10/11 64-bit, WebView2 Runtime (preinstalled on Windows 11) |

Each app gets **its own virtual environment**. Do not install the client on the server
PC unless you are testing it; for tests use `--dev` or `--demo`.

## 2. Environment file

Copy `Server/.env.example` to `Server/.env` and edit at least `SECRET_KEY`:

```powershell
cd Server
copy .env.example .env
.venv\Scripts\python -c "import secrets; print(secrets.token_hex(32))"
```

| Variable | Default | Meaning |
|---|---|---|
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | localhost / postgres | Legacy PostgreSQL settings — the active database is SQLite. Kept for optional future use. |
| `SERVER_HOST` | `0.0.0.0` | Interface where uvicorn listens (passed with `--host` too). |
| `SERVER_PORT` | `8060` | API port. |
| `ALLOWED_ORIGINS` | localhost origins | Comma-separated CORS origins. |
| `SECRET_KEY` | — | JWT signing secret. Generate a unique, long random value. |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `1440` | Token lifetime. |
| `DEFAULT_RATE_PER_HOUR` | used when a station tariff is empty | Default hourly rate. |
| `CURRENCY` | `MXN` | Currency code shown in the admin. |
| `TOTAL_STATIONS` | `20` | Initial station count hint. |

The server also reads extra ports from `config.py` (`BEACON_PORT=34290`,
`CLIENT_PREVIEW_PORT=9987`, `CLIENT_MONITOR_PORT=10099`).

> **Never commit `Server/.env`, `Server/cybercafe.db`, backups or logs.** They are in
> `.gitignore`.

## 3. Start the server (cashier machine)

```powershell
cd Server
py -m venv .venv
.venv\Scripts\python -m pip install --upgrade pip
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m uvicorn backend.main:app --host 0.0.0.0 --port 8060
```

- The shell prints the machine LAN IP; clients use it.
- First launch creates the SQLite schema and seed data automatically.
- Verify: open `http://127.0.0.1:8060/api/health` (HTTP 200) and the interactive API
  docs at `/docs`.
- To stop: Ctrl+C. The database file is `cybercafe.db` in the same folder.

Windows shortcut alternative: `Server\INICIAR.bat` does the same using its `.venv`.

## 4. Start the administrator

```powershell
cd Administrador
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m host.main --server 192.168.1.10
```

- The admin opens in a WebView2 window. It also starts a local UI server (default port
  8765; localhost only) for the page assets.
- Optional flags: `--dev` (DevTools + console), `--browser` (use the default browser),
  `--demo` (mock data, no server), `--server <ip>` (override config).
- First login uses the seeded administrator account. Change the password immediately
  in **Configuration → Admins/Cashiers**.
- If it cannot find the server, use `--server <server-ip>`; the server IP is printed at
  server startup.

## 5. Start a customer PC (development mode)

```powershell
cd Cliente
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m host.main --server 192.168.1.10 --station PC-01 --dev
```

- `--dev` and `--browser` are **safe**: they do not lock the keyboard or apply kiosk
  policies. Use them while configuring and testing.
- In production start without `--dev` (or via the installed shortcut) so the kiosk
  host applies Windows restrictions. Configure the station name and server from the
  first-run screen or `Cliente/config/cliente.json`.
- To stop the host, close the window (or end the process).

## 6. Demo modes (no server, no database writes)

```powershell
# Administrator demo with mock API
Administrador\.venv\Scripts\python -m host.main --demo

# Client demo: the lock screen accepts any demo credential and uses the demo API
Cliente\.venv\Scripts\python -m host.main --demo --dev
```

The demo uses `Administrador/host/mock_api.py` and `Cliente/host/demo_api.py` with
sample stations, customers, products and sessions. It never touches the real SQLite
database and does not modify the Windows registry. Use `--browser` to open in Edge.

## 7. Network and firewall

| Port | Protocol | Side | Purpose |
|---:|---|---|---|
| 8060 | TCP | server | API + WebSocket |
| 34290 | UDP | server | LAN discovery beacon |
| 10099 | TCP | client host | admin commands |
| 9987 | TCP | client host | live screen preview (`/frame`) |
| 8765 | TCP | admin host | local admin UI (127.0.0.1 only) |

- The server listens on all interfaces (`0.0.0.0:8060`); admin and client hosts bind
  locally.
- If Windows Firewall blocks traffic: in **Configuration → Network** use
  **Open firewall ports** (runs an elevated script), or create the inbound rules
  manually. The Inno Setup installer adds them automatically.
- Test from the server PC: `Test-NetConnection 192.168.1.10 -Port 8060`.
- Preview: from the admin PC open `http://<client-ip>:9987/frame` — a JPEG means the
  client is capturing; HTTP 503 means the capture is not yet available.

## 8. Manual tests

Server tests are standard pytest tests (send the ones in `Server/tests`):

```powershell
cd Server
.venv\Scripts\python -m pip install pytest pytest-asyncio
.venv\Scripts\python -m pytest tests
```

`test_charging_golden.py` checks the pricing engine against golden quotes;
`test_backups.py` covers the backup/restore helper. The client has a small test for
inactivity logic in `Cliente/tests`.

## 9. Building installers (developers)

The packaging scripts are in `installer/`:

```powershell
# Build PyInstaller one-dir apps (servidor / administrador / cliente)
powershell -ExecutionPolicy Bypass -File installer\build_exes.ps1 -Apps servidor
powershell -ExecutionPolicy Bypass -File installer\build_exes.ps1 -Apps administrador
powershell -ExecutionPolicy Bypass -File installer\build_exes.ps1 -Apps cliente

# Build Inno Setup installer (requires Inno Setup 6)
powershell -ExecutionPolicy Bypass -File installer\build_installer.ps1
```

- Outputs go to `installer/build/exes/<app>/` and `installer/build/RanchGeek-Setup.exe`
  (ignored by git).
- The Inno Setup script (`installer/RanchGeek.iss`) bundles the server/admin/client,
  optionally installs the trust certificate, adds firewall rules, and supports
  `/VERYSILENT /SUPPRESSMSGBOXES /COMPONENTS="servidor,administrador,cliente" /DIR=…`.
- Code signing is done with `signtool` (SHA-256, timestamped); a certificate is normally
  supplied by the distributor. Never commit private keys.
- The launcher (`build_launcher.ps1`) builds the tray app that starts server and admin
  together.

### Updating clients

The server exposes update endpoints (`backend/routes/updates.py`). In the packaged
system new setup builds are placed under `Server/updates` and clients can be updated
from the admin. Always keep the server and clients on compatible versions and back up
the database before updates.

## 10. Troubleshooting

| Symptom | What to check |
|---|---|
| Admin says it cannot connect | Server running? Correct port 8060? `--server <ip>`? Firewall TCP 8060 open? |
| Client says "sin conexión" | Same as above + UDP 34290; station registered in the admin? |
| Preview shows "Sin vista previa" | Client online but `/frame` 503: check capture backend (MSS/Pillow), port 9987 rule, client host log. |
| Station says "already has an active session" but appears free | Restart the admin to refresh; starting again returns the existing session (idempotent). |
| Login fails in browser/dev | Use the app host; opening `ui/index.html` directly with `file://` is not supported (needs the local host API). |
| Installer is blocked by SmartScreen | It is signed (publisher shows after certificate trust); until reputation builds, choose "More info → Run anyway". |
| Database is locked / cannot write | Stop the server before restoring backups; never edit `cybercafe.db` while the server is running. |

For details about the design see [ARCHITECTURE.md](ARCHITECTURE.md) and for the full
feature list see [FEATURES.md](FEATURES.md).

# Ranch-Geek Billing

[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![WebView2](https://img.shields.io/badge/Windows-WebView2-2563eb?logo=microsoftedge&logoColor=white)](https://learn.microsoft.com/microsoft-edge/webview2/)
[![SQLite](https://img.shields.io/badge/Database-SQLite-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0f172a?logo=windows&logoColor=white)](#requirements)
[![Status](https://img.shields.io/badge/status-beta%201.1.1-7c3aed)](#project-status)
[![Release](https://img.shields.io/github/v/release/Chimiscuilo123/ranch-geek-billing?include_prereleases&label=release&color=3b82f6)](https://github.com/Chimiscuilo123/ranch-geek-billing/releases)

![Ranch-Geek Billing banner](docs/screenshots/banner.png)

**A self-hosted, LAN-first management suite for cyber cafés on Windows.** It combines
real-time time and money billing, a full cash-register POS, a café and inventory module,
customer accounts and loyalty, reports, and a locked-down kiosk client for every PC.

> **[Download](#download)** · **[Feature tour](#feature-tour)** ·
> **[Screenshots](#screenshots)** · **[Architecture](#architecture)** ·
> **[Quick start](#quick-start)** · **[Documentation](#documentation)**

## Download

[**➜ Latest release**](https://github.com/Chimiscuilo123/ranch-geek-billing/releases/latest)
— download `RanchGeek-Setup.exe` and verify it against `SHA256SUMS.txt` (Windows
PowerShell: `Get-FileHash .\RanchGeek-Setup.exe -Algorithm SHA256`).

Highlights of this release are in
[docs/release-notes-v1.1.1-beta.md](docs/release-notes-v1.1.1-beta.md).

---

## Why Ranch-Geek Billing

| | |
|---|---|
| 🖥️ **Three decoupled apps** | `Server` (FastAPI API + SQLite), `Administrador` (operator WebView2 window) and `Cliente` (kiosk WebView2 window on each PC). Each has its own Python environment. |
| ⏱️ **Billing that fits a real counter** | Open time, fixed-time packages, money-limited sessions, prepaid or post-paid, with a tariff engine (rules, groups and tiers), price simulator and automatic limit enforcement. |
| 💵 **Real cash-register workflow** | Take payments by cash, card, transfer or customer balance; calculate change from the cash received; record shifts, income and expenses; print tickets. |
| ☕ **Café inside the PC** | Customers order from the kiosk with their balance, the operator sees the order live, stock is updated, and pending orders can be charged together with the session. |
| 🧑‍🤝‍🧑 **Customers and loyalty** | Balance, points, tiers, memberships with expiry, PIN/password, receipts and movement history. |
| 📊 **Reports that close the day** | Eight KPIs and ten report tabs (sessions, members, café, income by day/group, hourly usage, top clients, POS sales, cash closings, PC usage) with CSV export. |
| 🎮 **Gaming menu and desktop control** | Curated game launcher, per-PC menu, custom media, hardware telemetry, remote screen preview and command actions (shutdown, restart, Wake-on-LAN, files, volume, tasks…). |
| 🔒 **Kiosk-grade Windows client** | Lock screen, login by password/PIN, pause, inactivity handling, keyboard/mouse hardening, a native print engine and a host API for the UI. |

---

## Screenshots

All screenshots were captured in the demo/QA environment with sample data.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/admin-stations.png" alt="Stations dashboard"><br>
      <b>Stations</b> — live board with cards, filters, timers and quick actions.
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/admin-pos.png" alt="Point of sale"><br>
      <b>POS</b> — tickets, catalog, stock, cash register and checkout.
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/screenshots/admin-reports.png" alt="Reports"><br>
      <b>Reports</b> — KPIs and 10 tabbed reports with CSV export.
    </td>
    <td align="center">
      <img src="docs/screenshots/admin-clients.png" alt="Clients"><br>
      <b>Clients</b> — balances, points, memberships, receipts and history.
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/screenshots/admin-games.png" alt="Games"><br>
      <b>Games</b> — catalog, categories, per-game actions and accounts.
    </td>
    <td align="center">
      <img src="docs/screenshots/admin-tariffs.png" alt="Tariffs"><br>
      <b>Tariffs</b> — groups, packages, bonuses, tiers, simulator and codes.
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/screenshots/client-lockscreen.png" alt="Client lock screen"><br>
      <b>Client lock screen</b> — branded welcome screen and sign-in.
    </td>
    <td align="center">
      <img src="docs/screenshots/client-panel.png" alt="Client session panel"><br>
      <b>Client session panel</b> — timer, cost, notices, orders and actions.
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/admin-reservations.png" alt="Reservations" width="49%">
  <img src="docs/screenshots/admin-config.png" alt="Configuration" width="49%">
</p>
<p align="center"><i>Reservations grid and the configuration hub (business, UI, sales, lock screen, staff, client, printing, network, portal, backups).</i></p>

<p align="center">
  <img src="docs/screenshots/client-compact.png" alt="Compact client window" width="27%">
  <img src="docs/screenshots/portal-pcs.png" alt="Customer web portal" width="27%">
  <img src="docs/screenshots/portal-reservation.png" alt="Portal reservation" width="27%">
</p>
<p align="center"><i>Compact kiosk window, customer web portal and PC reservation form.</i></p>

More screenshots live in [docs/screenshots/](docs/screenshots/).

---

## Feature tour

### 🖥️ Stations command center

- Live **Cards / List / Compact / Map / Hardware / Preview** views with status filters
  (All, Free, In use, Paused, Locked, Maintenance, Offline, VIP, Alert, Reserved) and
  group filters.
- Per-PC actions: **Start** (open time or limited), **Guest / User / Staff**, **Pause /
  Resume**, **Charge & close**, **Finish without charging**, **+ Time**, **+ Money**,
  **Café order**, **Transfer terminal**, **Shutdown**, **Reboot**, **Wake-on-LAN**,
  **Remote file / volume / task / app commands**, **Edit** and **Delete**.
- **Time and money presets** show the equivalent value: each time button displays its
  price and each money button displays the time it buys at the selected rate.
- Limited sessions show a **countdown** both in the kiosk and in the admin. The server
  closes the session automatically at the configured limit, frees the station and caps
  the charge at the agreed price.
- **Charge & close** dialog: summary, customer balance, payment method chips, optional
  pending café orders, **cash received → live change calculation**, and a **frozen
  total/time** while the dialog is open.
- Editable **station map** (zones, walls, doors, decorative items, PC/monitor icons,
  layers, snapping, undo/redo, custom icons), hardware telemetry and live screen preview.

### ⏱️ Billing engine and tariffs

- Two session modes: **open time** (billed as it runs) and **limited** by minutes
  **or** money. Customers can be converted between modes and given extra time or money.
- A single **`PricingService`** (Decimal arithmetic) drives quotes, session billing and
  the simulator: continuous time plus rule blocks (UP TO / EVERY), group/hour priority,
  tolerance, packages, bonuses, tiers and per-group/per-station rates.
- Prepaid option, custom payment method per start, rate changes mid-session (with the
  option to apply immediately or later), and protection against double charging
  (`already_charged` flow).
- Invoices and cash movements are recorded together with the session close.

### 💵 Sales and cash register (POS)

- Multi-ticket POS with ticket numbers, customer/station attribution, barcode or
  name search, product grid by category, quantities, editable line price and quick
  product buttons.
- Checkout by **cash, card, transfer or balance**, with change calculation, cash
  movement, stock decrement and ticket printing.
- **Cash shift**: open/close with opening float, counted cash, withdrawals, income and
  expenses, closing summary and PDF/receipt output.
- **Pending sales**, reprint last ticket, sales of the day, refunds, cash history and
  a searchable day register.

### 🧑‍🤝‍🧑 Customers, memberships and loyalty

- Customer accounts with username, password and/or PIN, photo, phone and email.
- **Balance** and **points** ledger, credit/debit with reason, member-to-member
  transfers, membership levels (Bronze/Silver/Gold…), expiry dates and active/inactive
  status.
- Generate missing passwords/PINs in bulk, full history per customer, benefits by tier.
- **Excel (.xlsx) import/export** of customers and product catalogs with column mapping.

### ☕ Café and inventory

- Catalog with images, categories, sale price, cost, stock control, minimum stock and
  category flags; import/export and demo catalog.
- Customer orders from the kiosk are sent to the admin in real time. Workflow:
  pending → in preparation → ready → delivered; cancel/refund/edit.
- Pending orders per station can be included in the **Charge & close** amount.
- Inventory adjustments and low-stock warnings.

### 📊 Reports

- Date range + station, member and row-count filters; eight KPI cards.
- Tabs: **Sessions, Members, Café, Income by day, Income by group, Usage by hour,
  Top customers, POS sales, Cash closings, PC usage**.
- Export the active tab to CSV; deep links with `?tab=ventas` and standard date shortcuts.

### 🎮 Games, launcher and client desktop

- Game catalog (titles, genres, categories, cover art, executables, favorites, active
  flag, ordering, duplication), game accounts and robot/saved-login helpers.
- Import/export `games.json` and menu configuration; upload cover, images and videos
  from the admin.
- Per-PC **Menu** designer: layout columns, colors, wallpaper/media, featured items,
  categories, after-launch behavior (stay open, go compact, go mini) and a live preview.
- Client can launch games from the menu, print documents, open café orders, show notices
  and chat with the operator; the window can be **normal, compact, mini or full screen**.

### 🗓️ Reservations, portal and promotions

- **Reservations grid** by day/PC/time with customer data, phone, notes and admin CRUD.
- Public **customer portal** (mobile-friendly, Spanish/English UI): availability,
  reservation form, prices, promotions, PC catalog and login with customer account.
- **Promotions & Rewards**: percentage discounts, bonus minutes, bonus balance, minimum
  spend, minimum tier, active period, coupon codes and redeemable rewards; assign and
  redeem for a customer.

### 💬 Notifications and support

- Live chat between the operator and each kiosk with conversation list, unread badges
  and WebSocket refresh plus periodic fallback.
- Café order queue and status changes shown live.
- Support/ticket screen and notification preferences.

### ⚙️ Configuration, backups and network

- **Business**: name, phone, currency, address, logo, branch and tagline, applied to
  login, sidebar and window title.
- **Billing**: default rate, tolerance, rounding, quick time/money presets and station
  presets.
- **Lock screen**: layout, messages, media, idle/reset timers, tools and kiosk flags.
- **Staff**: operators/cashiers with role, permissions and sub-permissions, photo,
  contact info, activation and audit context.
- **Network**: server URL/scan, admin host bind, **firewall port opener** and
  diagnostics; WebSocket real-time indicator.
- **Backups**: primary path plus a secondary/USB path, daily/weekly/manual schedule,
  retention, extra triggers (on server close and/or cash close), verified SQLite
  `.backup` + `integrity_check`, restore from listing or path (with pre-restore copy).

### 💻 Client kiosk app

- Branded **lock screen** with clock, media/wallpapers, idle carousel, notices and
  access for customers, staff and admins.
- Session panel: large elapsed/remaining clock, estimated cost, rate and remaining time,
  session state, notices, recent orders, tier benefits, quick actions.
- Compact and mini window layouts that mirror the same data; a host-side window-mode
  signal keeps the page in sync.
- **Pause**, **log out / lock**, inactivity backdrop, shutdown/reboot handling.
- **Printing subsystem**: PDF/HTML/TXT/image print analysis, pricing, job tracking and
  interception of print jobs.
- Native Windows host: kiosk keyboard hooks, window style management (rounded corners
  in compact/mini), screen capture, hardware telemetry, frame server on port 9987,
  control/commands, Wake-on-LAN helpers and auto-update.

### 🛠️ Installer and operations

- One Windows setup (`RanchGeek-Setup.exe`) built with Inno Setup; it installs server,
  admin and/or client, registers firewall rules and optional trust certificate, and
  supports silent/component installs.
- PyInstaller one-dir builds for each component and a launcher tray app.
- Automatic client and admin updates driven by the server (`/updates`).
- Versioned installer artifacts with SHA-256 and Authenticode signing support.

> More detail: [docs/FEATURES.md](docs/FEATURES.md)

---

## Architecture

```mermaid
flowchart LR
  subgraph Cashier["Cashier / server machine"]
    Admin["Administrador<br/>WebView2 window<br/>Python host: FastAPI proxy"]
    Server["Server<br/>FastAPI REST + WebSocket"]
    DB[("SQLite<br/>cybercafe.db")]
  end
  subgraph Floor["Each customer PC"]
    Client["Cliente<br/>kiosk WebView2 window<br/>Python native host"]
    Native["Capture · kiosk · hardware<br/>printing · commands"]
  end
  Portal["Customer portal<br/>(mobile browser)"]
  Admin -->|HTTP + WS :8060| Server
  Client -->|HTTP + WS :8060| Server
  Server --- DB
  Client --- Native
  Portal -->|HTTP| Server
  Admin -. "UDP beacon :34290" .-> Client
```

| Component | Technology | Responsibility |
|---|---|---|
| **Server** | Python · FastAPI · SQLAlchemy async · SQLite · WebSocket | REST/WS API, billing and pricing, sessions, cash, clients, café, reports, tariffs, promotions, reservations, updates, backups. |
| **Administrador** | Python host (FastAPI, httpx, pywebview) + HTML/CSS/ES-modules UI | Operator workspace: proxies API/WS, serves the UI on `127.0.0.1`, reads/writes XLSX, opens WebView2. |
| **Cliente** | Python host (FastAPI, pywebview, mss, pynput, PyMuPDF, pythonnet) + HTML/CSS/ES-modules UI | Lock screen and session panel, kiosk hardening, screen/hardware capture, print engine, commands, preview server. |

Key characteristics:

- **LAN-first**: the server listens on `0.0.0.0:8060`; admin and client hosts bind only
  to `127.0.0.1` for their own UI. No cloud dependency.
- **Real time**: WebSocket notifications for sessions/orders/chat with periodic HTTP
  fallback and a visible "real-time" indicator.
- **Money-safe**: the server owns prices and closes; UI timers are only a local preview.
  The pricing engine uses `Decimal`; limits are enforced by a background monitor that
  caps the close at the configured amount.
- **Offline resilience**: SQLite database with automatic schema migrations on start.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full walkthrough.

---

## Project layout

```text
RanchGeekBilling-Public/
├── Server/                  FastAPI backend, billing engine, migrations, tests, assets
│   ├── backend/             routes/, services/, models/, main.py, seeding.py
│   ├── shared/              schemas and utilities shared by the backend
│   ├── alembic/             database migrations
│   ├── tests/               golden charging tests and backup tests
│   └── .env.example         safe environment template
├── Administrador/           operator panel
│   ├── host/                local server, proxy, WebView2 window, XLSX, mock API
│   ├── ui/                  HTML screens, CSS, ES modules, i18n (es / en / ru)
│   └── config/admin.json    public default configuration
├── Cliente/                 kiosk client
│   ├── host/                kiosk, capture, menu bridge, printing, hardware, commands
│   ├── ui/                  lock screen, session panel, menu, languages
│   └── config/cliente.json  public default configuration
├── installer/               Inno Setup script, PyInstaller build scripts, boot assets
├── tools/                   QA captures, demo seeders and RFB prototype
├── i18n/                    translation build helpers
└── docs/                    English documentation and screenshots
```

Generated or private files are intentionally **not** in the repository: virtual
environments, compiled outputs, installer builds, logs, the live SQLite database,
backups and `.env` with credentials.

---

## Quick start

### Requirements

- **Windows 10/11** (64-bit) for the WebView2 apps and kiosk host.
- **Python 3.11+** on every machine (the repo was developed with the system Python).
- **WebView2 Runtime** (preinstalled on Windows 11; the installer can bootstrap it).
- The three components use **separate virtual environments**.

### 1. Start the server

```powershell
cd Server
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
copy .env.example .env        # then edit SECRET_KEY and settings
.venv\Scripts\python -m uvicorn backend.main:app --host 0.0.0.0 --port 8060
```

The server prints its LAN IP. On first start it creates the SQLite schema and seed data.
Health check: `http://127.0.0.1:8060/api/health`.

### 2. Start the operator panel

```powershell
cd Administrador
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m host.main --server 192.168.1.10
```

- `--server <ip>` chooses the server (otherwise it is read from config/cache or discovered).
- `--dev` enables DevTools and a console; `--browser` opens the UI in Edge instead of WebView2.
- **Demo mode** (no server, no database writes): `.venv\Scripts\python -m host.main --demo`.

### 3. Start a customer PC

```powershell
cd Cliente
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m host.main --server 192.168.1.10 --station PC-01 --dev
```

Use `--dev` or `--browser` while developing — it does not lock down Windows.
Run without `--dev` on a real customer PC to enable kiosk mode. On start, assign
the station in the server list (or pass `--station`).

### Default ports

| Port | Protocol | Where | Purpose |
|---:|---|---|---|
| 8060 | TCP | server | REST API + WebSocket |
| 34290 | UDP | server | LAN server discovery beacon |
| 10099 | TCP | client | native command/control channel for the admin |
| 9987 | TCP | client | live screen preview (`/frame` JPEG) |
| 8765 | TCP | admin host (localhost) | local admin UI (default in the packaged admin) |
| random | TCP | admin/client host | local UI server (falls back if fixed port unavailable) |

Step-by-step guide, environment variables and troubleshooting:
[docs/INSTALLATION.md](docs/INSTALLATION.md).

---

## Documentation

| Document | Contents |
|---|---|
| [Features](docs/FEATURES.md) | Detailed walkthrough of every module and feature. |
| [Architecture](docs/ARCHITECTURE.md) | Components, data flow, billing engine, real-time sync, host capabilities. |
| [Installation](docs/INSTALLATION.md) | Requirements, environment template, commands, networking, troubleshooting. |
| [Security](docs/SECURITY.md) | Secrets, trust boundaries and hardening checklist. |
| [Changelog](docs/CHANGELOG.md) | Highlights of this snapshot. |

---

## Security notes

- **Never commit** `.env`, `cybercafe.db`, backups, logs or real customer data.
  The repository ships only `.env.example` and public default configs.
- Generate a strong `SECRET_KEY` and change default operator credentials before use.
- The system is designed for a **trusted local network**. Do not expose port 8060
  directly to the Internet without TLS, a reverse proxy and a security review.
- The admin host listens on `127.0.0.1`; the preview/command ports are opened on the
  client PCs only for the LAN. Windows Firewall rules are installed by the setup.

---

## Project status

**Beta 1.1.1** — actively developed. The repository is a snapshot of the working
tree after a broad QA cycle. Build artifacts (installers) are distributed separately.

© 2026 Ranch-Geek. All rights reserved. See [LICENSE](LICENSE.md) for the full
proprietary notice; contact the repository owner before redistributing or using it
commercially.

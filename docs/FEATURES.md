# Feature tour

Ranch-Geek Billing is organized around three apps that share one API. This document
walks through every functional area, from the operator's point of view.

> Screenshots are taken in the demo/QA environment with sample data. The operator
> interface is Spanish-first, with English and Russian translations available through
> the language files; the code comments are mostly Spanish.

---

## 1. Stations

The **Stations** screen is the command center of the business. It receives live updates
over WebSocket and keeps the local cost estimate ticking on the operator's machine.

![Stations board](screenshots/admin-stations.png)

### Views and filters

- **Cards**: one tile per PC with name, IP, group, type badge, state pill, customer,
  timer, cost, rate and quick actions.
- **List** and **Compact** views for denser displays.
- **Map**: a schematic, editable floor plan.
- **Hardware**: CPU/RAM/GPU/temperature table with configurable temperature alarm.
- **Preview ("Vista")**: wall of live screen thumbnails (2.5 s refresh) from the
  clients' `/frame` endpoint.
- Status counters and filters: All, Free, In use, Paused, Locked, Maintenance,
  Offline, VIP, Alert, Reserved; filters by group and text search by PC, user, IP or
  group.

### Starting a session

- **Open time** or **Limited**.
- Limited sessions can be defined by **minutes** or by **money**. Time presets show the
  price at the selected rate; money presets show the equivalent time.
- **Customer picker** with search by name, username, balance and points; supports
  walking customers (public), guest access, registered users and staff/admin sessions.
- **Rate selector** (station tariff or a specific rule/plan), **payment method**
  (cash, card, transfer, balance), **paid in advance** checkbox, and optional client
  account.
- Starting the same station twice is idempotent: if an active session already exists
  for that station it is returned instead of creating a duplicate or erroring.

### During a session

- Timer and cost update every second in the admin; limited sessions count **down**
  using the smaller of the minutes limit and the money limit converted to seconds.
- Actions: **Pause / Resume**, **+ Time**, **+ Money**, **Change rate**, **Convert**
  between limited and open time, **Transfer terminal** to another PC, **Café order**,
  **Customer history**, **Send a notice**.
- Pausing freezes the clock. Resuming continues. Extensions can be applied without
  closing the session.
- The client kiosk displays its own clock and mirrors the server state; it also polls
  the native window mode so compact/mini stay in sync.

### Charge & close

The **Cobrar y cerrar** dialog is the only collection flow for a station session:

- Frozen **total estimate** and elapsed time at the moment the dialog opens; the clock
  does not keep charging while the operator collects the money.
- Current customer and balance; payment options as segmented chips:
  cash, card, transfer and customer balance.
- If the PC has **pending café orders**, an optional checkbox (`Incluir cafetería
  pendiente`) adds their total and marks them as paid after checkout.
- With **cash selected**, an **"Efectivo recibido"** field computes **change** live
  (green when enough, red when short) and blocks checkout if the received amount is
  lower than the total.
- One primary button **Cobrar y cerrar** — no extra confirmation dialog. The payment is
  registered first (cash movement, card/transfer movement or balance debit), then the
  session is closed with `already_charged` so it is not charged twice.
- Closing is mirrored by an explicit **Finalizar sin cobrar** action (not part of the
  charge dialog), intended for courtesy/timeouts that must not generate a payment.

### Automatic limits

A background monitor runs every few seconds and settles limited sessions when they
reach their limit:

- minutes limit → closes after the configured minutes,
- money limit → converts the amount to **exact seconds** at the session rate
  (`seconds = money_limit / hourly_rate × 3600`) and closes there,
- the charge is **capped at the configured amount** and the stored duration is trimmed
  to the limit; the station becomes free and the customer receives
  `session_limit_reached` / `session_ended` events.
- The client countdown uses both limits, so the player sees the same time the server
  enforces.

### Station lifetime actions

- Edit/delete station (name, IP/MAC, type, group, rate, notes).
- **Shutdown**, **Reboot**, **Wake-on-LAN**, **Turn off inactive PCs**, **Restart**,
  remote **files**, **volume**, **tasks**, **apps**, **batch scripts**, **input lock** and
  other commands through the client's native command channel.
- **Mark as maintenance / locked / reserved**, move to another group.
- **Hardware** details, **live screen preview**, and **changelog/history** tab.

### Map designer

The Map view includes an editor for the physical layout:

- Elements: zones, walls, door cuts, windows, furniture, PCs, monitors, screens, TVs
  and custom icons.
- Layers, selection, drag/move, resize, alignment and snapping, rotation, undo/redo,
  zoom and pan.
- Import/export of the map and per-PC placement on the grid.
- The map is saved in the server config and rendered by the admin; the "Vista" wall
  is separate.

---

## 2. Billing engine and tariffs

The pricing engine lives in `Server/backend/services` and is consumed by stations,
quotes and the tariff simulator.

- **Single pricing service (`PricingService`)** using `Decimal` arithmetic. Session
  quotes, final charges and the simulator call the same engine.
- **Continuous time** (per-second/minute, rounded according to the config) plus
  **rule-based blocks**:
  - UP TO: a block that applies when elapsed time is under a threshold.
  - EVERY: recurring blocks (e.g. every 30 minutes).
  - Rules can be prioritized by **group** and **time window**, with min/max caps.
- **Tolerance minutes**, configurable rounding, default hourly rate and currency.
- **Groups**: stations are assigned to groups (e.g. Standard, VIP, Gaming, QA-VIP)
  which determine the effective rate. Group color, icon, description and active flag.
- **Tariffs**: hourly rate, rules, packages/presets, bonuses, levels/tiers and
  **coupon codes**.
- **Simulator**: choose time, rate, group or conditions and preview the exact amount.
- **Packages**: fixed time for a price (shown on the admin and client); money presets
  convert dynamically to time.
- **Tiers**: Bronze/Silver/Gold/etc. with benefits, thresholds and expiry.
- **Rate snapshots**: the rate applied to a session is stored with it, so changes to
  tariffs don't alter running sessions unexpectedly.

![Tariff groups](screenshots/admin-tariffs.png)

---

## 3. Sales and cash register (POS)

![POS](screenshots/admin-pos.png)

- **Tickets**: multiple tickets per sale with folios, active-ticket chips, ticket
  notes, pending tickets and the ability to resume them later.
- **Catalog**: product grid grouped by category with search and pictures; categories
  include drinks, snacks, food, services, printing, etc.
- **Line editing**: quantity +/- and editable unit price, large-sale price, notes.
- **Products**: name, barcode/code, category, price, cost, stock, minimum stock, image,
  inventory enabled, points allowed, wait time, icon, active flag, order, favorite.
  Import/export XLSX and a demo catalog are available from Configuration → Sales.
- **Checkout**: cash, card, transfer or customer balance; immediate cash movement or
  balance debit; change from cash received; print ticket; decrement stock; log sale and
  items in history.
- **Day operations**: register income or expense, view sales of the day, refunds,
  reprint the last ticket, pending sales, cash shift open/close, and a **Cierre de caja**
  screen with opening float, counted totals and differences.
- **Cash shifts** (`cash_shift` domain): open a shift, cash counts, closing summary,
  cash history and reports.

---

## 4. Customers and memberships

![Clients](screenshots/admin-clients.png)

- Account creation with full name, username, email, phone, photo, address, notes,
  password and/or PIN, level/tier, active flag, membership expiry.
- KPI cards: total customers, circulating balance, circulating points, memberships
  expiring within 30 days.
- Search/filter (all, active, inactive).
- **Balance operations**: add/deduct with reason (sale, recharge, manual), history of
  each movement; **points**: earn/redeem/adjust; member-to-member transfer.
- Password and PIN management: individual reset, bulk generation of missing credentials.
- **Receipts/history**: sessions, café orders, POS purchases, transfers, recharges.
- Tiers/benefits: automatic level assignment and benefits visible on the client panel.
- **Excel import**: column mapping, preview and validation before import.
- Login from the kiosk uses username/password or PIN; account lockout and expired
  memberships are handled by the server.
- A customer can see their orders, notices, remaining time and balance on the kiosk
  panel and use the mobile **customer portal** to book a PC.

---

## 5. Café and inventory

- Product catalog shared with POS (stock, cost, price, category, image).
- **Kiosk ordering**: customers add products to their cart while on a session and pay
  from balance; out-of-stock products can't be bought. The admin receives the order in
  real time (WebSocket) and in the **Notifications → Café orders** tab.
- **Order lifecycle**: pending → in preparation → ready → delivered; cancellation and
  changes are audited. An order can be edited/added to after delivery.
- **Charging**: pending orders for the station are listed in the session charge dialog and
  can be included with the session total.
- **Inventory**: stock decrements on sale/delivery and restores on refund; low-stock and
  inventory-disabled products are supported.
- **Demo data** and import/export of products in XLSX.

---

## 6. Reports

![Reports](screenshots/admin-reports.png)

- Date **From/To**, station filter, member filter and count limit.
- Eight KPI cards: income today, sessions today, used stations vs total, active
  clients, period income, period sessions, average duration and billed hours.
- Tabs with tables/charts rendered with CSS:
  1. **Sessions** — start/end, customer, PC, duration, cost, status.
  2. **Members** — balance/points movements per member.
  3. **Cafetería** — product sales and amounts.
  4. **Income by day**.
  5. **Income by group**.
  6. **Usage by hour** — horizontal bars.
  7. **Top customers**.
  8. **POS sales** — tickets and items.
  9. **Cash closings** — historical shift cuts.
  10. **PC usage**.
- **Export CSV** of the active tab; deep links such as `?tab=ventas`.

---

## 7. Games, launcher and client desktop

![Games](screenshots/admin-games.png)

- **Game catalog**: title, internal ID, genre, category, executable path/launch
  arguments, cover image, Steam/Epic/other IDs, favorite, active, order, description.
- **Import** `games.json` (Steam-style manifest) or **configuration JSON**; export; bulk
  category assignment, select all, delete selected, refresh metadata.
- **Accounts and robots**: per-game accounts, password saves (encrypted at rest in the
  game-account store), login robot steps and automation helpers.
- **Menu designer**: layout per PC or global — columns, tiles, featured/favorites, header
  text, colors, wallpapers/videos/audio, categories and post-launch behavior
  (`behind` / `compact` / `mini`). Live preview in the admin.
- **Media manager**: upload covers, wallpapers and menu videos from the admin via the
  host file picker.
- **Client menu**: opens from the session panel or the menu button; launches the game
  as the logged-in Windows user, can show Steam/Epic launch URIs, handles favorites and
  search, and reports launch failures.

---

## 8. Reservations, customer portal and promotions

![Reservations](screenshots/admin-reservations.png)

- **Reservations ("Apartados")**: a grid of PCs × hours for the selected day. Create
  reservations for a station from/to a time, with customer name, phone, notes and
  estimate. Inline editing, status, conflict detection ("avisa si el horario ya está
  ocupado") and a sidebar list for the day.
- **Customer portal** (`/portal`): responsive public page with the shop's brand:
  - availability of PCs, prices by group and quick "reserve" action;
  - **reserve a PC** with date/time, phone, duration and estimated price;
  - promotions, PC catalog, café menu, login and registration.
  - available in Spanish and English, with dark theme and mobile bottom navigation.
- **Promotions**: title, description, percent discount, bonus minutes, bonus balance,
  minimum purchase amount, minimum tier, active window, active flag and stacking rules.
- **Rewards & redemptions**: rewards catalog, point cost, stock, redeem for a customer;
  coupon **codes** with generated codes and redemption history.

<p align="center">
  <img src="screenshots/portal-pcs.png" alt="Portal PCs" width="32%">
  <img src="screenshots/portal-reservation.png" alt="Portal reservation" width="32%">
</p>

---

## 9. Notifications and support

- **Chat**: live conversations with each kiosk; customer avatar/name, unread badges,
  message history, image (photo) attachments, emoji input and send with Enter.
  New messages arrive over WebSocket and there is a 15-second fallback refresh.
- **Café orders** tab: queue of pending orders, status action buttons and totals.
- Agent mailbox (`support`) with messages from the kiosk, chat-style support tickets,
  reply and resolve flows.
- Client can send a notice/support message from the lock screen and session panel.

---

## 10. Configuration

![Configuration](screenshots/admin-config.png)

The configuration hub is tabbed:

| Tab | What it configures |
|---|---|
| **Business** | Business name, phone, currency, address, branch, tagline, logo, preferred name. Applied live to login, sidebar and window titles. |
| **Appearance / Behavior** | Theme accent, compact dashboard cards (header/clock/ads/actions/banner/wall toggles), preview mode (full/compact) and time/amount presets. |
| **Sales** | Catalog: products, categories, stock columns, import/export XLSX, demo data, ticket header/footer and printer text. |
| **Lock screen** | Layout and content: messages, background image/video, branding, idle carousel, demo mode, tools; client kiosk settings (blocking, keyboard, auto-lock, reset). |
| **Admins/Cashiers** | Staff accounts: name, email, phone, photo, role, granular permissions/sub-permissions, active state, reset password, delete inactive. |
| **Client** | Media library, wallpapers, banners, client dashboard settings, login enablement. |
| **Printing** | Print pricing per page/color, printer mapping, paper, header/footer, test print. |
| **Network** | Server URL, allow LAN scan, admin host bind, firewall helper that opens the required ports (8060 TCP, 34290 UDP, 10099 TCP, 8765 TCP, 9987 TCP). |
| **Portal** | Enable/disable public portal, branding, reservation rules, portal messages. |
| **Backups** | See below. |

### Backups

- **Primary** folder (default `Server/backups`) and optional **secondary** folder
  (USB/external disk).
- **Schedule**: manual, daily or weekly; retention count; content options (SQLite
  database, `static`, `assets`).
- **Triggers**: on server shutdown and/or after cash close.
- **Run now**, listing of both paths, integrity verification, and **restore** from list
  or custom path (a pre-restore copy is saved first; restart required).
- Uninstaller optionally offers to save a final backup and keep data.

---

## 11. Client kiosk app

![Client lock screen](screenshots/client-lockscreen.png)

### Lock screen

- Branded welcome screen with large clock/date, business title/logo, custom background
  image or video, carousel and optional demo banner.
- Login modes: customer user/password, PIN pad, guest or staff/admin button with
  operator authorization.
- Shows server connection status, notices, idle timeout; optional shutdown/restart tool
  and help button. Keyboard/mouse are locked by the host while in kiosk mode.

### Session panel

![Client panel](screenshots/client-panel.png)

- Header: customer name (or "Público general"), tier, PC name, balance, points.
- Big **session timer** (elapsed or remaining), estimated cost, remaining time and rate,
  status badge (in use/paused).
- Right column: **Notices**, **My orders**, **Tier benefits**.
- Quick actions: **Games menu**, **Print**, **Café**, **Chat / Support**, **Close
  session** (hidden for public, limited-time sessions that the operator must charge).
- **Pause** overlay with a countdown and resume/help options.
- Window modes: **normal / compact / mini / full screen** — compact keeps the same
  data in a vertical card layout; the host pushes the mode change into the page.
- Notices, operator messages and café order updates arrive in real time.

<p align="center"><img src="screenshots/client-compact.png" alt="Compact client window" width="42%"></p>

### Café from the PC

- Product catalog with pictures, price, stock and categories.
- Cart, quantity change, total, pay with balance, confirm order, order status tracker,
  cancel pending order, pickup code.
- Operator and customer receive updates through the same WebSocket channel.

### Printing

- Print dialog lists documents (PDF, HTML, TXT, images), pages, copies, color/B&W,
  double-sided, page range and price estimate.
- The native **print engine** parses PDFs with PyMuPDF (fallback pypdf), renders pages,
  prices them, sends jobs to the local spooler via pythonnet/System.Drawing and tracks
  jobs. A job watcher/interceptor supports "intercept and hold" for external apps.

---

## 12. Native host, hardware and remote operations

### Client host

| Module | Purpose |
|---|---|
| `kiosk.py` | Window styles, top-most, rounded corners in compact/mini, keyboard hooks, blocking shortcuts, taskbar/shell handling. |
| `hardening.py`, `inactivity.py`, `content_guard.py`, `power.py`, `input_ctl.py` | Kiosk hardening, inactivity screens, input blocking, shutdown/restart helpers. |
| `capture.py`, `frame.py`, `frame_server.py` | On-demand screen capture (MSS + OpenCV/Pillow), JPEG frame generation, HTTP `/frame` server on 9987 for the admin's Vista wall. |
| `hardware.py`, `monitor.py` | CPU/RAM/GPU/temperature/disk/network telemetry reported to the server. |
| `commands.py`, `menu_bridge.py` | Native commands from the admin (files, volume, tasks, apps, scripts, power), menu bridge between WebView UI and host. |
| `print_engine.py`, `print_jobs.py`, `print_analyzer.py`, `print_pricing.py`, `_print_system.py` | Print pipeline described above. |
| `games.py`, `robot_engine.py` | Game launching, account login robots, process tracking. |
| `server.py`, `discovery.py`, `proxy.py` | Local UI server, API proxy, discovery of the server. |
| `tray.py`, `cover.py`, `journal.py`, `log.py`, `activity.py` | Tray menu, cover windows, journals, logging, activity. |

### Admin host

- Serves the admin UI on localhost and proxies `/api` + WebSocket to the server.
- Keeps server session/token, opens the WebView2 window (or browser fallback), file
  pickers, XLSX readers/writers, tray icon, auto-update check and restart handling.
- `host/frame.py` shows preview frames from clients; `hardware` module renders the
  telemetry table and "Vista" wall.
- A built-in **mock API** (`host/mock_api.py` + `demo_*.json`) powers `--demo` with no
  server or database.

### Server host extras

- LAN discovery beacon on UDP 34290 broadcasts the server to clients/admin.
- Update endpoints serve the signed installer and new client binaries.
- WebSocket manager broadcasts session/station/chat/order events.

---

## 13. Installer, updates and localization

- **Inno Setup** script `installer/RanchGeek.iss` builds a single `RanchGeek-Setup.exe`
  with selectable components (`servidor`, `administrador`, `cliente`), Start-menu and
  desktop shortcuts, firewall rules, optional code-signing certificate trust install,
  uninstaller with backup offer and optional cleanup of database/config.
- `build_exes.ps1` builds the PyInstaller one-dir bundles; `build_installer.ps1`
  compiles the installer; `build_launcher.ps1` builds the tray launcher.
- Automatic **client updates**: the server exposes `/api/updates/*`; the client checks
  versions and the installer can apply a new build.
- **Localization**: JSON/JS language dictionaries in `Administrador/ui/lang` and
  `Cliente/ui/lang` include Spanish (base), English and Russian. The `i18n/` folder
  contains translation build helpers.
- **Code signing**: the installer supports a signing certificate (SHA-256); verify
  hashes before distribution.

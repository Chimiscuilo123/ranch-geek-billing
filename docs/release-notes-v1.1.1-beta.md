# Ranch-Geek Billing v1.1.1 Beta

The first public snapshot of Ranch-Geek Billing: a self-hosted Windows suite to run a
cyber café. It includes the FastAPI server, the operator WebView2 admin and the kiosk
client for the customer PCs.

## What's inside

- **Stations command center**: cards/list/compact/map/hardware/preview views, live
  timers and prices, open-time and limited sessions, time/money presets, pause, extend,
  convert, change rate, transfer, shutdown/reboot, Wake-on-LAN and remote commands.
- **Billing engine**: tariff groups, rules, packages, bonuses, tiers and a simulator;
  exact automatic closing for time or money limits with charge capped at the agreed
  amount; countdown in both admin and client.
- **Charge & close**: single confirmation, payment method chips (cash, card, transfer or
  customer balance), optional pending café orders, cash received with live change, and a
  frozen total/time while the dialog is open.
- **POS and cash register**: multi-ticket sales, catalog with stock, barcodes, cash
  movement, income/expenses, cash shifts and closing reports.
- **Café**: customers order on the PC with their balance, real-time kitchen queue,
  delivery workflow and stock updates.
- **Customers**: balances, points, tiers, memberships with expiry, PIN/password,
  history, Excel import.
- **Reports**: 8 KPIs and 10 report tabs with CSV export.
- **Games & launcher**: catalog, per-PC menu, covers/media upload, after-launch compact
  or mini mode, game accounts.
- **Reservations, customer mobile portal, promotions, rewards and coupon codes.**
- **Notifications**: live customer chat and order notifications.
- **Backups & configuration**: scheduled SQLite backups to primary/secondary disk,
  restore with pre-restore copy, branded login, firewall helper, portal and network
  settings.
- **Kiosk client**: lock screen, session panel, compact/mini modes, pause, printing
  subsystem, hardware telemetry and screen preview.
- **Windows installer**: a single setup built with Inno Setup, plus PyInstaller build
  scripts for server, administrator and client.

## Install

1. Back up your existing database before upgrading (if you already use the system).
2. Download `RanchGeek-Setup.exe` from this release.
3. Verify it: open a terminal in the downloads folder and compare the SHA-256 with
   `SHA256SUMS.txt` (attached to this release):
   ```powershell
   Get-FileHash .\RanchGeek-Setup.exe -Algorithm SHA256
   ```
4. Run the setup as administrator and select the components for this machine:
   - **Server + Administrator** on the cashier/server PC.
   - **Client** on each customer PC.
5. Start the server, then the administrator; clients get the server IP from the server
   console.

## Requirements

- Windows 10/11 (64-bit) and the WebView2 Runtime.
- The installer includes the app runtimes; no Python installation is required for
  packaged use.
- All PCs must be on the same LAN. The installer adds the firewall rules; the admin's
  **Network → Open firewall ports** helper is available as well.

## SHA-256

See `SHA256SUMS.txt` in the release assets.

## Source

Full source and English documentation live in this repository:

- [README](../README.md)
- [Feature tour](../docs/FEATURES.md)
- [Architecture](../docs/ARCHITECTURE.md)
- [Installation guide](../docs/INSTALLATION.md) (manual source setup and build)
- [Security guide](../docs/SECURITY.md)

© 2026 Ranch-Geek. [MIT License](../LICENSE.md) — fork it, modify it and make it yours.

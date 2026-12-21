# Changelog highlights

This file summarises the evolution captured in this repository snapshot (beta 1.1.1
working tree). It is not a complete commit log.

## Billing and sessions

- **Exact automatic limits**: background monitor now runs every 5 seconds; money limits
  are converted to seconds from the hourly rate, sessions close at the limit and the
  charge is capped at the configured amount. Stations are freed and the broadcast events
  reach the client kiosk.
- **Idempotent start**: clicking Start on a station that already has an active session
  returns that session (and fixes stale station status) instead of showing a misleading
  error.
- **Countdown for limited sessions** on the client and in the admin (cards and detail),
  using the smaller of minutes and money-derived limits.
- **Limited ↔ open conversion**, extra time, extra money and rate changes from the
  station detail; money-only conversions supported.
- **Charge & close dialog**: compact, single-button flow with frozen total/time, payment
  method chips, optional pending café orders, **cash received → live change**, validation
  against underpayment and no duplicate cash movement (`already_charged` close).
- **Client logout guard**: public (non-account) limited sessions cannot be closed from
  the kiosk; the operator charges them. Regular sessions follow `client_allow_logout`.
- **Tariff display fixes**: station rate backfill from the global default; money presets
  show equivalent time for the selected rate; time presets query the server quote.

## Stations and admin UI

- Redesigned charge dialog, removed the old full-screen charge form and the extra
  confirmation prompt.
- Limited-session timers count down in admin view.
- "Vista" wall shows online stations as "Sin vista previa" instead of "Apagada"; the
  status badge uses live connectivity data.
- Station card/detail immediate refresh and consistency around active sessions.
- **Map designer** for floor plans: zones, walls, doors, furniture, PCs, monitors and
  custom icons, with layers, snapping, undo/redo and alignment.
- **Hardware telemetry** view with temperature alarm; preview wall with live frames.
- New **firewall helper** in Network settings. Installer opens TCP 8060/34290/10099/8765/9987
  (as applicable) and program rules.
- Branding (`business_name`) applied to the login, sidebar and window title.

## Client kiosk

- Dedicated **compact view** with header, balance/points, clock, media and action
  buttons; host pushes window mode changes to the page (`window.__rgWindowMode`) and a
  polling fallback exists. Mini mode included.
- **Configurable compact dashboard** (show/hide header, clock, ads, actions, banner,
  wallpaper) with an admin live preview (full / compact).
- Client now receives and renders limited-session countdown for money limits too.
- **Preview frame server** implemented (`GET /frame` → latest JPEG, 503 when no frame)
  and firewall rule for port 9987.
- **Print system** (analysis, pricing, jobs, interception) and hardware/telemetry
  integration.
- Modern **menu / launcher**: games catalog, cover/video uploads, per-PC layout,
  after-launch mode (behind / compact / mini), live admin preview.
- **Inactivity** and kiosk hardening; public limited sessions hide "Cerrar sesión".

## Backend

- Router modules expanded: stations, tariffs, cafeteria, cash shifts, reservations,
  customer portal, promotions, rewards, codes, support chat, game accounts, game
  metadata, remote control, printing, backups and updates.
- Fixed automatic limit close (missing `PaymentMethod` import) and duplicate cash
  movement path via `already_charged` + `operator_id`.
- Recovery for stale `IN_USE` stations without an active session; idempotent station
  start.
- Automatic column migrations for billing limits, hardware readings and support chat.
- Extensive QA: golden charging tests, backup tests, sandboxed admin/client rendering
  checks, and live flow verification scripts under `tools/qa`.

# Security guide

Ranch-Geek Billing is designed for a **trusted local network** (the café's LAN). This
document lists what is protected, what must be configured, and what to keep in mind
before exposing any component beyond that network.

## Secrets and private data

Never commit or share:

- `Server/.env` — contains `SECRET_KEY` and database settings.
- `Server/cybercafe.db` (and `-wal`/`-shm` files) — live customer, session and payment data.
- Backups (`Server/backups`, any secondary/USB folder).
- `Server/logs`, `Administrador/logs`, `Cliente/logs` — may include tokens or personal data.
- Private code-signing keys or certificates with private key material.

The repository's `.gitignore` excludes all of these patterns. The only template shipped
is `Server/.env.example`, which contains placeholders, not real values.

## Authentication and keys

- API authentication uses JWT tokens signed with `SECRET_KEY` (HS256 by default). Generate
  a long random secret for every installation (`python -c "import secrets;
  print(secrets.token_hex(32))"`). Never reuse a published or default value.
- If `SECRET_KEY` is not set, the server generates a local secret on first run in
  `%LOCALAPPDATA%/RanchGeekBilling/server_secret.key`; protect that file.
- Change all seeded operator accounts and customer demo credentials before real use.
  Manage staff permissions from **Configuration → Admins / Cashiers**.
- Customer passwords/PINs are stored with bcrypt hashes. Game-account passwords are
  encrypted with Fernet (symmetric) in the server's game-account store; the key derives
  from the application secret, so protect it accordingly.
- Never log or print tokens, passwords or full DB dumps in issues/screenshots.

## Network exposure

| Surface | Default | Notes |
|---|---|---|
| Server API/WebSocket | `0.0.0.0:8060` TCP | Accessible from the LAN by design. There is no TLS at this layer. |
| Admin UI host | `127.0.0.1:8765` (and ephemeral fallback) | Intended only for the local browser/WebView window. |
| Client command channel | client IP `:10099` TCP | Admin → client commands. Restrict to the LAN. |
| Client preview | client IP `:9987` TCP | Unauthenticated JPEG `/frame` endpoint on the LAN. |
| Discovery | UDP 34290 broadcast | LAN only. |

Recommendations:

1. Keep the server, admin and clients on a dedicated LAN/VLAN; use the router to block
   management ports from guest Wi-Fi and the Internet.
2. **Do not port-forward** 8060/10099/9987/8765. If remote access is needed, put a
   reverse proxy with TLS and authentication in front and review the API first.
3. Use Windows Firewall (the installer adds rules) and the built-in
   **Configuration → Network → Open firewall ports** helper.
4. The preview endpoint and the client command channel are designed for the LAN and do
   not carry their own TLS. Isolate them.

## Administrative controls

- Operator/cashier accounts support roles, per-module permissions and sub-permissions.
  Apply least privilege and deactivate staff who leave.
- Kiosk clients can be locked with kiosk mode (`Cliente` run without `--dev`). The host
  applies keyboard shortcuts blocking, window/taskbar hardening and inactivity cover.
  Use `--dev`/`--browser` only for development.
- Backups are created with the SQLite Online Backup API and verified with
  `PRAGMA integrity_check`; restores first save a pre-restore copy. Keep backups offline
  or on a separate disk.
- The face/avatar upload and media handling serve files from `Server/static` and
  `Server/assets`; only trusted operators should have configuration access.

## Reporting a vulnerability

Please do not open a public issue with exploit details or personal data. Contact the
repository owner privately with:

- affected component and version/commit,
- reproduction steps (no real credentials),
- impact assessment.

## Checklist before going live

- [ ] Strong `SECRET_KEY`, environment file not committed.
- [ ] Default admin credentials changed; unique operator accounts created.
- [ ] Database backed up and restore tested at least once.
- [ ] Firewall rules installed; no Internet port forwarding.
- [ ] Clients use the real kiosk mode (not `--dev`); admin is closed when unattended.
- [ ] Screenshots shared publicly contain only demo data.

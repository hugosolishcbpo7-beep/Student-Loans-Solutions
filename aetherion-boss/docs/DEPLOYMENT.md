# Running Aetherion BOSS in production (always on)

The app is one Node.js process (Express API + built React app) in front of PostgreSQL 16. Three things keep it up:

1. **A supervisor restarts it.** `deploy/aetherion-boss.service` (systemd) starts BOSS at boot and restarts it within
   3 seconds if it stops or crashes, without limit. Logs: `journalctl -u aetherion-boss -f`.
2. **HTTPS on your domain.** `deploy/Caddyfile` puts Caddy in front: it obtains and renews the TLS certificate
   automatically, redirects HTTP to HTTPS, and checks `/api/health` every 15 s. Set `PUBLIC_BASE_URL=https://<domain>`
   in `/etc/aetherion-boss/env` so signing links and emails use the domain.
3. **Monitoring.** `GET /api/health` returns 200 `{"status":"ok", "database":{"ok":true}}` when the app and database
   are healthy and 503 otherwise. Point an uptime monitor (any service that alerts by email/SMS) at
   `https://<domain>/api/health`.

## Updating without breaking the site
Build first, restart last, so the site serves the old version until the new one is ready:
```
cd /opt/aetherion-boss && git pull && npm ci && npm run build && npm run migrate && sudo systemctl restart aetherion-boss
```
The restart takes a few seconds; browsers that have the app open reload themselves onto the new version and stay on
the same screen and tab (the open tab is part of the address).

## Local test copy
On a developer machine the app runs on `http://127.0.0.1:4100`. That address exists only on that computer and only
while the local process runs — links in test emails do not open on a phone. Production uses the domain above.

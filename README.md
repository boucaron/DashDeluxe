<p align="center">
  <img src="assets/Logo.png" alt="DashDeluxe logo" width="280">
</p>

# DashDeluxe

*The name is a joke. The crown is earned.*

A personal LAN dashboard: clickable tiles grouped into user-defined tabs, background HTTP status
probes, and a single-owner admin panel. Node backend on `node:http` + `node:sqlite`; Vue 3 + Quasar
frontend. No database server, no native modules.

> Do not expose this to the internet. DashDeluxe is built for a trusted local network: plain HTTP,
> one owner password, no TLS. Remote access belongs behind a VPN.

## Requirements

- Node.js 23.4+ — `node:sqlite` runs unflagged only from 23.4 (developed and verified against Node 26)
- npm, with dependencies pinned to exact versions

## Install, build, run

```sh
npm install --ignore-scripts   # no lifecycle scripts are needed
npm run build                  # vite builds the frontend into web/dist/
npm start                      # serves the API and the app on http://0.0.0.0:4173
```

The server starts without a build: `/api` works immediately, app pages answer 503 until
`web/dist` exists.

- `PORT` / `HOST` override the listen address (default `0.0.0.0:4173`; `PORT=0` picks an ephemeral port)
- `DASHDELUXE_DATA_DIR` moves the data folder (database + uploads) out of the checkout
- Development runs both halves: `npm run dev:server` (Node `--watch`, port 4173) and
  `npm run dev:web` (vite on 5173, proxying `/api` and `/icons`; override the proxy target with
  `DASHDELUXE_API`)

## First run and the admin panel

- The admin panel lives at a configurable path (`admin_path`, seeded as `/panel`, published on
  `GET /api/state`). It must start with `/` and contain only letters, digits, `-`, `_` or `/`, up to
  200 characters. The path avoids accidental discovery, not access: every mutating route requires an
  owner session regardless of path.
- No password is seeded. On the first visit the panel offers "Create the owner password" (10–200
  characters); it is stored as a scrypt hash (N=2^14, r=8, p=1, per-password salt).
- Logins are throttled per address (10 attempts per 5 minutes). Sessions last 24 hours; only
  SHA-256 hashes of the bearer tokens are stored, so a leaked database yields no usable logins.
- **Forgot the password?** `npm run reset-password` generates a new one, prints it once, and clears
  every session so devices must sign in again. It works while the server runs (SQLite locking; login
  reads the hash per attempt). Local shell only — it is never exposed over HTTP.
- The dashboard stays fresh while its tab is visible: a 60 s poll plus an immediate refetch on
  `visibilitychange`, so probe badges do not go stale between manual reloads.

## API

Every response carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer` and a strict same-origin CSP (`default-src 'self'`, no inline
scripts or styles).

Everything under `/api` answers JSON; errors are `{"error": "..."}` with the matching status code.
"Auth" means a valid `dd_session` cookie, set by login or first-run setup; public routes work
without one.

| Method | Path | Auth | What it does |
| --- | --- | --- | --- |
| GET | `/api/state` | no | app name, admin path, `needs_setup`, `probe_enabled` (the loop's switch, so a dashboard visitor can tell whether tile statuses are current), tabs, servers and tiles with their probe state |
| POST | `/api/setup` | no | creates the owner password (10–200 characters); 409 once an owner exists; signs in with the first session |
| POST | `/api/login` | no | checks the password, throttled per address; 409 while no owner exists |
| POST | `/api/logout` | no | destroys the presented session and clears the cookie |
| GET | `/api/session` | no | `{ "authenticated": true }` or false |
| GET | `/api/audit` | yes | latest 50 audit entries, newest first |
| DELETE | `/api/audit` | yes | wipes the log; the wipe is itself logged |
| GET | `/api/probe-settings` | yes | effective probe values including the `enabled` switch, defaults filled in |
| PATCH | `/api/probe-settings` | yes | `interval_s`, `timeout_ms`, `gap_ms`, `enabled` (a real boolean; `false` pauses the loop); saving re-arms the pending pass |
| PATCH | `/api/settings` | yes | `app_name`, `admin_path`; answers with the effective values |
| POST | `/api/tabs` | yes | create a tab (rank = current count) |
| PATCH | `/api/tabs/:id` | yes | rename |
| DELETE | `/api/tabs/:id` | yes | delete; its tiles cascade-delete and remaining ranks renumber dense |
| POST | `/api/tabs/:id/rank` | yes | move to a position; ranks renumbered dense |
| POST | `/api/tiles` | yes | needs label, url, `tab_id` and exactly one icon source (name or uploaded id) |
| PATCH | `/api/tiles/:id` | yes | partial update; sending another tab's `tab_id` moves the tile to that tab's end |
| DELETE | `/api/tiles/:id` | yes | delete; its tab's ranks renumber dense |
| POST | `/api/tiles/:id/rank` | yes | move within its tab; ranks renumbered dense |
| GET | `/api/servers` | no | list servers |
| POST | `/api/servers` | yes | create |
| PATCH | `/api/servers/:id` | yes | rename |
| DELETE | `/api/servers/:id` | yes | delete; tiles keep working and lose the label (`server_id` set null) |
| GET | `/api/icons` | yes | uploaded images with mime type, size and use count |
| POST | `/api/icons` | yes | raw image bytes (not multipart); png/jpeg/webp only, 512 KiB cap; svg refused (415) |
| DELETE | `/api/icons/:id` | yes | delete an upload; `?fallback_icon=<mdi-name>` required while tiles still use it (409 without) |

Outside `/api`: `GET /icons/<filename>` serves uploaded images (`.png`, `.jpg`, `.jpeg`, `.webp`;
anything else 404), and every other `GET`/`HEAD` path is served from `web/dist`, falling back to
`index.html` for client routes; other methods on those paths get 405. Unknown `/api` routes answer
404.

Limits: JSON request bodies are capped at 1 MiB, uploads at 512 KiB. Stored strings are capped too —
labels, server names and the app name at 100 characters, tile URLs at 2000, the admin path and the
owner password at 200 each.

## Data layout

`data/` is created on first start and holds everything persistent (gitignored):

- `data/dashdeluxe.db` — the SQLite database (WAL mode; `-wal`/`-shm` sidecars beside it)
- `data/uploads/` — uploaded tile icons (png, jpeg, webp; svg is refused)

Numbered SQL migrations in `db/migrations/` apply automatically at startup via `PRAGMA user_version`.
A crash between writing an uploaded icon and committing its row can orphan the file; the startup
sweep deletes files no icon row references.

## Layout

- `server/` — HTTP server, JSON API, auth, probes, SQLite connection
- `src/` — Vue frontend (`src/admin/AdminPanel.vue` is the admin panel, code-split into its own chunk)
- `shared/probe-limits.js` — probe defaults and validation bounds, imported by both the server and the
  admin UI so the two cannot drift
- `db/migrations/` — numbered SQL migrations
- `docs/schema.md` — schema and design notes
- `icons.generated.js` — generated MDI icon-name list (ships in the admin chunk only)
- `scripts/generate-icons.mjs` — regenerates `icons.generated.js` from the bundled MDI set
  (`npm run icons:generate`, offline)
- `scripts/reset-admin-password.mjs` — owner password reset (`npm run reset-password`, local only)
- `test/` — backend tests (`node --test test/`)
- `test-web/` — frontend component tests (Vitest + jsdom, mocked fetch)
- `test-browser/` — real-Chrome pass against the built app (`npm run test:browser`)

## Theme

Day/night mode is Quasar's Dark plugin driven by `src/theme.js`. A stored choice (`dashdeluxe.theme`
in localStorage, `light` or `dark`) wins; with nothing stored the app follows `prefers-color-scheme`
and keeps following it until an explicit toggle. The app owns that system-preference listener itself
(Quasar's Dark "auto" mode registers one it never removes) and removes it on unmount. Both the
dashboard header and the admin panel carry a toggle button.

## Tests

Three independent suites; `npm run test:all` runs the first two.

- `npm test` — backend, `node --test test/`, no external runner. Uses a temporary data directory and
  ephemeral ports, so `data/` and port 4173 are never touched.
- `npm run test:web` — frontend components, Vitest + jsdom; no server, no port, no database (`fetch`
  is mocked). `vitest.config.mjs` is deliberately separate from `vite.config.js` so app-build concerns
  cannot leak into the test run; `test-web/setup.js` stubs the browser APIs jsdom lacks that Quasar
  touches. Tests assert behaviour, not markup.
- `npm run test:browser` — real Chrome against the built app: MDI glyphs actually drawn from the
  webfont, theme-toggle computed colours, tile/tab geometry at 360/768/1440 px, and WCAG AA contrast
  for both themes. `puppeteer-core` (no browser download) finds Chrome via `CHROMIUM_BIN` or system
  paths and the suite skips when none is found. Each file runs its own server on an ephemeral port
  with a temporary data directory.

```sh
npm run build          # the browser pass serves web/dist through the real server
CHROMIUM_BIN=/path/to/chrome npm run test:browser   # optional; otherwise system Chrome is found
```

## Docker

Build and run:

```sh
docker compose up -d --build
```

The app is then at http://localhost:4173. Data (database, uploads) lives in the named volume
`dashdeluxe-data`, mounted at `/var/lib/dashdeluxe` inside the container, so it survives restarts and
image updates. To restrict access to the local machine, change the port mapping in
`docker-compose.yml` to `"127.0.0.1:4173:4173"`.

To update: `docker compose up -d --build` rebuilds the image and restarts the container; the volume
keeps the database.

Forgot the admin password? Reset it from inside the container — a new one is generated and printed
once, and every session is cleared (no restart needed):

```sh
docker compose exec dashdeluxe node scripts/reset-admin-password.mjs
```

## Linux service (systemd)

`scripts/install-service.sh` installs DashDeluxe as a systemd unit on a Linux machine that already
has Node.js 23.4+:

```sh
sudo scripts/install-service.sh
```

What it does: copies the checkout to `/opt/dashdeluxe` (skipping `.git`, `node_modules`, `data/`
and `web/dist`), runs `npm ci --ignore-scripts` and `npm run build` there, creates the
`dashdeluxe` system user and the data directory `/var/lib/dashdeluxe`, writes and enables
`/etc/systemd/system/dashdeluxe.service`, then smoke-checks `GET /api/state`.

- **Bind address**: the default is `0.0.0.0`, so the script warns that the service will listen on
every interface. Per the rule at the top of this README, do not expose it to the internet; pass
`--host 127.0.0.1` to keep it on the local machine.
- **Options**: `--host <addr>`, `--port <n>` (default 4173) and `--node-path <path>` when `node`
is not discoverable on PATH or in `/usr/local/bin` / `/usr/bin`.
- **Data** (database + uploads) lives in `/var/lib/dashdeluxe`, owned by the `dashdeluxe` user.
- **Logs**: `journalctl -u dashdeluxe` (`-f` to follow).
- **Update**: pull the new version in the checkout and re-run the script — it re-copies, re-builds
and regenerates the unit; the data directory is never touched.

Docker is the alternative: `docker compose up -d --build` (see above) bundles its own Node and
keeps data in the named volume `dashdeluxe-data` instead of `/var/lib/dashdeluxe`.

## License

0BSD — see [LICENSE](LICENSE).
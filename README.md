# DashDeluxe

A personal LAN dashboard: clickable tiles (label, icon, target URL) grouped into user-defined
tabs, with background HTTP status probes and a single-owner admin panel. Node backend on
`node:http` + `node:sqlite`; Vue 3.5 + Quasar frontend. No database server, no native modules.

## Requirements

- Node.js 26 or newer (the backend uses the built-in `node:sqlite` module; `package.json`
  allows >= 22, but 26 is what this project is developed and verified against)
- npm, with dependencies pinned to exact versions

## Install, build, run

```sh
npm install --ignore-scripts   # no lifecycle scripts are needed; keep installs script-free
npm run build                  # vite builds the frontend into web/dist/
npm start                      # serves the API and the built app on http://0.0.0.0:4173
```

`PORT` and `HOST` environment variables override the listen address (default 4173).
For development run both halves: `npm run dev:server` (Node with `--watch`, port 4173) and
`npm run dev:web` (vite on port 5173, proxying `/api` and `/icons` to the server).

## First run and the admin panel

- The admin panel lives at a configurable path (`admin_path` in settings), published on
  `GET /api/state`; this instance uses `/panel`. The seeded default is an example value
  (`/panel-9c2f71`) — change it under Settings -> Admin panel path. The path avoids accidental
  discovery, not access: every mutating API route requires an owner session regardless of path.
- No password is seeded. On the first visit to the admin path the panel offers "Create the owner
  password" (minimum 10 characters); `POST /api/setup` stores a scrypt hash (N=2^14, r=8, p=1,
  per-password salt) in `admin_auth` and signs you in with the first session.
- Logins are throttled per address (10 attempts per 5 minutes). Sessions last 24 hours; only
  SHA-256 hashes of the bearer tokens are stored, so a leaked database yields no usable logins.

## Data layout

`data/` is created on first start and holds everything persistent (gitignored):

- `data/dashdeluxe.db` — the SQLite database (WAL mode; `-wal`/`-shm` sidecars beside it)
- `data/uploads/` — uploaded tile icons (png, jpeg, webp; svg is refused)

Schema migrations in `db/migrations/` apply automatically at startup via `PRAGMA user_version`.

## Layout

- `server/` — HTTP server, JSON API, auth, probes, SQLite connection
- `src/` — Vue frontend (`src/admin/AdminPanel.vue` is the admin panel)
- `db/migrations/` — numbered SQL migrations
- `docs/schema.md` — schema and design notes
- `scripts/generate-icons.mjs` — regenerates `icons.generated.js` from the bundled MDI set
  (`npm run icons:generate`, offline)

## License

0BSD — see [LICENSE](LICENSE).
# DashDeluxe

A personal LAN dashboard: clickable tiles (label, icon, target URL) grouped into user-defined
tabs, with background HTTP status probes and a single-owner admin panel. Node backend on
`node:http` + `node:sqlite`; Vue 3.5 + Quasar frontend. No database server, no native modules.

## Requirements

- Node.js 23.4+ — the backend's `node:sqlite` runs unflagged only from Node 23.4, so `package.json`
  engines sets that floor (the project is developed and verified against Node 26).
- npm, with dependencies pinned to exact versions

## Install, build, run

```sh
npm install --ignore-scripts   # no lifecycle scripts are needed; keep installs script-free
npm run build                  # vite builds the frontend into web/dist/
npm start                      # serves the API and the built app on http://0.0.0.0:4173
npm test                       # backend tests: node:test over test/, no external runner
npm run test:web               # frontend component tests: Vitest + jsdom over test-web/
npm run test:all               # both suites, backend first
```

`PORT` and `HOST` environment variables override the listen address (default `0.0.0.0:4173`);
`PORT=0` asks the OS for an ephemeral port, which is how the browser test pass starts its servers.
The server starts without a build: `/api` works immediately, while app pages answer 503
(`web app is not built yet`) until `npm run build` has produced `web/dist`.
`DASHDELUXE_DATA_DIR` moves the data folder (database and uploads) out of this checkout; unset, the
checkout's own `data/` is used. The backend tests set it to a temp directory.
For development run both halves: `npm run dev:server` (Node with `--watch`, port 4173) and
`npm run dev:web` (vite on port 5173, proxying `/api` and `/icons` to the server; override the proxy
target with `DASHDELUXE_API`, default `http://127.0.0.1:4173`).

## First run and the admin panel

- The admin panel lives at a configurable path (`admin_path` in settings), published on
  `GET /api/state`. Migration 001 seeds `/panel`, which is what this instance serves; change it under
  Settings -> Admin panel path (it must start with `/`, carry no whitespace, query or fragment, and
  contain only letters, digits, `-`, `_` or `/`, up to 200 characters).
  The path avoids accidental discovery, not access: every mutating API route requires an owner session
  regardless of path.
- No password is seeded. On the first visit to the admin path the panel offers "Create the owner
  password" (minimum 10 characters); `POST /api/setup` stores a scrypt hash (N=2^14, r=8, p=1,
  per-password salt) in `admin_auth` and signs you in with the first session.
- Logins are throttled per address (10 attempts per 5 minutes). Sessions last 24 hours; only
  SHA-256 hashes of the bearer tokens are stored, so a leaked database yields no usable logins.

## API

Everything under `/api` answers JSON; errors are `{"error": "..."}` with the matching status code.
"Auth" means a valid `dd_session` cookie, set by login or first-run setup; public routes work without one.

| Method | Path | Auth | What it does |
| --- | --- | --- | --- |
| GET | `/api/state` | no | app name, admin path, `needs_setup`, tabs, servers and tiles with their probe state |
| POST | `/api/setup` | no | creates the owner password (minimum 10 characters); 409 once an owner exists; signs in with the first session |
| POST | `/api/login` | no | checks the password, throttled per address; 409 while no owner exists |
| POST | `/api/logout` | no | destroys the presented session and clears the cookie |
| GET | `/api/session` | no | `{ "authenticated": true }` or false |
| GET | `/api/audit` | yes | latest 50 audit entries, newest first |
| DELETE | `/api/audit` | yes | wipes the log; the wipe is itself logged |
| GET | `/api/probe-settings` | yes | effective probe values, defaults filled in |
| PATCH | `/api/probe-settings` | yes | `interval_s`, `timeout_ms`, `gap_ms`; saving re-arms the pending pass |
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

Outside `/api`: `GET /icons/<filename>` serves uploaded images (extensions `.png`, `.jpg`, `.jpeg`,
`.webp`; anything else 404), and every other `GET`/`HEAD` path is served from `web/dist`, falling back
to `index.html` for client routes; other methods on those paths get 405. JSON request bodies are capped
at 1 MiB, uploads at 512 KiB; stored strings are capped too — labels, server names and the app name at
100 characters, tile URLs at 2000, the admin path and the owner password at 200 each. Unknown `/api`
routes answer 404 with `{"error": "unknown API route"}`.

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
- `scripts/reset-admin-password.mjs` — generates a new owner password, replaces the stored hash,
  clears every session, prints the new password once (`npm run reset-password`, local only)
- `test/` — backend tests (`node --test test/`), unchanged by the frontend suite
- `test-web/` — frontend component tests (Vitest, jsdom environment)
- `test-browser/` — real-Chrome pass against the built app (`npm run test:browser`)

## Theme

Day/night mode is Quasar's Dark plugin driven by `src/theme.js`. A stored choice (`dashdeluxe.theme` in
localStorage, `light` or `dark`) wins; with nothing stored the app follows `prefers-color-scheme` and
keeps following it until an explicit toggle. The app owns that system-preference listener itself —
Quasar's Dark "auto" mode registers one it never removes — and removes it when the app unmounts. Both
the dashboard header and the admin panel carry a toggle button.

## Tests

The suites are independent. The backend suite is `node --test test/` with no external runner.
The frontend suite runs Vitest (`npm run test:web`) over `test-web/` in a jsdom environment; it
needs no server, no port 4173 and no database — `fetch` is mocked with fixed payloads. A third pass,
`npm run test:browser`, drives Chrome against the built app; see below.

- `vitest.config.mjs` is deliberately separate from `vite.config.js`: that config carries app-build
  concerns (`build.outDir`, the dev proxy) which must not leak into or depend on the test run. The
  Vitest config reuses `@quasar/vite-plugin` so Quasar resolves to its client build and the `q-*`
  components auto-import exactly as they do for the app (`src/main.js` + `vite.config.js`).
- `test-web/setup.js` stubs the browser APIs jsdom lacks that Quasar touches while mounting and
  positioning popups (matchMedia, ResizeObserver, IntersectionObserver, scroll helpers); each stub
  documents the Quasar use it stands in for.
- `test-web/support.js` mounts components with Quasar registered exactly as `src/main.js` does
  (plugins + MDI v7 icon set) and provides the fixed `/api/state` payload plus a recording `fetch`
  mock that throws on unmocked routes.
- Tests assert behaviour, not markup: state transitions, submitted request bodies, dialog flows.
  No CSS or colour assertions.

### Browser pass (`npm run test:browser`)

The jsdom suite cannot paint. `test-browser/` drives a real Chrome against the built app and checks
things only a browser can measure: MDI glyphs actually drawn from the webfont, the theme toggle changing
computed colours on the dashboard and the panel, tile and tab geometry at 360/768/1440 px, and WCAG
contrast ratios for both themes: every measured pair is asserted against WCAG AA for its size
(4.5:1 normal text, 3:1 large text) and printed as a report.

```sh
npm run build          # the pass serves web/dist through the real server
CHROMIUM_BIN=/path/to/chrome npm run test:browser   # optional; otherwise system Chrome is found
```

- `puppeteer-core` (no browser download) finds Chrome via `CHROMIUM_BIN`, then macOS Chrome/Chromium,
  `/usr/bin/google-chrome`, `/usr/bin/chromium`, `/usr/bin/chromium-browser`. With no browser found the
  suite skips, so `npm test` and `npm run test:web` stay runnable anywhere.
- Each file starts its own server on an ephemeral port (`PORT=0`) with a temporary data directory
  (`DASHDELUXE_DATA_DIR`), so port 4173 and `data/` are never touched.
- `test-browser/support.js` holds the launch, seeding, colour reading and WCAG helpers; `settle()` is
  needed because Chrome finishes repainting a theme switch over a few frames.

## License

0BSD — see [LICENSE](LICENSE).
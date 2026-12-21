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
npm test                       # backend tests: node:test over test/, no external runner
npm run test:web               # frontend component tests: Vitest + jsdom over test-web/
npm run test:all               # both suites, backend first
```

`PORT` and `HOST` environment variables override the listen address (default 4173).
`DASHDELUXE_DATA_DIR` moves the data folder (database and uploads) out of this checkout; unset, the
checkout's own `data/` is used. The backend tests set it to a temp directory.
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
- `test/` — backend tests (`node --test test/`), unchanged by the frontend suite
- `test-web/` — frontend component tests (Vitest, jsdom environment)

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
contrast ratios for both themes (printed as a report, not asserted to a target).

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
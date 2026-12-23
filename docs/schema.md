# DashDeluxe — SQLite schema design

Data layer for a personal LAN dashboard: tiles (clickable entries with an icon and a target) grouped into user-defined tabs, an HTTP API, a single owner/admin, and background status probes. Vue 3.5 + Quasar frontend, SQLite backend. This document covers entities, DDL, ordering, icons, status probes, settings, auth, migrations and seed data. It contains no application code.

## Assumptions (decided with the owner)

1. One admin ("the owner"). No users table beyond a single credential row; no org or team hierarchy.
2. One SQLite file on the backend host, written by one process. SQLite's single-writer model is sufficient.
3. Tabs are categories the owner invents. A tile belongs to exactly one tab, and tiles in a tab may come from any server. Tabs are not per-machine.
4. `servers` is metadata: a tile may record which machine it lives on. It is not a permission or routing boundary, and it does not change what a tab means.
5. Tile actions: only `link` is enabled in v1. The schema keeps the discriminator column so `ssh`/`command` can be added by migration without rewriting rows.
6. Icons are either a name from the bundled Material Design Icons set (`mdi-*`) or an owner-uploaded image. Uploads accept png, jpeg and webp; svg is refused (see Icons).
7. Status probing runs from the backend host in v1. No agent per server yet; the status row records which vantage point produced it so an agent can be added later.
8. Timestamps are integer Unix milliseconds in UTC (justified below).

## Entities

- `tabs` — the display groups the owner switches between; each has a display order.
- `tiles` — the clickable entries: label, icon, target URL, tab membership, display order, and an optional per-tile slow-response threshold (`degraded_ms`, NULL = use the default). The core entity.
- `servers` — optional machine metadata (name only), so tiles can record where they live and probes can be reasoned about per host later. Nullable on the tile side; a tile without it is valid.
- `icon_assets` — uploaded images. Metadata plus the stored filename; the bytes live in a folder next to the database, not in the file.
- `tile_status` — the latest probe result per tile (state, latency, the threshold that produced it, when checked). One row per tile, overwritten in place.
- `admin_auth` — single-row table holding the owner's password hash; `CHECK (id = 1)` enforces exactly one admin.
- `sessions` — server-side login sessions: SHA-256 hashes of bearer tokens plus expiry, so a leaked database dump yields no usable logins.
- `settings` — key/value app configuration: app name, admin panel path, and the probe loop's interval, timeout and gap (see Settings).
- `audit_log` — append-only record of admin edits. Optional: drop it if "what did I change last week" is not wanted.

## Schema-wide decisions

- **Timestamps: integer Unix milliseconds**, not ISO-8601 TEXT. Millis compare and sort with plain integer operators, cannot be ambiguous (no timezone or offset strings to mis-parse), and map directly to JS `Date.now()`. ISO-8601 strings only sort correctly if every writer emits UTC in identical formatting; one local-time string silently corrupts ordering.
- **Primary keys**: `INTEGER PRIMARY KEY` (SQLite rowid alias) on every table except `settings`, which is keyed by its name.
- **Foreign keys**: SQLite enforces them only when `PRAGMA foreign_keys = ON` is set *per connection*, and the pragma is a silent no-op inside an open transaction. Verified on Node 26's bundled `node:sqlite`: a fresh connection already reports `foreign_keys = 1`, so this is portability hygiene rather than a live bug — but the runner should still issue it once per connection, outside any transaction. Node's SQLite library is 3.55; the system `sqlite3` CLI here is 3.54.
- **Journal mode**: set `PRAGMA journal_mode = WAL` once per database file. This one *is* persistent. It lets readers run while the API writes.
- **Integer columns: `INTEGER` is an affinity, not a rule.** SQLite converts text and whole floats to integers under that affinity but keeps a fractional value as REAL, so `CHECK (rank >= 0)` accepts 0.5 and `CHECK (x >= 1 AND x <= n)` accepts 1.5. Only the API's `Number.isInteger` checks stopped those values before migration `005_tile_degraded_ms_integer.sql`; a CHECK states integer-ness with `typeof(col) = 'integer'`, which that file adds to `tiles.degraded_ms`. The other INTEGER columns carrying a range CHECK are still exposed to the same hole — `tabs.rank`, `tiles.rank` (`>= 0`), `icon_assets.byte_size` (`> 0 AND <= 524288`) and `tile_status.latency_ms` (`>= 0`) — left as they are: each is written only by an API path that already requires an integer (`rank`, `byte_size` from the upload length, `latency_ms` from `Date.now()` arithmetic), and closing them means rebuilding three more tables. `tile_status.degraded_ms` has no CHECK at all; its only writer copies `tiles.degraded_ms`, which the rebuild made integer-or-NULL.

## DDL

Migration `001_init.sql` — schema and seed data in one transaction, ending with `PRAGMA user_version = 1`. The runner applies each connection's `PRAGMA foreign_keys = ON` *before* opening this transaction, since the pragma is ignored inside it.

```sql
CREATE TABLE tabs (
  id         INTEGER PRIMARY KEY,
  label      TEXT    NOT NULL CHECK (label <> ''),
  rank       INTEGER NOT NULL CHECK (rank >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_tabs_rank ON tabs (rank);

CREATE TABLE servers (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (name <> '')
);

CREATE TABLE icon_assets (
  id         INTEGER PRIMARY KEY,
  filename   TEXT    NOT NULL UNIQUE,
  mime_type  TEXT    NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
  byte_size  INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 524288),
  created_at INTEGER NOT NULL
);

-- Table constraints follow every column definition: SQLite rejects a CHECK placed
-- between columns, so the two rules below sit after the last column.
CREATE TABLE tiles (
  id             INTEGER PRIMARY KEY,
  tab_id         INTEGER NOT NULL REFERENCES tabs (id) ON DELETE CASCADE,
  server_id      INTEGER          REFERENCES servers (id) ON DELETE SET NULL,
  label          TEXT    NOT NULL CHECK (label <> ''),
  -- Tagged union: v1 supports only 'link'. Later kinds widen the checks below and
  -- add their own columns; existing rows keep satisfying them.
  action_kind    TEXT    NOT NULL DEFAULT 'link' CHECK (action_kind IN ('link')),
  url            TEXT,
  icon           TEXT    CHECK (icon IS NULL OR icon <> ''),
  icon_asset_id  INTEGER REFERENCES icon_assets (id) ON DELETE SET NULL,
  rank           INTEGER NOT NULL CHECK (rank >= 0),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  -- A link tile must carry a URL, written as an implication so adding a kind widens
  -- this clause instead of invalidating rows.
  CHECK (action_kind <> 'link' OR (url IS NOT NULL AND url <> '')),
  -- Exactly one icon source: a bundled-set name or an uploaded asset.
  CHECK (
       (icon IS NOT NULL AND icon_asset_id IS NULL)
    OR (icon IS NULL     AND icon_asset_id IS NOT NULL)
  )
);

CREATE INDEX idx_tiles_tab_rank ON tiles (tab_id, rank);
CREATE INDEX idx_tiles_server   ON tiles (server_id);

CREATE TABLE tile_status (
  tile_id      INTEGER PRIMARY KEY REFERENCES tiles (id) ON DELETE CASCADE,
  state        TEXT    NOT NULL CHECK (state IN ('up', 'down', 'unknown')),
  probe        TEXT    NOT NULL DEFAULT 'host' CHECK (probe IN ('host', 'agent')),
  status_code  INTEGER,
  latency_ms   INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  detail       TEXT,
  checked_at   INTEGER NOT NULL
);

CREATE TABLE admin_auth (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash TEXT NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE sessions (
  id         INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX idx_sessions_expires ON sessions (expires_at);

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE audit_log (
  id        INTEGER PRIMARY KEY,
  ts        INTEGER NOT NULL,
  action    TEXT NOT NULL CHECK (action <> ''),
  entity    TEXT,
  entity_id INTEGER,
  detail    TEXT
);
```

Seed data — the UI is never empty on first run:

```sql
INSERT INTO settings (key, value, updated_at) VALUES
  ('app_name',   'DashDeluxe',    CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('admin_path', '/panel',        CAST(strftime('%s', 'now') AS INTEGER) * 1000);

INSERT INTO tabs (label, rank, created_at, updated_at) VALUES
  ('Quick access',   0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('Infrastructure', 1, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);

INSERT INTO servers (name) VALUES ('nas'), ('hypervisor');

INSERT INTO tiles (tab_id, label, icon, url, server_id, rank, created_at, updated_at) VALUES
  (1, 'Example: local dashboard', 'mdi-view-dashboard',    'http://localhost:8080',     NULL, 0, CAST(strftime('%s','now') AS INTEGER)*1000, CAST(strftime('%s','now') AS INTEGER)*1000),
  (1, 'Example: docs',            'mdi-book-open-variant', 'https://example.com/docs',  NULL, 1, CAST(strftime('%s','now') AS INTEGER)*1000, CAST(strftime('%s','now') AS INTEGER)*1000),
  (2, 'Example: hypervisor UI',   'mdi-server',            'https://192.168.1.10:8006', 2,    0, CAST(strftime('%s','now') AS INTEGER)*1000, CAST(strftime('%s','now') AS INTEGER)*1000);

PRAGMA user_version = 1;
```

Seed notes:

- Two example tabs and three `link` tiles with placeholder URLs, labelled "Example" so the grouped UI is demonstrable immediately. The owner edits or deletes them in the admin panel.
- **No password is seeded.** `admin_auth` starts empty; a first-run setup flow creates the row with the hash of the owner's chosen password. A default credential would be a standing vulnerability.
- `admin_path` seeds `/panel`; the owner changes it under Settings -> Admin panel path if another path is wanted. See Auth for why the path is not a security control.
- `tile_status`, `icon_assets`, `sessions` and `audit_log` start empty. Tiles without a status row render an "unprobed" badge until the first probe.

## Ordering: integer rank, dense per tab

Tiles and tabs carry an integer `rank`. The invariant: **within a tab, ranks are dense — exactly `0..n-1`, no gaps or duplicates** (`tabs.rank` likewise across all tabs). The invariant is maintained by convention inside mutation transactions, not by a `UNIQUE` index.

Three options were considered:

- **Integer rank (chosen).** Simple and exact, no precision limits. Costs an O(n) renumber after deletes and moves — invisible at dozens of tiles with one admin.
- **Fractional index (float or lexicographic position keys).** Insert-between is O(1), but float precision runs out after roughly 50 interleavings between two adjacent values and forces a renumber anyway; text variants have the same exhaustion plus encoding caveats. Concurrent edits produce duplicate positions in every scheme.
- **Move-index (explicit "move before/after").** Same storage as integer rank; the complexity lives in the move semantics, not the schema.

Why no `UNIQUE (tab_id, rank)`: SQLite checks unique indexes per row during a statement and cannot defer them, so legitimate intermediate states (a swap, or applying a submitted order row by row) would trip the constraint mid-transaction even when the final state is valid. A plain index on `(tab_id, rank)` serves ordering queries; correctness comes from renumbering inside the same transaction as the mutation.

**Moving one item, renumbered in one transaction.** The admin UI moves one tile or tab by a single position (up/down); the API splices it into the current order and hands out dense ranks inside `BEGIN IMMEDIATE ... COMMIT`. For example, moving tile 1 below tile 2 in tab 1 rewrites both rows:

```sql
BEGIN IMMEDIATE;
-- New order for tab 1: tiles [2, 1]. Intermediate duplicates are invisible to
-- readers (non-unique index, WAL) and normalized by the next mutation.
UPDATE tiles SET rank = 0 WHERE id = 2 AND tab_id = 1;
UPDATE tiles SET rank = 1 WHERE id = 1 AND tab_id = 1;
COMMIT;
```

**Normalizing after a delete** (the one case that leaves a gap) is a single statement using `ROW_NUMBER()` through SQLite's `UPDATE ... FROM`:

```sql
BEGIN IMMEDIATE;
DELETE FROM tiles WHERE id = 2;
UPDATE tiles
   SET rank = ranked.new_rank
  FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY rank, id) - 1 AS new_rank
          FROM tiles
         WHERE tab_id = 1) AS ranked
 WHERE tiles.id = ranked.id;
COMMIT;
```

**Moving a tile between tabs.** A tile update may carry `tab_id`; the API validates it like on create, puts the tile at the end of the target tab (its new rank is that tab's count), and renumbers the tab it left so ranks stay dense. Sending the tile's own tab keeps its rank, so an ordinary edit never reorders.

**Concurrent edits.** SQLite serializes writers, so two transactions cannot interleave. A second writer waits or gets `SQLITE_BUSY`; whichever commits last wins, and because every mutation ends in a dense-rank state for the tabs it touched, no corruption is possible.

## Icons: bundled names or uploaded files

`tiles.icon` holds a name from the Material Design Icons set (`mdi-server`, `mdi-view-dashboard`, ...) rendered by Quasar's `<q-icon :name="...">`. Uploaded images go in `icon_assets`, and the two are mutually exclusive via the table CHECK: exactly one of `icon` / `icon_asset_id` is set.

Why uploaded bytes live on disk (`data/uploads/`) rather than as BLOBs: a database backup then stays meaningful without also carrying image bytes, the upload path is served by a plain static route, and the file can be replaced or deleted without touching the DB. The server names each stored file `icon-<uuid>.<ext>` from the request's content type (png -> `.png`, jpeg -> `.jpg`, webp -> `.webp`); the uploaded filename is not kept. `icon_assets.filename` stores that name; `byte_size` and `mime_type` are recorded for the admin list, while `/icons/<filename>` sets the content type from the file extension — only `.png`, `.jpg`, `.jpeg` and `.webp` are mapped, everything else 404s.

Why svg is refused: an SVG served from the application's own origin can carry script, which is a stored-XSS vector reachable by every tile that renders it. Accepting png/jpeg/webp removes the class entirely. If svg becomes necessary, serve uploads with `Content-Security-Policy: default-src 'none'` and `X-Content-Type-Options: nosniff`, and reject documents containing `<script>` or event-handler attributes.

Icon names are validated by the API against every `.mdi-<name>` class rule in the bundled stylesheet: the generated list is checked in at `icons.generated.js` (regenerate with `npm run icons:generate`, which reads node_modules/@quasar/extras/exports/mdi-v7/mdi-v7.css and never touches the network) and backs both the picker's search and the save-time check, so a typo is rejected instead of rendering an empty tile.

Deleting an uploaded asset that a tile still uses is **blocked by the CHECK**, not silently repaired: `ON DELETE SET NULL` would null `icon_asset_id`, leaving neither icon source set, so SQLite rejects the `DELETE` itself. Verified on 3.55. The API must therefore set a bundled icon name on the affected tiles in the same transaction as the asset delete: `DELETE /api/icons/:id` answers 409 while any tile still uses the image unless `?fallback_icon=<mdi-name>` is given, and the fallback passes the same generated-list check as a tile save.

## Status probes

`tile_status` holds one row per tile — every `link` tile with a URL, which is all v1 tiles — overwritten in place (a history table is not wanted for a personal dashboard). Columns: `state` (`up`, `degraded`, `down`, `unknown`), `probe` (which vantage point produced the result), `status_code`, `latency_ms`, `degraded_ms`, `detail`, `checked_at`. Each pass issues a plain `GET` per target with redirects followed. The rule, stated plainly: **any HTTP answer is `up`** — the status code is recorded in `status_code` and shown on the tile, but it does not change the state, so a protected service answering 401/403 reads as up rather than amber. A response whose latency is at or above the tile's threshold (`latency_ms >= degraded_ms`) is **`degraded`**: reachable but slow. The threshold is per tile: `tiles.degraded_ms`, NULL meaning "use the default" (400 ms, `PROBE_DEFAULTS.degraded_ms` in `server/probe.js`), whole milliseconds since migration 005; the `servers` table plays no part. Each status row records the threshold that produced it in `tile_status.degraded_ms` (NULL when no latency was measured), so an amber row still explains itself after the owner retunes the tile. Only a connection failure or timeout is **`down`** — the timeout is the per-target `probe_timeout_ms` enforced with `AbortSignal.timeout`, and `detail` records `unreachable from dashboard host: <error code or message>`. The `degraded` state arrived with migration `002_tile_status_degraded.sql`; SQLite cannot widen a CHECK in place, so that migration rebuilds the table. Nothing writes `'unknown'`: the CHECK still allows it (001 defined it), but every writer produces `up`, `degraded` or `down`, and a tile with no status row renders an 'unprobed' badge until its first pass.

In v1 the backend host performs every check, so `probe` is always `'host'`. The column exists because "internal vs external" is a statement about *where the check ran*, and that distinction only becomes real once something runs on another machine. Concretely:

- A tile whose URL is reachable from the backend host (anything on the LAN, including the dashboard's own machine) is checked there and gets an honest answer.
- A service bound to an interface reachable only from a *different* machine will read `down` with `detail` explaining it was unreachable from the dashboard host — a false negative about the service, correctly reporting the vantage point.

Removing that false negative needs a second prober: a small agent on each server reporting its own results, recorded with `probe = 'agent'`. That is a later change; it needs no schema change, only a new writer and a way to attribute rows to the reporting host. A per-tile TTL or poll interval is not modelled: cadence is app-wide configuration, editable from the admin panel through `GET`/`PATCH /api/probe-settings`. Stated plainly: **the interval between passes is stored in seconds** under the key `probe_interval_s`, and defaults to **300** — about five minutes. Probing is deliberately relaxed, not frequent; a tile's state may be up to one interval old. The other two keys stay in milliseconds because they are sub-second-scale values: `probe_timeout_ms` (default 5000, the per-target timeout) and `probe_gap_ms` (default 250, the pause between one target's check and the next within a pass — kept so a pass does not hit the targets back to back). Migration `004_probe_interval_seconds.sql` converted a stored `probe_interval_ms` row to seconds (rounded, minimum 1) and removed the old key, so no database carries both units. The loop reads them at the start of each pass, so a change takes effect on the next pass without a restart, and a pass already running finishes on the values it started with. Saving settings also re-arms the pending pass immediately, so lowering the interval does not wait out the previously armed delay. `checked_at` plus the interval is enough to decide staleness in the UI.

## Tile actions: tagged union

`action_kind` selects a tile's behaviour; type-specific fields live in their own columns rather than one overloaded free-text field. v1 enables only `link`:

- `link` — `url` (required when the kind is `link`; enforced below). Opens in the browser.
- `ssh`, `command` — **not enabled.** No columns exist for them in v1, so nothing half-populates. Adding either later is migration `00N`: widen the `action_kind` CHECK and add that kind's columns. Existing rows keep satisfying the widened CHECK, so no row rewrite.

Because only one kind exists today, the CHECK in `001_init.sql` reduces to "a link tile carries a URL":

```sql
CHECK (action_kind <> 'link' OR (url IS NOT NULL AND url <> ''))
```

It is written as an implication rather than `action_kind = 'link' AND url IS NOT NULL`, so widening it later replaces one clause instead of invalidating rows: a second kind turns it into a per-kind form (`link` requires `url`, `ssh` requires `ssh_host`, ...). That is why the discriminator column stays with a single value: dropping it would make every future kind a rename-and-rewrite rather than a widening.

## Settings

Every setting is a row in `settings`. Writers validate before storing; readers fall back to defaults for keys never written, so an existing database keeps running until the owner edits values in the admin panel. `GET /api/probe-settings` answers the effective probe values with defaults filled in; both probe routes require a session.

| Key | Default | Written by | Bounds / validation |
| --- | --- | --- | --- |
| `app_name` | seeded `DashDeluxe` | `PATCH /api/settings` | non-empty string, at most 100 characters (`LABEL_MAX`) |
| `admin_path` | seeded `/panel` | `PATCH /api/settings` | starts with `/`, not only slashes (`/` is refused), not protocol-relative (`//host` is refused), no whitespace, no `?` or `#`, and only letters, digits, `-`, `_` or `/` (browsers percent-encode anything else in `location.pathname`, so the SPA could never match it), at most 200 characters (`PATH_MAX`); trailing slashes are stripped on save (the SPA compares `window.location.pathname`, stripped the same way, to it) |
| `probe_interval_s` | 300 (about five minutes), never seeded | `PATCH /api/probe-settings`, field `interval_s` | integer 1..3600, seconds |
| `probe_timeout_ms` | 5000, never seeded | `PATCH /api/probe-settings`, field `timeout_ms` | integer 1..3600000, milliseconds |
| `probe_gap_ms` | 250, never seeded | `PATCH /api/probe-settings`, field `gap_ms` | integer 1..3600000, milliseconds |
| `probe_enabled` | true (a missing key reads as enabled), never seeded | `PATCH /api/probe-settings`, field `enabled` | only a real boolean is accepted (anything else is 400); stored as the strings "true" or "false"; "false" pauses the probe loop |

Per-tile thresholds are not settings keys: `tiles.degraded_ms` is NULL (= inherit the 400 ms default, `PROBE_DEFAULTS.degraded_ms` in `server/probe.js`) or an integer 1..3600000 — checked by the API's `checkDegradedMs` and, since migration 005, by the column's own CHECK.

The API caps the length of every user-supplied string before storing it, so an over-long value is a 400 rather than a surprise rendered in the dashboard: tab and tile labels and server names at 100 characters (`LABEL_MAX`), tile URLs at 2000 (`URL_MAX`), the admin path at 200 (`PATH_MAX`), and the owner password at 200 (`PASSWORD_MAX`, see Auth). Icon names need no cap: they are whitelisted against the generated set.

## Auth

**Password: scrypt with a per-password salt.** Node's standard library provides `crypto.scrypt` natively; Argon2id would need a native or WASM dependency for one credential on a LAN tool. Scrypt at N=2^14, r=8, p=1 with 32-byte output is adequate against offline attack given rate-limited logins. The password is at least 10 characters (enforced at setup) and at most 200 (`PASSWORD_MAX`): scrypt's cost scales with the password length, so with a 1 MiB body limit an uncapped password would let a single request burn CPU on hashing — login hashes the presented password before any match is possible.

Storage is one self-describing string in `admin_auth.password_hash`: `scrypt:16384:8:1:<hex salt>:<hex 32-byte key>`. Parameters travel with the hash, so old rows stay parseable if parameters are ever upgraded; v1 has no rehash-on-login path — a stored hash keeps its original parameters.

**Sessions.** On login the API generates a 32-byte random token (`crypto.randomBytes(32)`, base64url) and stores only its SHA-256 hex digest (64 chars, CHECKed) in `sessions`. Consequences: a database leak yields no usable sessions; high-entropy tokens need no rotation scheme, just a fresh row per login; absolute expiry (`expires_at`, 24 hours, decided with the owner), with an expired row deleted when looked up and the table purged at every successful login (`idx_sessions_expires` serves both). The browser holds the token in the `dd_session` cookie: `Path=/; HttpOnly; SameSite=Lax`, no `Secure` because LAN use is plain HTTP. Revocation is per session — logout deletes that row and clears the cookie. There is no password change in v1, so no revoke-all path exists.

**Admin panel path.** `settings.admin_path` holds the panel and login path. Stated plainly: this is a path choice, not a security control. It avoids accidental discovery — bookmarks, server logs, LAN crawlers — but provides no authentication. Every mutating API route enforces session auth regardless of the path it was reached through. Login rate limiting belongs to the API layer, not the schema: per remote address, a five-minute window starting at the first attempt allows 10 attempts and answers 429 beyond that; the counter is in-memory and process-local, and clears on a successful login.

## Migrations

Schema version is tracked with **`PRAGMA user_version`**, an integer stored in the database file header. Verified: setting it inside a transaction is transactional — `ROLLBACK` reverts it to the previous value, `COMMIT` keeps it. That atomicity is the reason for choosing it over a migrations table, which would only add metadata (names, applied-at timestamps) this project does not use.

Layout: one immutable file per version, `db/migrations/001_init.sql`, `002_...sql`. The runner reads `PRAGMA user_version`, applies every file numbered above it in order, each wrapped in `BEGIN ... COMMIT` and ending with `PRAGMA user_version = N`. Migration files are never edited after shipping; a change to a shipped schema is a new numbered file.

Example: `002_tile_status_degraded.sql` widens `tile_status.state` to include `'degraded'`. SQLite cannot change a CHECK constraint in place, so the migration rebuilds the table inside its one transaction: create the new definition, copy the rows, drop the old table, rename. `003_tile_degraded_ms.sql` is the plain kind: two column adds, `tiles.degraded_ms` (nullable, CHECKed to 1..3600000 or NULL) and `tile_status.degraded_ms`, with no rewrite of existing rows. `004_probe_interval_seconds.sql` is data-only: it converts a stored `probe_interval_ms` value to the seconds key `probe_interval_s` (rounded, minimum 1 second) and deletes the old row; a database without that key is untouched but still moves to version 4.

`005_tile_degraded_ms_integer.sql` rebuilds `tiles`, the second table-rebuild migration. Migration 003's CHECK read `degraded_ms >= 1 AND degraded_ms <= 3600000`, and affinity does not make that integer: SQLite stores 1.5 as REAL, `1.5 >= 1` holds, so a hand-written row could carry a fractional threshold while the API alone refused it. The new CHECK adds `typeof(degraded_ms) = 'integer'`, which cannot be added to an existing column, hence the rebuild: stage `tile_status`'s rows in a plain table (no primary key and no foreign key of its own, so dropping the parent cannot cascade them away), create `tiles_v2` with every constraint, default and foreign key carried over and `degraded_ms` last where migration 003's ALTER had put it, copy the rows rounding any stored REAL to whole milliseconds (`ROUND`, halves away from zero — every REAL that got in already satisfied the range, and rounding one stays inside it), drop `tiles`, rename, recreate both indexes (`DROP TABLE` took them with it), put the status rows back, drop the staging table.

The rounding is a choice, not a default: rejecting the migration would leave the app unable to start until someone edited the file by hand, and a threshold of 1.5 ms has no meaning worth preserving — 2 is the honest whole number. A row already outside the range cannot exist (migration 003's CHECK refused it), so nothing is rounded into validity; anything stored with some other type falls through the `CASE` and the CHECK refuses it, failing the migration loudly rather than guessing.

The five files are `001_init.sql` through `005_tile_degraded_ms_integer.sql`; a database that has run all of them reports `PRAGMA user_version = 5`.

## Decided questions

1. Initial admin path: seeded as `/panel` by migration 001 — not generated randomly, not fixed by environment. The owner changes it under Settings -> Admin panel path.
2. `audit_log` is kept: every admin edit appends a row (logins and setup are logged too), `GET /api/audit` lists the latest 50 newest first, and the panel offers an explicit "Clear log" whose wipe is itself logged. No rotation or purge exists.
3. Probe cadence and timeout values — decided: settings (`probe_interval_s` in seconds, default 300; `probe_timeout_ms`; `probe_gap_ms`); see Status probes and Settings.
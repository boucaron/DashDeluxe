// Background status probes: one HTTP check per tile, written into tile_status.

import { HttpError } from "./http.js";
import { getSetting } from "./store.js";

// Defaults for the setting keys that have never been written, so an existing database keeps
// running unchanged until the owner edits the values in the admin panel.
export const PROBE_DEFAULTS = { interval_ms: 30_000, timeout_ms: 5_000, gap_ms: 250 };

// A completed response slower than this is marked degraded: reachable but slow. A fixed value,
// not a setting: one threshold for every target keeps the amber state comparable across tiles.
const SLOW_RESPONSE_MS = 400;

/** The loop's tunables as they will run: stored settings win, defaults fill keys never written. */
export function probeSettings(db) {
  return {
    interval_ms: Number(getSetting(db, "probe_interval_ms") ?? PROBE_DEFAULTS.interval_ms),
    timeout_ms: Number(getSetting(db, "probe_timeout_ms") ?? PROBE_DEFAULTS.timeout_ms),
    gap_ms: Number(getSetting(db, "probe_gap_ms") ?? PROBE_DEFAULTS.gap_ms),
  };
}

/** Starts the probe loop; returns `stop` for shutdown and `applySettings` to re-arm after a save. */
export function startProbes(db) {
  let inFlight = null; // promise of the pass now running, or null when idle
  let stopped = false;
  let timer = null;

  async function runOnce() {
    // Settings are read once per pass, so a pass runs on one consistent snapshot: an owner's
    // change made mid-pass applies to the next pass and never splits this one in half.
    const settings = probeSettings(db);
    if (stopped) return;
    try {
      const tiles = db.prepare(
        "SELECT id, url FROM tiles WHERE action_kind = 'link' AND url IS NOT NULL ORDER BY tab_id, rank, id",
      ).all();
      for (const tile of tiles) {
        if (stopped) break;
        writeStatus(db, tile.id, await check(tile.url, settings.timeout_ms));
        await sleep(settings.gap_ms);
      }
    } finally {
      inFlight = null;
    }
  }

  // Self-rescheduling instead of setInterval: each pass arms the next one with the interval read
  // at that moment, so a changed probe_interval_ms takes effect on the following pass without
  // restarting the process. An in-flight pass keeps running to its end on the old values.
  function arm(delayMs) {
    // Clearing first keeps the single-pending-pass invariant: only one timer is ever live.
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(fire, delayMs);
  }

  async function fire() {
    // A failing pass (a tile deleted mid-pass, say) is logged and skipped: the loop must
    // survive it, and an unawaited rejection would otherwise take the process down.
    inFlight = runOnce().catch((error) => console.error("probe pass failed:", error));
    await inFlight;
    if (!stopped) arm(probeSettings(db).interval_ms);
  }

  void fire();

  /** Stops the loop and resolves once no check is writing, so the caller may close the database. */
  async function stop() {
    stopped = true;
    clearTimeout(timer);
    await inFlight;
  }

  // Re-arms the pending pass with the freshly stored interval right after a settings save. Without
  // this, lowering the interval while idle would wait out the previously armed (longer) delay.
  // A running pass is left alone: it finishes on its old values and arms the next pass itself.
  function applySettings() {
    if (stopped || inFlight !== null) return;
    arm(probeSettings(db).interval_ms);
  }

  return { stop, applySettings };
}

/** Probes one URL and returns the fields for its tile_status row. */
async function check(url, timeoutMs) {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Drain so the socket is released instead of lingering.
    await response.arrayBuffer();
    const latencyMs = Date.now() - started;
    return {
      // Any HTTP answer means the target is reachable, so the status code alone no longer marks
      // a tile degraded (a protected 401 is healthy-but-protected); slowness earns the amber.
      state: latencyMs >= SLOW_RESPONSE_MS ? "degraded" : "up",
      status_code: response.status,
      latency_ms: latencyMs,
      detail: null,
    };
  } catch (error) {
    // An unreachable target reports the vantage point honestly: this host could not reach it.
    return {
      state: "down",
      status_code: null,
      latency_ms: null,
      detail: describe(error),
    };
  }
}

/** Writes (or replaces) the status row for a tile. */
function writeStatus(db, tileId, result) {
  db.prepare(
    `INSERT INTO tile_status (tile_id, state, probe, status_code, latency_ms, detail, checked_at)
     VALUES (?, ?, 'host', ?, ?, ?, ?)
     ON CONFLICT (tile_id) DO UPDATE SET
       state = excluded.state,
       probe = excluded.probe,
       status_code = excluded.status_code,
       latency_ms = excluded.latency_ms,
       detail = excluded.detail,
       checked_at = excluded.checked_at`,
  ).run(tileId, result.state, result.status_code, result.latency_ms, result.detail, Date.now());
}

function describe(error) {
  if (error instanceof HttpError) return error.message;
  const cause = error.cause ?? error;
  // A Node/undici failure carries either a string code (ECONNREFUSED) or a numeric errno,
  // so the message is what to show when there is no readable code.
  if (typeof cause.code === "string") return `unreachable from dashboard host: ${cause.code}`;
  return `unreachable from dashboard host: ${cause.message ?? cause.name ?? "error"}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Background status probes: one HTTP check per tile, written into tile_status.

import { getSetting } from "./store.js";
import { PROBE_DEFAULTS } from "../shared/probe-limits.js";

/** The loop's tunables as they will run: stored settings win, defaults fill keys never written.
 *  `enabled` is the master switch, read as "false" meaning disabled: a missing key means
 *  enabled, so an existing install keeps probing until the owner disables it. */
export function probeSettings(db) {
  return {
    enabled: getSetting(db, "probe_enabled") !== "false",
    interval_s: Number(getSetting(db, "probe_interval_s") ?? PROBE_DEFAULTS.interval_s),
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
        "SELECT id, url, degraded_ms FROM tiles WHERE action_kind = 'link' AND url IS NOT NULL ORDER BY tab_id, rank, id",
      ).all();
      for (const tile of tiles) {
        if (stopped) break;
        // The threshold comes from the row already selected: NULL inherits the default.
        const degradedMs = tile.degraded_ms ?? PROBE_DEFAULTS.degraded_ms;
        try {
          writeStatus(db, tile.id, await check(tile.url, settings.timeout_ms, degradedMs));
        } catch (error) {
          // A tile deleted mid-pass makes its status write fail (foreign key): log it and keep
          // probing the rest, instead of letting one bad tile abort the whole pass.
          console.error(`probe: tile ${tile.id} failed:`, error);
        }
        await sleep(settings.gap_ms);
      }
    } finally {
      inFlight = null;
    }
  }

  // Self-rescheduling instead of setInterval: each pass arms the next one with the interval read
  // at that moment, so a changed probe_interval_s takes effect on the following pass without
  // restarting the process. An in-flight pass keeps running to its end on the old values. The
  // stored interval is seconds; setTimeout wants milliseconds, so the conversion happens here, once.
  function arm(intervalS) {
    // Clearing first keeps the single-pending-pass invariant: only one timer is ever live.
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(fire, intervalS * 1_000);
  }

  async function fire() {
    // The switch is read before the pass: disabled means no pass runs and nothing is armed —
    // the loop pauses until applySettings sees it enabled again.
    if (!probeSettings(db).enabled) return;
    // A failing pass is logged and skipped: the loop must survive it, and an unawaited
    // rejection would otherwise take the process down. Per-tile failures are handled inside
    // the pass; this catch is for the pass-level work (reading settings and the tile list).
    inFlight = runOnce().catch((error) => console.error("probe pass failed:", error));
    await inFlight;
    if (stopped) return;
    // The switch is re-read after the pass: a disable made mid-pass must not be re-armed by
    // the pass that finishes it — an in-flight pass ends, then the loop pauses.
    const next = probeSettings(db);
    if (next.enabled) arm(next.interval_s);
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
  // A save that disables the loop drops the pending pass instead, so the loop stays paused.
  function applySettings() {
    if (stopped || inFlight !== null) return;
    const settings = probeSettings(db);
    if (!settings.enabled) {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      return;
    }
    arm(settings.interval_s);
  }

  return { stop, applySettings };
}

/** Probes one URL and returns the fields for its tile_status row, judged against degradedMs. */
async function check(url, timeoutMs, degradedMs) {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The check needs the status code and latency, not the body: read one chunk and cancel.
    // Cancelling releases the socket instead of letting it linger, and keeps a tile that points
    // at a huge file from being buffered into memory whole.
    if (response.body !== null) {
      const reader = response.body.getReader();
      try {
        await reader.read();
      } finally {
        await reader.cancel();
      }
    }
    const latencyMs = Date.now() - started;
    return {
      // Any HTTP answer means the target is reachable, so the status code alone no longer marks
      // a tile degraded (a protected 401 is healthy-but-protected); slowness earns the amber.
      state: latencyMs >= degradedMs ? "degraded" : "up",
      status_code: response.status,
      latency_ms: latencyMs,
      // The threshold that produced this row, so the row stays self-explaining after a retune.
      degraded_ms: degradedMs,
      detail: null,
    };
  } catch (error) {
    // An unreachable target reports the vantage point honestly: this host could not reach it.
    return {
      state: "down",
      status_code: null,
      latency_ms: null,
      degraded_ms: null,
      detail: describe(error),
    };
  }
}

/** Writes (or replaces) the status row for a tile. */
function writeStatus(db, tileId, result) {
  db.prepare(
    `INSERT INTO tile_status (tile_id, state, probe, status_code, latency_ms, degraded_ms, detail, checked_at)
     VALUES (?, ?, 'host', ?, ?, ?, ?, ?)
     ON CONFLICT (tile_id) DO UPDATE SET
       state = excluded.state,
       probe = excluded.probe,
       status_code = excluded.status_code,
       latency_ms = excluded.latency_ms,
       degraded_ms = excluded.degraded_ms,
       detail = excluded.detail,
       checked_at = excluded.checked_at`,
  ).run(tileId, result.state, result.status_code, result.latency_ms, result.degraded_ms, result.detail, Date.now());
}

function describe(error) {
  const cause = error.cause ?? error;
  // A Node/undici failure carries either a string code (ECONNREFUSED) or a numeric errno,
  // so the message is what to show when there is no readable code.
  if (typeof cause.code === "string") return `unreachable from dashboard host: ${cause.code}`;
  return `unreachable from dashboard host: ${cause.message ?? cause.name ?? "error"}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Probe tunables shared by the Node server (server/probe.js, server/api.js) and the Vite browser
// bundle (src/admin/AdminPanel.vue): the defaults, the validation bounds and the field table.
// Plain JS with no node-only APIs, so both sides import the same values and the admin UI cannot
// drift from the server.

// Defaults for the setting keys that have never been written, so an existing database keeps
// running unchanged until the owner edits the values in the admin panel. degraded_ms is not a
// setting key: it lives per tile on tiles.degraded_ms, and NULL there means this default. The
// interval between passes is stored in seconds (probe_interval_s, default 300 ≈ five minutes);
// timeout and gap stay in milliseconds because they are sub-second-scale values. `enabled` is the
// master switch (probe_enabled, default true: a missing key means enabled); it is a boolean, so
// it is handled separately from the integer PROBE_SETTING_FIELDS table below.
export const PROBE_DEFAULTS = { enabled: true, interval_s: 300, timeout_ms: 5_000, gap_ms: 250, degraded_ms: 400 };

// One hour: keeps a fat-fingered value from turning the loop into a hammer or a multi-year sleep.
export const PROBE_SETTING_MAX_MS = 3_600_000;
// The same one hour for the interval, in the seconds it is stored and validated in.
export const PROBE_INTERVAL_MAX_S = 3_600;
// API field -> settings key, with the unit each is stored in. The interval between passes is a
// coarse cadence and speaks seconds end to end; timeout and gap stay milliseconds (sub-second).
export const PROBE_SETTING_FIELDS = [
  { name: "interval_s", settingKey: "probe_interval_s", max: PROBE_INTERVAL_MAX_S, unit: "seconds" },
  { name: "timeout_ms", settingKey: "probe_timeout_ms", max: PROBE_SETTING_MAX_MS, unit: "milliseconds" },
  { name: "gap_ms", settingKey: "probe_gap_ms", max: PROBE_SETTING_MAX_MS, unit: "milliseconds" },
];

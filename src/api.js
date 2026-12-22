// Thin client over the JSON API: every call returns parsed JSON or throws with the server's message,
// or with a friendly one when the body is not JSON at all (server down, proxy error page).

async function request(method, path, body) {
  const init = { method, credentials: "same-origin", headers: {} };
  if (body instanceof Blob || body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  const response = await fetch(path, init);
  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    // A non-JSON body would otherwise surface its raw SyntaxError ("Unexpected token <...") in a
    // notification.
    throw new Error("server unreachable or returned an invalid response");
  }
  if (!response.ok) throw new Error(payload?.error ?? `request failed (${response.status})`);
  return payload;
}

export function getState() {
  return request("GET", "/api/state");
}

export function getSession() {
  return request("GET", "/api/session");
}

export function setup(password) {
  return request("POST", "/api/setup", { password });
}

export function login(password) {
  return request("POST", "/api/login", { password });
}

export function logout() {
  return request("POST", "/api/logout");
}

export function listAudit() {
  return request("GET", "/api/audit");
}

export function clearAudit() {
  return request("DELETE", "/api/audit");
}

export function createTab(label) {
  return request("POST", "/api/tabs", { label });
}

export function renameTab(id, label) {
  return request("PATCH", `/api/tabs/${id}`, { label });
}

export function deleteTab(id) {
  return request("DELETE", `/api/tabs/${id}`);
}

export function createServer(name) {
  return request("POST", "/api/servers", { name });
}

export function renameServer(id, name) {
  return request("PATCH", `/api/servers/${id}`, { name });
}

export function deleteServer(id) {
  return request("DELETE", `/api/servers/${id}`);
}

export function createTile(tile) {
  return request("POST", "/api/tiles", tile);
}

export function updateTile(id, changes) {
  return request("PATCH", `/api/tiles/${id}`, changes);
}

export function deleteTile(id) {
  return request("DELETE", `/api/tiles/${id}`);
}

/** Moves a tile to a position inside its tab; the server renumbers the tab's ranks. */
export function setTileRank(id, rank) {
  return request("POST", `/api/tiles/${id}/rank`, { rank });
}

/** Moves a tab to a position in the list; the server renumbers the ranks so they stay dense. */
export function setTabRank(id, rank) {
  return request("POST", `/api/tabs/${id}/rank`, { rank });
}

/** Reads the probe loop settings, defaults filled in for keys never written. */
export function getProbeSettings() {
  return request("GET", "/api/probe-settings");
}

/** Changes probe loop settings; interval_s is seconds, timeout_ms and gap_ms are milliseconds. */
export function updateProbeSettings(changes) {
  return request("PATCH", "/api/probe-settings", changes);
}

/** Changes app settings (app_name, admin_path); answers with the effective values. */
export function updateSettings(changes) {
  return request("PATCH", "/api/settings", changes);
}

/** Lists every uploaded image with its type, size and the number of tiles using it. */
export function listIcons() {
  return request("GET", "/api/icons");
}

/** Uploads raw image bytes; the server decides the extension from the content type. */
export function uploadIcon(file) {
  return request("POST", "/api/icons", file);
}

export function deleteIcon(id, fallbackIcon = "") {
  const query = fallbackIcon ? `?fallback_icon=${encodeURIComponent(fallbackIcon)}` : "";
  return request("DELETE", `/api/icons/${id}${query}`);
}

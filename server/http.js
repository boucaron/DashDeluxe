// HTTP helpers: JSON responses, size-limited body reads, cookies, and the error type.

/** Error carrying the status code to send back. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Headers on every response the server sends: browsers must not sniff content types, and the
 *  app (dashboard and admin panel) must never be framed. The frontend embeds itself nowhere, so
 *  a blanket DENY costs nothing; SameSite=Lax on the session cookie already covers the CSRF side.
 *  Referrer-Policy is no-referrer because tiles open arbitrary external URLs via window.open and
 *  the dashboard origin must not leak to them as a referrer. The CSP is strict same-origin: the
 *  built app (web/dist) carries no inline scripts or styles, the bundle uses no eval, dynamic
 *  imports or runtime style injection, every asset (script, stylesheet, font, icons) is served by
 *  this server, and API calls are same-origin fetches; external tile URLs are window.open
 *  navigations, which CSP does not restrict. Verified against the built artifacts, not just the
 *  sources; if the frontend ever gains inline styles or a runtime-injected stylesheet, this policy
 *  must be revisited (there is no browser test to catch a CSP that breaks the UI). */
export const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

/** Writes a JSON response with no caching. */
export function sendJson(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": payload.length,
    "cache-control": "no-store",
    ...SECURITY_HEADERS,
  });
  res.end(payload);
}

/** Reads the whole request body, rejecting anything above `limit` bytes. */
export function readBody(req, limit) {
  // A declared length over the limit is rejected before a single byte is read: destroying the
  // socket mid-request would kill the connection before the handler could answer with 413.
  const declared = Number(req.headers["content-length"]);
  if (Number.isInteger(declared) && declared > limit) {
    return Promise.reject(new HttpError(413, "request body too large"));
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let overrun = false;
    req.on("data", (chunk) => {
      // Without a content-length header the size is only known while reading. The request is then
      // drained and dropped rather than destroyed, so the client still receives the 413 body.
      if (overrun) return;
      size += chunk.length;
      if (size > limit) {
        overrun = true;
        reject(new HttpError(413, "request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(overrun ? Buffer.alloc(0) : Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** Reads and parses a JSON body. */
export async function readJson(req, limit = 1024 * 1024) {
  const raw = await readBody(req, limit);
  if (raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw.toString("utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpError(400, "expected a JSON object");
    }
    return parsed;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "invalid JSON body");
  }
}

/** Parses a Cookie header into a plain object. */
export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    try {
      out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // A malformed percent-encoding means the cookie is unreadable: treat it as absent.
    }
  }
  return out;
}

/** Sets the session cookie. HttpOnly and SameSite=Lax; no Secure because LAN use is plain HTTP. */
export function setSessionCookie(res, token) {
  res.appendHeader("set-cookie", `dd_session=${token}; Path=/; HttpOnly; SameSite=Lax`);
}

/** Clears the session cookie. */
export function clearSessionCookie(res) {
  res.appendHeader("set-cookie", "dd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
}

/** Whether a socket address is loopback: any 127.0.0.0/8 address (on some Linux boxes "localhost"
 *  is 127.0.1.1), ::1, or an IPv4-mapped loopback such as ::ffff:127.0.0.1. Used to keep first-run
 *  setup on the machine itself. */
export function isLoopbackAddress(address) {
  if (typeof address !== "string") return false;
  const bare = address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address;
  if (bare === "::1") return true;
  const parts = bare.split(".");
  if (parts.length !== 4) return false;
  // Exactly four octets, the first 127 (the 127.0.0.0/8 range), and each octet in 0-255: a bare
  // "127" or an out-of-range octet like "127.999.0.1" is malformed, not loopback.
  return parts[0] === "127" && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

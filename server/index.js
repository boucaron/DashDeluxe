// Entry point: one HTTP server that answers /api and /icons, then serves the built web app.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleApi } from "./api.js";
import { open, uploadsDir } from "./db.js";
import { HttpError, SECURITY_HEADERS, sendJson } from "./http.js";
import { startProbes } from "./probe.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.join(root, "web", "dist");

const PORT = parsePort(process.env.PORT ?? "4173");
const HOST = process.env.HOST ?? "0.0.0.0";

const ICON_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const WEB_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

const db = open();
const probes = startProbes(db);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
    if (await handleApi(req, res, db, probes)) return;
    if (url.pathname.startsWith("/icons/")) {
      serveIcon(res, url.pathname, req.method);
      return;
    }
    serveWeb(res, url.pathname, req.method);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    if (!(error instanceof HttpError)) console.error("request failed:", error);
    // Only HttpError messages are meant for clients; anything else stays in the server log.
    if (!res.headersSent) sendJson(res, status, { error: error instanceof HttpError ? error.message : "internal error" });
  }
});

server.listen(PORT, HOST, () => {
  // PORT may be 0, which asks the OS for an ephemeral port, so report the bound port.
  console.log(`DashDeluxe listening on http://${HOST}:${server.address().port}`);
  if (!fs.existsSync(webDir)) {
    console.log("web/dist is missing: run `npm run build`, or use `npm run dev:web` for the dev server");
  }
});

/** Validates PORT before anything else starts: it must be plain digits in 0-65535 (0 asks the OS
 * for an ephemeral port). Anything else — empty, non-numeric, a float, out of range — exits with a
 * message on stderr, instead of an opaque crash deeper in server.listen(). */
function parsePort(raw) {
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port > 65535) {
    console.error(`PORT must be an integer between 0 and 65535, got "${raw}"`);
    process.exit(1);
  }
  return port;
}

/** Serves an uploaded icon. Only png and jpeg/webp extensions are mapped, so nothing else is served. */
function serveIcon(res, pathname, method) {
  if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method not allowed");
  const filename = path.basename(pathname);
  const type = ICON_TYPES[path.extname(filename).toLowerCase()];
  if (!type) throw new HttpError(404, "icon not found");

  const file = path.join(uploadsDir, filename);
  if (!fs.existsSync(file)) throw new HttpError(404, "icon not found");
  sendFile(res, 200, type, file);
}

/** Serves the built app: a real file when there is one, otherwise index.html so client routes work. */
function serveWeb(res, pathname, method) {
  if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method not allowed");
  if (!fs.existsSync(webDir)) {
    sendJson(res, 503, { error: "web app is not built yet; run npm run build" });
    return;
  }

  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    // A malformed percent-encoding cannot name a file under web/dist.
    throw new HttpError(404, "not found");
  }
  relative = relative.replace(/^\/+/, "");
  const candidate = path.resolve(webDir, relative);
  // A request may contain ../ segments; anything resolving outside web/dist is rejected.
  if (candidate !== webDir && !candidate.startsWith(webDir + path.sep)) throw new HttpError(404, "not found");

  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    sendFile(res, 200, WEB_TYPES[path.extname(candidate).toLowerCase()] ?? "application/octet-stream", candidate);
    return;
  }

  const index = path.join(webDir, "index.html");
  if (!fs.existsSync(index)) throw new HttpError(404, "not found");
  sendFile(res, 200, WEB_TYPES[".html"], index);
}

function sendFile(res, status, contentType, file) {
  const stream = fs.createReadStream(file);
  // The file can disappear between the existsSync check above and the open (a delete racing a
  // fetch), and open failures surface asynchronously: an error listener alone is not enough, since
  // the event would throw without one and take the server down. The header goes out with the first
  // chunk, so an open failure can still answer 404; a read failure after bytes are out truncates
  // the response and drops the connection.
  let headersWritten = false;
  const writeHeader = () => {
    if (headersWritten) return;
    headersWritten = true;
    res.writeHead(status, { "content-type": contentType, "cache-control": "no-store", ...SECURITY_HEADERS });
  };
  // A file that opens but is empty never emits data; pipe ends the response either way, and the
  // header must still carry the content type.
  stream.on("end", writeHeader);
  stream.on("data", writeHeader);
  stream.on("error", (error) => {
    console.error("file read failed:", error);
    stream.destroy();
    if (!headersWritten) sendJson(res, 404, { error: "file not found" });
    else res.destroy();
  });
  stream.pipe(res);
}

// A probe may be mid-write when shutdown starts: wait for it before closing the database.
// server.close's callback only fires once every connection has ended, and a keep-alive
// client may hold one open indefinitely: the force-exit timer guarantees shutdown completes
// (and the database closes) even while a connection lingers.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    void (async () => {
      await probes.stop();
      const force = setTimeout(() => {
        db.close();
        process.exit(0);
      }, 2_000);
      server.close(() => {
        clearTimeout(force);
        db.close();
      });
    })();
  });
}

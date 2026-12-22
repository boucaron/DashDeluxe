// Static serving through server/index.js, spawned from a copy of the repo layout in a temp dir:
// the built app is served with an index.html fallback, content-hashed assets under /assets/ are
// served immutable while everything else stays no-store, non-GET methods are 405, percent-encoded
// path traversal that resolves outside the build folder is 404, a missing build answers 503, and
// every served response carries the security headers.
//
// The copy exists so the tests do not depend on this checkout having run `npm run build` (web/dist
// is gitignored): a synthetic web/dist makes the 200/405/traversal cases deterministic, and
// removing it mid-run exercises the 503 branch without touching the real checkout.

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, openDb, tempDataDir } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");

let copyRoot;
let server;
let base;
let port;

before(async () => {
  // The harness data dir backs the child too (it inherits DASHDELUXE_DATA_DIR). The seeded
  // example tiles point at other machines and the child probes every link tile on its first
  // pass; clearing them keeps that pass empty and the test free of network waits.
  const seedless = openDb();
  seedless.exec("DELETE FROM tiles");
  seedless.close();

  copyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dashdeluxe-static-"));
  // Only relative imports and node: builtins are involved, so these files are the whole app.
  fs.cpSync(path.join(repoRoot, "server"), path.join(copyRoot, "server"), { recursive: true });
  fs.cpSync(path.join(repoRoot, "shared"), path.join(copyRoot, "shared"), { recursive: true });
  fs.cpSync(path.join(repoRoot, "db"), path.join(copyRoot, "db"), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, "icons.generated.js"), path.join(copyRoot, "icons.generated.js"));
  fs.mkdirSync(path.join(copyRoot, "web", "dist"), { recursive: true });
  fs.writeFileSync(
    path.join(copyRoot, "web", "dist", "index.html"),
    "<!doctype html><html><body>copied build</body></html>",
  );
  // Shapes the cache rule cares about: two hashed assets (the second has a dash inside its hash,
  // as Vite's base64url hashes can), an unhashed file under assets/, and a hashed-looking name
  // outside assets/.
  fs.mkdirSync(path.join(copyRoot, "web", "dist", "assets"), { recursive: true });
  fs.writeFileSync(path.join(copyRoot, "web", "dist", "assets", "index-Zb4EWjw0.js"), "export {};\n");
  fs.writeFileSync(path.join(copyRoot, "web", "dist", "assets", "materialdesignicons-webfont-Dp5v-WZN.woff2"), "font");
  fs.writeFileSync(path.join(copyRoot, "web", "dist", "assets", "plain.js"), "export {};\n");
  fs.writeFileSync(path.join(copyRoot, "web", "dist", "index-Zb4EWjw0.js"), "export {};\n");

  server = await startServer();
  base = server.base;
  port = Number(new URL(base).port);
});

after(async () => {
  if (server) await stopServer(server);
  cleanupDataDir();
  if (copyRoot) fs.rmSync(copyRoot, { recursive: true, force: true });
});

/** Spawns the copied server/index.js with PORT=0 and resolves once it has printed the port. */
function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server/index.js"], {
      cwd: copyRoot,
      env: { ...process.env, PORT: "0", HOST: "127.0.0.1" },
    });
    let output = "";
    const giveUp = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`server did not start:\n${output}`));
    }, 15_000);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (!match) return;
      clearTimeout(giveUp);
      resolve({ child, base: `http://127.0.0.1:${match[1]}` });
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.once("exit", (code) => {
      clearTimeout(giveUp);
      reject(new Error(`server exited with code ${code}:\n${output}`));
    });
  });
}

/** SIGTERM reaches the graceful shutdown in index.js: probes stop, then the server and database close. */
function stopServer({ child }) {
  return new Promise((resolve) => {
    const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

/** One request through node:http so the path reaches the server verbatim (fetch normalizes). */
function rawRequest(method, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method }, (res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("static serving", () => {
  it("serves the built app and falls back to index.html for client routes", async () => {
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(root.headers.get("content-type"), /text\/html/);
    assert.match(await root.text(), /copied build/);

    // An unknown path is not a file, so the SPA gets index.html and routes client-side.
    const clientRoute = await fetch(`${base}/some/client/route`);
    assert.equal(clientRoute.status, 200);
    assert.match(clientRoute.headers.get("content-type"), /text\/html/);

    // HEAD is allowed like GET: the status answers, the body stays empty.
    const head = await fetch(`${base}/`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  });

  // Runs before the 503 case below, which removes web/dist; node:test runs cases in order.
  it("caches content-hashed assets under /assets/ forever and keeps everything else no-store", async () => {
    const hashed = await fetch(`${base}/assets/index-Zb4EWjw0.js`);
    assert.equal(hashed.status, 200);
    assert.equal(hashed.headers.get("cache-control"), "public, max-age=31536000, immutable");

    // A hash may contain a dash, so the whole tail after the name counts.
    const dashedHash = await fetch(`${base}/assets/materialdesignicons-webfont-Dp5v-WZN.woff2`);
    assert.equal(dashedHash.status, 200);
    assert.equal(dashedHash.headers.get("cache-control"), "public, max-age=31536000, immutable");

    // No hash segment: no-store, even under assets/.
    const plain = await fetch(`${base}/assets/plain.js`);
    assert.equal(plain.status, 200);
    assert.equal(plain.headers.get("cache-control"), "no-store");

    // A hashed-looking name outside assets/ is not a build asset: no-store.
    const outside = await fetch(`${base}/index-Zb4EWjw0.js`);
    assert.equal(outside.status, 200);
    assert.equal(outside.headers.get("cache-control"), "no-store");

    // index.html and the SPA fallback stay uncacheable.
    const index = await fetch(`${base}/index.html`);
    assert.equal(index.status, 200);
    assert.equal(index.headers.get("cache-control"), "no-store");
    const fallback = await fetch(`${base}/some/client/route`);
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers.get("cache-control"), "no-store");
  });

  it("answers 405 to methods other than GET and HEAD", async () => {
    for (const [method, pathname] of [["POST", "/"], ["PUT", "/panel"], ["DELETE", "/assets/x.js"], ["PATCH", "/"], ["POST", "/icons/whatever.png"], ["PUT", "/icons/whatever.png"], ["DELETE", "/icons/whatever.png"]]) {
      const response = await fetch(`${base}${pathname}`, { method });
      assert.equal(response.status, 405, `${method} ${pathname}`);
      assert.deepEqual(await response.json(), { error: "method not allowed" });
    }
  });

  it("rejects percent-encoded traversal that resolves outside the build folder", async () => {
    // Encoded slashes survive URL parsing, then decodeURIComponent turns "..%2f" into a real
    // parent segment; the resolved path escapes web/dist, so the request is a 404.
    const out = await rawRequest("GET", "/..%2fserver%2findex.js");
    assert.equal(out.status, 404);
    assert.deepEqual(JSON.parse(out.body), { error: "not found" });

    // Deeper and mixed-case variants behave the same, including one aimed at package.json.
    const deeper = await rawRequest("GET", "/assets/..%2f..%2fpackage.json");
    assert.equal(deeper.status, 404);
    const upper = await fetch(`${base}/..%2F..%2Fpackage.json`);
    assert.equal(upper.status, 404);
    const upperBody = await upper.text();
    assert.deepEqual(JSON.parse(upperBody), { error: "not found" });

    // No server source leaked into any answer.
    for (const body of [out.body, deeper.body, upperBody]) {
      assert.ok(!body.includes("DashDeluxe"), "a source file leaked into the response");
    }
  });

  it("answers 503 for the app while the build folder is missing, API and 405 unaffected", async () => {
    fs.rmSync(path.join(copyRoot, "web", "dist"), { recursive: true, force: true });

    const missing = await fetch(`${base}/`);
    assert.equal(missing.status, 503);
    assert.match((await missing.json()).error, /not built/);

    // The method gate runs before the build check, so a POST is still a 405 without a build.
    const post = await fetch(`${base}/`, { method: "POST" });
    assert.equal(post.status, 405);

    // The API never depends on the build folder.
    const state = await fetch(`${base}/api/state`);
    assert.equal(state.status, 200);
    assert.equal((await state.json()).needs_setup, true);
  });

  it("carries the security headers on API, static and icon responses", async () => {
    const check = (response, what) => {
      assert.equal(response.headers.get("x-content-type-options"), "nosniff", what);
      assert.equal(response.headers.get("x-frame-options"), "DENY", what);
      assert.equal(response.headers.get("referrer-policy"), "no-referrer", what);
      // Exact value, so a policy edit that drops a directive fails here rather than passing silently.
      assert.equal(
        response.headers.get("content-security-policy"),
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
          "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        what,
      );
    };

    // The API, including its JSON errors.
    const api = await fetch(`${base}/api/state`);
    check(api, "API response");
    const unknown = await fetch(`${base}/api/nope`);
    check(unknown, "API error response");

    // The built app, through the index.html fallback as well as a real file.
    check(await fetch(`${base}/`), "index response");
    check(await fetch(`${base}/some/client/route`), "SPA fallback response");

    // An uploaded icon. The uploads dir exists: the harness opened the db, and the child shares
    // the same DASHDELUXE_DATA_DIR.
    const uploads = path.join(tempDataDir, "uploads");
    fs.mkdirSync(uploads, { recursive: true });
    const icon = path.join(uploads, "header-check.png");
    fs.writeFileSync(icon, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    try {
      check(await fetch(`${base}/icons/header-check.png`), "icon response");
    } finally {
      fs.rmSync(icon, { force: true });
    }
  });
});

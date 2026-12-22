// First-run setup is localhost-only: a request whose socket reports a remote-looking address is
// refused with 403 and writes nothing, while a real local request still completes setup.

import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";
import { isLoopbackAddress } from "../server/http.js";
import { cleanupDataDir, openDb, request, sessionCookie, startApiServer } from "./support/harness.mjs";

// server/api.js pulls in server/db.js, which reads DASHDELUXE_DATA_DIR when it is evaluated. The
// harness sets that variable before its own imports, so api.js is loaded only after the harness
// has run, the same way the harness loads db.js itself.
const { handleApi } = await import("../server/api.js");

const PASSWORD = "setup-localhost-password";
// TEST-NET-1: a plain remote address, as a LAN client would appear.
const REMOTE = "192.0.2.10";

let db;
let forgedApi;
let localApi;

before(async () => {
  db = openDb();
  forgedApi = await startApiServerWithAddress(db, REMOTE);
  localApi = await startApiServer(db);
});

after(async () => {
  await forgedApi.close();
  await localApi.close();
  db.close();
  cleanupDataDir();
});

/** Serves handleApi on 127.0.0.1 like the harness does, but every accepted socket reports the
 *  given remoteAddress, so handlers see a client that did not come from the machine itself. */
async function startApiServerWithAddress(db, remoteAddress) {
  const probes = { applySettings() {} };
  const server = http.createServer((req, res) => {
    // handleApi takes the request URL the caller parsed; the parse sits inside the async wrapper
    // so a target that cannot be parsed rejects into the same 500 path as any other failure.
    void (async () => {
      const url = new URL(req.url, "http://internal");
      await handleApi(req, res, url, db, probes);
    })().catch((error) => {
      console.error("api handler failed:", error);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  // The connection event runs before any request data arrives. Socket.prototype.remoteAddress is
  // a getter, so an own data property on the socket shadows it for the handler's read.
  server.on("connection", (socket) => {
    Object.defineProperty(socket, "remoteAddress", { value: remoteAddress, configurable: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe("setup is localhost-only", () => {
  it("classifies addresses as loopback or not (unit)", () => {
    assert.equal(isLoopbackAddress("127.0.0.1"), true);
    // "localhost" is 127.0.1.1 on some Linux boxes: the whole 127.0.0.0/8 range is loopback.
    assert.equal(isLoopbackAddress("127.0.1.1"), true);
    assert.equal(isLoopbackAddress("127.255.255.254"), true);
    assert.equal(isLoopbackAddress("::1"), true);
    assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
    assert.equal(isLoopbackAddress("::ffff:127.0.1.1"), true);
    assert.equal(isLoopbackAddress("10.0.0.1"), false);
    assert.equal(isLoopbackAddress("192.168.1.1"), false);
    assert.equal(isLoopbackAddress("128.0.0.1"), false);
    assert.equal(isLoopbackAddress("192.0.2.10"), false);
    assert.equal(isLoopbackAddress("203.0.113.7"), false);
    assert.equal(isLoopbackAddress("fe80::1"), false);
    assert.equal(isLoopbackAddress("localhost"), false);
    assert.equal(isLoopbackAddress("127.abc.0.1"), false);
    // Malformed IPv4 is not loopback, even when the first octet says 127: the address needs four
    // octets, each 0-255.
    assert.equal(isLoopbackAddress("127"), false);
    assert.equal(isLoopbackAddress("127.999.0.1"), false);
    assert.equal(isLoopbackAddress("127.0.0"), false);
    assert.equal(isLoopbackAddress("127.0.0.1.1"), false);
    assert.equal(isLoopbackAddress("0.0.0.0"), false);
    assert.equal(isLoopbackAddress(undefined), false);
  });

  it("refuses a remote-looking client with 403 and writes nothing", async () => {
    const response = await request(forgedApi.base, "POST", "/api/setup", { body: { password: PASSWORD } });
    assert.equal(response.status, 403);
    assert.match(response.json.error, /localhost/);
    assert.equal(sessionCookie(response.setCookies), null, "a refused setup must not sign anyone in");
    assert.equal(db.prepare("SELECT count(*) AS c FROM admin_auth").get().c, 0, "no owner may be created");
  });

  it("still lets a local client finish setup", async () => {
    const response = await request(localApi.base, "POST", "/api/setup", { body: { password: PASSWORD } });
    assert.equal(response.status, 201);
    assert.ok(sessionCookie(response.setCookies), "the local setup signs the owner in");
  });
});

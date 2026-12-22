// A malformed Host header (whitespace, anything that makes the absolute URL unparseable) must
// answer 400 with the API's bad-request shape — not 500 "internal error" plus a logged stack
// trace. The server is spawned for real (as shutdown.test.mjs does) and the request goes over a
// raw socket: the fetch-based harness cannot send a Host header like "exa mple".

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, openDb } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");

let server;

before(async () => {
  // The seeded example tiles point at other machines; clearing them keeps the server's startup
  // probe pass off the network, the same trick as http-round-trip.test.mjs.
  const seedless = openDb();
  seedless.exec("DELETE FROM tiles");
  seedless.close();
  server = await startServer();
});

after(async () => {
  if (server) await stopServer(server);
  cleanupDataDir();
});

/** Spawns server/index.js with PORT=0 and resolves once it has printed the port the OS chose. */
function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server/index.js"], {
      cwd: repoRoot,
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
      resolve({ child, port: Number(match[1]), output: () => output });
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

/** SIGTERM reaches the graceful shutdown in index.js. */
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

/** Writes one raw request over a real socket and resolves with the full response text. */
function rawRequest(port, requestText) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    const giveUp = setTimeout(() => {
      socket.destroy();
      reject(new Error("no response within 10 s"));
    }, 10_000);
    socket.once("error", (error) => {
      clearTimeout(giveUp);
      socket.destroy();
      reject(error);
    });
    let response = "";
    socket.on("data", (chunk) => {
      response += chunk;
    });
    // "Connection: close" makes the server end the socket once the response is out.
    socket.on("end", () => {
      clearTimeout(giveUp);
      socket.destroy();
      resolve(response);
    });
    socket.once("connect", () => socket.end(requestText));
  });
}

/** Splits a raw HTTP/1.1 response into its status code and JSON body. */
function parseResponse(raw) {
  const [head, body] = raw.split("\r\n\r\n");
  return { status: Number(head.split(" ")[1]), json: JSON.parse(body) };
}

describe("malformed Host header", () => {
  it("answers 400 with the API's bad-request shape, not 500", async () => {
    const raw = await rawRequest(server.port, "GET /api/state HTTP/1.1\r\nHost: exa mple\r\nConnection: close\r\n\r\n");
    const { status, json } = parseResponse(raw);
    assert.equal(status, 400);
    // The API's 400s are { error: <message> }; Node's own parser 400 is not JSON, so the
    // parse here also proves the answer came from the request handler.
    assert.deepEqual(Object.keys(json), ["error"]);
    assert.match(json.error, /malformed/i);
  });

  it("answers 400 for non-API paths too: the parse runs before routing", async () => {
    const raw = await rawRequest(server.port, "GET / HTTP/1.1\r\nHost: exa mple\r\nConnection: close\r\n\r\n");
    const { status, json } = parseResponse(raw);
    assert.equal(status, 400);
    assert.deepEqual(Object.keys(json), ["error"]);
  });

  it("logs no stack trace for a malformed host", async () => {
    // Runs last: the output covers every request above. A 500 path logs "request failed:" with
    // a stack; the 400 path must stay silent.
    assert.doesNotMatch(server.output(), /request failed:/);
    assert.doesNotMatch(server.output(), /\n\s+at /);
  });
});

// A listen() failure (port already in use) must exit non-zero with a one-line stderr message —
// not Node's raw "EADDRINUSE" stack trace. The first server holds an OS-assigned port; the
// second is spawned with that same PORT, so the bind fails for real. The spawned-server pattern
// follows shutdown.test.mjs / malformed-host.test.mjs.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");

let server;

before(async () => {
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
      resolve({ child, port: Number(match[1]) });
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

/** Spawns a second server on the given PORT; resolves with its exit code and stdout/stderr. */
function runSecondServer(port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server/index.js"], {
      cwd: repoRoot,
      env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" },
    });
    let stdout = "";
    let stderr = "";
    const giveUp = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`server did not exit:\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 15_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("exit", (code) => {
      clearTimeout(giveUp);
      resolve({ code, stdout, stderr });
    });
  });
}

describe("listen failure on a taken port", () => {
  it("exits non-zero with a one-line message, not a stack trace", async () => {
    const { code, stdout, stderr } = await runSecondServer(server.port);
    assert.equal(code, 1, `server exited with code ${code}; stderr:\n${stderr}`);
    // The port is named so the operator knows what to free or change.
    assert.match(stderr, new RegExp(`port ${server.port} is already in use`));
    // One line: no stack frames, no raw EADDRINUSE dump.
    assert.doesNotMatch(stderr, /\n\s+at /);
    assert.doesNotMatch(stderr, /EADDRINUSE/);
    assert.equal(stdout, "");
  });
});

// Shutdown robustness: SIGINT/SIGTERM must end the process even while a keep-alive connection
// holds server.close()'s callback open. Without the force-exit timer in server/index.js the
// process would hang with the database unclosed. The server is spawned for real, as
// port-validation.test.mjs does; the child inherits the harness's temp DASHDELUXE_DATA_DIR.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { after, describe, it } from "node:test";
import { cleanupDataDir } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");

after(() => cleanupDataDir());

/** Spawns server/index.js with PORT=0 and resolves once it has printed the port the OS chose.
 *  The caller owns the child: signal it, then read its exit through the returned promise.
 *  output() returns everything the child has written to stdout and stderr so far. */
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
      const exited = new Promise((resolveExit) => child.once("exit", (code) => resolveExit(code)));
      resolve({ child, port: Number(match[1]), exited, output: () => output });
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
  });
}

describe("shutdown", () => {
  it("exits cleanly with no open connections, before the force timer", async () => {
    const { child, exited } = await startServer();
    const started = Date.now();
    child.kill("SIGINT");
    const code = await exited;
    const elapsed = Date.now() - started;
    // The force-exit timer fires at 2s: exiting well before it proves the normal
    // server.close() callback path ran (and closed the database) on its own.
    assert.equal(code, 0, `server exited with code ${code}`);
    assert.ok(elapsed < 1_500, `shutdown took ${elapsed} ms; the close callback should not need the force timer`);
  });

  it("exits even while a keep-alive connection holds server.close() open", async () => {
    const { child, port, exited } = await startServer();
    // A socket that connects and sends nothing: server.close()'s callback never fires while it
    // lives, which is exactly the hang the force-exit timer exists to break.
    const socket = net.connect(port, "127.0.0.1");
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    const started = Date.now();
    child.kill("SIGINT");
    const code = await exited;
    const elapsed = Date.now() - started;
    socket.destroy();
    // Without the timer this test would hang until the 15s give-up killed the child.
    assert.equal(code, 0, `server exited with code ${code}`);
    assert.ok(elapsed < 6_000, `shutdown took ${elapsed} ms; the force-exit timer should have ended it`);
  });

  it("ignores a second signal arriving while shutdown is in progress", async () => {
    const { child, port, exited, output } = await startServer();
    // The keep-alive socket holds server.close()'s callback open, so shutdown is still
    // running when the second signal lands: without a re-entry guard it would call
    // db.close() a second time and crash with "database is not open".
    const socket = net.connect(port, "127.0.0.1");
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    child.kill("SIGINT");
    child.kill("SIGTERM");
    const code = await exited;
    socket.destroy();
    assert.equal(code, 0, `server exited with code ${code}; output:\n${output()}`);
    assert.ok(!output().includes("database is not open"), `double db.close() crashed:\n${output()}`);
    assert.ok(!/\n\s+at /.test(output()), `stack trace in output:\n${output()}`);
  });
});
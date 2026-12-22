// PORT environment validation in server/index.js: invalid values (non-numeric, empty, float,
// out of range) must exit non-zero with a clear stderr message before the server or database
// starts, while PORT=0 keeps working as the documented way to ask for an ephemeral port.
// The server is spawned for real, as http-round-trip.test.mjs does; the child inherits the
// harness's temp DASHDELUXE_DATA_DIR, so nothing touches data/ in the checkout.

import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { after, describe, it } from "node:test";
import { cleanupDataDir } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");

after(() => cleanupDataDir());

/** Spawns server/index.js with the given PORT and resolves with its exit code and combined output. */
function runWithPort(port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server/index.js"], {
      cwd: repoRoot,
      env: { ...process.env, PORT: port, HOST: "127.0.0.1" },
    });
    let output = "";
    const giveUp = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`server did not exit:\n${output}`));
    }, 15_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.once("exit", (code) => {
      clearTimeout(giveUp);
      resolve({ code, output });
    });
  });
}

/** Spawns server/index.js with PORT=0 and resolves once it has printed the port the OS chose. */
function startWithPortZero() {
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
      if (!output.includes("listening on http://127.0.0.1:")) return;
      clearTimeout(giveUp);
      child.once("exit", (code) => resolve({ code, output }));
      child.kill("SIGTERM");
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
  });
}

describe("PORT validation", () => {
  for (const bad of ["abc", "", "4.5", "65536", "-1", "0x10", "1e3"]) {
    it(`rejects PORT="${bad}" with a clear message and a non-zero exit`, async () => {
      const { code, output } = await runWithPort(bad);
      assert.equal(code, 1);
      assert.match(output, new RegExp(`PORT must be an integer between 0 and 65535, got "${bad}"`));
    });
  }

  it("still starts on PORT=0 (the documented ephemeral-port request)", async () => {
    const { code, output } = await startWithPortZero();
    assert.equal(code, 0, `server exited non-zero:\n${output}`);
    assert.match(output, /listening on http:\/\/127\.0\.0\.1:\d+/);
  });
});

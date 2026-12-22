// Static file serving through the real entry point: an uploaded icon fetched from /icons, and the
// race the sendFile error listener covers: the file is replaced by a directory after the
// existsSync check but before the stream opens, so open() fails mid-request.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, tempDataDir } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");

let server;
let base;

before(async () => {
  server = await startServer();
  base = server.base;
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

describe("static file serving", () => {
  it("serves a deleted-and-replaced icon as 404 without crashing", async () => {
    // The uploads folder inside the temp data dir is created when the child first opens the db.
    const uploads = path.join(tempDataDir, "uploads");
    await waitFor(() => fs.existsSync(uploads));
    const file = path.join(uploads, "race.png");
    fs.writeFileSync(file, Buffer.from("png"));

    // A normal fetch works.
    const ok = await fetch(`${base}/icons/race.png`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/png");

    // Swap the file for a directory in place: existsSync still passes, but open() fails with EISDIR,
    // which is the stream error sendFile's listener exists for.
    fs.rmSync(file);
    fs.mkdirSync(file);

    const raced = await fetch(`${base}/icons/race.png`);
    assert.equal(raced.status, 404);

    // The server is still answering requests.
    const after = await fetch(`${base}/api/state`);
    assert.equal(after.status, 200);

    fs.rmSync(file, { recursive: true, force: true });
  });
});

/** Polls `check` until it returns true, failing after a few seconds. */
async function waitFor(check) {
  for (let i = 0; i < 100; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail("condition never became true");
}

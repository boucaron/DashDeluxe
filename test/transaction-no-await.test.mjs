// A transaction must not span an await. The database connection is shared by every request in
// the process, so a handler that opens a transaction and then awaits inside it (setup used to
// hash the owner password between BEGIN IMMEDIATE and COMMIT) blocks any concurrent write with
// "cannot start a transaction within a transaction". The harness hands the connection straight
// to handleApi, so a proxy around it can watch: BEGIN IMMEDIATE schedules a nextTick callback,
// and nextTick callbacks run only once the current synchronous execution unwinds, so if the flag
// that callback sets is already raised by COMMIT time, an await boundary existed inside the
// transaction. A detector self-check points the same watch at a fake connection that awaits
// between BEGIN and COMMIT, proving the watch catches the bug rather than passing vacuously.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, openDb, request, sessionCookie, startApiServer } from "./support/harness.mjs";

const PASSWORD = "transaction-no-await-password";

// What the watch observed about the most recent transaction; reset before each test.
const observation = { began: false, awaitedInside: null, ended: 0 };

/** Wraps a connection so exec() watches every transaction: BEGIN IMMEDIATE arms the await
 *  detector, COMMIT or ROLLBACK records what it saw. */
function watchTransactions(target) {
  let awaited = false;
  return new Proxy(target, {
    get(t, prop) {
      if (prop === "exec") {
        return (sql) => {
          if (sql === "BEGIN IMMEDIATE") {
            observation.began = true;
            awaited = false;
            // nextTick runs only when the current synchronous execution unwinds: a handler that
            // awaits anything before COMMIT lets this run first.
            process.nextTick(() => { awaited = true; });
          } else if (observation.began && (sql === "COMMIT" || sql === "ROLLBACK")) {
            observation.awaitedInside ??= awaited;
            observation.ended += 1;
            observation.began = false;
          }
          return t.exec(sql);
        };
      }
      const value = Reflect.get(t, prop, t);
      return typeof value === "function" ? value.bind(t) : value;
    },
  });
}

let db;
let api;

before(async () => {
  db = openDb();
  api = await startApiServer(watchTransactions(db));
});

after(async () => {
  await api.close();
  db.close();
  cleanupDataDir();
});

function resetObservation() {
  observation.began = false;
  observation.awaitedInside = null;
  observation.ended = 0;
}

describe("no transaction spans an await", () => {
  it("the watch catches an await inside a transaction (detector self-check)", async () => {
    resetObservation();
    const statements = [];
    const watched = watchTransactions({ exec(sql) { statements.push(sql); } });
    watched.exec("BEGIN IMMEDIATE");
    await new Promise((resolve) => setTimeout(resolve, 0)); // an await boundary, like scrypt
    watched.exec("COMMIT");
    assert.equal(observation.began, false, "the transaction was observed to begin and end");
    assert.equal(observation.awaitedInside, true, "an await between BEGIN and COMMIT must be seen");
    assert.deepEqual(statements, ["BEGIN IMMEDIATE", "COMMIT"]);
  });

  it("POST /api/setup holds no transaction open across the password hash", async () => {
    resetObservation();
    const response = await request(api.base, "POST", "/api/setup", { body: { password: PASSWORD } });
    assert.equal(response.status, 201, JSON.stringify(response.json));
    assert.ok(sessionCookie(response.setCookies), "setup still signs the owner in");
    assert.equal(observation.ended, 1, "exactly one transaction ran");
    assert.equal(observation.awaitedInside, false,
      "no await boundary may exist between BEGIN IMMEDIATE and COMMIT");
    assert.equal(db.prepare("SELECT count(*) AS c FROM admin_auth").get().c, 1);
  });
});

// Login throttling: repeated failed logins from one address trip a 429 once the attempt budget
// for the window is spent, a successful login clears the counter, and the counter is per address
// and resets when the window passes.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { clearLoginAttempts, loginAttemptsSize, loginThrottled } from "../server/auth.js";
import { cleanupDataDir, createOwner, openDb, request, startApiServer } from "./support/harness.mjs";

const PASSWORD = "throttle-test-password";
const WRONG = "definitely not the password";
// server/auth.js: LOGIN_MAX_ATTEMPTS = 10 within LOGIN_WINDOW_MS = 5 minutes. The 11th attempt
// inside the window is the first refused one.
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 5 * 60 * 1000;

let db;
let api;

before(async () => {
  db = openDb();
  api = await startApiServer(db);
  await createOwner(api.base, PASSWORD);
});

after(async () => {
  await api.close();
  db.close();
  cleanupDataDir();
});

async function login(password) {
  const response = await request(api.base, "POST", "/api/login", { body: { password } });
  return { status: response.status, json: response.json, cookies: response.setCookies };
}

describe("login throttling", () => {
  it("does not throttle below the budget, and a successful login clears the counter", async () => {
    // A few failures stay 401.
    for (let i = 0; i < 3; i += 1) {
      assert.equal((await login(WRONG)).status, 401);
    }
    // A success clears whatever failures preceded it.
    assert.equal((await login(PASSWORD)).status, 200);
    // Failures after the clear start counting from one again, so these stay 401.
    for (let i = 0; i < 3; i += 1) {
      assert.equal((await login(WRONG)).status, 401, "a cleared counter still throttled");
    }
    // Clear once more so the next test starts from a fresh budget.
    assert.equal((await login(PASSWORD)).status, 200);
  });

  it("answers 429 once the attempt budget is spent, even for the right password", async () => {
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      const response = await login(WRONG);
      assert.equal(response.status, 401, `attempt ${i + 1} should still be a plain 401`);
    }
    // The attempt past the budget is refused before the password is even looked at.
    const refused = await login(WRONG);
    assert.equal(refused.status, 429);
    assert.match(refused.json.error, /too many attempts/);
    assert.equal(refused.cookies.length, 0, "a throttled login must not set a session cookie");

    // The throttle is per address, not per password: the right password is still 429.
    const correct = await login(PASSWORD);
    assert.equal(correct.status, 429);
    assert.equal(correct.cookies.length, 0);
  });

  it("counts per address and resets after the window (unit)", (t) => {
    t.mock.timers.enable({ apis: ["Date"] });
    const start = Date.now();
    t.mock.timers.setTime(start);

    const address = "203.0.113.7";
    // The first call opens the window at count 1; calls 2..10 count up to the budget; the 11th
    // pushes the count past it and trips.
    assert.equal(loginThrottled(address), false, "the first call should be allowed");
    for (let i = 0; i < MAX_ATTEMPTS - 1; i += 1) {
      assert.equal(loginThrottled(address), false, `call ${i + 2} should be allowed`);
    }
    assert.equal(loginThrottled(address), true, "the call past the budget should trip");

    // Clearing the counter lets the address try again.
    clearLoginAttempts(address);
    assert.equal(loginThrottled(address), false);

    // A different address has its own budget, unaffected by the trip above.
    assert.equal(loginThrottled("203.0.113.8"), false);

    // Inside the window the count keeps rising; past it the window reopens.
    t.mock.timers.setTime(start + WINDOW_MS - 1);
    assert.equal(loginThrottled(address), false); // count 3, still inside the window
    t.mock.timers.setTime(start + WINDOW_MS + 1);
    assert.equal(loginThrottled(address), false, "a stale window should reset the count");
    // The fresh window allows its full budget again.
    for (let i = 0; i < MAX_ATTEMPTS - 1; i += 1) {
      assert.equal(loginThrottled(address), false);
    }
    assert.equal(loginThrottled(address), true);
  });

  it("prunes expired addresses once the map grows past the sweep threshold", (t) => {
    t.mock.timers.enable({ apis: ["Date"] });
    const start = Date.now();
    t.mock.timers.setTime(start);

    // The map is module-level and shared with the tests above; start from a clean slate.
    clearLoginAttempts("127.0.0.1");
    clearLoginAttempts("203.0.113.7");
    clearLoginAttempts("203.0.113.8");

    // Many one-off addresses, each hitting the throttle once: enough to cross the sweep
    // threshold (128 in auth.js) without any of them returning.
    for (let i = 0; i < 200; i += 1) {
      assert.equal(loginThrottled(`198.51.100.${i}`), false);
    }
    assert.equal(loginAttemptsSize(), 200);

    // Past the window, the next call sweeps every expired entry and only the caller is left.
    t.mock.timers.setTime(start + WINDOW_MS + 1);
    assert.equal(loginThrottled("198.51.100.254"), false);
    assert.equal(loginAttemptsSize(), 1);
  });
});

// Owner credential and login sessions: scrypt password hashing, bearer tokens stored as hashes.

import crypto from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(crypto.scrypt);

const SCRYPT = { N: 16384, r: 8, p: 1 };
const KEY_LENGTH = 32;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours absolute; decided with the owner
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
// Once the map grows past this many addresses, loginThrottled prunes expired entries so a process
// that sees one-off addresses cannot accumulate unbounded state.
const LOGIN_SWEEP_THRESHOLD = 128;

// Process-local counter: one process serves the whole app, so this is enough.
const attempts = new Map();

/** Hashes a password into a self-describing string: scrypt:N:r:p:salt:keylen-hex. Async so scrypt never blocks the event loop. */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, SCRYPT);
  return `scrypt:${SCRYPT.N}:${SCRYPT.r}:${SCRYPT.p}:${salt.toString("hex")}:${key.toString("hex")}`;
}

/** Checks a password against a stored hash in constant time. Async so scrypt never blocks the event loop. */
export async function verifyPassword(password, stored) {
  const parts = String(stored).split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltHex, keyHex] = parts;
  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(keyHex, "hex");
  const actual = await scrypt(password, salt, expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(actual, expected);
}

/** Creates a session row and returns the token the browser must present. Only its hash is stored. */
export function createSession(db) {
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)")
    .run(hashToken(token), Date.now(), Date.now() + SESSION_TTL_MS);
  return token;
}

/** Returns the session row for a token, or null when absent or expired. */
export function sessionFor(db, token) {
  if (!token) return null;
  const row = db.prepare("SELECT id, expires_at FROM sessions WHERE token_hash = ?").get(hashToken(token));
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(row.id);
    return null;
  }
  return row;
}

/** Removes one session. */
export function destroySession(db, token) {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

/** Deletes expired sessions; called opportunistically so the table does not grow. */
export function purgeExpiredSessions(db) {
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
}

/** True when this address has exceeded the login attempt budget for the window. */
export function loginThrottled(address) {
  const now = Date.now();
  if (attempts.size > LOGIN_SWEEP_THRESHOLD) {
    for (const [tracked, entry] of attempts) {
      if (now - entry.started > LOGIN_WINDOW_MS) attempts.delete(tracked);
    }
  }
  const entry = attempts.get(address);
  if (!entry || now - entry.started > LOGIN_WINDOW_MS) {
    attempts.set(address, { started: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > LOGIN_MAX_ATTEMPTS;
}

/** Number of addresses currently tracked by the login throttle. */
export function loginAttemptsSize() {
  return attempts.size;
}

/** Clears the attempt counter for an address after a successful login. */
export function clearLoginAttempts(address) {
  attempts.delete(address);
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

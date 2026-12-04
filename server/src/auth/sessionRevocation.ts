import { auth as authConfig } from "../config/index.ts";
import { getDb } from "../db/connection.ts";
import { MAX_SESSION_REFRESH_GRACE_SECONDS } from "./sessionLimits.ts";

/** True after migration 020. A missing revocation store must fail closed. */
function revocationTableExists(): boolean {
  const row = getDb()
    .prepare("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = 'revoked_sessions'")
    .get() as { hit?: number } | undefined;
  return row !== undefined;
}

/**
 * JWT verification uses whole-second time. Use the same clock granularity so
 * fractional grace cannot cause cleanup before verification stops accepting it.
 */
function cutoff(nowMs: number): string {
  const nowSeconds = Math.floor(nowMs / 1000);
  return new Date((nowSeconds - (authConfig.sessionRefreshGraceSeconds ?? 0)) * 1000).toISOString();
}

/**
 * Retain all rows through the largest grace allowed by the validator, not the
 * current setting. Otherwise a later grace increase can revive retired JWTs.
 */
export function purgeExpiredRevocations(nowMs = Date.now()): void {
  if (!revocationTableExists()) return;
  const nowSeconds = Math.floor(nowMs / 1000);
  const safeCutoff = new Date((nowSeconds - MAX_SESSION_REFRESH_GRACE_SECONDS) * 1000).toISOString();
  getDb().prepare("DELETE FROM revoked_sessions WHERE expires_at <= ?").run(safeCutoff);
}

/** Remember a session id through its original expiry plus the refresh grace. */
export function revokeSession(jti: string, accountId: number, expiresAtSeconds: number): void {
  if (!revocationTableExists()) throw new Error("revoked_sessions is missing; run migrations before logout");
  purgeExpiredRevocations();
  const expiresAt = new Date(expiresAtSeconds * 1000).toISOString();
  const result = getDb()
    .prepare(
      `INSERT INTO revoked_sessions (jti, account_id, expires_at)
       VALUES (?, ?, ?)
       ON CONFLICT(jti) DO UPDATE SET expires_at = MAX(revoked_sessions.expires_at, excluded.expires_at)
       WHERE revoked_sessions.account_id = excluded.account_id`,
    )
    .run(jti, accountId, expiresAt);
  if (result.changes !== 1) throw new Error("revocation key belongs to a different account");
}

/** True when logout (or refresh) has already retired this session id. */
export function isSessionRevoked(jti: string, nowMs = Date.now()): boolean {
  if (!revocationTableExists()) return true;
  purgeExpiredRevocations(nowMs);
  const row = getDb()
    .prepare("SELECT 1 AS hit FROM revoked_sessions WHERE jti = ? AND expires_at > ?")
    .get(jti, cutoff(nowMs)) as { hit?: number } | undefined;
  return row !== undefined;
}

/** Prefixes distinguish family state from server-issued UUID token ids. */
function familyKey(sessionId: string): string { return `family:${sessionId}`; }
function historyKey(sessionId: string): string { return `history:${sessionId}`; }
function disconnectKey(sessionId: string): string { return `disconnect:${sessionId}`; }

export function isSessionFamilyRevoked(sessionId: string, nowMs = Date.now()): boolean {
  return isSessionRevoked(familyKey(sessionId), nowMs);
}

/** Maximum actual signed expiry recorded for this family, not today's TTL. */
function recordedFamilyExpiry(sessionId: string, accountId: number): number | null {
  const row = getDb().prepare("SELECT expires_at FROM revoked_sessions WHERE jti = ? AND account_id = ?")
    .get(historyKey(sessionId), accountId) as { expires_at?: string } | undefined;
  if (row === undefined) return null;
  const expiryMs = Date.parse(row.expires_at ?? "");
  if (!Number.isFinite(expiryMs)) throw new Error("invalid session-family expiry history");
  return expiryMs / 1000;
}

/** Store initial issuance before exposing its JWT, or update it in a refresh transaction. */
export function recordSessionIssued(sessionId: string, accountId: number, expiresAtSeconds: number): void {
  revokeSession(historyKey(sessionId), accountId, expiresAtSeconds);
}

/**
 * Serialize logout against rotation. When signed history is incomplete or
 * missing, keep the family tombstone indefinitely rather than guessing a TTL.
 */
export function revokeSessionFamily(
  sessionId: string, accountId: number, tokenExpiresAt: number, historyComplete: boolean,
): void {
  if (!revocationTableExists()) throw new Error("revoked_sessions is missing; run migrations before logout");
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const recordedExpiry = recordedFamilyExpiry(sessionId, accountId);
    // 9999 is a fail-closed sentinel: cleanup cannot reach it in normal operation.
    const expiry = historyComplete && recordedExpiry !== null
      ? Math.max(recordedExpiry, tokenExpiresAt)
      : Date.parse("9999-12-31T23:59:59.000Z") / 1000;
    revokeSession(familyKey(sessionId), accountId, expiry);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Record a successful socket-disconnect effect so logout retries are idempotent. */
export function isLogoutDisconnectComplete(sessionId: string): boolean {
  return isSessionRevoked(disconnectKey(sessionId));
}

export function recordLogoutDisconnectComplete(sessionId: string, accountId: number): void {
  const row = getDb().prepare("SELECT expires_at FROM revoked_sessions WHERE jti = ? AND account_id = ?")
    .get(familyKey(sessionId), accountId) as { expires_at?: string } | undefined;
  const expiryMs = Date.parse(row?.expires_at ?? "");
  if (!Number.isFinite(expiryMs)) throw new Error("missing revoked-family marker after logout");
  revokeSession(disconnectKey(sessionId), accountId, expiryMs / 1000);
}

/**
 * Atomically claim one refresh. SQLite serializes the family check and token
 * insertion, so concurrent requests cannot issue two successors or race logout.
 * No asynchronous work runs while this transaction holds the database lock.
 */
export function claimSessionRefresh(
  jti: string,
  sessionId: string,
  accountId: number,
  ashatUserId: string,
  expiresAtSeconds: number,
  sessionStartedAt: number,
  candidateExpiresAtSeconds: number,
  historyComplete: boolean,
): boolean {
  if (!revocationTableExists()) throw new Error("revoked_sessions is missing; run migrations before refresh");
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const account = db.prepare("SELECT status FROM accounts WHERE id = ? AND ashat_user_id = ?")
      .get(accountId, ashatUserId) as { status?: string } | undefined;
    const historyPresent = recordedFamilyExpiry(sessionId, accountId) !== null;
    const claimed = account !== undefined && account.status !== "suspended" && account.status !== "banned" &&
      nowSeconds < expiresAtSeconds + (authConfig.sessionRefreshGraceSeconds ?? 0) &&
      nowSeconds - sessionStartedAt <= (authConfig.absoluteSessionTtlSeconds ?? 604_800) &&
      (!historyComplete || historyPresent) &&
      !isSessionFamilyRevoked(sessionId) && !isSessionRevoked(jti);
    if (claimed) {
      // Both predecessor and actual signed candidate matter after TTL changes.
      recordSessionIssued(sessionId, accountId, Math.max(expiresAtSeconds, candidateExpiresAtSeconds));
      revokeSession(jti, accountId, expiresAtSeconds);
    }
    db.exec("COMMIT");
    return claimed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

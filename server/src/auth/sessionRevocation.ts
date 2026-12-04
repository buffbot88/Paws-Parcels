import { getDb } from "../db/connection.ts";

/** True after migration 020. Unmigrated test databases have nothing to revoke. */
function revocationTableExists(): boolean {
  const row = getDb()
    .prepare("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = 'revoked_sessions'")
    .get() as { hit?: number } | undefined;
  return row !== undefined;
}

/** Drop revocation rows whose token would already be expired. */
export function purgeExpiredRevocations(nowMs = Date.now()): void {
  if (!revocationTableExists()) return;
  getDb().prepare("DELETE FROM revoked_sessions WHERE expires_at <= ?").run(new Date(nowMs).toISOString());
}

/** Remember a session id until the JWT's own expiry. */
export function revokeSession(jti: string, accountId: number, expiresAtSeconds: number): void {
  if (!revocationTableExists()) throw new Error("revoked_sessions is missing; run migrations before logout");
  purgeExpiredRevocations();
  const expiresAt = new Date(expiresAtSeconds * 1000).toISOString();
  getDb()
    .prepare(
      `INSERT INTO revoked_sessions (jti, account_id, expires_at)
       VALUES (?, ?, ?)
       ON CONFLICT(jti) DO UPDATE SET expires_at = excluded.expires_at`,
    )
    .run(jti, accountId, expiresAt);
}

/** True when logout (or refresh) has already retired this session id. */
export function isSessionRevoked(jti: string, nowMs = Date.now()): boolean {
  if (!revocationTableExists()) return false;
  purgeExpiredRevocations(nowMs);
  const row = getDb()
    .prepare("SELECT 1 AS hit FROM revoked_sessions WHERE jti = ? AND expires_at > ?")
    .get(jti, new Date(nowMs).toISOString()) as { hit?: number } | undefined;
  return row !== undefined;
}

import { getDb } from "../db/connection.ts";

type SqlRow = Record<string, unknown>;

export type LifecycleBanResult =
  | { ok: true; accountId: number; status: "banned" | "active"; changed: boolean }
  | { ok: false; reason: "NOT_FOUND" };

export type LifecycleDeleteResult =
  | { ok: true; accountId: number; deleted: true }
  | { ok: false; reason: "NOT_FOUND" };

function getAccountIdByAshatUserId(ashatUserId: string): number | null {
  const row = getDb()
    .prepare("SELECT id FROM accounts WHERE ashat_user_id = ? LIMIT 1")
    .get(ashatUserId) as SqlRow | undefined;
  if (row === undefined) return null;
  return Number(row.id);
}

/** Mirror a Hub ban/unban into local account status. Caller disconnects sessions. */
export function applyHubBanStatus(
  ashatUserId: string,
  banned: boolean,
): LifecycleBanResult {
  const accountId = getAccountIdByAshatUserId(ashatUserId);
  if (accountId === null) return { ok: false, reason: "NOT_FOUND" };

  const status = banned ? "banned" : "active";
  const existing = getDb()
    .prepare("SELECT status FROM accounts WHERE id = ? LIMIT 1")
    .get(accountId) as SqlRow | undefined;
  const before = String(existing?.status ?? "active");
  if (before !== status) {
    getDb()
      .prepare("UPDATE accounts SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, new Date().toISOString(), accountId);
  }
  return { ok: true, accountId, status, changed: before !== status };
}

/**
 * Hard-delete the Paws account linked to a Hub user id. Cascades characters
 * and ownership rows. Caller must disconnect live sessions first.
 */
export function hardDeleteByAshatUserId(ashatUserId: string): LifecycleDeleteResult {
  const accountId = getAccountIdByAshatUserId(ashatUserId);
  if (accountId === null) return { ok: false, reason: "NOT_FOUND" };
  getDb().prepare("DELETE FROM accounts WHERE id = ?").run(accountId);
  return { ok: true, accountId, deleted: true };
}

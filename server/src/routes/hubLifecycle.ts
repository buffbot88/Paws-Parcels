import type { IncomingMessage, ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { errorResponse, jsonResponse } from "../middleware/index.ts";
import { getAccountByAshatId } from "../models/Account.ts";
import {
  applyHubBanStatus,
  hardDeleteByAshatUserId,
} from "../models/AccountLifecycle.ts";
import { getCharactersByAccountId } from "../models/Character.ts";
import { disconnectCharacterRuntime } from "./admin/legacy.ts";

async function lifecycleWebhookKey(): Promise<string> {
  const { hub } = await import("../config/index.ts");
  return hub.lifecycleWebhookKey;
}

function bearerMatches(header: string | string[] | undefined, expected: string): boolean {
  if (!expected) return false;
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== "string" || !raw.toLowerCase().startsWith("bearer ")) return false;
  const supplied = raw.slice(7).trim();
  if (!supplied || supplied.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
  } catch {
    return false;
  }
}

function bodyOf(req: IncomingMessage): Record<string, unknown> {
  return ((req as IncomingMessage & { body?: Record<string, unknown> }).body ??
    {}) as Record<string, unknown>;
}

async function disconnectAccount(accountId: number): Promise<void> {
  const chars = (await getCharactersByAccountId(accountId)) ?? [];
  for (const ch of chars) disconnectCharacterRuntime(ch.id);
}

async function requireLifecycleAuth(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const expected = await lifecycleWebhookKey();
  if (!expected) {
    errorResponse(res, 503, "LIFECYCLE_DISABLED", "Hub lifecycle webhooks are not configured");
    return false;
  }
  if (!bearerMatches(req.headers.authorization, expected)) {
    errorResponse(res, 401, "UNAUTHORIZED", "Invalid Hub lifecycle token");
    return false;
  }
  return true;
}

/** POST /api/hub/lifecycle/ban — Hub ban/unban mirror. */
export async function hubLifecycleBanHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!(await requireLifecycleAuth(req, res))) return;
  const body = bodyOf(req);
  const ashatUserId =
    typeof body.ashat_user_id === "string" ? body.ashat_user_id.trim() : "";
  if (!ashatUserId) {
    errorResponse(res, 400, "INVALID_REQUEST", "ashat_user_id is required");
    return;
  }
  const banned = body.banned !== false;
  const result = applyHubBanStatus(ashatUserId, banned);
  if (!result.ok) {
    // Idempotent for Hub: unknown user is a no-op success so Hub bans are not
    // blocked by a missing game link.
    jsonResponse(res, 200, { ok: true, matched: false });
    return;
  }
  if (banned) await disconnectAccount(result.accountId);
  jsonResponse(res, 200, {
    ok: true,
    matched: true,
    accountId: result.accountId,
    status: result.status,
    changed: result.changed,
  });
}

/** POST /api/hub/lifecycle/delete — Hub hard-delete mirror. */
export async function hubLifecycleDeleteHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!(await requireLifecycleAuth(req, res))) return;
  const body = bodyOf(req);
  const ashatUserId =
    typeof body.ashat_user_id === "string" ? body.ashat_user_id.trim() : "";
  if (!ashatUserId) {
    errorResponse(res, 400, "INVALID_REQUEST", "ashat_user_id is required");
    return;
  }
  const account = await getAccountByAshatId(ashatUserId);
  if (account === null) {
    jsonResponse(res, 200, { ok: true, matched: false, deleted: false });
    return;
  }
  await disconnectAccount(account.id);
  const deleted = hardDeleteByAshatUserId(ashatUserId);
  if (!deleted.ok) {
    jsonResponse(res, 200, { ok: true, matched: false, deleted: false });
    return;
  }
  jsonResponse(res, 200, {
    ok: true,
    matched: true,
    deleted: true,
    accountId: deleted.accountId,
  });
}

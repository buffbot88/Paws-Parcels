import type { IncomingMessage, ServerResponse } from "node:http";
import { extractBearerToken, verifyAccessToken, type AccessTokenPayload } from "../auth/index.ts";
import { isSessionFamilyRevoked, isSessionRevoked } from "../auth/sessionRevocation.ts";
import { readSessionCookie } from "../auth/sessionCookie.ts";
import { getAccountByAshatId, type AccountRow } from "../models/Account.ts";
import { adminTierForRole, tierSatisfies } from "../models/Admin.ts";
import { errorResponse } from "./index.ts";

/**
 * Accounts carrying this status are locked out of the game and the API —
 * suspension and bans are enforced at both the HTTP and WS auth paths.
 */
const BLOCKED_ACCOUNT_STATUSES = new Set(["suspended", "banned"]);

/** True when an account status forbids play (suspended or banned). */
export function isBlockedAccountStatus(status: string | null): boolean {
  return status !== null && BLOCKED_ACCOUNT_STATUSES.has(status);
}

/** Missing, unreadable or unexpected status must not grant access. */
export function isKnownAccountStatus(status: string | null): boolean {
  return status === "active" || isBlockedAccountStatus(status);
}

/**
 * Authenticate an HTTP request: extract the Bearer JWT, verify it, and load
 * the linked account row. On success returns the account; on failure writes
 * the appropriate 401 response and returns null (callers must return).
 */
/** Require a valid session whose account role maps to the admin tier or above. */
export async function requireAdmin(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<AccountRow | null> {
  const account = await requireAccount(req, res);
  if (account === null) return null;
  if (!tierSatisfies(adminTierForRole(account.role), "admin")) {
    errorResponse(res, 403, "ADMIN_REQUIRED", "Admin role required");
    return null;
  }
  return account;
}

export async function requireAccount(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<AccountRow | null> {
  return (await requireAccountSession(req, res))?.account ?? null;
}

/** Authenticate once and retain the verified session identity for binding. */
export async function requireAccountSession(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<{ account: AccountRow; session: AccessTokenPayload } | null> {
  const authHeader = req.headers["authorization"];
  const token =
    extractBearerToken(typeof authHeader === "string" ? authHeader : undefined) ??
    readSessionCookie(req.headers.cookie);
  if (token === null) {
    errorResponse(res, 401, "UNAUTHORIZED", "Session cookie or Bearer token required");
    return null;
  }
  const payload = await verifyAccessToken(token);
  if (payload === null) {
    errorResponse(res, 401, "INVALID_TOKEN", "JWT verification failed");
    return null;
  }
  if (payload.jti === null || payload.sessionId === null ||
      isSessionRevoked(payload.jti) || isSessionFamilyRevoked(payload.sessionId)) {
    errorResponse(res, 401, "SESSION_REVOKED", "This session is no longer valid — sign in again");
    return null;
  }
  const account = await getAccountByAshatId(payload.ashatUserId);
  if (account === null || account.id !== payload.accountId) {
    errorResponse(
      res,
      401,
      "ACCOUNT_GONE",
      "Linked Ashat account no longer exists",
    );
    return null;
  }
  const status = await getAccountStatus(account.id);
  if (!isKnownAccountStatus(status)) {
    errorResponse(res, 503, "ACCOUNT_STATUS_UNAVAILABLE", "Account status could not be verified — try again later");
    return null;
  }
  if (isBlockedAccountStatus(status)) {
    errorResponse(
      res,
      403,
      "ACCOUNT_SUSPENDED",
      status === "banned" ? "This account is banned" : "This account is suspended",
    );
    return null;
  }
  return { account, session: payload };
}

/** Read the account status column (migration 001) for ban enforcement. */
export async function getAccountStatus(accountId: number): Promise<string | null> {
  try {
    const { getDb } = await import("../db/connection.ts");
    const row = getDb()
      .prepare("SELECT status FROM accounts WHERE id = ? LIMIT 1")
      .get(accountId) as { status?: unknown } | undefined;
    return row === undefined || row.status === undefined ? null : String(row.status);
  } catch {
    return null;
  }
}

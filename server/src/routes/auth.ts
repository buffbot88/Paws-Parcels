import type { IncomingMessage, ServerResponse } from "node:http";
import { decodeJwt } from "jose";
import { server as serverConfig, auth as authConfig, oidc as oidcConfig } from "../config/index.ts";
import {
  extractBearerToken,
  generateAccessToken,
  verifyRefreshableToken,
} from "../auth/index.ts";
import { disconnectAccountSessions } from "../auth/liveSessions.ts";
import { revokeWsTokensForSession } from "../ws/tokenStore.ts";
import {
  claimSessionRefresh,
  isSessionFamilyRevoked,
  isSessionRevoked,
  isLogoutDisconnectComplete,
  recordLogoutDisconnectComplete,
  recordSessionIssued,
  revokeSession,
  revokeSessionFamily,
} from "../auth/sessionRevocation.ts";
import {
  clearSessionCookie,
  readSessionCookie,
  sessionCookie,
} from "../auth/sessionCookie.ts";
import {
  exchangeAuthCode,
  getAuthorizationEndpoint,
  verifyOidcIdToken,
} from "../auth/oidc.ts";
import {
  findOrCreateAccountByAshatId,
  getAccountByAshatId,
  toPublicAccount,
} from "../models/Account.ts";
import {  getCharactersByAccountId, toPublicCharacter } from "../models/Character.ts";
import {
  getAccountStatus,
  isBlockedAccountStatus,
  isKnownAccountStatus,
  requireAccount,
} from "../middleware/auth.ts";
import { errorResponse, jsonResponse } from "../middleware/index.ts";
import { logger } from "../middleware/logger.ts";

/** Persist a locally signed fresh login before returning it to the browser. */
function recordNewLogin(token: string, accountId: number): void {
  const claims = decodeJwt(token);
  if (typeof claims.sid !== "string" || claims.sid === "" || claims.shc !== true ||
      typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
    throw new Error("new session token has invalid expiry history claims");
  }
  recordSessionIssued(claims.sid, accountId, claims.exp);
}

/**
 * GET /api/auth/login-url?state=...&code_challenge=...
 * Returns the ASHAT Hub authorize URL the client redirects the whole page
 * to. state + PKCE code_challenge come from the client (LoginOverlay holds
 * them in sessionStorage); the resulting session JWT (TTL from auth config) is
 * persisted client-side so a page refresh does not require another sign-in.
 */
export async function loginUrlHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const state = url.searchParams.get("state") ?? "";
  const codeChallenge = url.searchParams.get("code_challenge") ?? "";

  if (state.length < 8) {
    errorResponse(
      res,
      400,
      "MISSING_STATE",
      "state query param is required (min 8 chars) — refresh and sign in again",
    );
    return;
  }
  if (codeChallenge.length < 43) {
    errorResponse(
      res,
      400,
      "MISSING_CODE_CHALLENGE",
      "code_challenge query param is required (S256 challenge is 43 chars)",
    );
    return;
  }

  const authorizationEndpoint = await getAuthorizationEndpoint();
  if (authorizationEndpoint === null) {
    errorResponse(
      res,
      502,
      "OIDC_DISCOVERY_FAILED",
      "Could not reach ASHAT Hub's OIDC discovery endpoint",
    );
    return;
  }

  const params = new URLSearchParams({
    response_type: "code",
    client_id: oidcConfig.clientId,
    redirect_uri: oidcConfig.redirectUri,
    scope: oidcConfig.scopes,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  const separator = authorizationEndpoint.includes("?") ? "&" : "?";
  jsonResponse(res, 200, {
    url: `${authorizationEndpoint}${separator}${params.toString()}`,
    provider: "ashat-hub-oidc",
    state,
  });
}

/**
 * POST /api/auth/oidc/callback
 * Body: { code: string, state: string, code_verifier: string }
 * The client's oidc-callback.html posts the code+state it received from
 * ASHAT. The server exchanges the code at the token endpoint (one round
 * trip), verifies the id_token against the JWKS, then upserts the linked
 * account and mints a session JWT.
 */
export async function oidcCallbackHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = (req as unknown as { body?: Record<string, unknown> }).body;
  const code = typeof body?.code === "string" ? body.code : "";
  const codeVerifier =
    typeof body?.code_verifier === "string" ? body.code_verifier : "";

  if (code === "" || codeVerifier === "") {
    errorResponse(
      res,
      400,
      "MISSING_OIDC_PARAMS",
      "Request body must include code and code_verifier",
    );
    return;
  }

  const exchanged = await exchangeAuthCode(code, codeVerifier);
  if (exchanged.kind === "unreachable") {
    errorResponse(
      res,
      502,
      "OIDC_UPSTREAM_UNAVAILABLE",
      "ASHAT Hub's token endpoint could not be reached — try again in a moment",
    );
    return;
  }
  if (exchanged.kind === "rejected") {
    errorResponse(
      res,
      401,
      "OIDC_TOKEN_EXCHANGE_FAILED",
      "ASHAT Hub rejected the authorization code — sign in again",
    );
    return;
  }

  const verifyResult = await verifyOidcIdToken(exchanged.idToken);
  if (verifyResult.kind === "unreachable") {
    errorResponse(
      res,
      502,
      "OIDC_UPSTREAM_UNAVAILABLE",
      "ASHAT Hub's JWKS could not be reached — try again in a moment",
    );
    return;
  }
  if (verifyResult.kind === "invalid") {
    errorResponse(
      res,
      401,
      "OIDC_ID_TOKEN_INVALID",
      "ASHAT Hub's id_token failed signature/issuer/audience validation",
    );
    return;
  }
  const identity = verifyResult.identity;

  const account = await findOrCreateAccountByAshatId({
    ashatUserId: identity.sub,
    username: identity.username,
    displayName: identity.displayName,
    role: identity.role,
  });

  const token = await generateAccessToken({
    accountId: account.id,
    ashatUserId: identity.sub,
    username: account.username ?? identity.username,
    role: account.role ?? identity.role,
  });

  recordNewLogin(token, account.id);
  logger.info("Issued JWT after OIDC callback", {
    accountId: account.id,
    ashatUserId: identity.sub,
    role: account.role,
  });

  const characters = await getCharactersByAccountId(account.id);
  res.setHeader("Set-Cookie", sessionCookie(token));
  jsonResponse(res, 200, {
    token,
    account: toPublicAccount(account),
    characters: characters.map(toPublicCharacter),
  });
}

/**
 * GET /api/auth/me
 * Validates the Bearer token the client sends and returns the linked
 * account + its characters. Used at game startup — if 401, the client
 * renders the login overlay.
 */
export async function meHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const account = await requireAccount(req, res);
  if (account === null) return;
  const characters = await getCharactersByAccountId(account.id);
  jsonResponse(res, 200, {
    account: toPublicAccount(account),
    characters: characters.map(toPublicCharacter),
  });
}

/**
 * POST /api/auth/refresh
 * Sliding session renewal: exchanges the current session token — valid, or
 * expired within auth.sessionRefreshGraceSeconds — for a fresh JWT, so a long
 * play session never needs a sign-in round trip or a page reload. The original
 * session start (`sst`) is carried across renewals and capped by
 * auth.absoluteSessionTtlSeconds, so renewal cannot extend a session forever.
 * The account row stays authoritative: existence, role and suspension are
 * re-checked on every renewal.
 */
export async function refreshHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const authHeader = req.headers["authorization"];
  const token =
    extractBearerToken(typeof authHeader === "string" ? authHeader : undefined) ??
    readSessionCookie(req.headers.cookie);
  if (token === null) {
    errorResponse(res, 401, "UNAUTHORIZED", "Session token required to refresh");
    return;
  }

  const verified = await verifyRefreshableToken(token);
  if (verified === null || verified.jti === null || verified.sessionId === null ||
      isSessionRevoked(verified.jti) || isSessionFamilyRevoked(verified.sessionId)) {
    errorResponse(
      res,
      401,
      verified === null ? "INVALID_TOKEN" : "SESSION_REVOKED",
      "Session token cannot be refreshed — sign in again",
    );
    return;
  }

  const absoluteTtl = authConfig.absoluteSessionTtlSeconds ?? 604_800;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (nowSeconds - verified.sessionStartedAt > absoluteTtl) {
    errorResponse(
      res,
      401,
      "SESSION_EXPIRED",
      "This session has reached its maximum age — sign in again",
    );
    return;
  }

  const account = await getAccountByAshatId(verified.ashatUserId);
  if (account === null || account.id !== verified.accountId) {
    errorResponse(res, 401, "ACCOUNT_GONE", "Linked Ashat account no longer exists");
    return;
  }
  const status = await getAccountStatus(account.id);
  if (!isKnownAccountStatus(status)) {
    errorResponse(res, 503, "ACCOUNT_STATUS_UNAVAILABLE", "Account status could not be verified — try again later");
    return;
  }
  if (isBlockedAccountStatus(status)) {
    errorResponse(
      res,
      403,
      "ACCOUNT_SUSPENDED",
      status === "banned" ? "This account is banned" : "This account is suspended",
    );
    return;
  }

  // Complete fallible asynchronous reads and signing before claiming the old
  // token; no other request can interleave between the claim and the response.
  const characters = await getCharactersByAccountId(account.id);
  const fresh = await generateAccessToken(
    {
      accountId: account.id,
      ashatUserId: verified.ashatUserId,
      username: account.username ?? verified.username,
      role: account.role ?? verified.role,
    },
    verified.sessionStartedAt,
    verified.sessionId,
    verified.sessionHistoryComplete,
  );
  const candidateExpiry = decodeJwt(fresh).exp;
  if (typeof candidateExpiry !== "number" || !Number.isFinite(candidateExpiry)) {
    throw new Error("fresh session token has invalid expiry");
  }

  if (!claimSessionRefresh(
    verified.jti, verified.sessionId, account.id, verified.ashatUserId,
    verified.expiresAt, verified.sessionStartedAt, candidateExpiry, verified.sessionHistoryComplete,
  )) {
    errorResponse(res, 401, "SESSION_REVOKED", "Session token cannot be refreshed — sign in again");
    return;
  }
  logger.info("Renewed session token", {
    accountId: account.id,
    ashatUserId: verified.ashatUserId,
  });
  res.setHeader("Set-Cookie", sessionCookie(fresh));
  jsonResponse(res, 200, {
    token: fresh,
    expiresIn: authConfig.accessTokenTtlSeconds,
    account: toPublicAccount(account),
    characters: characters.map(toPublicCharacter),
  });
}

/**
 * POST /api/auth/logout
 * Revokes the presented session id and closes live sockets for the account.
 * The client still deletes its copy; a copied token no longer passes verification.
 */
export async function logoutHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const token =
    extractBearerToken(typeof req.headers["authorization"] === "string" ? req.headers["authorization"] : undefined) ??
    readSessionCookie(req.headers.cookie);
  if (token === null) {
    errorResponse(res, 401, "UNAUTHORIZED", "Session cookie or Bearer token required");
    return;
  }
  // A signed token within refresh grace may already have rotated while logout
  // was in flight. Accept it for logout only, to retire its login's successor.
  const verified = await verifyRefreshableToken(token);
  if (verified === null) {
    errorResponse(res, 401, "INVALID_TOKEN", "JWT verification failed");
    return;
  }
  if (verified.jti === null || verified.sessionId === null) {
    errorResponse(res, 401, "SESSION_REVOKED", "This session is no longer valid — sign in again");
    return;
  }
  const account = await getAccountByAshatId(verified.ashatUserId);
  if (account === null || account.id !== verified.accountId) {
    errorResponse(res, 401, "ACCOUNT_GONE", "Linked Ashat account no longer exists");
    return;
  }
  // A blocked account may still revoke its own signed session; this grants no
  // access to any ordinary authenticated operation.
  revokeSessionFamily(verified.sessionId, account.id, verified.expiresAt, verified.sessionHistoryComplete);
  revokeSession(verified.jti, account.id, verified.expiresAt);
  revokeWsTokensForSession(verified.sessionId);
  if (!isLogoutDisconnectComplete(verified.sessionId)) {
    disconnectAccountSessions(account.id);
    recordLogoutDisconnectComplete(verified.sessionId, account.id);
  }
  res.setHeader("Set-Cookie", clearSessionCookie());
  jsonResponse(res, 200, { ok: true });
}

/**
 * POST /api/auth/dev-login
 * Development-only authentication harness. Bypasses OIDC and creates/loads a local
 * test account. Disabled in production.
 */
export async function devLoginHandler(
  _req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (serverConfig.nodeEnv !== "development" || !authConfig.devLoginEnabled) {
    errorResponse(res, 404, "NOT_FOUND", "Not found");
    return;
  }

  const identity = {
    sub: "dev-local-1234",
    username: "dev_courier",
    displayName: "Local Dev Courier",
    role: "Member",
  };

  const account = await findOrCreateAccountByAshatId({
    ashatUserId: identity.sub,
    username: identity.username,
    displayName: identity.displayName,
    role: identity.role,
  });

  const token = await generateAccessToken({
    accountId: account.id,
    ashatUserId: identity.sub,
    username: account.username ?? identity.username,
    role: account.role ?? identity.role,
  });

  recordNewLogin(token, account.id);
  logger.info("Issued JWT via dev-login harness", {
    accountId: account.id,
    ashatUserId: identity.sub,
    role: account.role,
  });

  const characters = await getCharactersByAccountId(account.id);
  res.setHeader("Set-Cookie", sessionCookie(token));
  jsonResponse(res, 200, {
    token,
    account: toPublicAccount(account),
    characters: characters.map(toPublicCharacter),
  });
}


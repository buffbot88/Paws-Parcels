import { randomUUID } from "node:crypto";
import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { auth as authConfig } from "../config/index.ts";

export interface AccessTokenPayload {
  accountId: number;
  ashatUserId: string;
  username: string;
  role: string;
  /** Session id. Null on tokens minted before revocation existed. */
  jti: string | null;
  /** Stable id of this login and its refresh descendants; null on malformed tokens. */
  sessionId: string | null;
  /** True only for families whose issuance history is tracked from their start. */
  sessionHistoryComplete: boolean;
  /** Unix seconds this token expires. */
  expiresAt: number;
}

/** Generate the server-authoritative session JWT (TTL from auth config). */
export async function generateAccessToken(
  payload: {
  accountId: number;
  ashatUserId: string;
  username: string;
  role: string;
  },
  /** Unix seconds the session began; carried across renewals (never reset). */
  sessionStartedAt?: number,
  /** Stable login id carried across rotations; absent for a fresh login. */
  sessionId?: string,
  /** Old tokens without history tracking must remain marked incomplete. */
  sessionHistoryComplete = true,
): Promise<string> {
  const jti = randomUUID();
  const claims: JWTPayload = { ...payload, sid: sessionId ?? jti, shc: sessionHistoryComplete };
  if (sessionStartedAt !== undefined) claims.sst = sessionStartedAt;
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setJti(jti)
    .setExpirationTime(`${authConfig.accessTokenTtlSeconds}s`)
    .setIssuedAt()
    .sign(new TextEncoder().encode(authConfig.jwtSecret));
}

/** Verify and decode an access token. Returns null on failure. */
export async function verifyAccessToken(token: string): Promise<AccessTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(
      token,
      new TextEncoder().encode(authConfig.jwtSecret),
    );
    return tokenPayload(payload);
  } catch {
    return null;
  }
}

function tokenPayload(payload: JWTPayload): AccessTokenPayload {
  const expiresAt = Number(payload.exp ?? 0);
  return {
    accountId: Number(payload.accountId),
    ashatUserId: String(payload.ashatUserId ?? ""),
    username: String(payload.username ?? ""),
    role: String(payload.role ?? "Member"),
    jti: typeof payload.jti === "string" && payload.jti !== "" ? payload.jti : null,
    // Existing sessions minted before sid was added form a family on first refresh.
    sessionId: typeof payload.sid === "string" && payload.sid !== ""
      ? payload.sid
      : typeof payload.jti === "string" && payload.jti !== "" ? payload.jti : null,
    sessionHistoryComplete: payload.shc === true,
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0,
  };
}

export interface RefreshableTokenPayload extends AccessTokenPayload {
  /** Unix seconds the session began; renewal never pushes this forward. */
  sessionStartedAt: number;
}

/**
 * Verify a session token for renewal. The signature and claims must be valid,
 * and a token that expired within `auth.sessionRefreshGraceSeconds` is still
 * accepted so a tab that slept past expiry can renew instead of being signed
 * out. Returns null for anything older than the grace window.
 */
export async function verifyRefreshableToken(
  token: string,
): Promise<RefreshableTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(
      token,
      new TextEncoder().encode(authConfig.jwtSecret),
      { clockTolerance: authConfig.sessionRefreshGraceSeconds ?? 0 },
    );
    const expiresAt = Number(payload.exp ?? 0);
    const issuedAt = Number(payload.iat ?? 0);
    const sessionStartedAt = Number(payload.sst ?? issuedAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= 0) return null;
    if (!Number.isFinite(sessionStartedAt) || sessionStartedAt <= 0) return null;
    return {
      ...tokenPayload(payload),
      sessionStartedAt,
      expiresAt,
    };
  } catch {
    return null;
  }
}

/** Extract the Bearer token from an Authorization header. */
export function extractBearerToken(authHeader?: string): string | null {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  return authHeader.slice(7).trim();
}

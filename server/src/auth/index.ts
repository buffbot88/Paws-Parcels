import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { auth as authConfig } from "../config/index.ts";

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
): Promise<string> {
  const claims: JWTPayload = { ...payload };
  if (sessionStartedAt !== undefined) claims.sst = sessionStartedAt;
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime(`${authConfig.accessTokenTtlSeconds}s`)
    .setIssuedAt()
    .sign(new TextEncoder().encode(authConfig.jwtSecret));
}

/** Verify and decode an access token. Returns null on failure. */
export async function verifyAccessToken(
  token: string,
): Promise<{
  accountId: number;
  ashatUserId: string;
  username: string;
  role: string;
} | null> {
  try {
    const { payload } = await jwtVerify(
      token,
      new TextEncoder().encode(authConfig.jwtSecret),
    );
    return {
      accountId: Number(payload.accountId),
      ashatUserId: String(payload.ashatUserId ?? ""),
      username: String(payload.username ?? ""),
      role: String(payload.role ?? "Member"),
    };
  } catch {
    return null;
  }
}

export interface RefreshableTokenPayload {
  accountId: number;
  ashatUserId: string;
  username: string;
  role: string;
  /** Unix seconds the session began; renewal never pushes this forward. */
  sessionStartedAt: number;
  /** Unix seconds this token expires. */
  expiresAt: number;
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
      accountId: Number(payload.accountId),
      ashatUserId: String(payload.ashatUserId ?? ""),
      username: String(payload.username ?? ""),
      role: String(payload.role ?? "Member"),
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

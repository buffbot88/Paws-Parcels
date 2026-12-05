import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { decodeJwt, SignJWT } from "jose";

vi.mock("../../server/src/config/index.ts", () => ({
  server: { port: 3001, host: "127.0.0.1", nodeEnv: "testing", isDev: true, corsAllowedOrigins: [], debug: false },
  db: { file: ":memory:" },
  auth: {
    jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x",
    accessTokenTtlSeconds: 60,
    sessionRefreshGraceSeconds: 60,
    absoluteSessionTtlSeconds: 3600,
    devLoginEnabled: false,
  },
  oidc: { clientId: "test", redirectUri: "http://localhost/callback", scopes: "openid", discoveryUrl: "https://test/.well-known", issuer: "https://test", jwksTtlSeconds: 600 },
  admin: { roleTiers: {} },
  ai: { enabled: false, port: 3101, modelPath: "", mmprojPath: "", idleMs: 600000, warmupTimeoutMs: 90000, requestTimeoutMs: 4000, monsterDecisionIntervalMs: 5000, maxTokensMonster: 40, maxTokensNpc: 160, npcTalkMinIntervalMs: 6000 },
}));

import { auth as authConfig, server as serverConfig } from "../../server/src/config/index.ts";
import { generateAccessToken, verifyRefreshableToken } from "../../server/src/auth/index.ts";
import { bindLiveSessionDisconnect } from "../../server/src/auth/liveSessions.ts";
import { claimSessionRefresh, isSessionFamilyRevoked, isSessionRevoked, purgeExpiredRevocations, recordSessionIssued } from "../../server/src/auth/sessionRevocation.ts";
import { closeDb, getDb } from "../../server/src/db/connection.ts";
import { runMigrations } from "../../server/src/db/migrate.ts";
import { findOrCreateAccountByAshatId } from "../../server/src/models/Account.ts";
import { devLoginHandler, logoutHandler, meHandler, refreshHandler } from "../../server/src/routes/auth.ts";

const T0 = Date.UTC(2026, 0, 1);
const identity = { ashatUserId: "real-store-session", username: "real-store-session", displayName: "Session Test", role: "Member" };
let accountId: number;

interface TestResponse {
  statusCode: number;
  body: Record<string, unknown>;
  setHeader(name: string, value: unknown): TestResponse;
  writeHead(status: number): TestResponse;
  end(body?: string): void;
}

function response(): TestResponse {
  const result: TestResponse = {
    statusCode: 200,
    body: {},
    setHeader() { return result; },
    writeHead(status) { result.statusCode = status; return result; },
    end(body) { if (body) result.body = JSON.parse(body) as Record<string, unknown>; },
  };
  return result;
}

function request(token: string, url: string): IncomingMessage {
  return { method: "POST", url, headers: { authorization: `Bearer ${token}` } } as IncomingMessage;
}

async function session(): Promise<string> {
  const token = await generateAccessToken({ accountId, ashatUserId: identity.ashatUserId, username: identity.username, role: identity.role });
  const claims = decodeJwt(token);
  recordSessionIssued(claims.sid as string, accountId, claims.exp!);
  return token;
}

async function refresh(token: string): Promise<TestResponse> {
  const result = response();
  await refreshHandler(request(token, "/api/auth/refresh"), result as unknown as ServerResponse);
  return result;
}

async function logout(token: string): Promise<TestResponse> {
  const result = response();
  await logoutHandler(request(token, "/api/auth/logout"), result as unknown as ServerResponse);
  return result;
}

async function access(token: string): Promise<TestResponse> {
  const result = response();
  await meHandler(request(token, "/api/auth/me"), result as unknown as ServerResponse);
  return result;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  await runMigrations();
  accountId = (await findOrCreateAccountByAshatId(identity)).id;
});

afterEach(async () => {
  await closeDb();
  authConfig.accessTokenTtlSeconds = 60;
  authConfig.sessionRefreshGraceSeconds = 60;
  authConfig.absoluteSessionTtlSeconds = 3600;
  authConfig.devLoginEnabled = false;
  serverConfig.nodeEnv = "testing";
  bindLiveSessionDisconnect(() => {});
  vi.useRealTimers();
});

describe("real-store session revocation and refresh boundaries", () => {
  it("rejects access if the account suspension status cannot be read", async () => {
    const token = await session();
    const db = getDb();
    const prepare = db.prepare.bind(db);
    const spy = vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
      if (sql.includes("SELECT status FROM accounts")) throw new Error("simulated status lookup failure");
      return prepare(sql);
    });
    try {
      const result = await access(token);
      expect(result.statusCode).toBe(503);
      expect(result.body.error).toBe("ACCOUNT_STATUS_UNAVAILABLE");
    } finally {
      spy.mockRestore();
    }
  });

  it("does not consume a refresh token when the suspension-status lookup fails", async () => {
    const token = await session();
    const db = getDb();
    const prepare = db.prepare.bind(db);
    const spy = vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
      if (sql.includes("SELECT status FROM accounts WHERE id = ? LIMIT 1")) throw new Error("simulated status lookup failure");
      return prepare(sql);
    });
    try {
      const result = await refresh(token);
      expect(result.statusCode).toBe(503);
      expect(result.body.error).toBe("ACCOUNT_STATUS_UNAVAILABLE");
    } finally {
      spy.mockRestore();
    }
    expect((await refresh(token)).statusCode).toBe(200);
  });

  it("does not refresh if account status becomes unknown before the atomic claim", async () => {
    const token = await session();
    const db = getDb();
    const prepare = db.prepare.bind(db);
    let changed = false;
    const spy = vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
      if (!changed && sql.includes("SELECT status FROM accounts WHERE id = ? AND ashat_user_id = ?")) {
        changed = true;
        prepare("UPDATE accounts SET status = 'unrecognized' WHERE id = ?").run(accountId);
      }
      return prepare(sql);
    });
    try {
      expect((await refresh(token)).statusCode).not.toBe(200);
      expect(changed).toBe(true);
    } finally {
      spy.mockRestore();
    }
    db.prepare("UPDATE accounts SET status = 'active' WHERE id = ?").run(accountId);
    expect((await refresh(token)).statusCode).toBe(200);
  });

  it("keeps a logout revoked throughout the refresh grace, then expires it", async () => {
    const token = await session();
    const jti = decodeJwt(token).jti!;
    expect((await logout(token)).statusCode).toBe(200);
    expect((await refresh(token)).statusCode).toBe(401);
    vi.setSystemTime(T0 + 60_000);
    expect((await refresh(token)).statusCode).toBe(401);
    expect(isSessionRevoked(jti)).toBe(true);
    vi.setSystemTime(T0 + 119_000);
    expect((await refresh(token)).statusCode).toBe(401);
    expect(isSessionRevoked(jti)).toBe(true);
    vi.setSystemTime(T0 + 120_000);
    expect((await refresh(token)).statusCode).toBe(401);
    purgeExpiredRevocations();
    expect(isSessionRevoked(jti)).toBe(false);
  });

  it("accepts logout of a just-expired token within grace and blocks its refresh", async () => {
    const token = await session();
    vi.setSystemTime(T0 + 60_000);
    expect((await logout(token)).statusCode).toBe(200);
    expect((await refresh(token)).statusCode).toBe(401);
    vi.setSystemTime(T0 + 120_000);
    expect((await logout(token)).statusCode).toBe(401);
  });

  it("allows a legitimate sleeping session to refresh until, but not at, grace end", async () => {
    const token = await session();
    vi.setSystemTime(T0 + 119_000);
    const accepted = await refresh(token);
    expect(accepted.statusCode).toBe(200);
    vi.setSystemTime(T0 + 120_000);
    expect((await refresh(token)).statusCode).toBe(401);
  });

  it("does not let a rotated token refresh again during grace", async () => {
    const token = await session();
    expect((await refresh(token)).statusCode).toBe(200);
    vi.setSystemTime(T0 + 61_000);
    expect((await refresh(token)).statusCode).toBe(401);
  });

  it("issues at most one valid successor during simultaneous refresh", async () => {
    const token = await session();
    const results = await Promise.all([refresh(token), refresh(token)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
    const successor = results.find((r) => r.statusCode === 200)?.body.token;
    expect(typeof successor).toBe("string");
    expect((await access(successor as string)).statusCode).toBe(200);
  });

  it("logout of a just-rotated token revokes its successor without logging out another session", async () => {
    const token = await session();
    const other = await session();
    const rotated = await refresh(token);
    expect(rotated.statusCode).toBe(200);
    const successor = rotated.body.token as string;
    expect((await logout(token)).statusCode).toBe(200);
    expect((await access(successor)).statusCode).toBe(401);
    expect((await refresh(successor)).statusCode).toBe(401);
    expect((await access(other)).statusCode).toBe(200);
  });

  it("does not repeatedly disconnect other sessions when a prior logout is replayed", async () => {
    const token = await session();
    const disconnect = vi.fn();
    bindLiveSessionDisconnect(disconnect);
    expect((await logout(token)).statusCode).toBe(200);
    expect(disconnect).toHaveBeenCalledTimes(1);
    const independent = await session();
    expect((await access(independent)).statusCode).toBe(200);
    expect((await logout(token)).statusCode).toBe(200);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect((await access(independent)).statusCode).toBe(200);
  });

  it("retries a failed socket disconnect without reopening a revoked session", async () => {
    const token = await session();
    const disconnect = vi.fn().mockImplementationOnce(() => { throw new Error("disconnect failed"); });
    bindLiveSessionDisconnect(disconnect);
    await expect(logout(token)).rejects.toThrow("disconnect failed");
    expect((await access(token)).statusCode).toBe(401);
    expect((await logout(token)).statusCode).toBe(200);
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect((await logout(token)).statusCode).toBe(200);
    expect(disconnect).toHaveBeenCalledTimes(2);
  });

  it("does not leave a valid successor after simultaneous logout and refresh", async () => {
    const token = await session();
    const [out, renewed] = await Promise.all([logout(token), refresh(token)]);
    expect(out.statusCode).toBe(200);
    if (renewed.statusCode === 200) {
      expect((await access(renewed.body.token as string)).statusCode).toBe(401);
      expect((await refresh(renewed.body.token as string)).statusCode).toBe(401);
    } else {
      expect(renewed.statusCode).toBe(401);
    }
  });

  it("records a new login's signed expiry before sending its token", async () => {
    serverConfig.nodeEnv = "development";
    authConfig.devLoginEnabled = true;
    const res = response();
    await devLoginHandler(request("", "/api/auth/dev-login"), res as unknown as ServerResponse);
    expect(res.statusCode).toBe(200);
    const claims = decodeJwt(res.body.token as string);
    expect(claims.shc).toBe(true);
    const row = getDb().prepare("SELECT expires_at FROM revoked_sessions WHERE jti = ?")
      .get(`history:${claims.sid}`) as { expires_at: string } | undefined;
    expect(row?.expires_at).toBe(new Date(claims.exp! * 1000).toISOString());
  });

  it("rejects replay of a rotated token after cleanup at a fractional grace boundary", async () => {
    authConfig.sessionRefreshGraceSeconds = 0.5;
    const original = await session();
    const initial = await refresh(original);
    expect(initial.statusCode).toBe(200);
    vi.setSystemTime(T0 + 60_500);
    purgeExpiredRevocations();
    expect(await verifyRefreshableToken(original)).not.toBeNull();
    expect((await refresh(original)).statusCode).toBe(401);
  });

  it("keeps a logged-out descendant blocked when configured session lifetimes shrink", async () => {
    authConfig.accessTokenTtlSeconds = 1000;
    const ancestor = await session();
    vi.setSystemTime(T0 + 900_000);
    const rotated = await refresh(ancestor);
    expect(rotated.statusCode).toBe(200);
    const descendant = rotated.body.token as string;
    expect((await access(descendant)).statusCode).toBe(200);
    authConfig.accessTokenTtlSeconds = 60;
    authConfig.absoluteSessionTtlSeconds = 120;
    expect((await logout(ancestor)).statusCode).toBe(200);
    expect((await access(descendant)).statusCode).toBe(401);
    vi.setSystemTime(T0 + 1_060_000);
    purgeExpiredRevocations();
    expect((await access(descendant)).statusCode).toBe(401);
  });

  it("does not revive a rotated token when refresh grace increases after cleanup", async () => {
    const original = await session();
    expect((await refresh(original)).statusCode).toBe(200);
    vi.setSystemTime(T0 + 120_000);
    purgeExpiredRevocations();
    authConfig.sessionRefreshGraceSeconds = 300;
    vi.setSystemTime(T0 + 121_000);
    expect(await verifyRefreshableToken(original)).not.toBeNull();
    expect((await refresh(original)).statusCode).toBe(401);
  });

  it("does not accept logged-out old tokens for a recreated account with the same subject", async () => {
    const tracked = await session();
    const now = Math.floor(T0 / 1000);
    const legacy = await new SignJWT({ accountId, ashatUserId: identity.ashatUserId, username: identity.username, role: identity.role })
      .setProtectedHeader({ alg: "HS256" }).setJti("legacy-before-recreation").setIssuedAt(now).setExpirationTime(now + 60)
      .sign(new TextEncoder().encode("test-jwt-secret-of-sufficient-length-32-chars-x"));
    expect((await logout(tracked)).statusCode).toBe(200);
    expect((await logout(legacy)).statusCode).toBe(200);
    const oldId = accountId;
    // Account deletion and recreation occur only in this disposable in-memory database.
    getDb().prepare("DELETE FROM accounts WHERE id = ?").run(oldId);
    accountId = (await findOrCreateAccountByAshatId(identity)).id;
    expect(accountId).not.toBe(oldId);
    expect((await access(tracked)).statusCode).toBe(401);
    expect((await access(legacy)).statusCode).toBe(401);
    expect((await refresh(tracked)).statusCode).toBe(401);
    expect((await refresh(legacy)).statusCode).toBe(401);
  });

  it("allows a suspended owner to revoke their family, remaining revoked after reactivation", async () => {
    const token = await session();
    getDb().prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(accountId);
    expect((await logout(token)).statusCode).toBe(200);
    expect((await refresh(token)).statusCode).toBe(401);
    getDb().prepare("UPDATE accounts SET status = 'active' WHERE id = ?").run(accountId);
    expect((await access(token)).statusCode).toBe(401);
    expect((await refresh(token)).statusCode).toBe(401);
  });

  it("rejects refresh for a blocked account without altering another session", async () => {
    const token = await session();
    getDb().prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(accountId);
    expect((await refresh(token)).statusCode).toBe(403);
    getDb().prepare("UPDATE accounts SET status = 'active' WHERE id = ?").run(accountId);
    expect((await access(token)).statusCode).toBe(200);
  });

  it("retains retired JTI records through the maximum allowed grace and then cleans them", async () => {
    const token = await session();
    const claims = decodeJwt(token);
    expect((await refresh(token)).statusCode).toBe(200);
    vi.setSystemTime(T0 + 120_000);
    purgeExpiredRevocations();
    const row = () => getDb().prepare("SELECT jti FROM revoked_sessions WHERE jti = ?").get(claims.jti!);
    expect(row()).toBeDefined();
    vi.setSystemTime((claims.exp! + 604_800) * 1000);
    purgeExpiredRevocations();
    expect(row()).toBeUndefined();
  });

  it("fails closed when the revocation table is missing", async () => {
    const token = await session();
    // This table exists only in this test's disposable in-memory database.
    getDb().exec("DROP TABLE revoked_sessions");
    expect((await access(token)).statusCode).toBe(401);
    expect((await refresh(token)).statusCode).toBe(401);
  });

  it("rolls back a refresh claim if family expiry history cannot be stored", async () => {
    const token = await session();
    getDb().exec(`CREATE TRIGGER fail_history BEFORE UPDATE ON revoked_sessions
      WHEN OLD.jti LIKE 'history:%' BEGIN SELECT RAISE(ABORT, 'forced history failure'); END`);
    await expect(refresh(token)).rejects.toThrow("forced history failure");
    getDb().exec("DROP TRIGGER fail_history");
    expect((await refresh(token)).statusCode).toBe(200);
  });

  it("fails closed on missing complete history and keeps the logout marker indefinitely", async () => {
    const token = await session();
    const claims = decodeJwt(token);
    getDb().prepare("DELETE FROM revoked_sessions WHERE jti = ?").run(`history:${claims.sid}`);
    expect((await refresh(token)).statusCode).toBe(401);
    expect((await logout(token)).statusCode).toBe(200);
    vi.setSystemTime(T0 + 365 * 86_400_000);
    purgeExpiredRevocations();
    expect(isSessionFamilyRevoked(claims.sid as string)).toBe(true);
  });

  it("keeps an existing pre-fix revocation row through grace", async () => {
    const token = await session();
    const jti = decodeJwt(token).jti!;
    getDb().prepare("INSERT INTO revoked_sessions (jti, account_id, expires_at) VALUES (?, ?, ?)")
      .run(jti, accountId, new Date(T0 + 60_000).toISOString());
    vi.setSystemTime(T0 + 60_000);
    expect((await refresh(token)).statusCode).toBe(401);
  });

  it("carries a pre-fix token into a new family without affecting another login", async () => {
    const now = Math.floor(T0 / 1000);
    const legacy = await new SignJWT({ accountId, ashatUserId: identity.ashatUserId, username: identity.username, role: identity.role })
      .setProtectedHeader({ alg: "HS256" }).setJti("legacy-jti").setIssuedAt(now).setExpirationTime(now + 60)
      .sign(new TextEncoder().encode("test-jwt-secret-of-sufficient-length-32-chars-x"));
    const other = await session();
    const rotated = await refresh(legacy);
    expect(rotated.statusCode).toBe(200);
    expect(decodeJwt(rotated.body.token as string).shc).toBe(false);
    expect((await logout(legacy)).statusCode).toBe(200);
    expect((await access(rotated.body.token as string)).statusCode).toBe(401);
    expect((await access(other)).statusCode).toBe(200);
    vi.setSystemTime(T0 + 365 * 86_400_000);
    purgeExpiredRevocations();
    expect(isSessionFamilyRevoked("legacy-jti")).toBe(true);
  });

  it("rejects a refresh claim if the account is suspended or the deadline passes after verification", async () => {
    const token = await session();
    const jwt = decodeJwt(token);
    getDb().prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(accountId);
    expect(claimSessionRefresh(jwt.jti!, jwt.sid as string, accountId, identity.ashatUserId, jwt.exp!, jwt.iat!, jwt.exp!, true)).toBe(false);
    getDb().prepare("UPDATE accounts SET status = 'active' WHERE id = ?").run(accountId);
    vi.setSystemTime(T0 + 120_000);
    expect(claimSessionRefresh(jwt.jti!, jwt.sid as string, accountId, identity.ashatUserId, jwt.exp!, jwt.iat!, jwt.exp!, true)).toBe(false);
  });

  it("revokes descendants across multiple rotations when an unexpired ancestor logs out", async () => {
    const token = await session();
    const first = await refresh(token);
    const second = await refresh(first.body.token as string);
    expect(second.statusCode).toBe(200);
    expect((await logout(token)).statusCode).toBe(200);
    expect((await access(second.body.token as string)).statusCode).toBe(401);
  });

  it("retains the family through cleanup after the ancestor expires while a later descendant is refreshable", async () => {
    const ancestor = await session();
    const original = decodeJwt(ancestor);
    vi.setSystemTime(T0 + 50_000);
    const first = await refresh(ancestor);
    expect(first.statusCode).toBe(200);
    vi.setSystemTime(T0 + 100_000);
    const second = await refresh(first.body.token as string);
    expect(second.statusCode).toBe(200);
    const descendant = second.body.token as string;
    const later = decodeJwt(descendant);
    expect(later.exp).toBeGreaterThan(original.exp!);
    expect((await logout(ancestor)).statusCode).toBe(200);

    // Original exp + grace has passed, but the descendant remains valid.
    vi.setSystemTime(T0 + 120_000);
    purgeExpiredRevocations();
    expect(isSessionRevoked(original.jti!)).toBe(false);
    expect(await verifyRefreshableToken(descendant)).not.toBeNull();
    expect(isSessionFamilyRevoked(original.sid as string)).toBe(true);
    expect((await access(descendant)).statusCode).toBe(401);
    expect((await refresh(descendant)).statusCode).toBe(401);

    // The descendant is now expired, but still inside its own refresh grace.
    vi.setSystemTime((later.exp! + 59) * 1000);
    purgeExpiredRevocations();
    expect(await verifyRefreshableToken(descendant)).not.toBeNull();
    expect(isSessionFamilyRevoked(original.sid as string)).toBe(true);
    expect((await refresh(descendant)).statusCode).toBe(401);
  });

  it("retains a family through the last descendant's grace after rotation at the absolute boundary", async () => {
    const root = await session();
    const rootClaims = decodeJwt(root);
    let descendant = root;
    for (let elapsedSeconds = 60; elapsedSeconds <= 3600; elapsedSeconds += 60) {
      vi.setSystemTime(T0 + elapsedSeconds * 1000);
      const rotated = await refresh(descendant);
      expect(rotated.statusCode).toBe(200);
      descendant = rotated.body.token as string;
    }
    const last = decodeJwt(descendant);
    expect(last.exp).toBe(rootClaims.iat! + 3600 + 60);
    expect((await logout(descendant)).statusCode).toBe(200);

    // Still a valid access token immediately before its expiry.
    vi.setSystemTime((last.exp! - 1) * 1000);
    purgeExpiredRevocations();
    expect(isSessionFamilyRevoked(rootClaims.sid as string)).toBe(true);
    expect((await access(descendant)).statusCode).toBe(401);

    // Still cryptographically refreshable, even though the absolute-age rule
    // independently forbids another renewal; family revocation must remain.
    vi.setSystemTime((last.exp! + 59) * 1000);
    purgeExpiredRevocations();
    expect(await verifyRefreshableToken(descendant)).not.toBeNull();
    expect(isSessionFamilyRevoked(rootClaims.sid as string)).toBe(true);
    expect((await refresh(descendant)).statusCode).toBe(401);

    // After the final acceptance deadline, the marker may be cleaned up.
    vi.setSystemTime((last.exp! + 60) * 1000);
    expect(await verifyRefreshableToken(descendant)).toBeNull();
    purgeExpiredRevocations();
    vi.setSystemTime((last.exp! + 61) * 1000);
    purgeExpiredRevocations();
    expect(isSessionFamilyRevoked(rootClaims.sid as string)).toBe(false);
  });

  it("accepts the exact absolute age boundary but rejects one second later", async () => {
    const token = await session();
    const jwt = decodeJwt(token);
    vi.setSystemTime(T0 + 3_600_000);
    expect(claimSessionRefresh(jwt.jti!, jwt.sid as string, accountId, identity.ashatUserId, jwt.iat! + 4000, jwt.iat!, jwt.iat! + 4000, true)).toBe(true);
    expect(claimSessionRefresh(jwt.jti!, jwt.sid as string, accountId, identity.ashatUserId, jwt.iat! + 4000, jwt.iat!, jwt.iat! + 4000, true)).toBe(false);
    vi.setSystemTime(T0 + 3_601_000);
    expect(claimSessionRefresh("last", jwt.sid as string, accountId, identity.ashatUserId, jwt.iat! + 4000, jwt.iat!, jwt.iat! + 4000, true)).toBe(false);
  });

  it("enforces the absolute session age independently of token grace", async () => {
    const now = Math.floor(T0 / 1000);
    const token = await new SignJWT({ accountId, ashatUserId: identity.ashatUserId, username: identity.username, role: identity.role, sst: now - 3601 })
      .setProtectedHeader({ alg: "HS256" }).setJti("old-session").setIssuedAt(now).setExpirationTime(now + 60)
      .sign(new TextEncoder().encode("test-jwt-secret-of-sufficient-length-32-chars-x"));
    expect((await refresh(token)).statusCode).toBe(401);
  });
});

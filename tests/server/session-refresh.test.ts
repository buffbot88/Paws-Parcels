import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { decodeJwt, SignJWT } from "jose";
import type { IncomingMessage, ServerResponse } from "node:http";

// vi.mock is hoisted above imports, so anything its factory references must be
// created with vi.hoisted — plain top-level consts are not initialized yet.
const { JWT_SECRET, GRACE_SECONDS, ABSOLUTE_TTL_SECONDS } = vi.hoisted(() => ({
  JWT_SECRET: "test-jwt-secret-of-sufficient-length-32-chars-x",
  GRACE_SECONDS: 86_400,
  ABSOLUTE_TTL_SECONDS: 604_800,
}));

// The config loader reads server_config.json at import time, so it must be
// mocked before anything that imports it (same pattern as auth.test.ts).
vi.mock("../../server/src/config/index.ts", () => ({
  server: {
    port: 3001,
    host: "0.0.0.0",
    nodeEnv: "testing",
    isDev: true,
    corsAllowedOrigins: ["http://localhost:5173"],
    debug: false,
  },
  db: { file: ":memory:" },
  auth: {
    jwtSecret: JWT_SECRET,
    accessTokenTtlSeconds: 900,
    sessionRefreshGraceSeconds: GRACE_SECONDS,
    absoluteSessionTtlSeconds: ABSOLUTE_TTL_SECONDS,
    devLoginEnabled: false,
  },
  oidc: {
    clientId: "paws-and-parcels",
    redirectUri: "http://localhost:5173/oidc-callback.html",
    scopes: "openid profile",
    discoveryUrl: "https://ashat.test/api/oauth/.well-known/openid-configuration",
    issuer: "https://ashat.test/api/oauth",
    jwksTtlSeconds: 600,
  },
  admin: { roleTiers: {} },
  ai: {
    enabled: false,
    port: 3101,
    modelPath: "",
    mmprojPath: "",
    idleMs: 600_000,
    warmupTimeoutMs: 90_000,
    requestTimeoutMs: 4_000,
    monsterDecisionIntervalMs: 5_000,
    maxTokensMonster: 40,
    maxTokensNpc: 160,
    npcTalkMinIntervalMs: 6_000,
  },
}));

vi.mock("../../server/src/auth/sessionRevocation.ts", () => ({
  isSessionRevoked: () => false,
  isSessionFamilyRevoked: () => false,
  isLogoutDisconnectComplete: () => false,
  recordLogoutDisconnectComplete: () => {},
  claimSessionRefresh: () => true,
  recordSessionIssued: () => {},
  revokeSessionFamily: () => {},
  revokeSession: () => {},
  purgeExpiredRevocations: () => {},
}));

vi.mock("../../server/src/models/Account.ts", () => ({
  findOrCreateAccountByAshatId: vi.fn(),
  getAccountByAshatId: vi.fn(),
  toPublicAccount: (a: Record<string, unknown>) => ({
    id: a.id,
    username: a.username,
    display_name: a.display_name,
    role: a.role,
    ashat_user_id: a.ashat_user_id,
  }),
}));

vi.mock("../../server/src/models/Character.ts", () => ({
  getCharactersByAccountId: vi.fn(),
  toPublicCharacter: (c: Record<string, unknown>) => ({
    id: c.id,
    name: c.name,
    class_id: c.class_id,
    zone_id: c.zone_id,
    pos_x: c.pos_x,
    pos_y: c.pos_y,
    level: c.level,
  }),
}));

vi.mock("../../server/src/middleware/auth.ts", () => ({
  requireAccount: vi.fn(),
  requireAdmin: vi.fn(),
  getAccountStatus: vi.fn(async () => "active"),
  isBlockedAccountStatus: (status: string | null) =>
    status === "suspended" || status === "banned",
  isKnownAccountStatus: (status: string | null) =>
    status === "active" || status === "suspended" || status === "banned",
}));

import { verifyAccessToken } from "../../server/src/auth/index.ts";
import { getAccountByAshatId } from "../../server/src/models/Account.ts";
import { getCharactersByAccountId } from "../../server/src/models/Character.ts";
import { getAccountStatus } from "../../server/src/middleware/auth.ts";
import { refreshHandler } from "../../server/src/routes/auth.ts";

const mockGetAccount = vi.mocked(getAccountByAshatId);
const mockGetCharacters = vi.mocked(getCharactersByAccountId);
const mockGetAccountStatus = vi.mocked(getAccountStatus);

const ACCOUNT_ROW = {
  id: 7,
  username: "pip",
  email: null,
  display_name: "Pip the Hedgehog",
  role: "Member",
  ashat_user_id: "u-abc",
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Sign a session token in the same shape the server mints. */
async function signToken(opts: {
  expiresInSeconds: number;
  sessionStartedAt?: number;
  role?: string;
}): Promise<string> {
  return new SignJWT({
    accountId: 7,
    ashatUserId: "u-abc",
    username: "pip",
    role: opts.role ?? "Member",
    ...(opts.sessionStartedAt !== undefined ? { sst: opts.sessionStartedAt } : {}),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setJti(randomUUID())
    .setIssuedAt(nowSeconds())
    .setExpirationTime(nowSeconds() + opts.expiresInSeconds)
    .sign(new TextEncoder().encode(JWT_SECRET));
}

interface MockRes extends ServerResponse {
  statusCode: number;
  _headers: Record<string, string>;
  _body: unknown;
  _ended: boolean;
}

function makeRes(): MockRes {
  const res = {
    statusCode: 0,
    _headers: {} as Record<string, string>,
    _body: null as unknown,
    _ended: false,
    writeHead(status: number, headers?: Record<string, string>) {
      res.statusCode = status;
      Object.assign(res._headers, headers ?? {});
      return res;
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      res._headers[name.toLowerCase()] = Array.isArray(value)
        ? value.join(",")
        : String(value);
      return res;
    },
    end(chunk?: string | Buffer) {
      res._ended = true;
      if (typeof chunk === "string" && chunk !== "") {
        try {
          res._body = JSON.parse(chunk);
        } catch {
          res._body = chunk;
        }
      }
      return res;
    },
  };
  return res as unknown as MockRes;
}

function makeReq(opts: { authHeader?: string; cookie?: string } = {}): IncomingMessage {
  const headers: Record<string, string> = {};
  if (opts.authHeader !== undefined) headers.authorization = opts.authHeader;
  if (opts.cookie !== undefined) headers.cookie = opts.cookie;
  return {
    method: "POST",
    url: "/api/auth/refresh",
    headers: headers as IncomingMessage["headers"],
  } as unknown as IncomingMessage;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetAccount.mockResolvedValue({ ...ACCOUNT_ROW });
  mockGetCharacters.mockResolvedValue([]);
  mockGetAccountStatus.mockResolvedValue("active");
});

describe("refreshHandler", () => {
  it("requires a session token", async () => {
    const res = makeRes();
    await refreshHandler(makeReq(), res);
    expect(res.statusCode).toBe(401);
    expect(res._body).toMatchObject({ error: "UNAUTHORIZED" });
  });

  it("rejects a token it cannot verify", async () => {
    const res = makeRes();
    await refreshHandler(makeReq({ authHeader: "Bearer not-a-real-jwt" }), res);
    expect(res.statusCode).toBe(401);
    expect(res._body).toMatchObject({ error: "INVALID_TOKEN" });
  });

  it("mints a fresh token for a valid session", async () => {
    const startedAt = nowSeconds() - 60;
    const token = await signToken({ expiresInSeconds: 900, sessionStartedAt: startedAt });
    const res = makeRes();
    await refreshHandler(makeReq({ authHeader: `Bearer ${token}` }), res);

    expect(res.statusCode).toBe(200);
    const body = res._body as { token: string; expiresIn: number; account: { id: number } };
    expect(body.expiresIn).toBe(900);
    expect(body.account).toMatchObject({ id: 7, username: "pip" });
    expect(body.token).not.toBe(token);
    // The renewed token keeps the original session start so it can be capped.
    expect(decodeJwt(body.token).sst).toBe(startedAt);
    expect(await verifyAccessToken(body.token)).toMatchObject({
      accountId: 7,
      ashatUserId: "u-abc",
    });
    expect(res._headers["set-cookie"]).toContain("paws_session=");
  });

  it("renews a session that expired inside the grace window", async () => {
    const token = await signToken({
      expiresInSeconds: -60,
      sessionStartedAt: nowSeconds() - 1_000,
    });
    const res = makeRes();
    await refreshHandler(makeReq({ authHeader: `Bearer ${token}` }), res);
    expect(res.statusCode).toBe(200);
  });

  it("refuses a token older than the grace window", async () => {
    const token = await signToken({
      expiresInSeconds: -(GRACE_SECONDS + 3_600),
      sessionStartedAt: nowSeconds() - (GRACE_SECONDS + 3_700),
    });
    const res = makeRes();
    await refreshHandler(makeReq({ authHeader: `Bearer ${token}` }), res);
    expect(res.statusCode).toBe(401);
    expect(res._body).toMatchObject({ error: "INVALID_TOKEN" });
  });

  it("stops renewing once the session hits its absolute age", async () => {
    const token = await signToken({
      expiresInSeconds: 900,
      sessionStartedAt: nowSeconds() - (ABSOLUTE_TTL_SECONDS + 60),
    });
    const res = makeRes();
    await refreshHandler(makeReq({ authHeader: `Bearer ${token}` }), res);
    expect(res.statusCode).toBe(401);
    expect(res._body).toMatchObject({ error: "SESSION_EXPIRED" });
  });

  it("uses the account row's role, not the token's claim", async () => {
    mockGetAccount.mockResolvedValue({ ...ACCOUNT_ROW, role: "Admin" });
    const token = await signToken({
      expiresInSeconds: 900,
      sessionStartedAt: nowSeconds() - 60,
      role: "Member",
    });
    const res = makeRes();
    await refreshHandler(makeReq({ authHeader: `Bearer ${token}` }), res);
    expect(res.statusCode).toBe(200);
    const body = res._body as { token: string };
    expect(decodeJwt(body.token).role).toBe("Admin");
  });

  it("rejects an account that no longer exists", async () => {
    mockGetAccount.mockResolvedValue(null);
    const token = await signToken({ expiresInSeconds: 900 });
    const res = makeRes();
    await refreshHandler(makeReq({ authHeader: `Bearer ${token}` }), res);
    expect(res.statusCode).toBe(401);
    expect(res._body).toMatchObject({ error: "ACCOUNT_GONE" });
  });

  it("refuses to renew a suspended account", async () => {
    mockGetAccountStatus.mockResolvedValue("suspended");
    const token = await signToken({ expiresInSeconds: 900 });
    const res = makeRes();
    await refreshHandler(makeReq({ authHeader: `Bearer ${token}` }), res);
    expect(res.statusCode).toBe(403);
    expect(res._body).toMatchObject({ error: "ACCOUNT_SUSPENDED" });
  });

  it("accepts the session cookie when no Bearer header is sent", async () => {
    const token = await signToken({ expiresInSeconds: 900 });
    const res = makeRes();
    await refreshHandler(
      makeReq({ cookie: `paws_session=${encodeURIComponent(token)}` }),
      res,
    );
    expect(res.statusCode).toBe(200);
  });
});

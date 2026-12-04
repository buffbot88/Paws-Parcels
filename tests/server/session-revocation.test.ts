import { afterEach, describe, expect, it, vi } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SignJWT } from "jose";

vi.mock("../../server/src/config/index.ts", () => ({
  server: { port: 3001, host: "0.0.0.0", nodeEnv: "testing", isDev: true, corsAllowedOrigins: [], debug: false },
  db: { file: ":memory:" },
  auth: {
    jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x",
    accessTokenTtlSeconds: 900,
    refreshTokenTtlSeconds: 604800,
    sessionRefreshGraceSeconds: 60,
    absoluteSessionTtlSeconds: 604800,
    bcryptRounds: 4,
    devLoginEnabled: false,
  },
  oidc: { clientId: "test", redirectUri: "http://localhost/callback", scopes: "openid", discoveryUrl: "https://test/.well-known", issuer: "https://test", jwksTtlSeconds: 600 },
  ai: { enabled: false, port: 3101, modelPath: "", mmprojPath: "", idleMs: 600000, warmupTimeoutMs: 90000, requestTimeoutMs: 4000, monsterDecisionIntervalMs: 5000, maxTokensMonster: 40, maxTokensNpc: 160, npcTalkMinIntervalMs: 6000 },
}));

import { generateAccessToken } from "../../server/src/auth/index.ts";
import { auth as authConfig } from "../../server/src/config/index.ts";
import { bindLiveSessionDisconnect } from "../../server/src/auth/liveSessions.ts";
import { isSessionRevoked } from "../../server/src/auth/sessionRevocation.ts";
import { closeDb } from "../../server/src/db/connection.ts";
import { runMigrations } from "../../server/src/db/migrate.ts";
import { findOrCreateAccountByAshatId } from "../../server/src/models/Account.ts";
import { logoutHandler, meHandler } from "../../server/src/routes/auth.ts";
import { GameServer, type SocketLike } from "../../server/src/ws/gameServer.ts";
import { loadZoneData } from "../../server/src/ws/zoneData.ts";
import { issueWsToken, resetWsTokenStore } from "../../server/src/ws/tokenStore.ts";

interface MockRes extends ServerResponse {
  _status: number;
  _body: unknown;
}

function makeRes(): MockRes {
  const res = {
    _status: 0,
    _body: undefined as unknown,
    statusCode: 200,
    setHeader() {
      return res;
    },
    writeHead(status: number) {
      res._status = status;
      res.statusCode = status;
      return res;
    },
    end(body?: string) {
      if (res._status === 0) res._status = res.statusCode;
      res._body = body === undefined ? undefined : JSON.parse(body);
    },
  };
  return res as unknown as MockRes;
}

function makeReq(token?: string): IncomingMessage {
  return {
    method: "GET",
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    url: "/api/auth/me",
  } as IncomingMessage;
}

afterEach(async () => {
  bindLiveSessionDisconnect(() => {});
  resetWsTokenStore();
  await closeDb();
  vi.restoreAllMocks();
});

describe("session revocation", () => {
  it("makes logout reject the same token and close the live socket", async () => {
    await runMigrations();
    const account = await findOrCreateAccountByAshatId({
      ashatUserId: "session-revoke",
      username: "session-revoke",
      displayName: "Session",
      role: "Member",
    });
    const token = await generateAccessToken({
      accountId: account.id,
      ashatUserId: "session-revoke",
      username: "session-revoke",
      role: "Member",
    });

    const before = makeRes();
    await meHandler(makeReq(token), before);
    expect(before._status).toBe(200);

    const socket: SocketLike & { closed: boolean } = {
      closed: false,
      send() {},
      close() {
        this.closed = true;
      },
    };
    const game = new GameServer({
      loadCharacter: async () => ({
        characterId: 1,
        accountId: account.id,
        name: "Pip",
        classKey: "bear-warrior",
        zoneId: "zone-clover-village",
        pos: { x: 10, y: 10 },
        hp: 40,
        maxHp: 40,
        attack: 8,
        defense: 4,
        speed: 150,
        critChance: 0,
        critMultiplier: 1,
      }),
      getZoneData: loadZoneData,
      tickMs: 60_000,
      graceMs: 60_000,
      minMoveIntervalMs: 0,
    });
    game.registerSocket(socket);
    await game.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(account.id, 1) }));
    bindLiveSessionDisconnect((accountId) => {
      game.disconnectAccount(accountId);
    });

    const loggedOut = makeRes();
    await logoutHandler(makeReq(token), loggedOut);
    expect(loggedOut._status).toBe(200);
    expect(socket.closed).toBe(true);

    const payload = await generateAccessToken({
      accountId: account.id,
      ashatUserId: "session-revoke",
      username: "session-revoke",
      role: "Member",
    });
    expect(payload).not.toBe(token);

    const after = makeRes();
    await meHandler(makeReq(token), after);
    expect(after._status).toBe(401);
    expect(after._body).toMatchObject({ error: "SESSION_REVOKED" });
    game.close();
  });

  it("rejects a token that has no session id", async () => {
    await runMigrations();
    const token = await new SignJWT({
      accountId: 1,
      ashatUserId: "no-jti",
      username: "no-jti",
      role: "Member",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(authConfig.jwtSecret));
    const res = makeRes();
    await meHandler(makeReq(token), res);
    expect(res._status).toBe(401);
    expect(res._body).toMatchObject({ error: "SESSION_REVOKED" });
    expect(isSessionRevoked("missing")).toBe(false);
  });
});

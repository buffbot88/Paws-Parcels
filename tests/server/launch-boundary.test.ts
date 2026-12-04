import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/src/config/index.ts", () => ({
  server: { port: 3001, host: "0.0.0.0", nodeEnv: "testing", isDev: true, corsAllowedOrigins: [], debug: false },
  db: { file: ":memory:" },
  auth: { jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x", accessTokenTtlSeconds: 900, refreshTokenTtlSeconds: 604800, bcryptRounds: 4 },
  oidc: { clientId: "test", redirectUri: "http://localhost/callback", scopes: "openid", discoveryUrl: "https://test/.well-known", issuer: "https://test", jwksTtlSeconds: 600 },
  ai: { enabled: false, port: 3101, modelPath: "", mmprojPath: "", idleMs: 600000, warmupTimeoutMs: 90000, requestTimeoutMs: 4000, monsterDecisionIntervalMs: 5000, maxTokensMonster: 40, maxTokensNpc: 160, npcTalkMinIntervalMs: 6000 },
}));

import { GameServer, type SocketLike } from "../../server/src/ws/gameServer.ts";
import { isZoneOpenAtLaunch } from "../../server/src/ws/launchBoundary.ts";
import { loadZoneData } from "../../server/src/ws/zoneData.ts";
import { issueWsToken, resetWsTokenStore } from "../../server/src/ws/tokenStore.ts";

interface FakeSocket extends SocketLike {
  sent: unknown[];
  closed: boolean;
}

function fakeSocket(): FakeSocket {
  return {
    sent: [],
    closed: false,
    send(payload: unknown) {
      this.sent.push(JSON.parse(JSON.stringify(payload)));
    },
    close() {
      this.closed = true;
    },
  };
}

function lastError(socket: FakeSocket): Record<string, unknown> | undefined {
  const errors = (socket.sent as Array<Record<string, unknown>>).filter((message) => message.type === "error");
  return errors[errors.length - 1];
}

function serverFor(savedZone: string) {
  return new GameServer({
    loadCharacter: async (characterId: number) => ({
      characterId,
      accountId: 4,
      name: "Pip",
      classKey: "fox-archer",
      zoneId: savedZone,
      pos: { x: 5, y: 5 },
      hp: 80,
      maxHp: 80,
      attack: 10,
      defense: 4,
      speed: 180,
      critChance: 0,
      critMultiplier: 1,
    }),
    getZoneData: loadZoneData,
    zoneOpen: isZoneOpenAtLaunch,
    getDungeonRun: () => ({ runId: 9, instanceZoneId: "zone-den-of-the-great-boar#run-9" }),
    tickMs: 60_000,
    graceMs: 60_000,
    minMoveIntervalMs: 0,
  });
}

beforeEach(() => {
  resetWsTokenStore();
});

afterEach(() => {
  resetWsTokenStore();
  vi.restoreAllMocks();
});

describe("launch zone gate", () => {
  it("allows only the shared Clover Village zone", () => {
    expect(isZoneOpenAtLaunch("zone-clover-village")).toBe(true);
    expect(isZoneOpenAtLaunch("zone-happy-valley")).toBe(false);
    expect(isZoneOpenAtLaunch("zone-den-of-the-great-boar")).toBe(false);
    expect(isZoneOpenAtLaunch("zone-den-of-the-great-boar#run-9")).toBe(false);
    expect(isZoneOpenAtLaunch("zone-clover-village#run-1")).toBe(false);
    expect(isZoneOpenAtLaunch("zone-den-of-the-great-boar#run-01")).toBe(false);
  });

  it("rejects a join into Happy Valley or a Den run", async () => {
    const server = serverFor("zone-clover-village");
    const socket = fakeSocket();
    server.registerSocket(socket);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(4, 20) }));
    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-clover-village" }));
    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-happy-valley" }));
    expect(lastError(socket)).toMatchObject({ code: "ZONE_CLOSED", requestType: "join_zone" });

    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-den-of-the-great-boar#run-9" }));
    expect(lastError(socket)).toMatchObject({ code: "ZONE_CLOSED", requestType: "join_zone" });
    server.close();
  });

  it("brings a courier saved in a closed zone back to Clover Village", async () => {
    const server = serverFor("zone-happy-valley");
    const socket = fakeSocket();
    server.registerSocket(socket);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(4, 21) }));
    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-clover-village" }));
    const state = (socket.sent as Array<Record<string, unknown>>).find((message) => message.type === "zone_state");
    expect(state).toMatchObject({ zoneId: "zone-clover-village" });
    expect(lastError(socket)).toBeUndefined();
    server.close();
  });
});

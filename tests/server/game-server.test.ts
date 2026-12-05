import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The game server imports the logger which pulls in config — mock it before
// importing anything so server tests never need server_config.json.
vi.mock("../../server/src/config/index.ts", () => ({
  server: {
    port: 3001,
    host: "0.0.0.0",
    nodeEnv: "testing",
    isDev: true,
    corsAllowedOrigins: ["http://localhost:5173"],
    debug: false,
  },
  db: {
    file: ":memory:",
  },
  auth: {
    jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x",
    accessTokenTtlSeconds: 900,
    refreshTokenTtlSeconds: 604800,
    bcryptRounds: 4,
  },
  oidc: {
    clientId: "paws-and-parcels",
    redirectUri: "http://localhost:5173/oidc-callback.html",
    scopes: "openid profile",
    discoveryUrl: "https://ashat.test/api/oauth/.well-known/openid-configuration",
    issuer: "https://ashat.test/api/oauth",
    jwksTtlSeconds: 600,
  },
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

import type { ZoneData } from "../../server/src/ws/zoneData.ts";
import { GameServer, type SocketLike } from "../../server/src/ws/gameServer.ts";
import type { EquipmentMutationResult } from "../../server/src/models/Equipment.ts";
import {
  resetWsTokenStore,
  issueWsToken,
} from "../../server/src/ws/tokenStore.ts";

/** A 5x5 open field with a wall column at x=3 for collision tests. */
const TEST_ZONE: ZoneData = {
  zoneId: "zone-test",
  width: 5,
  height: 5,
  spawn: { x: 2, y: 2 },
  isWalkable: (x, y) =>
    x >= 0 && y >= 0 && x < 5 && y < 5 && x !== 3, // wall at x=3
  monsterSpawns: [],
  maxPlayers: 32,
  transitions: [],
};

const CHARACTERS = new Map<number, { accountId: number; name: string; classKey: string }>([
  [10, { accountId: 7, name: "Maple", classKey: "bear-warrior" }],
  [11, { accountId: 8, name: "Birch", classKey: "fox-archer" }],
]);

interface FakeSocket extends SocketLike {
  sent: unknown[];
  closed: boolean;
}

function fakeSocket(): FakeSocket {
  const s: FakeSocket = {
    sent: [],
    closed: false,
    send(payload: unknown) {
      this.sent.push(JSON.parse(JSON.stringify(payload)));
    },
    close() {
      this.closed = true;
    },
  };
  return s;
}

function makeServer(overrides: {
  loadCharacter?: GameServer["deps"]["loadCharacter"];
  persistPosition?: GameServer["deps"]["persistPosition"];
  persistHp?: GameServer["deps"]["persistHp"];
  graceMs?: number;
  persistIntervalMs?: number;
} = {}) {
  const deps = {
    loadCharacter: async (id: number) => {
      const c = CHARACTERS.get(id);
      if (c === undefined) return null;
      return {
        characterId: id,
        accountId: c.accountId,
        name: c.name,
        classKey: c.classKey,
        zoneId: TEST_ZONE.zoneId,
        pos: { x: 1, y: 1 },
      };
    },
    getZoneData: (zoneId: string) =>
      zoneId === TEST_ZONE.zoneId ? TEST_ZONE : null,
    persistPosition: overrides.persistPosition ?? (async () => {}),
    tickMs: 1000, // tests call runTick() directly
    graceMs: overrides.graceMs ?? 60_000,
    minMoveIntervalMs: 0, // disable the speed cap in routing tests
    ...overrides,
  };
  const server = new GameServer(deps as unknown as ConstructorParameters<typeof GameServer>[0]);
  return server;
}

/** Authenticate a fake socket as a character and join the test zone. */
async function connectAndJoin(
  server: GameServer,
  socket: FakeSocket,
  characterId = 10,
  zoneId = TEST_ZONE.zoneId,
): Promise<void> {
  server.registerSocket(socket);
  const char = CHARACTERS.get(characterId);
  if (char === undefined) throw new Error(`unknown test character ${characterId}`);
  const token = issueWsToken(char.accountId, characterId);
  await server.onMessage(socket, JSON.stringify({ type: "authenticate", token }));
  await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId }));
}

function messages(socket: FakeSocket): Array<Record<string, unknown>> {
  return socket.sent as Array<Record<string, unknown>>;
}

function lastOfType(socket: FakeSocket, type: string): Record<string, unknown> | undefined {
  const msgs = messages(socket).filter((m) => m.type === type);
  return msgs[msgs.length - 1];
}

beforeEach(() => {
  resetWsTokenStore();
});

afterEach(() => {
  resetWsTokenStore();
  vi.restoreAllMocks();
});

describe("GameServer", () => {
  it("rejects authenticate with a missing token", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate" }));
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("rejects authenticate with an unknown/used token", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token: "bogus" }));
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("authenticates a valid token and replies with `authenticated`", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    const token = issueWsToken(7, 10);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token }));
    expect(lastOfType(socket, "authenticated")).toMatchObject({
      accountId: 7,
      characterId: 10,
      zoneId: "zone-test",
    });
  });

  it("does not complete a pending handshake after account disconnect", async () => {
    const character = {
      characterId: 10, accountId: 7, name: "Maple", classKey: "bear-warrior",
      zoneId: TEST_ZONE.zoneId, pos: { x: 1, y: 1 }, hp: 40, maxHp: 40,
      attack: 8, defense: 4, speed: 150, critChance: 0, critMultiplier: 1,
    };
    let release!: (value: typeof character) => void;
    const server = makeServer({ loadCharacter: () => new Promise((resolve) => { release = resolve; }) });
    const socket = fakeSocket();
    server.registerSocket(socket);
    const pending = server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(7, 10) }));
    const disconnected = server.disconnectAccount(7);
    release(character);
    await pending;
    expect(disconnected).toBe(1);
    expect(socket.closed).toBe(true);
    expect(lastOfType(socket, "authenticated")).toBeUndefined();
    expect(server.onlineCount()).toBe(0);
  });

  it("does not authenticate a socket closed while its character loads", async () => {
    const character = {
      characterId: 10, accountId: 7, name: "Maple", classKey: "bear-warrior",
      zoneId: TEST_ZONE.zoneId, pos: { x: 1, y: 1 }, hp: 40, maxHp: 40,
      attack: 8, defense: 4, speed: 150, critChance: 0, critMultiplier: 1,
    };
    let release!: (value: typeof character) => void;
    const server = makeServer({ loadCharacter: () => new Promise((resolve) => { release = resolve; }) });
    const socket = fakeSocket();
    server.registerSocket(socket);
    const pending = server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(7, 10) }));
    server.onClose(socket);
    release(character);
    await pending;
    expect(lastOfType(socket, "authenticated")).toBeUndefined();
    expect(server.onlineCount()).toBe(0);
  });

  it("does not authenticate a rate-limited socket before its close event", async () => {
    const character = {
      characterId: 10, accountId: 7, name: "Maple", classKey: "bear-warrior",
      zoneId: TEST_ZONE.zoneId, pos: { x: 1, y: 1 }, hp: 40, maxHp: 40,
      attack: 8, defense: 4, speed: 150, critChance: 0, critMultiplier: 1,
    };
    let release!: (value: typeof character) => void;
    const server = makeServer({ loadCharacter: () => new Promise((resolve) => { release = resolve; }) });
    const socket = fakeSocket();
    server.registerSocket(socket);
    const pending = server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(7, 10) }));
    for (let i = 0; i < 60; i += 1) await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-test" }));
    expect(socket.closed).toBe(true);
    release(character);
    await pending;
    expect(lastOfType(socket, "authenticated")).toBeUndefined();
    expect(server.onlineCount()).toBe(0);
  });

  it("disconnects a pending handshake when its character is kicked", async () => {
    const character = {
      characterId: 10, accountId: 7, name: "Maple", classKey: "bear-warrior",
      zoneId: TEST_ZONE.zoneId, pos: { x: 1, y: 1 }, hp: 40, maxHp: 40,
      attack: 8, defense: 4, speed: 150, critChance: 0, critMultiplier: 1,
    };
    let release!: (value: typeof character) => void;
    const server = makeServer({ loadCharacter: () => new Promise((resolve) => { release = resolve; }) });
    const socket = fakeSocket();
    server.registerSocket(socket);
    const pending = server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(7, 10) }));
    const count = server.disconnectCharacter(10);
    release(character);
    await pending;
    expect(count).toBe(1);
    expect(socket.closed).toBe(true);
    expect(lastOfType(socket, "authenticated")).toBeUndefined();
  });

  it("continues closing other account sockets when a pending socket close fails", async () => {
    const character = {
      characterId: 10, accountId: 7, name: "Maple", classKey: "bear-warrior",
      zoneId: TEST_ZONE.zoneId, pos: { x: 1, y: 1 }, hp: 40, maxHp: 40,
      attack: 8, defense: 4, speed: 150, critChance: 0, critMultiplier: 1,
    };
    let release!: (value: typeof character) => void;
    let loadCount = 0;
    const server = makeServer({ loadCharacter: () => ++loadCount === 1
      ? new Promise((resolve) => { release = resolve; }) : Promise.resolve(character) });
    const pendingSocket = fakeSocket();
    let closeCount = 0;
    pendingSocket.close = () => { if (++closeCount === 1) throw new Error("close failed"); pendingSocket.closed = true; };
    server.registerSocket(pendingSocket);
    const pending = server.onMessage(pendingSocket, JSON.stringify({ type: "authenticate", token: issueWsToken(7, 10) }));
    const liveSocket = fakeSocket();
    server.registerSocket(liveSocket);
    await server.onMessage(liveSocket, JSON.stringify({ type: "authenticate", token: issueWsToken(7, 10) }));
    expect(lastOfType(liveSocket, "authenticated")).toBeDefined();
    expect(() => server.disconnectAccount(7)).toThrow();
    expect(liveSocket.closed).toBe(true);
    release(character);
    await pending;
    expect(lastOfType(pendingSocket, "authenticated")).toBeUndefined();
    expect(server.onlineCount()).toBe(0);
    expect(server.disconnectAccount(7)).toBe(1);
    expect(pendingSocket.closed).toBe(true);
  });

  it("keeps the replacement player connected when the old rate-limited socket closes late", async () => {
    const server = makeServer();
    const oldSocket = fakeSocket();
    await connectAndJoin(server, oldSocket);
    for (let i = 0; i < 59; i += 1) await server.onMessage(oldSocket, JSON.stringify({ type: "join_zone", zoneId: "zone-test" }));
    expect(oldSocket.closed).toBe(true);
    const replacement = fakeSocket();
    await connectAndJoin(server, replacement);
    expect(server.zonePlayerCounts()).toEqual({ "zone-test": 1 });
    server.onClose(oldSocket);
    expect(server.zonePlayerCounts()).toEqual({ "zone-test": 1 });
    server.close();
  });

  it("keeps a failed kick retryable when the same character reconnects", async () => {
    const server = makeServer();
    const oldSocket = fakeSocket();
    let closeAttempts = 0;
    oldSocket.close = () => { if (++closeAttempts <= 2) throw new Error("close failed"); oldSocket.closed = true; };
    await connectAndJoin(server, oldSocket);
    expect(() => server.disconnectCharacter(10)).toThrow();
    const newSocket = fakeSocket();
    server.registerSocket(newSocket);
    await server.onMessage(newSocket, JSON.stringify({ type: "authenticate", token: issueWsToken(7, 10) }));
    expect(lastOfType(newSocket, "authenticated")).toMatchObject({ accountId: 7, characterId: 10 });
    expect(() => server.disconnectCharacter(10)).toThrow();
    expect(newSocket.closed).toBe(true);
    expect(server.disconnectCharacter(10)).toBe(1);
    expect(oldSocket.closed).toBe(true);
  });

  it("removes all logged-out players if another socket fails to receive a broadcast", async () => {
    const character = {
      name: "Courier", classKey: "bear-warrior", zoneId: TEST_ZONE.zoneId, pos: { x: 1, y: 1 },
      hp: 40, maxHp: 40, attack: 8, defense: 4, speed: 150, critChance: 0, critMultiplier: 1,
    };
    const server = makeServer({ loadCharacter: async (id) => ({ ...character, characterId: id, accountId: id === 12 ? 8 : 7 }) });
    const first = fakeSocket();
    const second = fakeSocket();
    const other = fakeSocket();
    for (const [socket, accountId, characterId] of [[first, 7, 10], [second, 7, 11], [other, 8, 12]] as const) {
      server.registerSocket(socket);
      await server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(accountId, characterId) }));
      await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-test" }));
    }
    expect(server.zonePlayerCounts()).toEqual({ "zone-test": 3 });
    const send = other.send.bind(other);
    other.send = (payload: unknown) => {
      if ((payload as { type?: string }).type === "player_left") throw new Error("peer write failed");
      send(payload);
    };
    expect(server.disconnectAccount(7)).toBe(2);
    expect(first.closed).toBe(true);
    expect(second.closed).toBe(true);
    expect(server.zonePlayerCounts()).toEqual({ "zone-test": 1 });
  });

  it("does not allow a second account to race an in-progress handshake", async () => {
    const character = {
      characterId: 10, accountId: 7, name: "Maple", classKey: "bear-warrior",
      zoneId: TEST_ZONE.zoneId, pos: { x: 1, y: 1 }, hp: 40, maxHp: 40,
      attack: 8, defense: 4, speed: 150, critChance: 0, critMultiplier: 1,
    };
    let release!: (value: typeof character) => void;
    const server = makeServer({ loadCharacter: (id) => id === 10
      ? new Promise((resolve) => { release = resolve; })
      : Promise.resolve({ ...character, characterId: 11, accountId: 8 }) });
    const socket = fakeSocket();
    server.registerSocket(socket);
    const pending = server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(7, 10) }));
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(8, 11) }));
    release(character);
    await pending;
    expect(lastOfType(socket, "authenticated")).toMatchObject({ accountId: 7, characterId: 10 });
    expect(messages(socket).filter((message) => message.type === "authenticated")).toHaveLength(1);
  });

  it("rejects other messages before authentication", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-test" }));
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "NOT_AUTHENTICATED" });
  });

  it("joins a zone and receives zone_state with the player listed", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    const state = lastOfType(socket, "zone_state");
    expect(state).toMatchObject({ zoneId: "zone-test" });
    expect((state as { players: unknown[] }).players).toHaveLength(1);
  });

  it("rejects joining an unknown zone", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    const token = issueWsToken(7, 10);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token }));
    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-nope" }));
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "ZONE_NOT_FOUND" });
  });

  it("keeps two distinct authenticated characters together in one shared zone", async () => {
    const server = makeServer();
    const a = fakeSocket();
    const b = fakeSocket();
    await connectAndJoin(server, a, 10, TEST_ZONE.zoneId);
    await connectAndJoin(server, b, 11, TEST_ZONE.zoneId);

    expect(lastOfType(a, "player_joined")).toMatchObject({
      characterId: 11,
      name: "Birch",
    });
    const bState = lastOfType(b, "zone_state") as { zoneId: string; players: Array<{ characterId: number }> };
    expect(bState.zoneId).toBe(TEST_ZONE.zoneId);
    expect(bState.players.map((player) => player.characterId).sort()).toEqual([10, 11]);

    server.runTick();
    expect((lastOfType(a, "player_snapshot") as { players: unknown[] }).players).toHaveLength(2);
    expect((lastOfType(b, "player_snapshot") as { players: unknown[] }).players).toHaveLength(2);
  });

  it("moves a player when the move_intent is valid and broadcasts via snapshot", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);

    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    server.runTick();
    const snap = lastOfType(socket, "player_snapshot");
    const players = (snap as { players: Array<{ characterId: number; pos: { x: number; y: number } }> }).players;
    expect(players[0].pos).toEqual({ x: 2, y: 1 });
  });

  it("rejects a move into a wall with MOVE_COLLISION", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);

    // From (1,1) walking east twice would cross x=3 — first to x=2 (ok),
    // then to x=3 (wall).
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    server.runTick();
    const snap = lastOfType(socket, "player_snapshot");
    const players = (snap as { players: Array<{ characterId: number; pos: { x: number; y: number } }> }).players;
    expect(players[0].pos).toEqual({ x: 2, y: 1 });
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "MOVE_COLLISION" });
  });

  it("rejects a diagonal move with INVALID_DIRECTION", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 1 }));
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "INVALID_DIRECTION" });
  });

  it("requires join_zone before move_intent", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    const token = issueWsToken(7, 10);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token }));
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "NOT_IN_ZONE" });
  });

  it("broadcasts player_left on leave_zone", async () => {
    const server = makeServer();
    const a = fakeSocket();
    const b = fakeSocket();
    await connectAndJoin(server, a, 10);
    await connectAndJoin(server, b, 11);
    await server.onMessage(a, JSON.stringify({ type: "leave_zone" }));
    expect(lastOfType(b, "player_left")).toMatchObject({ characterId: 10 });
  });

  it("broadcasts chat only to connected players in the same zone", async () => {
    const server = makeServer();
    const a = fakeSocket();
    const b = fakeSocket();
    await connectAndJoin(server, a, 10);
    await connectAndJoin(server, b, 11);

    await server.onMessage(a, JSON.stringify({ type: "zone_chat", text: "  Hello, village!  " }));
    expect(lastOfType(a, "zone_chat")).toMatchObject({ characterId: 10, name: "Maple", text: "Hello, village!" });
    expect(lastOfType(b, "zone_chat")).toMatchObject({ characterId: 10, text: "Hello, village!" });

    await server.onMessage(a, JSON.stringify({ type: "zone_chat", text: "too soon" }));
    expect(lastOfType(a, "error")).toMatchObject({ code: "CHAT_RATE_LIMIT" });
  });

  it("keeps a disconnected player in the zone during the grace window, then removes", async () => {
    vi.useFakeTimers();
    try {
      const server = makeServer({ graceMs: 60_000 });
      const a = fakeSocket();
      const b = fakeSocket();
      await connectAndJoin(server, a, 10);
      await connectAndJoin(server, b, 11);

      server.onClose(a);
      // Still tracked (invisible) during grace.
      expect(server["zones"].get("zone-test", 10)).not.toBeNull();

      vi.advanceTimersByTime(60_001);
      await Promise.resolve();
      expect(server["zones"].get("zone-test", 10)).toBeNull();
      expect(lastOfType(b, "player_left")).toMatchObject({ characterId: 10 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores a reconnecting player within the grace window", async () => {
    vi.useFakeTimers();
    try {
      const server = makeServer({ graceMs: 60_000 });
      const a = fakeSocket();
      const b = fakeSocket();
      await connectAndJoin(server, a, 10);
      await connectAndJoin(server, b, 11);

      server.onClose(a);
      vi.advanceTimersByTime(30_000); // inside grace

      // Reconnect on a new socket: authenticate + join the same zone.
      const c = fakeSocket();
      await connectAndJoin(server, c, 10);
      expect(server["zones"].get("zone-test", 10)?.connected).toBe(true);

      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
      // The reconnected player must NOT be removed after the old grace timer.
      expect(server["zones"].get("zone-test", 10)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("persists the position when a player leaves the zone", async () => {
    const persistPosition = vi.fn(async () => {});
    const server = makeServer({ persistPosition });
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    await server.onMessage(socket, JSON.stringify({ type: "leave_zone" }));
    expect(persistPosition).toHaveBeenCalledWith(10, "zone-test", { x: 2, y: 1 });
  });

  it("periodically persists a moving player's position, throttled by the interval", async () => {
    vi.useFakeTimers();
    try {
      const persistPosition = vi.fn(async () => {});
      const server = makeServer({ persistPosition, persistIntervalMs: 10_000 });
      const socket = fakeSocket();
      await connectAndJoin(server, socket);
      await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));

      // Interval not yet elapsed → no write yet.
      server.runTick();
      expect(persistPosition).not.toHaveBeenCalled();

      // Interval elapsed with a dirty position → persisted exactly once.
      vi.advanceTimersByTime(10_001);
      server.runTick();
      expect(persistPosition).toHaveBeenCalledWith(10, "zone-test", { x: 2, y: 1 });
      expect(persistPosition).toHaveBeenCalledTimes(1);

      // Dirty clears only after the write settles (never before the resolve) —
      // flush the microtask chain so the flag reflects the resolved write.
      await vi.advanceTimersByTimeAsync(0);
      expect(server["zones"].get("zone-test", 10)?.dirty).toBe(false);

      // Another interval with no movement → dirty is false, no extra write.
      vi.advanceTimersByTime(10_001);
      server.runTick();
      expect(persistPosition).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not periodically persist a player who never moved", async () => {
    vi.useFakeTimers();
    try {
      const persistPosition = vi.fn(async () => {});
      const server = makeServer({ persistPosition, persistIntervalMs: 10_000 });
      const socket = fakeSocket();
      await connectAndJoin(server, socket);

      vi.advanceTimersByTime(60_000);
      server.runTick();
      expect(persistPosition).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("responds to unknown message types with an error", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    await server.onMessage(socket, JSON.stringify({ type: "dance" }));
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "INVALID_MESSAGE" });
  });

  it("wraps handler exceptions in an INTERNAL_ERROR message", async () => {
    const server = makeServer({
      loadCharacter: async () => {
        throw new Error("db down");
      },
    });
    const socket = fakeSocket();
    server.registerSocket(socket);
    const token = issueWsToken(7, 10);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token }));
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({
      code: "INTERNAL_ERROR",
      requestType: "authenticate",
    });
  });

  it("closes a connection that exceeds the per-window message budget", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    const limit = 60;
    for (let i = 0; i < limit; i++) {
      await server.onMessage(socket, JSON.stringify({ type: "unknown", n: i }));
    }
    expect(socket.closed).toBe(false);
    await server.onMessage(socket, JSON.stringify({ type: "unknown" }));
    expect(socket.closed).toBe(true);
    expect(lastOfType(socket, "error")).toMatchObject({ code: "RATE_LIMITED" });
  });

  it("closes a connection after repeated authenticate failures", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    for (let i = 0; i < 5; i++) {
      await server.onMessage(socket, JSON.stringify({ type: "authenticate", token: "bogus" }));
    }
    expect(socket.closed).toBe(true);
    expect(lastOfType(socket, "error")).toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("does not stack a second tick while one is already running", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    // Force the tick to still be "running" when re-entered.
    server["tickRunning"] = true;
    server.runTick();
    expect(lastOfType(socket, "player_snapshot")).toBeUndefined();
    server["tickRunning"] = false;
    server.runTick();
    expect(lastOfType(socket, "player_snapshot")).toBeDefined();
  });

  it("logs and survives a tick that throws", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    vi.spyOn(server["zones"], "snapshot").mockImplementationOnce(() => {
      throw new Error("SQLITE_BUSY");
    });
    expect(() => server.runTick()).not.toThrow();
    server.runTick();
    expect(lastOfType(socket, "player_snapshot")).toBeDefined();
  });

  it("rejects a join to a zone the current zone is not connected to", async () => {
    const server = makeServer();
    const far = { ...TEST_ZONE, zoneId: "zone-far", transitions: [] };
    server["deps"] = {
      ...server["deps"],
      getZoneData: (zoneId: string) =>
        zoneId === TEST_ZONE.zoneId ? TEST_ZONE : zoneId === far.zoneId ? far : null,
    };
    const socket = fakeSocket();
    server.registerSocket(socket);
    const token = issueWsToken(7, 10);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token }));
    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-far" }));
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "ZONE_UNREACHABLE", requestType: "join_zone" });
    expect(lastOfType(socket, "zone_state")).toBeUndefined();
  });

  /** zone-test with a transition at `at` into zone-next (arrival spawn (4,4)). */
  function withNextZone(server: GameServer, at: { x: number; y: number }, nextOverrides: Partial<ZoneData> = {}): void {
    const next = { ...TEST_ZONE, zoneId: "zone-next", transitions: [], ...nextOverrides };
    const current = {
      ...TEST_ZONE,
      transitions: [{ ...at, toZone: "zone-next", spawn: { x: 4, y: 4 } }],
    };
    server["deps"] = {
      ...server["deps"],
      getZoneData: (zoneId: string) =>
        zoneId === TEST_ZONE.zoneId ? current : zoneId === next.zoneId ? next : null,
    };
  }

  it("allows a join from a transition tile and arrives at the transition's spawn", async () => {
    const server = makeServer();
    // The saved position (1,1) is adjacent to the transition at (1,2).
    withNextZone(server, { x: 1, y: 2 });
    const socket = fakeSocket();
    await connectAndJoin(server, socket, 10, "zone-next");
    expect(lastOfType(socket, "error")).toBeUndefined();
    expect(lastOfType(socket, "zone_state")).toMatchObject({
      zoneId: "zone-next",
      players: [{ characterId: 10, pos: { x: 4, y: 4 } }],
    });
  });

  it("rejects a cross-zone join when the player is not on a transition", async () => {
    const server = makeServer();
    withNextZone(server, { x: 8, y: 8 }); // beyond transition reach of (1,1)
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-next" }));
    expect(lastOfType(socket, "error")).toMatchObject({ code: "ZONE_UNREACHABLE", requestType: "join_zone" });
    expect(server["zones"].get("zone-test", 10)?.connected).toBe(true);
  });

  it("does not let leave_zone bypass the transition check", async () => {
    const server = makeServer();
    withNextZone(server, { x: 8, y: 8 }); // beyond transition reach of (1,1)
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    await server.onMessage(socket, JSON.stringify({ type: "leave_zone" }));
    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-next" }));
    expect(lastOfType(socket, "error")).toMatchObject({ code: "ZONE_UNREACHABLE" });
    expect(server["zones"].get("zone-next", 10)).toBeNull();
  });

  it("keeps the player in their zone when the target zone is full", async () => {
    const server = makeServer();
    withNextZone(server, { x: 1, y: 1 }, { maxPlayers: 1 });
    const a = fakeSocket();
    const b = fakeSocket();
    await connectAndJoin(server, b, 11);
    await server.onMessage(b, JSON.stringify({ type: "join_zone", zoneId: "zone-next" }));
    await connectAndJoin(server, a, 10);
    await server.onMessage(a, JSON.stringify({ type: "join_zone", zoneId: "zone-next" }));
    expect(lastOfType(a, "error")).toMatchObject({ code: "ZONE_FULL" });
    expect(server["zones"].get("zone-test", 10)?.connected).toBe(true);
  });

  it("persists HP when a player leaves the zone", async () => {
    const persistHp = vi.fn(async () => {});
    const server = makeServer({ persistHp });
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    Object.assign(server["zones"].get("zone-test", 10)!, { hp: 42, maxHp: 100 });
    await server.onMessage(socket, JSON.stringify({ type: "leave_zone" }));
    expect(persistHp).toHaveBeenCalledWith(10, 42, 100);
  });

  it("rejects a second authenticate on an already-authenticated socket", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket, 10);
    const token = issueWsToken(8, 11);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token }));
    expect(lastOfType(socket, "error")).toMatchObject({ code: "ALREADY_AUTHENTICATED", requestType: "authenticate" });
    expect(messages(socket).filter((m) => m.type === "authenticated")).toHaveLength(1);
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    expect(server["zones"].get("zone-test", 10)?.pos).toEqual({ x: 2, y: 1 });
  });

  it("expires a stale session when the same character re-authenticates", async () => {
    const server = makeServer();
    const stale = fakeSocket();
    const fresh = fakeSocket();
    await connectAndJoin(server, stale, 10);

    // The old socket is half-open from the server's perspective (its close
    // event never arrived) when the client reconnects on a new socket.
    await connectAndJoin(server, fresh, 10);
    expect(stale.closed).toBe(true); // stale session was expired

    // The stale socket's late close event must not yank the live player.
    server.onClose(stale);
    expect(server["zones"].get("zone-test", 10)?.connected).toBe(true);

    // The fresh session owns the character and still gets snapshots.
    server.runTick();
    expect(lastOfType(fresh, "player_snapshot")).toBeDefined();
  });

  it("keeps the live player connected when the expired socket closes later", async () => {
    const server = makeServer();
    const a = fakeSocket();
    const b = fakeSocket();
    await connectAndJoin(server, a, 10);
    await connectAndJoin(server, b, 10); // expires a

    server.onClose(a);
    // The grace restore in b's join already reconnected the player; the
    // expired socket's close must not start a fresh grace window.
    expect(server["zones"].get("zone-test", 10)?.connected).toBe(true);
    expect(lastOfType(b, "player_snapshot")).toBeUndefined();
    server.runTick();
    expect(lastOfType(b, "player_snapshot")).toBeDefined();
  });

  it("rejects joining a zone that is at max_players with ZONE_FULL", async () => {
    const server = makeServer();
    const zone = server["deps"].getZoneData("zone-test") as ZoneData;
    // Shrink capacity for the test: two characters exist, cap at one.
    server["deps"] = {
      ...server["deps"],
      getZoneData: (zoneId: string) =>
        zoneId === TEST_ZONE.zoneId ? { ...zone, maxPlayers: 1 } : null,
    };
    const a = fakeSocket();
    const b = fakeSocket();
    await connectAndJoin(server, a, 10);
    await connectAndJoin(server, b, 11);
    expect(lastOfType(b, "error")).toMatchObject({
      code: "ZONE_FULL",
      requestType: "join_zone",
    });
    expect(lastOfType(b, "zone_state")).toBeUndefined();
  });
});

describe("GameServer — Phase 3 combat", () => {
  const BOAR_DEF = {
    id: 1,
    key: "monster-wild-boar",
    display_name: "Wild Boar",
    zone_id: 2,
    family_id: "happy-valley",
    level_min: 2,
    level_max: 3,
    max_hp: 55,
    attack: 9,
    defense: 6,
    speed: 120,
    aggro_behavior: "aggro" as const,
    attack_behavior: "melee" as const,
    abilities: [],
    loot_table: [{ key: "item-boar-hide", chance: 1, quantity: 1 }],
    respawn_seconds: 30,
    experience_reward: 20,
  };

  /** A combat zone: 7x7 open with a boar spawn at (4,4). */
  const COMBAT_ZONE: ZoneData = {
    zoneId: "zone-combat",
    width: 7,
    height: 7,
    spawn: { x: 3, y: 3 },
    isWalkable: () => true,
    monsterSpawns: [{ id: "spawn-boar", key: "monster-wild-boar", x: 4, y: 4 }],
    maxPlayers: 32,
    transitions: [],
  };

  function makeCombatServer(overrides: {
    grantXp?: GameServer["deps"]["grantXp"];
    grantInventory?: GameServer["deps"]["grantInventory"];
    persistHp?: GameServer["deps"]["persistHp"];
  } = {}) {
    const deps = {
      loadCharacter: async (id: number) => {
        const c = CHARACTERS.get(id);
        if (c === undefined) return null;
        return {
          characterId: id,
          accountId: c.accountId,
          name: c.name,
          classKey: c.classKey,
          zoneId: COMBAT_ZONE.zoneId,
          pos: { x: 1, y: 1 },
          hp: 100,
          maxHp: 100,
          attack: 20,
          defense: 5,
          speed: 150,
          critChance: 100,
          critMultiplier: 2.0,
        };
      },
      getZoneData: (zoneId: string) =>
        zoneId === COMBAT_ZONE.zoneId || zoneId === "zone-clover-village"
          ? COMBAT_ZONE
          : null,
      getMonsterDefinitions: async () => [BOAR_DEF],
      persistPosition: async () => {},
      grantXp: overrides.grantXp ?? (async () => null),
      grantInventory: overrides.grantInventory ?? (async () => {}),
      persistHp: overrides.persistHp ?? (async () => {}),
      tickMs: 1000,
      graceMs: 60_000,
      minMoveIntervalMs: 0,
    };
    return new GameServer(
      deps as unknown as ConstructorParameters<typeof GameServer>[0],
    );
  }

  async function joinCombat(
    server: GameServer,
    socket: FakeSocket,
    characterId = 10,
  ): Promise<void> {
    server.registerSocket(socket);
    const char = CHARACTERS.get(characterId);
    if (char === undefined) throw new Error(`unknown test character ${characterId}`);
    const token = issueWsToken(char.accountId, characterId);
    await server.onMessage(socket, JSON.stringify({ type: "authenticate", token }));
    await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: "zone-combat" }));
  }

  it("includes seeded monsters in zone_state", async () => {
    const server = makeCombatServer();
    const socket = fakeSocket();
    await joinCombat(server, socket);
    const state = lastOfType(socket, "zone_state");
    const monsters = (state as { monsters: unknown[] }).monsters;
    expect(monsters).toHaveLength(1);
    expect((monsters[0] as { id: string }).id).toBe("spawn-boar");
  });

  it("rejects an attack on an unknown monster", async () => {
    const server = makeCombatServer();
    const socket = fakeSocket();
    await joinCombat(server, socket);
    await server.onMessage(
      socket,
      JSON.stringify({ type: "attack", targetEntityId: "spawn-nope" }),
    );
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "INVALID_TARGET" });
  });

  it("attacks a monster in range and broadcasts a combat_event with damage", async () => {
    const server = makeCombatServer();
    const socket = fakeSocket();
    // Birch is a fox-archer (range 5) — the boar at (4,4) is 3 tiles away.
    await joinCombat(server, socket, 11);
    await server.onMessage(
      socket,
      JSON.stringify({ type: "attack", targetEntityId: "spawn-boar" }),
    );
    const ev = lastOfType(socket, "combat_event");
    expect(ev).toMatchObject({
      instigatorId: 11,
      targetId: "spawn-boar",
      ability: "basic_attack",
    });
    // Archer attack 20 - boar defense 6 = 14; crit x2 = 28 (critChance 100).
    expect((ev as { damage: number }).damage).toBe(28);
    expect((ev as { targetHp: number }).targetHp).toBe(55 - 28);
  });

  it("rejects an attack outside the class's range", async () => {
    const server = makeCombatServer();
    const socket = fakeSocket();
    // Maple is a bear-warrior (melee, range 1); the boar is 3 tiles away.
    await joinCombat(server, socket, 10);
    await server.onMessage(
      socket,
      JSON.stringify({ type: "attack", targetEntityId: "spawn-boar" }),
    );
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({ code: "OUT_OF_RANGE" });
  });

  it("a lethal hit marks the monster defeated, rolls loot, and grants XP", async () => {
    vi.useFakeTimers();
    try {
      const grantXp = vi.fn(async () => null);
      const grantInventory = vi.fn(async () => {});
      const server = makeCombatServer({ grantXp, grantInventory });
      const socket = fakeSocket();
      await joinCombat(server, socket, 11); // archer, range 5

      // Archer attack 20 - defense 6 = 14; crit x2 = 28 per hit. Two hits kill
      // the 55hp boar — but the 2s archer cooldown requires time between them.
      await server.onMessage(
        socket,
        JSON.stringify({ type: "attack", targetEntityId: "spawn-boar" }),
      );
      vi.setSystemTime(Date.now() + 2500);
      await server.onMessage(
        socket,
        JSON.stringify({ type: "attack", targetEntityId: "spawn-boar" }),
      );
      const ev = lastOfType(socket, "combat_event");
      expect(ev).toMatchObject({ outcome: "defeated" });
      expect(lastOfType(socket, "loot_received")).toMatchObject({
        sourceId: "spawn-boar",
      });
      expect(grantXp).toHaveBeenCalledWith(11, 20);
      expect(grantInventory).toHaveBeenCalledWith(11, [{ itemKey: "item-boar-hide", quantity: 1 }]);
    } finally {
      vi.useRealTimers();
    }
  });

  /** Two archer hits (28 each) kill the 55hp boar; waits out the 2s cooldown. */
  async function killBoar(server: GameServer, socket: FakeSocket): Promise<void> {
    await server.onMessage(socket, JSON.stringify({ type: "attack", targetEntityId: "spawn-boar" }));
    vi.setSystemTime(Date.now() + 2500);
    await server.onMessage(socket, JSON.stringify({ type: "attack", targetEntityId: "spawn-boar" }));
    await vi.advanceTimersByTimeAsync(0);
  }

  it("sends loot only to the killer, followed by inventory_updated", async () => {
    vi.useFakeTimers();
    try {
      const server = makeCombatServer();
      server["deps"].getInventoryState = () => ({ slotCount: 12, stamps: 0, items: [], equipment: [], stats: {} } as never);
      const killer = fakeSocket();
      const bystander = fakeSocket();
      await joinCombat(server, killer, 11);
      await joinCombat(server, bystander, 10);
      await killBoar(server, killer);
      expect(lastOfType(killer, "loot_received")).toMatchObject({ sourceId: "spawn-boar" });
      const types = messages(killer).map((m) => m.type);
      expect(types.lastIndexOf("inventory_updated")).toBeGreaterThan(types.lastIndexOf("loot_received"));
      expect(lastOfType(bystander, "loot_received")).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends xp_gained with the grant's progression only to the killer", async () => {
    vi.useFakeTimers();
    try {
      const progression = {
        level: 2, previousLevel: 1, levelsGained: 1, experience: 120,
        skillPoints: 2, courierRank: "Trainee", rankPromotion: null,
      };
      const server = makeCombatServer({ grantXp: async () => progression });
      const killer = fakeSocket();
      const bystander = fakeSocket();
      await joinCombat(server, killer, 11);
      await joinCombat(server, bystander, 10);
      await killBoar(server, killer);
      expect(lastOfType(killer, "xp_gained")).toEqual({ type: "xp_gained", xp: 20, progression });
      expect(lastOfType(bystander, "xp_gained")).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends no xp_gained when the XP grant finds no character", async () => {
    vi.useFakeTimers();
    try {
      const server = makeCombatServer({ grantXp: async () => null });
      const killer = fakeSocket();
      await joinCombat(server, killer, 11);
      await killBoar(server, killer);
      expect(lastOfType(killer, "combat_event")).toMatchObject({ outcome: "defeated" });
      expect(lastOfType(killer, "xp_gained")).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not announce loot the inventory could not hold", async () => {
    vi.useFakeTimers();
    try {
      const server = makeCombatServer({ grantInventory: async () => [] });
      const socket = fakeSocket();
      await joinCombat(server, socket, 11);
      await killBoar(server, socket);
      expect(lastOfType(socket, "combat_event")).toMatchObject({ outcome: "defeated" });
      expect(lastOfType(socket, "loot_received")).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("monsters attack players during the tick and can defeat them", async () => {
    vi.useFakeTimers();
    try {
      const server = makeCombatServer();
      const socket = fakeSocket();
      await joinCombat(server, socket);

      // Move the player adjacent to the boar so its AI can reach them.
      // Boar at (4,4), player moves east twice to (3,1)... use direct pos set.
      const zone = server["zones"].get("zone-combat", 10);
      expect(zone).not.toBeNull();
      zone!.pos = { x: 4, y: 3 };
      zone!.hp = 5; // low HP so one boar hit (9 - 5 defense = 4) isn't lethal;
      // run ticks until the boar lands a hit.
      let hit = false;
      for (let i = 0; i < 20 && !hit; i++) {
        vi.setSystemTime(Date.now() + 250);
        server.runTick();
        hit = lastOfType(socket, "combat_event") !== undefined;
      }
      const ev = lastOfType(socket, "combat_event");
      expect(ev).toBeDefined();
      expect((ev as { instigatorId: string }).instigatorId).toBe("spawn-boar");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a defeated player respawns at the safe hub with full HP + invuln", async () => {
    vi.useFakeTimers();
    try {
      const persistHp = vi.fn(async () => {});
      const server = makeCombatServer({ persistHp });
      const socket = fakeSocket();
      await joinCombat(server, socket);

      // Put the player right next to the boar at 1 HP so the next monster hit
      // is lethal, then run a tick to trigger the attack.
      const zone = server["zones"].get("zone-combat", 10);
      expect(zone).not.toBeNull();
      zone!.pos = { x: 4, y: 3 };
      zone!.hp = 1;
      zone!.invulnUntil = 0;
      vi.setSystemTime(Date.now() + 1000);
      server.runTick();
      await Promise.resolve();

      const respawned = lastOfType(socket, "player_respawned");
      expect(respawned).toMatchObject({ zoneId: "zone-clover-village" });
      expect((respawned as { hp: number }).hp).toBe(100);
      expect(persistHp).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("GameServer — move_item handler", () => {
  const INVENTORY = {
    slotCount: 12,
    stamps: 3,
    items: [],
    equipment: [],
    stats: {
      attack: 10,
      defense: 5,
      speed: 150,
      critChance: 5,
      critMultiplier: 1.5,
      parcelCapacity: 0,
      movementBonus: 0,
      fragileProtection: 0,
      weatherProtection: 0,
      navigationBonus: 0,
    },
  };

  it("requires authentication before move_item", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    server.registerSocket(socket);
    await server.onMessage(
      socket,
      JSON.stringify({ type: "move_item", itemInstanceId: 1, targetSlot: 2 }),
    );
    expect(lastOfType(socket, "error")).toMatchObject({ code: "NOT_AUTHENTICATED" });
  });

  it("forwards a model rejection as an error frame with requestType move_item", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    server["deps"].moveInventoryItem = () => ({ ok: false, reason: "INVALID_SLOT" });
    await server.onMessage(
      socket,
      JSON.stringify({ type: "move_item", itemInstanceId: 1, targetSlot: 99 }),
    );
    const err = lastOfType(socket, "error");
    expect(err).toMatchObject({
      code: "INVALID_SLOT",
      message: "Inventory move rejected",
      requestType: "move_item",
    });
    expect(lastOfType(socket, "inventory_updated")).toBeUndefined();
  });

  it("rejects move_item with a non-integer item id before touching the model", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    const model = vi.fn<() => EquipmentMutationResult>(() => ({ ok: true, inventory: INVENTORY, message: "" }));
    server["deps"].moveInventoryItem = model;
    await server.onMessage(
      socket,
      JSON.stringify({ type: "move_item", itemInstanceId: "abc", targetSlot: 0 }),
    );
    expect(model).not.toHaveBeenCalled();
    expect(lastOfType(socket, "error")).toMatchObject({
      code: "INVALID_SLOT",
      requestType: "move_item",
    });
    expect(lastOfType(socket, "inventory_updated")).toBeUndefined();
  });

  it("rejects equip_item with a missing item id as a clean protocol error", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    const model = vi.fn<() => EquipmentMutationResult>(() => ({ ok: true, inventory: INVENTORY, message: "" }));
    server["deps"].equipItem = model;
    await server.onMessage(
      socket,
      JSON.stringify({ type: "equip_item", slot: "weapon" }),
    );
    expect(model).not.toHaveBeenCalled();
    expect(lastOfType(socket, "error")).toMatchObject({
      code: "INVALID_SLOT",
      requestType: "equip_item",
    });
  });

  it("broadcasts inventory_updated with the authoritative state on success", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await connectAndJoin(server, socket);
    server["deps"].moveInventoryItem = () => ({
      ok: true,
      inventory: INVENTORY,
      message: "Inventory slot updated.",
    });
    await server.onMessage(
      socket,
      JSON.stringify({ type: "move_item", itemInstanceId: 1, targetSlot: 3 }),
    );
    expect(lastOfType(socket, "error")).toBeUndefined();
    expect(lastOfType(socket, "inventory_updated")).toMatchObject({
      slotCount: 12,
      message: "Inventory slot updated.",
    });
  });
});

describe("GameServer — heartbeat sweep", () => {
  interface FakeWs {
    isAlive?: boolean;
    ping: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
  }

  function fakeWs(alive: boolean | undefined): FakeWs {
    return { isAlive: alive, ping: vi.fn(), terminate: vi.fn() };
  }

  it("pings alive peers, arms them, and terminates peers that never ponged", () => {
    const server = makeServer();
    const alive = fakeWs(true);
    const dead = fakeWs(false);
    const fresh = fakeWs(undefined); // connected between sweeps — treat as alive
    server.heartbeatSweep(
      [alive, dead, fresh] as unknown as Iterable<import("ws").WebSocket>,
    );

    expect(alive.ping).toHaveBeenCalledTimes(1);
    expect(alive.isAlive).toBe(false); // armed for the next sweep
    expect(dead.terminate).toHaveBeenCalledTimes(1);
    expect(dead.ping).not.toHaveBeenCalled();
    expect(fresh.ping).toHaveBeenCalledTimes(1);
    expect(fresh.isAlive).toBe(false);
  });

  it("a peer that ponged between sweeps is kept, not terminated", () => {
    const server = makeServer();
    const ws = fakeWs(undefined);
    server.heartbeatSweep([ws] as unknown as Iterable<import("ws").WebSocket>);
    ws.isAlive = true; // pong arrives
    server.heartbeatSweep([ws] as unknown as Iterable<import("ws").WebSocket>);
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(ws.ping).toHaveBeenCalledTimes(2);
  });
});

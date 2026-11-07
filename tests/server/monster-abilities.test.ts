import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/src/config/index.ts", () => ({
  server: { port: 3001, host: "0.0.0.0", nodeEnv: "testing", isDev: true, corsAllowedOrigins: [], debug: false },
  db: { file: ":memory:" },
  auth: { jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x", accessTokenTtlSeconds: 900, refreshTokenTtlSeconds: 604800, bcryptRounds: 4 },
  oidc: { clientId: "test", redirectUri: "http://localhost/callback", scopes: "openid", discoveryUrl: "https://test/.well-known", issuer: "https://test", jwksTtlSeconds: 600 },
  ai: { enabled: false, port: 3101, modelPath: "", mmprojPath: "", idleMs: 600000, warmupTimeoutMs: 90000, requestTimeoutMs: 4000, monsterDecisionIntervalMs: 5000, maxTokensMonster: 40, maxTokensNpc: 160, npcTalkMinIntervalMs: 6000 },
}));

import { MonsterStore, type MonsterPlayer } from "../../server/src/ws/monsterStore.ts";
import type { MonsterAbility, MonsterDefinitionRow } from "../../server/src/models/Monster.ts";
import { computeDamage } from "../../server/src/ws/combat.ts";
import { GameServer, type GameServerDeps, type SocketLike } from "../../server/src/ws/gameServer.ts";
import { loadZoneData, type ZoneData } from "../../server/src/ws/zoneData.ts";
import { issueWsToken, resetWsTokenStore } from "../../server/src/ws/tokenStore.ts";
import type { BrainMonsterDecision } from "../../server/src/ai/prompts.ts";

const AOE: MonsterAbility = {
  kind: "aoe",
  name: "Tusk Slam",
  range: 1,
  radius: 1,
  damageMultiplier: 1.5,
  durationMs: 0,
  cooldownMs: 6000,
};

const ROOT: MonsterAbility = {
  kind: "root",
  name: "Charge Stomp",
  range: 2,
  radius: 0,
  damageMultiplier: 1,
  durationMs: 3000,
  cooldownMs: 9000,
};

function def(overrides: Partial<MonsterDefinitionRow> = {}): MonsterDefinitionRow {
  return {
    id: 1,
    key: "monster-test-boss",
    display_name: "Test Boss",
    zone_id: 2,
    family_id: "den",
    level_min: 4,
    level_max: 4,
    max_hp: 220,
    attack: 10,
    defense: 5,
    speed: 100,
    aggro_behavior: "aggro",
    attack_behavior: "melee",
    abilities: [],
    loot_table: [],
    respawn_seconds: 600,
    experience_reward: 10,
    ...overrides,
  };
}

function player(overrides: Partial<MonsterPlayer> = {}): MonsterPlayer {
  return {
    characterId: 10,
    pos: { x: 2, y: 3 },
    hp: 100,
    maxHp: 100,
    defense: 5,
    invulnUntil: 0,
    ...overrides,
  };
}

const walkable = (x: number, y: number) => x >= 0 && y >= 0 && x < 12 && y < 12;

function seeded(abilities: MonsterAbility[]) {
  const store = new MonsterStore();
  store.seed(
    "zone-test",
    [{ id: "m1", key: "monster-test-boss", x: 2, y: 2 }],
    [def({ abilities })],
  );
  return store;
}

describe("MonsterStore — abilities", () => {
  it("Tusk Slam hits the primary target and everything within one tile of it", () => {
    const store = seeded([AOE]);
    const primary = player({ characterId: 10, pos: { x: 2, y: 3 } });
    const neighbour = player({ characterId: 11, pos: { x: 3, y: 3 } });
    const elsewhere = player({ characterId: 12, pos: { x: 8, y: 8 } });

    const events = store.update("zone-test", 10_000, [primary, neighbour, elsewhere], walkable, 50);
    expect(events.map((event) => event.playerId).sort()).toEqual([10, 11]);
    expect(events.every((event) => event.ability === "Tusk Slam")).toBe(true);
    const expected = computeDamage(
      { attack: 15, critChance: 0, critMultiplier: 1 },
      { defense: 5 },
    ).damage;
    expect(events.every((event) => event.damage === expected)).toBe(true);
    // 150% of a 10-attack monster must beat its basic attack.
    const basic = computeDamage({ attack: 10, critChance: 0, critMultiplier: 1 }, { defense: 5 }).damage;
    expect(expected).toBeGreaterThan(basic);
  });

  it("respects its own cooldown independently of the basic attack", () => {
    const store = seeded([AOE]);
    const primary = player({ pos: { x: 2, y: 3 } });
    expect(store.update("zone-test", 10_000, [primary], walkable, 50)).toHaveLength(1);
    // The basic attack is also on cooldown here, so nothing lands.
    expect(store.update("zone-test", 10_500, [primary], walkable, 50)).toEqual([]);
    const again = store.update("zone-test", 16_000, [primary], walkable, 50);
    expect(again).toHaveLength(1);
    expect(again[0]?.ability).toBe("Tusk Slam");
  });

  it("Charge Stomp roots its target for the authored duration without damage", () => {
    const store = seeded([ROOT]);
    const target = player({ pos: { x: 2, y: 4 } });
    const events = store.update("zone-test", 10_000, [target], walkable, 50);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      playerId: 10,
      damage: 0,
      ability: "Charge Stomp",
      status: { kind: "root", durationMs: 3000 },
    });
    // Cooldown: no second stomp a second later (out of melee range, so no basic hit either).
    expect(store.update("zone-test", 11_000, [target], walkable, 50)).toEqual([]);
  });

  it("never targets an invulnerable courier", () => {
    const store = seeded([ROOT]);
    const target = player({ pos: { x: 2, y: 4 }, invulnUntil: 20_000 });
    expect(store.update("zone-test", 10_000, [target], walkable, 50)).toEqual([]);
  });

  it("does not fire from a world-brain attack decision", () => {
    const store = seeded([AOE]);
    const target = player({ pos: { x: 2, y: 3 } });
    const decision: BrainMonsterDecision = { action: "attack", targetPlayerId: 10, targetTile: null };
    const events = store.update(
      "zone-test",
      10_000,
      [target],
      walkable,
      50,
      new Map([["m1", decision]]),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.ability).toBeUndefined();
    expect(events[0]?.status).toBeUndefined();
  });
});

const RUN = "zone-den-of-the-great-boar#run-9";

interface FakeSocket extends SocketLike {
  sent: unknown[];
  closed: boolean;
}

function fakeSocket(): FakeSocket {
  const socket: FakeSocket = {
    sent: [],
    closed: false,
    send(payload: unknown) {
      this.sent.push(JSON.parse(JSON.stringify(payload)));
    },
    close() {
      this.closed = true;
    },
  };
  return socket;
}

function lastOfType(socket: FakeSocket, type: string): Record<string, unknown> | undefined {
  const matching = (socket.sent as Array<Record<string, unknown>>).filter((m) => m.type === type);
  return matching[matching.length - 1];
}

function countErrors(socket: FakeSocket, code: string): number {
  return (socket.sent as Array<Record<string, unknown>>).filter(
    (m) => m.type === "error" && m.code === code,
  ).length;
}

/** A boss that roots on its first tick and can optionally kill in one hit. */
function makeServer(options: { attack?: number; bossHp?: number } = {}) {
  const deps: GameServerDeps = {
    loadCharacter: async (characterId: number) => ({
      characterId,
      accountId: 70,
      name: "Clover",
      classKey: "bear-warrior",
      zoneId: "zone-clover-village",
      pos: { x: 37, y: 31 },
      hp: 60,
      maxHp: 60,
      attack: 50,
      defense: 4,
      speed: 180,
      critChance: 0,
      critMultiplier: 1,
    }),
    getZoneData: (zoneId: string): ZoneData | null => {
      const zone = loadZoneData(zoneId);
      if (zone === null) return null;
      return zoneId === RUN ? { ...zone, spawn: { x: 12, y: 4 } } : zone;
    },
    getDungeonRun: (characterId: number) =>
      characterId === 20 ? { runId: 9, instanceZoneId: RUN } : null,
    getObjectPosition: () => null,
    getMonsterDefinitions: async () => [
      def({
        id: 2,
        key: "monster-great-boar",
        display_name: "The Great Boar",
        zone_id: 3,
        max_hp: options.bossHp ?? 999,
        attack: options.attack ?? 0,
        defense: 0,
        abilities: [ROOT],
        experience_reward: 120,
      }),
    ],
    tickMs: 1000,
    graceMs: 60_000,
    minMoveIntervalMs: 0,
  };
  return new GameServer(deps);
}

async function authenticate(server: GameServer, socket: FakeSocket): Promise<void> {
  server.registerSocket(socket);
  await server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(70, 20) }));
}

async function join(server: GameServer, socket: FakeSocket): Promise<void> {
  await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: RUN }));
}

beforeEach(() => {
  resetWsTokenStore();
});

afterEach(() => {
  resetWsTokenStore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Charge Stomp root lifecycle", () => {
  it("roots, rejects movement, and still allows attacks", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await authenticate(server, socket);
    await join(server, socket);
    server.runTick();

    const root = (socket.sent as Array<Record<string, unknown>>).find(
      (m) => m.type === "combat_event" && m.status !== undefined,
    );
    expect(root?.ability).toBe("Charge Stomp");
    expect(root?.status).toMatchObject({ kind: "root" });

    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: -1, dy: 0 }));
    expect(lastOfType(socket, "error")).toMatchObject({ code: "IMMOBILIZED" });

    const state = lastOfType(socket, "zone_state");
    const boss = (state?.monsters as { id: string }[])[0];
    expect(boss).toBeDefined();
    if (boss === undefined) return;
    await server.onMessage(socket, JSON.stringify({ type: "attack", targetEntityId: boss.id }));
    const myHits = (socket.sent as Array<Record<string, unknown>>).filter(
      (m) => m.type === "combat_event" && m.instigatorId === 20,
    );
    expect(myHits.length).toBe(1);
    server.close();
  });

  it("expires exactly when the authored duration ends", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const server = makeServer();
    const socket = fakeSocket();
    await authenticate(server, socket);
    await join(server, socket);
    server.runTick();

    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    expect(countErrors(socket, "IMMOBILIZED")).toBe(1);

    vi.setSystemTime(1_003_100);
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    expect(countErrors(socket, "IMMOBILIZED")).toBe(1);

    server.runTick();
    const snapshot = lastOfType(socket, "player_snapshot");
    const self = (snapshot?.players as { characterId: number; pos: { x: number; y: number } }[]).find(
      (entry) => entry.characterId === 20,
    );
    expect(self?.pos).toEqual({ x: 13, y: 4 });
    server.close();
  });

  it("clears on defeat, so the respawned courier can move immediately", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const server = makeServer({ attack: 999 });
    const socket = fakeSocket();
    await authenticate(server, socket);
    await join(server, socket);

    server.runTick();
    expect(countErrors(socket, "IMMOBILIZED")).toBe(0);
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: -1, dy: 0 }));
    expect(countErrors(socket, "IMMOBILIZED")).toBe(1);

    // The basic attack lands at t+2s and defeats the rooted courier.
    vi.setSystemTime(2_002_100);
    server.runTick();
    expect(lastOfType(socket, "player_respawned")).toMatchObject({ zoneId: RUN, hp: 60 });

    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: -1, dy: 0 }));
    expect(countErrors(socket, "IMMOBILIZED")).toBe(1);
    server.close();
  });

  it("clears when the courier leaves and rejoins the zone", async () => {
    const server = makeServer();
    const socket = fakeSocket();
    await authenticate(server, socket);
    await join(server, socket);
    server.runTick();
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    expect(countErrors(socket, "IMMOBILIZED")).toBe(1);

    await server.onMessage(socket, JSON.stringify({ type: "leave_zone" }));
    await join(server, socket);
    await server.onMessage(socket, JSON.stringify({ type: "move_intent", dx: 1, dy: 0 }));
    expect(countErrors(socket, "IMMOBILIZED")).toBe(1);
    server.close();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/src/config/index.ts", () => ({
  server: { port: 3001, host: "0.0.0.0", nodeEnv: "testing", isDev: true, corsAllowedOrigins: [], debug: false },
  db: { file: ":memory:" },
  auth: { jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x", accessTokenTtlSeconds: 900, refreshTokenTtlSeconds: 604800, bcryptRounds: 4 },
  oidc: { clientId: "test", redirectUri: "http://localhost/callback", scopes: "openid", discoveryUrl: "https://test/.well-known", issuer: "https://test", jwksTtlSeconds: 600 },
  ai: { enabled: false, port: 3101, modelPath: "", mmprojPath: "", idleMs: 600000, warmupTimeoutMs: 90000, requestTimeoutMs: 4000, monsterDecisionIntervalMs: 5000, maxTokensMonster: 40, maxTokensNpc: 160, npcTalkMinIntervalMs: 6000 },
}));

import type { MonsterDefinitionRow } from "../../server/src/models/Monster.ts";
import { checkDungeonGate, dungeonTemplateForEntrance, meetsDungeonRank } from "../../server/src/models/DungeonEntrance.ts";
import { GameServer, type DungeonCompletionPayload, type SocketLike } from "../../server/src/ws/gameServer.ts";
import { loadZoneData, type ZoneData } from "../../server/src/ws/zoneData.ts";
import { issueWsToken, resetWsTokenStore } from "../../server/src/ws/tokenStore.ts";

const TEMPLATE = "zone-den-of-the-great-boar";
const RUN = `${TEMPLATE}#run-9`;
const ENTRANCE = "object-dungeon-den";
const ENTRANCE_TILE = { x: 15, y: 60 };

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

function monsterDef(overrides: Partial<MonsterDefinitionRow>): MonsterDefinitionRow {
  return {
    id: 1,
    key: "monster-den-sentinel",
    display_name: "Den Sentinel",
    zone_id: 3,
    family_id: "den",
    level_min: 3,
    level_max: 3,
    max_hp: 70,
    attack: 10,
    defense: 5,
    speed: 110,
    aggro_behavior: "aggro",
    attack_behavior: "melee",
    abilities: [],
    loot_table: [],
    respawn_seconds: 120,
    experience_reward: 30,
    ...overrides,
  };
}

interface ServerOptions {
  entrance?: { x: number; y: number } | null;
  enterDungeon?: () => Promise<{ ok: boolean; reason?: string; runId?: number; instanceZoneId?: string; templateKey?: string }>;
  finishDungeonRun?: (runId: number, killerId: number, defKey: string) => Promise<DungeonCompletionPayload | null>;
  bossHp?: number;
  bossAttack?: number;
}

function makeServer(options: ServerOptions = {}) {
  const endDungeonRun = vi.fn();
  const enterDungeon = vi.fn(options.enterDungeon ?? (async () => ({
    ok: true,
    runId: 9,
    instanceZoneId: RUN,
    templateKey: TEMPLATE,
  })));
  const finishDungeonRun = vi.fn(
    options.finishDungeonRun ??
      (async (runId: number) => ({
        runId,
        stamps: 8,
        stampsGranted: 8,
        xp: 120,
        progression: null,
      })),
  );
  const defs = [
    monsterDef({}),
    monsterDef({
      id: 2,
      key: "monster-great-boar",
      display_name: "The Great Boar",
      max_hp: options.bossHp ?? 1,
      attack: options.bossAttack ?? 0,
      defense: 0,
      experience_reward: 120,
    }),
  ];
  const server = new GameServer({
    loadCharacter: async (characterId: number) => ({
      characterId,
      accountId: 70,
      name: "Clover",
      classKey: "bear-warrior",
      zoneId: "zone-clover-village",
      pos: { x: 15, y: 60 },
      hp: options.bossAttack === undefined ? 60 : 40,
      maxHp: options.bossAttack === undefined ? 60 : 40,
      attack: 50,
      defense: 4,
      speed: 180,
      critChance: 0,
      critMultiplier: 1,
    }),
    // Instances keep authored geometry but spawn beside the boss so the test
    // never has to walk twelve tiles to swing.
    getZoneData: (zoneId: string): ZoneData | null => {
      const zone = loadZoneData(zoneId);
      if (zone === null) return null;
      return zoneId === RUN ? { ...zone, spawn: { x: 12, y: 4 } } : zone;
    },
    getDungeonRun: (characterId: number) =>
      characterId === 20 ? { runId: 9, instanceZoneId: RUN } : null,
    getObjectPosition: (objectId: string, zoneId: string) =>
      objectId === ENTRANCE && zoneId === "zone-clover-village"
        ? (options.entrance === undefined ? ENTRANCE_TILE : options.entrance)
        : null,
    getMonsterDefinitions: async () => defs,
    enterDungeon,
    finishDungeonRun,
    endDungeonRun,
    tickMs: 1000,
    graceMs: 60_000,
    minMoveIntervalMs: 0,
  } as unknown as ConstructorParameters<typeof GameServer>[0]);
  return { server, enterDungeon, finishDungeonRun, endDungeonRun };
}

async function authenticate(server: GameServer, socket: FakeSocket): Promise<void> {
  server.registerSocket(socket);
  await server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(70, 20) }));
}

async function join(server: GameServer, socket: FakeSocket, zoneId: string): Promise<void> {
  await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId }));
}

async function enter(server: GameServer, socket: FakeSocket): Promise<void> {
  await server.onMessage(socket, JSON.stringify({ type: "enter_dungeon", targetId: ENTRANCE }));
}

beforeEach(() => {
  resetWsTokenStore();
});

afterEach(() => {
  resetWsTokenStore();
  vi.restoreAllMocks();
});

describe("dungeon entry gate", () => {
  it("requires level 3 and a rank above Trainee", () => {
    expect(checkDungeonGate(2, "Courier")).toBe("DUNGEON_LEVEL_REQUIRED");
    expect(checkDungeonGate(3, "Trainee")).toBe("DUNGEON_RANK_REQUIRED");
    expect(checkDungeonGate(3, "")).toBe("DUNGEON_RANK_REQUIRED");
    expect(checkDungeonGate(3, "Courier")).toBeNull();
    expect(checkDungeonGate(9, "Ranger")).toBeNull();
    expect(meetsDungeonRank("Trainee")).toBe(false);
  });

  it("resolves only known entrance objects to a dungeon template", () => {
    expect(dungeonTemplateForEntrance(ENTRANCE)).toBe(TEMPLATE);
    expect(dungeonTemplateForEntrance("object-mailbox")).toBeNull();
    expect(dungeonTemplateForEntrance("")).toBeNull();
  });
});

describe("dungeon entry flow", () => {
  it("refuses an entrance that is out of reach", async () => {
    const { server, enterDungeon } = makeServer({ entrance: { x: 2, y: 2 } });
    const socket = fakeSocket();
    await authenticate(server, socket);
    await join(server, socket, "zone-clover-village");
    await enter(server, socket);

    expect(lastOfType(socket, "error")).toMatchObject({ code: "OUT_OF_RANGE" });
    expect(enterDungeon).not.toHaveBeenCalled();
    server.close();
  });

  it("reports the gate failure instead of opening a run", async () => {
    const { server } = makeServer({
      enterDungeon: async () => ({ ok: false, reason: "DUNGEON_LEVEL_REQUIRED" }),
    });
    const socket = fakeSocket();
    await authenticate(server, socket);
    await join(server, socket, "zone-clover-village");
    await enter(server, socket);

    expect(lastOfType(socket, "error")).toMatchObject({ code: "DUNGEON_LEVEL_REQUIRED" });
    expect(lastOfType(socket, "dungeon_entered")).toBeUndefined();
    server.close();
  });

  it("sends the instance id the client joins next", async () => {
    const { server } = makeServer();
    const socket = fakeSocket();
    await authenticate(server, socket);
    await join(server, socket, "zone-clover-village");
    await enter(server, socket);

    expect(lastOfType(socket, "dungeon_entered")).toMatchObject({
      runId: 9,
      zoneId: RUN,
      templateKey: TEMPLATE,
    });
    server.close();
  });
});

describe("dungeon run completion and defeat", () => {
  it("completes the run once when the boss falls", async () => {
    const { server, finishDungeonRun } = makeServer();
    const socket = fakeSocket();
    await authenticate(server, socket);
    await join(server, socket, RUN);

    const state = lastOfType(socket, "zone_state");
    const monsters = (state?.monsters ?? []) as { id: string; key: string }[];
    const boss = monsters.find((m) => m.key === "monster-great-boar");
    expect(boss).toBeDefined();
    if (boss === undefined) return;

    await server.onMessage(socket, JSON.stringify({ type: "attack", targetEntityId: boss.id }));
    expect(finishDungeonRun).toHaveBeenCalledTimes(1);
    expect(finishDungeonRun).toHaveBeenCalledWith(9, 20, "monster-great-boar");
    expect(lastOfType(socket, "dungeon_completed")).toMatchObject({ stamps: 8, stampsGranted: 8, xp: 120 });

    // A second swing at the corpse must not pay a second completion.
    await server.onMessage(socket, JSON.stringify({ type: "attack", targetEntityId: boss.id }));
    expect(finishDungeonRun).toHaveBeenCalledTimes(1);
    server.close();
  });

  it("revives a defeated courier inside the instance and keeps the run open", async () => {
    const { server, finishDungeonRun, endDungeonRun } = makeServer({ bossHp: 999, bossAttack: 999 });
    const socket = fakeSocket();
    await authenticate(server, socket);
    await join(server, socket, RUN);

    server.runTick();

    const respawn = lastOfType(socket, "player_respawned");
    expect(respawn).toMatchObject({ zoneId: RUN, hp: 40, maxHp: 40 });
    expect(respawn?.pos).toEqual({ x: 12, y: 4 });
    // Defeat inside a run never fails or releases it.
    expect(finishDungeonRun).not.toHaveBeenCalled();
    expect(endDungeonRun).not.toHaveBeenCalled();
    server.close();
  });
});

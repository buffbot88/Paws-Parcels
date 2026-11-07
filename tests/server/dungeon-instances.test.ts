import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/src/config/index.ts", () => ({
  server: { port: 3001, host: "0.0.0.0", nodeEnv: "testing", isDev: true, corsAllowedOrigins: [], debug: false },
  db: { file: ":memory:" },
  auth: { jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x", accessTokenTtlSeconds: 900, refreshTokenTtlSeconds: 604800, bcryptRounds: 4 },
  oidc: { clientId: "test", redirectUri: "http://localhost/callback", scopes: "openid", discoveryUrl: "https://test/.well-known", issuer: "https://test", jwksTtlSeconds: 600 },
  ai: { enabled: false, port: 3101, modelPath: "", mmprojPath: "", idleMs: 600000, warmupTimeoutMs: 90000, requestTimeoutMs: 4000, monsterDecisionIntervalMs: 5000, maxTokensMonster: 40, maxTokensNpc: 160, npcTalkMinIntervalMs: 6000 },
}));

import { closeDb } from "../../server/src/db/connection.ts";
import { runMigrations } from "../../server/src/db/migrate.ts";
import { syncStaticContent } from "../../server/src/content/staticContent.ts";
import { getMonsterDefinitionsByZone } from "../../server/src/models/Monster.ts";
import { MonsterStore } from "../../server/src/ws/monsterStore.ts";
import { GameServer, type SocketLike } from "../../server/src/ws/gameServer.ts";
import { loadZoneData, type ZoneData } from "../../server/src/ws/zoneData.ts";
import { issueWsToken, resetWsTokenStore } from "../../server/src/ws/tokenStore.ts";

const RUN_ONE = "zone-happy-valley#run-5";
const RUN_TWO = "zone-happy-valley#run-6";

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

function messages(socket: FakeSocket): Array<Record<string, unknown>> {
  return socket.sent as Array<Record<string, unknown>>;
}

function lastOfType(socket: FakeSocket, type: string): Record<string, unknown> | undefined {
  const matching = messages(socket).filter((m) => m.type === type);
  return matching[matching.length - 1];
}

const CHARACTERS = new Map<number, { accountId: number; name: string; classKey: string }>([
  [10, { accountId: 7, name: "Maple", classKey: "bear-warrior" }],
  [11, { accountId: 8, name: "Birch", classKey: "fox-archer" }],
]);

/** Real zone geometry, but with one authored spawn so template seeding is observable. */
function withSpawn(zone: ZoneData | null): ZoneData | null {
  return zone === null
    ? null
    : { ...zone, monsterSpawns: [{ id: "spawn-test", key: "monster-wild-boar", x: 1, y: 1 }] };
}

function makeServer(options: { instanceIdleMs?: number; endDungeonRun?: (runId: number, state: string) => void } = {}) {
  const getMonsterDefinitions = vi.fn(async () => []);
  const server = new GameServer({
    loadCharacter: async (characterId: number) => {
      const character = CHARACTERS.get(characterId);
      if (character === undefined) return null;
      return {
        characterId,
        accountId: character.accountId,
        name: character.name,
        classKey: character.classKey,
        zoneId: "zone-clover-village",
        pos: { x: 37, y: 31 },
      };
    },
    getZoneData: (zoneId: string) => withSpawn(loadZoneData(zoneId)),
    getDungeonRun: (characterId: number) =>
      characterId === 10
        ? { runId: 5, instanceZoneId: RUN_ONE }
        : characterId === 11
          ? { runId: 6, instanceZoneId: RUN_TWO }
          : null,
    getMonsterDefinitions,
    instanceIdleMs: options.instanceIdleMs,
    endDungeonRun: options.endDungeonRun,
    tickMs: 1000,
    graceMs: 60_000,
    minMoveIntervalMs: 0,
  } as unknown as ConstructorParameters<typeof GameServer>[0]);
  return { server, getMonsterDefinitions };
}

async function authenticate(server: GameServer, socket: FakeSocket, characterId: number): Promise<void> {
  server.registerSocket(socket);
  const character = CHARACTERS.get(characterId);
  if (character === undefined) throw new Error(`unknown test character ${characterId}`);
  const token = issueWsToken(character.accountId, characterId);
  await server.onMessage(socket, JSON.stringify({ type: "authenticate", token }));
}

async function join(server: GameServer, socket: FakeSocket, zoneId: string): Promise<void> {
  await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId }));
}

beforeEach(() => {
  resetWsTokenStore();
});

afterEach(async () => {
  await closeDb();
  resetWsTokenStore();
  vi.restoreAllMocks();
});

describe("dungeon instance joins", () => {
  it("rejects an instance id the character does not hold", async () => {
    const { server } = makeServer();
    const socket = fakeSocket();
    await authenticate(server, socket, 11);
    await join(server, socket, RUN_ONE); // owned by character 10

    expect(lastOfType(socket, "error")).toMatchObject({ code: "DUNGEON_LOCKED" });
    server.close();
  });

  it("lets the owner enter their own run and start at the template spawn", async () => {
    const { server } = makeServer();
    const socket = fakeSocket();
    await authenticate(server, socket, 10);
    await join(server, socket, RUN_ONE);

    expect(lastOfType(socket, "error")).toBeUndefined();
    const zoneState = lastOfType(socket, "zone_state");
    expect(zoneState).toMatchObject({ zoneId: RUN_ONE });
    expect(lastOfType(socket, "player_snapshot")).toBeUndefined();
    server.close();
  });

  it("seeds monsters from the template catalog, not the instance id", async () => {
    const { server, getMonsterDefinitions } = makeServer();
    const socket = fakeSocket();
    await authenticate(server, socket, 10);
    await join(server, socket, RUN_ONE);

    expect(getMonsterDefinitions).toHaveBeenCalledWith("zone-happy-valley");
    expect(getMonsterDefinitions).not.toHaveBeenCalledWith(RUN_ONE);
    server.close();
  });

  it("does not leak an instance join to the shared world", async () => {
    const { server } = makeServer();
    const village = fakeSocket();
    const dungeon = fakeSocket();
    await authenticate(server, village, 11);
    await join(server, village, "zone-clover-village");
    await authenticate(server, dungeon, 10);
    await join(server, dungeon, RUN_ONE);

    expect(messages(village).some((m) => m.zoneId === RUN_ONE)).toBe(false);
    server.close();
  });

  it("destroys an empty instance after the idle window", async () => {
    const endDungeonRun = vi.fn();
    const { server } = makeServer({ instanceIdleMs: 0, endDungeonRun });
    const socket = fakeSocket();
    await authenticate(server, socket, 10);
    await join(server, socket, RUN_ONE);

    server.onClose(socket);
    server.runTick(); // first empty tick stamps the window
    server.runTick(); // window elapsed → destroy
    expect(endDungeonRun).toHaveBeenCalledWith(5, "destroyed");

    // The instance is gone: a later join must create a fresh one, never reuse it.
    const again = fakeSocket();
    await authenticate(server, again, 10);
    await join(server, again, RUN_ONE);
    expect(lastOfType(again, "error")).toBeUndefined();
    server.close();
  });
});

describe("dungeon instance isolation", () => {
  it("keeps monsters per run, so one fight cannot damage another", async () => {
    await runMigrations();
    syncStaticContent();
    const definitions = await getMonsterDefinitionsByZone("zone-happy-valley");
    expect(definitions.length).toBeGreaterThan(0);

    const store = new MonsterStore();
    const spawns = [{ id: "spawn-boar", key: definitions[0].key, x: 2, y: 2 }];
    store.seed(RUN_ONE, spawns, definitions);
    store.seed(RUN_TWO, spawns, definitions);

    const first = store.monsters(RUN_ONE)[0];
    const second = store.monsters(RUN_TWO)[0];
    expect(first).not.toBe(second);
    first.hp = 1;
    expect(second.hp).toBe(second.maxHp);

    store.removeZone(RUN_ONE);
    expect(store.monsters(RUN_ONE)).toEqual([]);
    expect(store.monsters(RUN_TWO)).toHaveLength(1);
  });
});

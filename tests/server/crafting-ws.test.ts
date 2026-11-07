import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/src/config/index.ts", () => ({
  server: {
    port: 3001,
    host: "0.0.0.0",
    nodeEnv: "testing",
    isDev: true,
    corsAllowedOrigins: [],
    debug: false,
  },
}));

import { GameServer, type SocketLike } from "../../server/src/ws/gameServer.ts";
import type { ZoneData } from "../../server/src/ws/zoneData.ts";
import type { InventoryState } from "../../server/src/models/Equipment.ts";
import { issueWsToken, resetWsTokenStore } from "../../server/src/ws/tokenStore.ts";

const CHARACTER = {
  characterId: 20,
  accountId: 70,
  name: "Crafter",
  classKey: "bear-warrior",
  zoneId: "zone-test",
  pos: { x: 2, y: 2 },
  hp: 100,
  maxHp: 100,
  attack: 10,
  defense: 5,
  speed: 150,
  critChance: 0,
  critMultiplier: 1.5,
};

const ZONE: ZoneData = {
  zoneId: "zone-test",
  width: 8,
  height: 8,
  spawn: { x: 2, y: 2 },
  isWalkable: () => true,
  monsterSpawns: [],
  maxPlayers: 32,
  transitions: [],
};

const INVENTORY: InventoryState = {
  slotCount: 12,
  stamps: 0,
  items: [
    {
      itemInstanceId: 1,
      itemKey: "item-valley-helmet",
      name: "Valley Warden Helm",
      description: "A Den-forged helm.",
      category: "equipment",
      rarity: "rare",
      icon: null,
      slot: 0,
      quantity: 1,
      locked: false,
      equippedSlot: null,
      equipmentSlot: "head",
      itemStats: { defense: 6 },
      courierEffects: {},
      gearLevel: 1,
      parcel: null,
    },
  ],
  equipment: [],
  stats: {
    attack: 10,
    defense: 5,
    speed: 180,
    critChance: 5,
    critMultiplier: 1.5,
    parcelCapacity: 0,
    movementBonus: 0,
    fragileProtection: 0,
    weatherProtection: 0,
    navigationBonus: 0,
  },
};

interface FakeSocket extends SocketLike {
  sent: Array<Record<string, unknown>>;
}

function fakeSocket(): FakeSocket {
  return {
    sent: [],
    send(payload: unknown) {
      this.sent.push(JSON.parse(JSON.stringify(payload)) as Record<string, unknown>);
    },
    close() {},
  };
}

function lastOfType(socket: FakeSocket, type: string): Record<string, unknown> | undefined {
  return socket.sent.filter((message) => message.type === type).at(-1);
}

function makeServer(station: { x: number; y: number } | null) {
  const craftRecipe = vi.fn(() => ({ ok: true as const, inventory: INVENTORY, message: "Crafted Valley Warden Helm." }));
  const upgradeGear = vi.fn(() => ({ ok: true as const, inventory: INVENTORY, gearLevel: 2, message: "Upgraded." }));
  const server = new GameServer({
    loadCharacter: async (id: number) => (id === CHARACTER.characterId ? CHARACTER : null),
    getZoneData: (zoneId: string) => (zoneId === ZONE.zoneId ? ZONE : null),
    getObjectPosition: (objectId: string) =>
      objectId === "object-crafting-station" ? station : null,
    getInventoryState: () => INVENTORY,
    getCraftingState: () => ({ level: 3, stamps: 0, recipes: [], upgrade: null }),
    craftRecipe,
    upgradeGear,
    tickMs: 1000,
    minMoveIntervalMs: 0,
  });
  return { server, craftRecipe, upgradeGear };
}

async function connect(server: GameServer, socket: FakeSocket): Promise<void> {
  server.registerSocket(socket);
  await server.onMessage(socket, JSON.stringify({ type: "authenticate", token: issueWsToken(70, 20) }));
  await server.onMessage(socket, JSON.stringify({ type: "join_zone", zoneId: ZONE.zoneId }));
}

beforeEach(() => resetWsTokenStore());
afterEach(() => resetWsTokenStore());

describe("crafting over the socket", () => {
  it("rejects a craft when no station is in the zone", async () => {
    const { server, craftRecipe } = makeServer(null);
    const socket = fakeSocket();
    await connect(server, socket);

    await server.onMessage(socket, JSON.stringify({ type: "craft", recipeId: "recipe-valley-helmet" }));
    expect(lastOfType(socket, "error")).toMatchObject({ code: "NOT_AT_STATION", requestType: "craft" });
    expect(craftRecipe).not.toHaveBeenCalled();
  });

  it("rejects an unknown recipe before touching the station", async () => {
    const { server, craftRecipe } = makeServer({ x: 2, y: 2 });
    const socket = fakeSocket();
    await connect(server, socket);

    await server.onMessage(socket, JSON.stringify({ type: "craft", recipeId: "recipe-nope" }));
    expect(lastOfType(socket, "error")).toMatchObject({ code: "RECIPE_UNKNOWN", requestType: "craft" });
    expect(craftRecipe).not.toHaveBeenCalled();
  });

  it("rejects an upgrade away from the station", async () => {
    const { server, upgradeGear } = makeServer(null);
    const socket = fakeSocket();
    await connect(server, socket);

    await server.onMessage(socket, JSON.stringify({ type: "upgrade_gear", itemInstanceId: 1 }));
    expect(lastOfType(socket, "error")).toMatchObject({ code: "NOT_AT_STATION", requestType: "upgrade_gear" });
    expect(upgradeGear).not.toHaveBeenCalled();
  });

  it("sends the gear level and refreshed inventory after an upgrade", async () => {
    const { server, upgradeGear } = makeServer({ x: 2, y: 2 });
    const socket = fakeSocket();
    await connect(server, socket);

    await server.onMessage(socket, JSON.stringify({ type: "upgrade_gear", itemInstanceId: 1 }));
    expect(upgradeGear).toHaveBeenCalledWith(20, 1);
    expect(lastOfType(socket, "gear_upgraded")).toMatchObject({
      itemInstanceId: 1,
      itemKey: "item-valley-helmet",
      name: "Valley Warden Helm",
      gearLevel: 2,
    });
    expect(lastOfType(socket, "inventory_updated")).toBeDefined();
  });

  it("crafts beside the station and sends inventory, ack and refreshed state", async () => {
    const { server, craftRecipe } = makeServer({ x: 2, y: 2 });
    const socket = fakeSocket();
    await connect(server, socket);

    await server.onMessage(socket, JSON.stringify({ type: "craft_state" }));
    expect(lastOfType(socket, "crafting_state")).toMatchObject({ level: 3, stamps: 0 });

    await server.onMessage(socket, JSON.stringify({ type: "craft", recipeId: "recipe-valley-helmet" }));
    expect(craftRecipe).toHaveBeenCalledWith(20, "recipe-valley-helmet");
    expect(lastOfType(socket, "inventory_updated")).toMatchObject({ stamps: 0 });
    expect(lastOfType(socket, "crafted")).toMatchObject({
      recipeId: "recipe-valley-helmet",
      itemKey: "item-valley-helmet",
      name: "Valley Warden Helm",
      quantity: 1,
    });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { runMigrations } from "../../server/src/db/migrate.ts";
import { closeDb, getDb } from "../../server/src/db/connection.ts";
import { findOrCreateAccountByAshatId } from "../../server/src/models/Account.ts";
import { createCharacter, grantInventoryItems } from "../../server/src/models/Character.ts";
import { getCharacterClasses } from "../../server/src/models/CharacterClass.ts";
import { CRAFTING_RECIPES, craftRecipe, getCraftingState, upgradeGear } from "../../server/src/models/Crafting.ts";
import { equipItem, getDerivedEquipmentStats, unequipItem } from "../../server/src/models/Equipment.ts";
import type { CraftRecipe } from "../../src/types/CraftingTypes.ts";

const HELMET = "recipe-valley-helmet";
const DEN_INPUTS = [
  { itemKey: "item-boar-hide", quantity: 2 },
  { itemKey: "item-boar-sinew", quantity: 2 },
  { itemKey: "item-den-amber", quantity: 1 },
];

let characterId: number;

function db() {
  return getDb();
}

function quantityOf(key: string): number {
  return Number(
    (db()
      .prepare(
        `SELECT COALESCE(SUM(i.quantity), 0) AS total
           FROM inventory_items i JOIN item_definitions d ON d.id = i.item_definition_id
          WHERE i.character_id = ? AND d.key = ?`,
      )
      .get(characterId, key) as { total?: number } | undefined)?.total ?? 0,
  );
}

function setEconomy(level: number, stamps: number): void {
  db().prepare("UPDATE characters SET level = ?, stamps = ? WHERE id = ?").run(level, stamps, characterId);
}

async function giveHelmet(): Promise<number> {
  await grantInventoryItems(characterId, [{ itemKey: "item-valley-helmet", quantity: 1 }]);
  const row = db()
    .prepare(
      `SELECT i.id FROM inventory_items i JOIN item_definitions d ON d.id = i.item_definition_id
        WHERE i.character_id = ? AND d.key = 'item-valley-helmet' LIMIT 1`,
    )
    .get(characterId) as { id?: number } | undefined;
  if (row?.id === undefined) throw new Error("helmet was not granted");
  return Number(row.id);
}

const BASE_STATS = { attack: 10, defense: 8, speed: 180, critChance: 5, critMultiplier: 1.5 };

beforeEach(async () => {
  await runMigrations();
  const cls = (await getCharacterClasses()).find((entry) => entry.key === "bear-warrior");
  if (cls === undefined) throw new Error("bear-warrior class missing");
  const account = await findOrCreateAccountByAshatId({
    ashatUserId: "ashat-craft-1",
    username: "crafter",
    displayName: "Crafter",
    role: "Member",
  });
  const created = await createCharacter({
    accountId: account.id,
    name: "Crafter",
    classId: cls.id,
    cls,
    appearance: {},
  });
  if (!created.ok) throw new Error("could not create test character");
  characterId = created.character.id;
  setEconomy(3, 0);
});

afterEach(async () => {
  await closeDb();
  vi.restoreAllMocks();
});

describe("Valley Set crafting", () => {
  it("consumes the Den materials and grants the helmet", async () => {
    await grantInventoryItems(characterId, DEN_INPUTS);

    const result = craftRecipe(characterId, HELMET);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.inventory.items.some((item) => item.itemKey === "item-valley-helmet")).toBe(true);
    expect(quantityOf("item-boar-hide")).toBe(0);
    expect(quantityOf("item-boar-sinew")).toBe(0);
    expect(quantityOf("item-den-amber")).toBe(0);

    const audit = db()
      .prepare("SELECT event_type, quantity, reason FROM audit_economy_events WHERE character_id = ?")
      .all(characterId) as { event_type: string; quantity: number; reason: string }[];
    expect(audit.filter((row) => row.reason === `craft:${HELMET}` && row.event_type === "item_remove")).toHaveLength(3);
    expect(audit.some((row) => row.reason === `craft:${HELMET}` && row.event_type === "item_grant")).toBe(true);
  });

  it("consumes one material across two separate stacks", async () => {
    await grantInventoryItems(characterId, [
      { itemKey: "item-boar-hide", quantity: 1 },
      { itemKey: "item-boar-sinew", quantity: 2 },
      { itemKey: "item-den-amber", quantity: 1 },
    ]);
    // grantInventoryItems merges stacks, so add the second hide row directly.
    db()
      .prepare(
        `INSERT INTO inventory_items (character_id, item_definition_id, slot, quantity)
         SELECT ?, id, 7, 1 FROM item_definitions WHERE key = 'item-boar-hide'`,
      )
      .run(characterId);
    expect(quantityOf("item-boar-hide")).toBe(2);

    const result = craftRecipe(characterId, HELMET);
    expect(result.ok).toBe(true);
    expect(quantityOf("item-boar-hide")).toBe(0);
    expect(quantityOf("item-valley-helmet")).toBe(1);
  });

  it("rejects a shortage without consuming anything", async () => {
    await grantInventoryItems(characterId, [
      { itemKey: "item-boar-hide", quantity: 2 },
      { itemKey: "item-boar-sinew", quantity: 1 },
      { itemKey: "item-den-amber", quantity: 1 },
    ]);

    const result = craftRecipe(characterId, HELMET);
    expect(result).toMatchObject({ ok: false, reason: "INSUFFICIENT_MATERIALS" });
    expect(quantityOf("item-boar-hide")).toBe(2);
    expect(quantityOf("item-boar-sinew")).toBe(1);
    expect(quantityOf("item-valley-helmet")).toBe(0);
  });

  it("never treats a locked parcel as a crafting material", async () => {
    await grantInventoryItems(characterId, DEN_INPUTS);
    db()
      .prepare(
        `UPDATE inventory_items SET stack_meta = '{"locked":true}'
          WHERE character_id = ? AND item_definition_id = (SELECT id FROM item_definitions WHERE key = 'item-boar-sinew')`,
      )
      .run(characterId);

    const result = craftRecipe(characterId, HELMET);
    expect(result).toMatchObject({ ok: false, reason: "INSUFFICIENT_MATERIALS" });
    expect(quantityOf("item-boar-hide")).toBe(2);
  });

  it("requires the recipe level and a known recipe", async () => {
    await grantInventoryItems(characterId, DEN_INPUTS);
    setEconomy(1, 0);
    expect(craftRecipe(characterId, HELMET)).toMatchObject({ ok: false, reason: "LEVEL_REQUIRED" });
    setEconomy(3, 0);
    expect(craftRecipe(characterId, "recipe-nope")).toMatchObject({ ok: false, reason: "RECIPE_UNKNOWN" });
  });

  it("enforces and records a Stamp cost atomically", async () => {
    const paid: CraftRecipe = { ...CRAFTING_RECIPES[0], id: "recipe-test-paid", stampCost: 25 };
    await grantInventoryItems(characterId, DEN_INPUTS);

    expect(craftRecipe(characterId, paid.id, [paid])).toMatchObject({ ok: false, reason: "INSUFFICIENT_STAMPS" });
    expect(quantityOf("item-boar-hide")).toBe(2);

    setEconomy(3, 25);
    const result = craftRecipe(characterId, paid.id, [paid]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.inventory.stamps).toBe(0);
    const spend = db()
      .prepare("SELECT quantity, balance_after FROM audit_economy_events WHERE character_id = ? AND event_type = 'stamp_spend'")
      .get(characterId) as { quantity: number; balance_after: number } | undefined;
    expect(spend).toMatchObject({ quantity: -25, balance_after: 0 });
  });

  it("rolls the whole craft back when the output has no slot", async () => {
    // Three material stacks occupy three slots and each keeps a remainder, so
    // nothing frees up; nine single-slot keys fill the other nine.
    await grantInventoryItems(characterId, [
      { itemKey: "item-boar-hide", quantity: 5 },
      { itemKey: "item-boar-sinew", quantity: 5 },
      { itemKey: "item-den-amber", quantity: 5 },
      ...Array.from({ length: 9 }, () => ({ itemKey: "item-garden-key", quantity: 1 })),
    ]);
    expect((db().prepare("SELECT COUNT(*) AS n FROM inventory_items WHERE character_id = ?").get(characterId) as { n: number }).n).toBe(12);

    const result = craftRecipe(characterId, HELMET);
    expect(result).toMatchObject({ ok: false, reason: "INVENTORY_FULL" });
    expect(quantityOf("item-boar-hide")).toBe(5);
    expect(quantityOf("item-valley-helmet")).toBe(0);
  });

  it("upgrades one instance with Boar Sinew and Den Amber", async () => {
    const instanceId = await giveHelmet();
    await grantInventoryItems(characterId, [
      { itemKey: "item-boar-sinew", quantity: 2 },
      { itemKey: "item-den-amber", quantity: 1 },
    ]);

    const result = upgradeGear(characterId, instanceId);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.gearLevel).toBe(2);
    const item = result.inventory.items.find((entry) => entry.itemInstanceId === instanceId);
    expect(item?.gearLevel).toBe(2);
    expect(item?.itemStats.defense).toBeCloseTo(6.6);
    expect(quantityOf("item-boar-sinew")).toBe(0);
    expect(quantityOf("item-den-amber")).toBe(0);

    const audit = db()
      .prepare("SELECT event_type, reason FROM audit_economy_events WHERE character_id = ?")
      .all(characterId) as { event_type: string; reason: string }[];
    expect(audit.some((row) => row.event_type === "item_upgrade" && row.reason === `upgrade:${instanceId}:2`)).toBe(true);
  });

  it("caps gear at level 3", async () => {
    const instanceId = await giveHelmet();
    await grantInventoryItems(characterId, [
      { itemKey: "item-boar-sinew", quantity: 4 },
      { itemKey: "item-den-amber", quantity: 2 },
    ]);

    expect(upgradeGear(characterId, instanceId).ok).toBe(true);
    expect(upgradeGear(characterId, instanceId).ok).toBe(true);
    expect(upgradeGear(characterId, instanceId)).toMatchObject({ ok: false, reason: "GEAR_MAX_LEVEL" });
  });

  it("leaves the item and materials untouched when an upgrade cannot run", async () => {
    const instanceId = await giveHelmet();
    await grantInventoryItems(characterId, [{ itemKey: "item-boar-sinew", quantity: 1 }]);

    expect(upgradeGear(characterId, instanceId)).toMatchObject({ ok: false, reason: "INSUFFICIENT_MATERIALS" });
    const level = getCraftingState(characterId)?.upgrade?.gear.find((gear) => gear.itemInstanceId === instanceId)?.gearLevel;
    expect(level).toBe(1);
    expect(quantityOf("item-boar-sinew")).toBe(1);
  });

  it("rejects foreign gear and a courier below the rule level", async () => {
    expect(upgradeGear(characterId, 999_999)).toMatchObject({ ok: false, reason: "GEAR_NOT_OWNED" });
    const instanceId = await giveHelmet();
    setEconomy(1, 0);
    expect(upgradeGear(characterId, instanceId)).toMatchObject({ ok: false, reason: "LEVEL_REQUIRED" });
  });

  it("keeps the level through re-equipping and scales derived combat stats", async () => {
    const instanceId = await giveHelmet();
    await grantInventoryItems(characterId, [
      { itemKey: "item-boar-sinew", quantity: 2 },
      { itemKey: "item-den-amber", quantity: 1 },
    ]);
    expect(upgradeGear(characterId, instanceId).ok).toBe(true);
    // Not equipped yet: the bag copy is upgraded, the courier is not.
    expect(getDerivedEquipmentStats(characterId, BASE_STATS).defense).toBe(8);

    expect(equipItem(characterId, instanceId).ok).toBe(true);
    expect(getDerivedEquipmentStats(characterId, BASE_STATS).defense).toBeCloseTo(14.6);

    expect(unequipItem(characterId, "head").ok).toBe(true);
    expect(equipItem(characterId, instanceId).ok).toBe(true);
    expect(getDerivedEquipmentStats(characterId, BASE_STATS).defense).toBeCloseTo(14.6);
  });

  it("reports authoritative owned/required counts for the panel", async () => {
    await grantInventoryItems(characterId, [
      { itemKey: "item-boar-hide", quantity: 1 },
      { itemKey: "item-boar-sinew", quantity: 2 },
      { itemKey: "item-den-amber", quantity: 1 },
    ]);
    const state = getCraftingState(characterId);
    expect(state).not.toBeNull();
    const helmet = state?.recipes.find((recipe) => recipe.id === HELMET);
    expect(helmet?.canCraft).toBe(false);
    expect(helmet?.materials.find((material) => material.key === "item-boar-hide")).toMatchObject({
      owned: 1,
      required: 2,
      ok: false,
    });
  });
});

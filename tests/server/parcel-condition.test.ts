import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/src/config/index.ts", () => ({
  server: { port: 3001, host: "0.0.0.0", nodeEnv: "testing", isDev: true, corsAllowedOrigins: [], debug: false },
  db: { file: ":memory:" },
  auth: { jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x", accessTokenTtlSeconds: 900, refreshTokenTtlSeconds: 604800, bcryptRounds: 4 },
  oidc: { clientId: "test", redirectUri: "http://localhost/callback", scopes: "openid", discoveryUrl: "https://test/.well-known", issuer: "https://test", jwksTtlSeconds: 600 },
  ai: { enabled: false, port: 3101, modelPath: "", mmprojPath: "", idleMs: 600000, warmupTimeoutMs: 90000, requestTimeoutMs: 4000, monsterDecisionIntervalMs: 5000, maxTokensMonster: 40, maxTokensNpc: 160, npcTalkMinIntervalMs: 6000 },
}));

import { runMigrations } from "../../server/src/db/migrate.ts";
import { closeDb, getDb } from "../../server/src/db/connection.ts";
import { findOrCreateAccountByAshatId } from "../../server/src/models/Account.ts";
import { createCharacter, getCharacterProfile } from "../../server/src/models/Character.ts";
import { getCharacterClasses } from "../../server/src/models/CharacterClass.ts";
import { equipItem, getInventoryState } from "../../server/src/models/Equipment.ts";
import { acceptQuest, completeDelivery, getQuestInventory, getQuestState } from "../../server/src/models/Quest.ts";
import {
  degradeParcelIntegrity,
  parcelQuality,
  parcelRewardMultiplier,
  parcelWearPerTile,
  recordParcelTravel,
  settleParcelTravel,
} from "../../server/src/models/ParcelCondition.ts";

const NO_GEAR = { navigationBonus: 0, fragileProtection: 0 };

afterEach(async () => {
  await closeDb();
  vi.restoreAllMocks();
});

async function makeCharacter(name: string): Promise<number> {
  await runMigrations();
  const account = await findOrCreateAccountByAshatId({ ashatUserId: name, username: name, displayName: name, role: "Member" });
  const cls = (await getCharacterClasses())[0];
  const created = await createCharacter({ accountId: account.id, name, classId: cls.id, appearance: {}, cls });
  if (!created.ok) throw new Error("character creation failed");
  return created.character.id;
}

/** The bound-parcel row, ignoring any gear the character also owns. */
function parcelRow(characterId: number): { id: number; stack_meta: string } {
  const row = getDb()
    .prepare("SELECT id, stack_meta FROM inventory_items WHERE character_id = ? AND stack_meta LIKE '%\"locked\":true%' LIMIT 1")
    .get(characterId) as { id: number; stack_meta: string } | undefined;
  if (row === undefined) throw new Error("no parcel carried");
  return row;
}

/** The carried parcel's persisted stack metadata. */
function parcelMeta(characterId: number): Record<string, unknown> {
  return JSON.parse(parcelRow(characterId).stack_meta) as Record<string, unknown>;
}

/** Grant and equip a catalog item by display name (tests the real equip path). */
function equipByName(characterId: number, name: string): void {
  const def = getDb().prepare("SELECT id FROM item_definitions WHERE name = ? LIMIT 1").get(name) as { id: number } | undefined;
  if (def === undefined) throw new Error(`missing item definition: ${name}`);
  const inserted = getDb().prepare("INSERT INTO inventory_items (character_id, item_definition_id, slot, quantity) VALUES (?, ?, NULL, 1)").run(characterId, def.id);
  expect(equipItem(characterId, Number(inserted.lastInsertRowid)).ok).toBe(true);
}

/** Walk the parcel forward through the real travel path, then flush it. */
function walk(characterId: number, tiles: number): void {
  for (let step = 0; step < tiles; step += 1) recordParcelTravel(characterId, 1);
  settleParcelTravel(characterId);
}

describe("parcel wear math", () => {
  it("charges wear per tile and halves it with navigation gear", () => {
    expect(parcelWearPerTile("normal", NO_GEAR)).toBeCloseTo(0.25);
    expect(parcelWearPerTile("urgent", NO_GEAR)).toBeCloseTo(0.35);
    expect(parcelWearPerTile("fragile", NO_GEAR)).toBeCloseTo(0.75);
    expect(parcelWearPerTile("normal", { ...NO_GEAR, navigationBonus: 1 })).toBeCloseTo(0.125);
    expect(parcelWearPerTile("normal", { ...NO_GEAR, navigationBonus: 0.5 })).toBeCloseTo(1 / 6);
  });

  it("cushions fragile parcels with fragileProtection and nothing else", () => {
    expect(parcelWearPerTile("fragile", { ...NO_GEAR, fragileProtection: 1 })).toBeCloseTo(0.375);
    expect(parcelWearPerTile("normal", { ...NO_GEAR, fragileProtection: 1 })).toBeCloseTo(0.25);
  });

  it("clamps integrity to 0..100 and bands it into quality tiers", () => {
    expect(degradeParcelIntegrity(100, "normal", 40, NO_GEAR)).toBeCloseTo(90);
    expect(degradeParcelIntegrity(5, "fragile", 40, NO_GEAR)).toBe(0);
    expect(degradeParcelIntegrity(100, "normal", 0, NO_GEAR)).toBe(100);
    expect(parcelQuality(100)).toBe("pristine");
    expect(parcelQuality(90)).toBe("pristine");
    expect(parcelQuality(70)).toBe("good");
    expect(parcelQuality(40)).toBe("worn");
    expect(parcelQuality(39.99)).toBe("damaged");
    expect(parcelRewardMultiplier("pristine")).toBe(1);
    expect(parcelRewardMultiplier("damaged")).toBe(0.5);
  });
});

describe("parcel condition on deliveries", () => {
  it("pays in full for a parcel that has not been walked", async () => {
    const id = await makeCharacter("parcel-fresh");
    expect((await acceptQuest(id, "quest-village-welcome")).ok).toBe(true);
    expect(parcelMeta(id).integrity).toBe(100);

    const done = await completeDelivery(id, "npc-biscuit");
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.stamps).toBe(8);
    expect(done.xp).toBe(40);
    expect(done.parcel).toMatchObject({ condition: "normal", integrity: 100, quality: "pristine", multiplier: 1, travelled: 0 });
    expect(done.message).toBe("Delivery complete: Welcome to Clover Village");
  });

  it("wears the parcel while it is carried and reports that wear to the tracker", async () => {
    const id = await makeCharacter("parcel-worn");
    expect((await acceptQuest(id, "quest-village-welcome")).ok).toBe(true);
    walk(id, 76);

    expect(parcelMeta(id).integrity).toBeCloseTo(81);
    expect(parcelMeta(id).travelled).toBe(76);
    const active = (await getQuestState(id)).find((quest) => quest.questId === "quest-village-welcome");
    expect(active?.parcel).toMatchObject({ condition: "normal", integrity: 81, quality: "good", travelled: 76 });
  });

  it("exposes the wear to the inventory, profile, and quest inventory snapshots", async () => {
    const id = await makeCharacter("parcel-snapshots");
    expect((await acceptQuest(id, "quest-village-welcome")).ok).toBe(true);
    // A loose item shares the payload but never reports wear.
    const compass = getDb().prepare("SELECT id FROM item_definitions WHERE name = ? LIMIT 1").get("Route Compass") as { id: number };
    getDb().prepare("INSERT INTO inventory_items (character_id, item_definition_id, slot, quantity) VALUES (?, ?, NULL, 1)").run(id, compass.id);
    walk(id, 40);

    const expected = { condition: "normal", integrity: 90, quality: "pristine", travelled: 40 };
    expect(getInventoryState(id).items.find((item) => item.locked)?.parcel).toMatchObject(expected);
    expect(getInventoryState(id).items.filter((item) => !item.locked).map((item) => item.parcel)).toEqual([null]);
    expect(getQuestInventory(id).find((item) => item.locked)?.parcel).toMatchObject(expected);
    const profile = await getCharacterProfile(id);
    expect(profile?.inventory.items.find((item) => item.parcel !== null)?.parcel).toMatchObject(expected);
  });

  it("scales Stamps and XP by the quality of the parcel that arrives", async () => {
    const id = await makeCharacter("parcel-reward");
    expect((await acceptQuest(id, "quest-village-welcome")).ok).toBe(true);
    walk(id, 76);

    const done = await completeDelivery(id, "npc-biscuit");
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.parcel).toMatchObject({ integrity: 81, quality: "good", multiplier: 0.9 });
    expect(done.stamps).toBe(7); // 8 × 0.9, rounded
    expect(done.xp).toBe(36); // 40 × 0.9
    expect(done.message).toContain("arrived good");
  });

  it.each([
    { name: "pristine", tiles: 0, reward: 8 },
    { name: "good", tiles: 76, reward: 7 },
    { name: "damaged", tiles: 260, reward: 4 },
  ])("records the actual Stamp grant for a $name delivery", async ({ name, tiles, reward }) => {
    const id = await makeCharacter(`audit-${name}`);
    getDb().prepare("UPDATE characters SET stamps = ? WHERE id = ?").run(17, id);
    expect((await acceptQuest(id, "quest-village-welcome")).ok).toBe(true);
    walk(id, tiles);

    const done = await completeDelivery(id, "npc-biscuit");
    expect(done.ok).toBe(true);
    if (!done.ok) throw new Error("delivery failed");
    expect(done.stamps).toBe(17 + reward);
    const character = getDb().prepare("SELECT stamps FROM characters WHERE id = ?").get(id) as { stamps: number };
    const events = getDb().prepare("SELECT quantity, balance_after, reason FROM audit_economy_events WHERE character_id = ? AND event_type = 'quest_reward'").all(id);
    expect(character.stamps).toBe(done.stamps);
    expect(events).toEqual([{ quantity: reward, balance_after: done.stamps, reason: "quest-village-welcome" }]);

    expect((await completeDelivery(id, "npc-biscuit")).ok).toBe(false);
    expect(getDb().prepare("SELECT COUNT(*) AS count FROM audit_economy_events WHERE character_id = ? AND event_type = 'quest_reward'").get(id)).toEqual({ count: 1 });
  });

  it("still completes a damaged parcel, for the reduced reward", async () => {
    const id = await makeCharacter("parcel-damaged");
    expect((await acceptQuest(id, "quest-village-welcome")).ok).toBe(true);
    walk(id, 260); // 65 wear → 35 integrity

    const done = await completeDelivery(id, "npc-biscuit");
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.parcel?.quality).toBe("damaged");
    expect(done.stamps).toBe(4); // 8 × 0.5
    expect(done.xp).toBe(20); // 40 × 0.5
  });

  it("batches wear between flushes but never loses it", async () => {
    const id = await makeCharacter("parcel-batch");
    expect((await acceptQuest(id, "quest-village-welcome")).ok).toBe(true);
    recordParcelTravel(id, 1);
    const afterFirst = Number(parcelMeta(id).integrity);
    recordParcelTravel(id, 1); // inside the flush window: buffered, not yet written
    expect(Number(parcelMeta(id).integrity)).toBe(afterFirst);
    settleParcelTravel(id);
    expect(Number(parcelMeta(id).integrity)).toBeCloseTo(afterFirst - 0.25);
    expect(parcelMeta(id).travelled).toBe(2);
  });
});

describe("courier gear changes the wear", () => {
  it("lets a route compass shorten the charged route", async () => {
    const plain = await makeCharacter("parcel-plain");
    expect((await acceptQuest(plain, "quest-village-welcome")).ok).toBe(true);
    walk(plain, 76);
    expect(parcelMeta(plain).integrity).toBeCloseTo(81);

    const guided = await makeCharacter("parcel-guided");
    equipByName(guided, "Route Compass");
    expect((await acceptQuest(guided, "quest-village-welcome")).ok).toBe(true);
    walk(guided, 76);
    expect(parcelMeta(guided).integrity).toBeCloseTo(90.5);

    const done = await completeDelivery(guided, "npc-biscuit");
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.parcel?.quality).toBe("pristine");
    expect(done.stamps).toBe(8);
  });

  it("lets the courier satchel cushion a fragile parcel", async () => {
    const bare = await makeCharacter("parcel-fragile-bare");
    expect((await acceptQuest(bare, "quest-village-welcome")).ok).toBe(true);
    markFragile(bare);
    walk(bare, 76);
    expect(parcelMeta(bare).integrity).toBeCloseTo(43); // 0.75 × 76 = 57 wear

    const padded = await makeCharacter("parcel-fragile-padded");
    equipByName(padded, "Courier Satchel");
    expect((await acceptQuest(padded, "quest-village-welcome")).ok).toBe(true);
    markFragile(padded);
    walk(padded, 76);
    expect(parcelMeta(padded).integrity).toBeCloseTo(71.5); // 0.375 × 76 = 28.5 wear
  });
});

/** Retag the carried parcel as fragile, as the authored fragile route would. */
function markFragile(characterId: number): void {
  const row = parcelRow(characterId);
  const meta = JSON.parse(row.stack_meta) as Record<string, unknown>;
  getDb().prepare("UPDATE inventory_items SET stack_meta = ? WHERE id = ?").run(JSON.stringify({ ...meta, condition: "fragile" }), row.id);
}

import { describe, expect, it } from "vitest";
import monstersJson from "../../src/data/monsters.json";
import itemsJson from "../../src/data/items.json";

/**
 * Slice C reward content (design/phase6-plan.md §4): the Den is the only source
 * of the unique level-3 gear set and its upgrade materials. These tests pin the
 * authored loot table so a future balance pass cannot silently remove a reward
 * or point one at an item that does not exist.
 */

interface LootEntry {
  key: string;
  chance: number;
  quantity: number;
}

interface MonsterEntry {
  key: string;
  lootTable: LootEntry[];
}

const MONSTERS = monstersJson.monsters as unknown as MonsterEntry[];
const ITEMS = itemsJson.items as unknown as Array<Record<string, unknown>>;
const ITEM_BY_ID = new Map(ITEMS.map((item) => [String(item.id), item]));

const BOSS = MONSTERS.find((monster) => monster.key === "monster-great-boar");
const UNIQUE_GEAR = ["item-valley-helmet", "item-valley-bow", "item-valley-cloak"];
const UPGRADE_MATERIALS = ["item-boar-sinew", "item-den-amber"];

function lootOf(monsterKey: string): LootEntry[] {
  return MONSTERS.find((monster) => monster.key === monsterKey)?.lootTable ?? [];
}

function drop(monsterKey: string, itemKey: string): LootEntry | undefined {
  return lootOf(monsterKey).find((entry) => entry.key === itemKey);
}

describe("Den rewards — authored loot", () => {
  it("drops the trophy tusk, every unique gear piece and both upgrade materials", () => {
    expect(BOSS).toBeDefined();
    for (const key of ["item-great-boar-tusk", ...UNIQUE_GEAR, ...UPGRADE_MATERIALS]) {
      expect(drop("monster-great-boar", key), key).toBeDefined();
    }
  });

  it("guarantees the tusk, sinew and at least one unique gear piece per kill", () => {
    expect(drop("monster-great-boar", "item-great-boar-tusk")?.chance).toBe(1);
    expect(drop("monster-great-boar", "item-boar-sinew")?.chance).toBe(1);
    const guaranteedGear = UNIQUE_GEAR.filter(
      (key) => (drop("monster-great-boar", key)?.chance ?? 0) >= 1,
    );
    expect(guaranteedGear.length).toBeGreaterThanOrEqual(1);
  });

  it("drops upgrade materials from the sentinels too, at a lower rate", () => {
    for (const key of UPGRADE_MATERIALS) {
      const sentinel = drop("monster-den-sentinel", key);
      expect(sentinel, key).toBeDefined();
      expect(sentinel!.chance).toBeGreaterThan(0);
      expect(sentinel!.chance).toBeLessThan(1);
    }
  });

  it("references only real items with sane chances and quantities", () => {
    for (const monster of MONSTERS) {
      for (const entry of monster.lootTable) {
        expect(ITEM_BY_ID.has(entry.key), `${monster.key} → ${entry.key}`).toBe(true);
        expect(entry.chance).toBeGreaterThanOrEqual(0);
        expect(entry.chance).toBeLessThanOrEqual(1);
        expect(Number.isInteger(entry.quantity)).toBe(true);
        expect(entry.quantity).toBeGreaterThanOrEqual(1);
      }
    }
  });
});

describe("Den rewards — unique gear", () => {
  it("authors three level-3 equipment pieces in head, weapon and body slots", () => {
    const expected: Record<string, string> = {
      "item-valley-helmet": "head",
      "item-valley-bow": "weapon",
      "item-valley-cloak": "body",
    };
    for (const [key, slot] of Object.entries(expected)) {
      const item = ITEM_BY_ID.get(key);
      expect(item, key).toBeDefined();
      expect(item!.category).toBe("equipment");
      expect(item!.equipmentSlot).toBe(slot);
      expect(item!.requiredLevel).toBe(3);
      expect(item!.rarity).toBe("rare");
      const stats = item!.stats as Record<string, number | undefined> | undefined;
      const effects = item!.courierEffects as Record<string, number | undefined> | undefined;
      expect((stats?.attack ?? 0) + (stats?.defense ?? 0)).toBeGreaterThan(0);
      if (key === "item-valley-cloak") expect(effects?.weatherProtection).toBe(1);
    }
  });

  it("keeps the gear exclusive to the Den boss", () => {
    for (const monster of MONSTERS) {
      if (monster.key === "monster-great-boar") continue;
      for (const entry of monster.lootTable) {
        expect(UNIQUE_GEAR.includes(entry.key), `${monster.key} should not drop ${entry.key}`).toBe(false);
      }
    }
  });

  it("names the upgrade materials as materials, not equipment", () => {
    for (const key of UPGRADE_MATERIALS) {
      const item = ITEM_BY_ID.get(key);
      expect(item?.category, key).toBe("material");
      expect(item?.equipmentSlot, key).toBeUndefined();
    }
  });
});

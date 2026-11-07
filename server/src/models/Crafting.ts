import recipesJson from "../../../src/data/recipes.json" with { type: "json" };
import type {
  CraftRecipe,
  CraftingState,
  GearUpgradeRule,
  GearUpgradeView,
} from "../../../src/types/CraftingTypes.ts";
import { gearLevelOf, scaleGearStats, withGearLevel } from "../../../src/game/gear.ts";
import { getDb } from "../db/connection.ts";
import {
  auditInventoryEvent,
  getEffectiveSlotCount,
  getInventoryState,
  type InventoryState,
} from "./Equipment.ts";

/** Authored recipes and upgrade rules; validated at boot via scripts/validate-content.ts. */
export const CRAFTING_RECIPES = (recipesJson as unknown as { recipes: CraftRecipe[] }).recipes;
export const GEAR_UPGRADES = (recipesJson as unknown as { upgrades: GearUpgradeRule[] }).upgrades;
const GEAR_UPGRADE = GEAR_UPGRADES[0] ?? null;

export function recipeById(id: string): CraftRecipe | null {
  return CRAFTING_RECIPES.find((recipe) => recipe.id === id) ?? null;
}

export type CraftFailure =
  | "RECIPE_UNKNOWN"
  | "LEVEL_REQUIRED"
  | "INSUFFICIENT_MATERIALS"
  | "INSUFFICIENT_STAMPS"
  | "INVENTORY_FULL";

export type CraftResult =
  | { ok: true; inventory: InventoryState; message: string }
  | { ok: false; reason: CraftFailure };

export type UpgradeFailure =
  | "UPGRADE_UNKNOWN"
  | "GEAR_NOT_OWNED"
  | "GEAR_MAX_LEVEL"
  | "LEVEL_REQUIRED"
  | "INSUFFICIENT_MATERIALS"
  | "INSUFFICIENT_STAMPS";

export type GearUpgradeResult =
  | { ok: true; inventory: InventoryState; gearLevel: number; message: string }
  | { ok: false; reason: UpgradeFailure };

interface Row {
  id: number;
  quantity: number;
  slot: number | null;
  stack_meta: string | null;
  definition_id: number;
  max_stack: number;
}

interface DefinitionRow {
  id: number;
  key: string;
  name: string;
  description: string;
  category: string;
  rarity: string;
  icon: string | null;
  max_stack: number;
  equipment_slot: string | null;
}

interface Allocation {
  row: Row;
  take: number;
}

function characterEconomy(characterId: number): { level: number; stamps: number } | null {
  const row = getDb()
    .prepare("SELECT level, stamps FROM characters WHERE id = ?")
    .get(characterId) as { level?: number; stamps?: number } | undefined;
  if (row === undefined) return null;
  return { level: Number(row.level ?? 1), stamps: Number(row.stamps ?? 0) };
}

function definition(key: string): DefinitionRow | null {
  const row = getDb()
    .prepare(
      `SELECT id, key, name, description, category, rarity, icon, max_stack, equipment_slot
         FROM item_definitions WHERE key = ? AND is_deleted = 0 LIMIT 1`,
    )
    .get(key) as DefinitionRow | undefined;
  return row === undefined ? null : row;
}

/** Unlocked stacks for one item key, oldest first. */
function stacksFor(characterId: number, definitionId: number): Row[] {
  const rows = getDb()
    .prepare(
      `SELECT id, quantity, slot, stack_meta, item_definition_id AS definition_id
         FROM inventory_items
        WHERE character_id = ? AND item_definition_id = ?
        ORDER BY id ASC`,
    )
    .all(characterId, definitionId) as unknown as Row[];
  return rows
    .filter((row) => !isLocked(row.stack_meta))
    .map((row) => ({ ...row, max_stack: 1 }));
}

/** Material totals that crafting/upgrading may consume (locked parcels never count). */
function ownedMaterials(characterId: number): Map<string, number> {
  const rows = getDb()
    .prepare(
      `SELECT i.quantity, i.stack_meta, d.key
         FROM inventory_items i JOIN item_definitions d ON d.id = i.item_definition_id
        WHERE i.character_id = ? AND d.is_deleted = 0`,
    )
    .all(characterId) as { quantity: number; stack_meta: string | null; key: string }[];
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (isLocked(row.stack_meta)) continue;
    totals.set(row.key, (totals.get(row.key) ?? 0) + Number(row.quantity ?? 0));
  }
  return totals;
}

function isLocked(raw: string | null): boolean {
  if (raw === null) return false;
  try {
    return (JSON.parse(raw) as { locked?: unknown }).locked === true;
  } catch {
    return false;
  }
}

/** Allocate stack-aware material removals, or null when anything is short. */
function allocateMaterials(
  characterId: number,
  materials: readonly { key: string; quantity: number }[],
): Allocation[] | null {
  const allocations: Allocation[] = [];
  for (const material of materials) {
    const materialDef = definition(material.key);
    if (materialDef === null) return null;
    const stacks = stacksFor(characterId, materialDef.id);
    let remaining = material.quantity;
    for (const row of stacks) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Number(row.quantity));
      if (take <= 0) continue;
      allocations.push({ row, take });
      remaining -= take;
    }
    if (remaining > 0) return null;
  }
  return allocations;
}

function removeAllocations(characterId: number, allocations: Allocation[], reason: string): void {
  const db = getDb();
  for (const { row, take } of allocations) {
    auditInventoryEvent(characterId, "item_remove", row.id, -take, reason);
    if (take >= Number(row.quantity)) {
      db.prepare("DELETE FROM inventory_items WHERE id = ? AND character_id = ?").run(row.id, characterId);
    } else {
      db.prepare("UPDATE inventory_items SET quantity = quantity - ? WHERE id = ? AND character_id = ?")
        .run(take, row.id, characterId);
    }
  }
}

/** The authoritative recipe list with owned/required counts; null for an unknown character. */
export function getCraftingState(characterId: number): CraftingState | null {
  const economy = characterEconomy(characterId);
  if (economy === null) return null;
  const owned = ownedMaterials(characterId);
  return {
    level: economy.level,
    stamps: economy.stamps,
    recipes: CRAFTING_RECIPES.map((recipe) => {
      const output = definition(recipe.output.key);
      const materials = recipe.materials.map((material) => {
        const item = definition(material.key);
        const count = owned.get(material.key) ?? 0;
        return {
          key: material.key,
          name: item?.name ?? material.key,
          icon: item?.icon ?? null,
          owned: count,
          required: material.quantity,
          ok: count >= material.quantity,
        };
      });
      return {
        id: recipe.id,
        output: {
          key: recipe.output.key,
          name: output?.name ?? recipe.output.key,
          icon: output?.icon ?? null,
          description: output?.description ?? "",
          rarity: output?.rarity ?? "common",
          equipmentSlot: output?.equipment_slot ?? null,
        },
        materials,
        stampCost: recipe.stampCost,
        requiredLevel: recipe.requiredLevel,
        canCraft:
          economy.level >= recipe.requiredLevel &&
          economy.stamps >= recipe.stampCost &&
          materials.every((material) => material.ok),
      };
    }),
    upgrade: upgradeView(characterId, economy, owned),
  };
}

function upgradeView(
  characterId: number,
  economy: { level: number; stamps: number },
  owned: Map<string, number>,
): GearUpgradeView | null {
  const rule = GEAR_UPGRADE;
  if (rule === null) return null;
  const materials = rule.materials.map((material) => {
    const item = definition(material.key);
    const count = owned.get(material.key) ?? 0;
    return {
      key: material.key,
      name: item?.name ?? material.key,
      icon: item?.icon ?? null,
      owned: count,
      required: material.quantity,
      ok: count >= material.quantity,
    };
  });
  const rows = getDb()
    .prepare(
      `SELECT i.id, i.stack_meta, d.key, d.name, d.icon, d.equipment_slot, d.base_stats,
              e.item_instance_id AS equipped
         FROM inventory_items i
         JOIN item_definitions d ON d.id = i.item_definition_id
         LEFT JOIN equipment e ON e.item_instance_id = i.id
        WHERE i.character_id = ? AND d.category = 'equipment' AND d.equipment_slot IS NOT NULL
        ORDER BY i.id ASC`,
    )
    .all(characterId) as unknown as {
    id: number;
    stack_meta: string | null;
    key: string;
    name: string;
    icon: string | null;
    equipment_slot: string | null;
    base_stats: string | null;
    equipped: number | null;
  }[];
  return {
    requiredLevel: rule.requiredLevel,
    stampCost: rule.stampCost,
    maxLevel: rule.maxLevel,
    statBonusPerLevel: rule.statBonusPerLevel,
    materials,
    canAfford:
      economy.level >= rule.requiredLevel &&
      economy.stamps >= rule.stampCost &&
      materials.every((material) => material.ok),
    gear: rows
      .filter((row) => !isLocked(row.stack_meta))
      .map((row) => {
        const level = gearLevelOf(row.stack_meta);
        const baseStats = parseStats(row.base_stats);
        const nextLevel = Math.min(rule.maxLevel, level + 1);
        return {
          itemInstanceId: Number(row.id),
          itemKey: row.key,
          name: row.name,
          icon: row.icon,
          equipmentSlot: row.equipment_slot,
          equipped: row.equipped !== null,
          gearLevel: level,
          nextLevel,
          maxLevel: rule.maxLevel,
          itemStats: scaleGearStats(baseStats, level),
          nextItemStats: scaleGearStats(baseStats, nextLevel),
        };
      }),
  };
}

/**
 * Craft one recipe for a character. Every check runs here, server-side; the
 * caller only supplies the id, and station/range is re-checked by the socket
 * layer before this function runs. Materials, output and Stamps move inside a
 * single transaction, so a rejected craft never consumes anything.
 */
export function craftRecipe(
  characterId: number,
  recipeId: string,
  recipes: readonly CraftRecipe[] = CRAFTING_RECIPES,
): CraftResult {
  const recipe = recipes.find((entry) => entry.id === recipeId);
  if (recipe === undefined) return { ok: false, reason: "RECIPE_UNKNOWN" };

  const economy = characterEconomy(characterId);
  if (economy === null) return { ok: false, reason: "RECIPE_UNKNOWN" };
  if (economy.level < recipe.requiredLevel) return { ok: false, reason: "LEVEL_REQUIRED" };
  if (economy.stamps < recipe.stampCost) return { ok: false, reason: "INSUFFICIENT_STAMPS" };

  const outputDef = definition(recipe.output.key);
  if (outputDef === null) return { ok: false, reason: "RECIPE_UNKNOWN" };

  const allocations = allocateMaterials(characterId, recipe.materials);
  if (allocations === null) return { ok: false, reason: "INSUFFICIENT_MATERIALS" };

  const db = getDb();
  db.exec("BEGIN");
  try {
    removeAllocations(characterId, allocations, `craft:${recipe.id}`);

    const plan = storagePlan(characterId, outputDef, recipe.output.quantity);
    if (plan === null) {
      db.exec("ROLLBACK");
      return { ok: false, reason: "INVENTORY_FULL" };
    }

    for (const merge of plan.merge) {
      db.prepare("UPDATE inventory_items SET quantity = quantity + ? WHERE id = ? AND character_id = ?")
        .run(merge.quantity, merge.instanceId, characterId);
      auditInventoryEvent(characterId, "item_grant", merge.instanceId, merge.quantity, `craft:${recipe.id}`);
    }
    for (const created of plan.create) {
      const inserted = db
        .prepare(
          "INSERT INTO inventory_items (character_id, item_definition_id, slot, quantity) VALUES (?, ?, ?, ?)",
        )
        .run(characterId, outputDef.id, created.slot, created.quantity);
      auditInventoryEvent(
        characterId,
        "item_grant",
        Number(inserted.lastInsertRowid),
        created.quantity,
        `craft:${recipe.id}`,
      );
    }

    if (recipe.stampCost > 0) {
      spendStamps(characterId, recipe.stampCost, economy.stamps, `craft:${recipe.id}`);
    }

    db.exec("COMMIT");
    return {
      ok: true,
      inventory: getInventoryState(characterId),
      message: `Crafted ${outputDef.name}.`,
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* preserve the original failure */
    }
    throw err;
  }
}

/**
 * Raise one owned gear instance by a level. The level is written into that
 * instance's stack_meta, so it follows the item through bag moves and equips;
 * no other copy gains the bonus. Materials are consumed and the level is
 * written in one transaction.
 */
export function upgradeGear(
  characterId: number,
  itemInstanceId: number,
  rule: GearUpgradeRule | null = GEAR_UPGRADE,
): GearUpgradeResult {
  if (rule === null) return { ok: false, reason: "UPGRADE_UNKNOWN" };
  const economy = characterEconomy(characterId);
  if (economy === null) return { ok: false, reason: "GEAR_NOT_OWNED" };
  if (economy.level < rule.requiredLevel) return { ok: false, reason: "LEVEL_REQUIRED" };

  const item = getDb()
    .prepare(
      `SELECT i.id, i.stack_meta, i.quantity, d.key, d.name, d.category, d.equipment_slot, d.base_stats
         FROM inventory_items i JOIN item_definitions d ON d.id = i.item_definition_id
        WHERE i.id = ? AND i.character_id = ? AND d.is_deleted = 0 LIMIT 1`,
    )
    .get(itemInstanceId, characterId) as {
    id: number;
    stack_meta: string | null;
    quantity: number;
    key: string;
    name: string;
    category: string;
    equipment_slot: string | null;
    base_stats: string | null;
  } | undefined;
  if (
    item === undefined ||
    item.category !== "equipment" ||
    item.equipment_slot === null ||
    isLocked(item.stack_meta) ||
    Number(item.quantity) !== 1
  ) {
    return { ok: false, reason: "GEAR_NOT_OWNED" };
  }

  const currentLevel = gearLevelOf(item.stack_meta);
  if (currentLevel >= rule.maxLevel) return { ok: false, reason: "GEAR_MAX_LEVEL" };
  if (economy.stamps < rule.stampCost) return { ok: false, reason: "INSUFFICIENT_STAMPS" };

  const allocations = allocateMaterials(characterId, rule.materials);
  if (allocations === null) return { ok: false, reason: "INSUFFICIENT_MATERIALS" };

  const nextLevel = currentLevel + 1;
  const reason = `upgrade:${itemInstanceId}:${nextLevel}`;
  const db = getDb();
  db.exec("BEGIN");
  try {
    removeAllocations(characterId, allocations, reason);
    db.prepare("UPDATE inventory_items SET stack_meta = ? WHERE id = ? AND character_id = ?")
      .run(withGearLevel(item.stack_meta, nextLevel), itemInstanceId, characterId);
    auditInventoryEvent(characterId, "item_upgrade", itemInstanceId, 0, reason);
    if (rule.stampCost > 0) spendStamps(characterId, rule.stampCost, economy.stamps, reason);
    db.exec("COMMIT");
    return {
      ok: true,
      inventory: getInventoryState(characterId),
      gearLevel: nextLevel,
      message: `${item.name} upgraded to level ${nextLevel}.`,
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* preserve the original failure */
    }
    throw err;
  }
}

function spendStamps(characterId: number, cost: number, balance: number, reason: string): void {
  const db = getDb();
  db.prepare("UPDATE characters SET stamps = stamps - ?, updated_at = ? WHERE id = ?")
    .run(cost, new Date().toISOString(), characterId);
  db.prepare(
    `INSERT INTO audit_economy_events (character_id, event_type, item_definition_id, quantity, balance_after, reason)
     VALUES (?, 'stamp_spend', NULL, ?, ?, ?)`,
  ).run(characterId, -cost, balance - cost, reason);
}

interface StoragePlan {
  merge: { instanceId: number; quantity: number }[];
  create: { slot: number; quantity: number }[];
}

/**
 * Decide where the output fits. Called after materials were removed, so a
 * stack the craft consumed entirely already frees its slot.
 */
function storagePlan(characterId: number, output: DefinitionRow, quantity: number): StoragePlan | null {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, quantity, slot, stack_meta, item_definition_id AS definition_id
         FROM inventory_items WHERE character_id = ? ORDER BY id ASC`,
    )
    .all(characterId) as unknown as Row[];
  const maxStack = Math.max(1, Number(output.max_stack ?? 1));
  const plan: StoragePlan = { merge: [], create: [] };
  let remaining = quantity;

  if (maxStack > 1) {
    for (const row of rows) {
      if (remaining <= 0) break;
      if (row.definition_id !== output.id || isLocked(row.stack_meta)) continue;
      const room = maxStack - Number(row.quantity);
      if (room <= 0) continue;
      const add = Math.min(room, remaining);
      plan.merge.push({ instanceId: row.id, quantity: add });
      remaining -= add;
    }
  }
  if (remaining <= 0) return plan;

  const usedSlots = new Set(rows.filter((row) => row.slot !== null).map((row) => Number(row.slot)));
  const slotCount = getEffectiveSlotCount(characterId);
  while (remaining > 0) {
    let slot: number | null = null;
    for (let candidate = 0; candidate < slotCount; candidate++) {
      if (!usedSlots.has(candidate)) {
        slot = candidate;
        break;
      }
    }
    if (slot === null) return null;
    usedSlots.add(slot);
    const add = Math.min(maxStack, remaining);
    plan.create.push({ slot, quantity: add });
    remaining -= add;
  }
  return plan;
}

function parseStats(raw: string | null): Record<string, number> {
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>)
        .filter(([, value]) => typeof value === "number" && Number.isFinite(value)),
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

import { describe, expect, it } from "vitest";
import recipesJson from "../../src/data/recipes.json";
import itemsJson from "../../src/data/items.json";
import npcsJson from "../../src/data/npcs.json";
import { validateGearUpgrades, validateRecipes } from "../../src/systems/ContentValidator.ts";
import { MAPS } from "../../src/game/Maps.ts";
import { findFocusedTarget } from "../../src/systems/InteractionSystem.ts";
import type { CraftRecipe } from "../../src/types/CraftingTypes.ts";

const recipes = (recipesJson as unknown as { recipes: CraftRecipe[] }).recipes;
const items = itemsJson.items as unknown as { id: string; category: string; equipmentSlot?: string; requiredLevel?: number }[];
const itemIds = new Set(items.map((item) => item.id));
const interactableIds = new Set(
  Object.values(MAPS).flatMap((map) => map.interactables.map((object) => object.id)),
);

const upgrades = (recipesJson as unknown as { upgrades: import("../../src/types/CraftingTypes.ts").GearUpgradeRule[] }).upgrades;

const DEN_MATERIALS = new Set([
  "item-great-boar-tusk",
  "item-boar-sinew",
  "item-den-amber",
]);

describe("shipped crafting recipes", () => {
  it("validates against the real items, station and map registry", () => {
    const result = validateRecipes(recipes, itemIds, interactableIds);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("crafts the full Valley Set at the village station", () => {
    expect(recipes.map((recipe) => recipe.output.key).sort()).toEqual([
      "item-valley-bow",
      "item-valley-cloak",
      "item-valley-helmet",
    ]);
    for (const recipe of recipes) {
      expect(recipe.station).toBe("object-crafting-station");
      expect(recipe.requiredLevel).toBe(3);
      const output = items.find((item) => item.id === recipe.output.key);
      expect(output?.category).toBe("equipment");
      expect(output?.equipmentSlot).toBeDefined();
      expect(output?.requiredLevel).toBe(3);
    }
  });

  it("consumes at least one Den-exclusive material per recipe", () => {
    for (const recipe of recipes) {
      expect(
        recipe.materials.some((material) => DEN_MATERIALS.has(material.key)),
        `${recipe.id} should consume Den materials`,
      ).toBe(true);
    }
  });

  it("keeps the station inside Clover Village and reachable", () => {
    const station = MAPS["zone-clover-village"].interactables.find(
      (object) => object.id === "object-crafting-station",
    );
    expect(station?.kind).toBe("crafting-station");
    expect(station?.x).toBeGreaterThan(0);
    expect(station?.y).toBeGreaterThan(0);
  });

  it("leaves Pip the target on E from either side of his tile", () => {
    // The station sat on (36,24), Pip's own west approach tile, so it won the
    // interaction at zero distance while he stood one tile away. Interaction
    // picks the nearest target within 1.2 tiles and prefers the NPC on a near
    // tie, so the station has to be out of range or tied from both approaches.
    const map = MAPS["zone-clover-village"];
    const pip = npcsJson.npcs.find(
      (npc) => npc.homeZone === map.id && npc.homeTile.x === 37 && npc.homeTile.y === 24,
    );
    expect(pip, "Pip's home tile is pinned at (37,24)").toBeDefined();
    const TILE = 48;
    const centre = (tile: { x: number; y: number }) => ({
      x: tile.x * TILE + TILE / 2,
      y: tile.y * TILE + TILE / 2,
    });
    const home = pip!.homeTile;
    for (const side of [
      { x: home.x - 1, y: home.y },
      { x: home.x + 1, y: home.y },
    ]) {
      const targets = [
        { id: pip!.id, kind: "npc" as const, label: pip!.id, ...centre(home), promptOffsetPx: 0 },
        ...map.interactables
          .filter((object) => Math.hypot(object.x - side.x, object.y - side.y) <= 1.2)
          .map((object) => ({
            id: object.id,
            kind: object.kind,
            label: object.label,
            ...centre(object),
            promptOffsetPx: 0,
          })),
      ];
      const focused = findFocusedTarget(targets, centre(side).x, centre(side).y, 1.2 * TILE);
      expect(focused?.id, `E at ${side.x},${side.y}`).toBe(pip!.id);
    }
  });

  it("ships one upgrade rule costing Boar Sinew and Den Amber", () => {
    expect(upgrades).toHaveLength(1);
    const rule = upgrades[0];
    expect(rule.station).toBe("object-crafting-station");
    expect(rule.maxLevel).toBe(3);
    expect(rule.statBonusPerLevel).toBeCloseTo(0.1);
    expect(rule.materials.map((material) => material.key).sort()).toEqual([
      "item-boar-sinew",
      "item-den-amber",
    ]);
    expect(validateGearUpgrades(upgrades, itemIds, interactableIds).errors).toEqual([]);
  });

  it("rejects an upgrade rule with an unknown station or material", () => {
    const errors = validateGearUpgrades(
      [{ ...upgrades[0], station: "object-nope", materials: [{ key: "item-nope", quantity: 1 }] }],
      itemIds,
      interactableIds,
    ).errors;
    expect(errors.some((error) => error.includes("station"))).toBe(true);
    expect(errors.some((error) => error.includes("material"))).toBe(true);
  });

  it("rejects an unknown item, unknown station, and duplicate materials", () => {
    const broken: CraftRecipe = {
      ...recipes[0],
      id: "recipe-broken",
      output: { key: "item-not-real", quantity: 1 },
      station: "object-not-real",
      materials: [
        { key: "item-boar-hide", quantity: 1 },
        { key: "item-boar-hide", quantity: 2 },
      ],
    };
    const errors = validateRecipes([broken], itemIds, interactableIds).errors;
    expect(errors.some((error) => error.includes("output"))).toBe(true);
    expect(errors.some((error) => error.includes("station"))).toBe(true);
    expect(errors.some((error) => error.includes("listed twice"))).toBe(true);
  });
});

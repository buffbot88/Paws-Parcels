#!/usr/bin/env node
/**
 * Validates src/data content integrity via the shared ContentValidator.
 * Usage: node scripts/validate-content.ts
 * Exits 0 on success, 1 with a list of errors otherwise.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateContent,
  validateStaticContent,
  validateQuestSearchObjects,
  validateQuestDefeatMonsters,
  validateZoneMapParity,
  validateMonsterSpawnKeys,
  validateRecipes,
  validateGearUpgrades,
} from "../src/systems/ContentValidator.ts";
import type { CraftingData } from "../src/types/CraftingTypes.ts";
import type { ContentData, StaticContentData } from "../src/types/ContentData.ts";
import { validateAllMaps, validateNpcPlacement } from "../src/systems/MapValidator.ts";
import { ARCHIVED_MAPS } from "../src/game/ArchivedMaps.ts";
import { auditCompositionPlans, COMPOSITION_PLAN_JSON } from "../src/game/compositionPlans.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = resolve(root, "src", "data");

function load(name: string, key: string): any {
  const path = resolve(dataDir, name);
  if (!existsSync(path)) {
    console.error(`Missing data file: ${name}`);
    process.exit(1);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"))[key];
  } catch (e) {
    console.error(`Invalid JSON in ${name}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

const data: ContentData = {
  npcs: load("npcs.json", "npcs"),
  items: load("items.json", "items"),
  quests: load("quests.json", "quests"),
  upgrades: load("upgrades.json", "upgrades"),
  dialogue: load("dialogue.json", "dialogue"),
};

const result = validateContent(data);
const staticData: StaticContentData = {
  classes: load("classes.json", "classes"),
  skills: load("skills.json", "skills"),
  zones: load("zones.json", "zones"),
  monsters: load("monsters.json", "monsters"),
};
const staticResult = validateStaticContent(staticData, new Set(data.items.map((item) => item.id)));

// Cross-check quest/map/zone references against the client map registry.
const interactableIds = new Set<string>();
for (const map of Object.values(ARCHIVED_MAPS)) {
  for (const object of map.interactables) interactableIds.add(object.id);
}
const searchResult = validateQuestSearchObjects(data.quests, interactableIds);
const parityResult = validateZoneMapParity(staticData.zones, ARCHIVED_MAPS);
const monsterKeys = new Set(staticData.monsters.map((monster) => monster.key));
const spawnKeyResult = validateMonsterSpawnKeys(ARCHIVED_MAPS, monsterKeys);
const defeatResult = validateQuestDefeatMonsters(data.quests, monsterKeys);
const crafting: CraftingData = {
  version: 1,
  recipes: load("recipes.json", "recipes"),
  upgrades: load("recipes.json", "upgrades"),
};
const recipeItems = new Set(data.items.map((item) => item.id));
const recipeResult = validateRecipes(crafting.recipes, recipeItems, interactableIds);
const upgradeResult = validateGearUpgrades(crafting.upgrades, recipeItems, interactableIds);

const cosmeticProducts = load("cosmetic-products.json", "products") as Array<{
  id: string;
  cosmeticKey: string;
  slot: string;
  priceAcoins: number;
  available: boolean;
  productVersion: number;
}>;
const cosmeticSlots = new Set(["headwear", "neck", "badge"]);
const cosmeticErrors: string[] = [];
const seenProductIds = new Set<string>();
for (const product of cosmeticProducts) {
  if (!product.id || seenProductIds.has(product.id)) {
    cosmeticErrors.push(`cosmetic product id missing or duplicated: ${product.id}`);
  }
  seenProductIds.add(product.id);
  if (!recipeItems.has(product.cosmeticKey)) {
    cosmeticErrors.push(`cosmetic product ${product.id} references unknown item ${product.cosmeticKey}`);
  }
  const item = data.items.find((entry) => entry.id === product.cosmeticKey);
  if (item && item.category !== "cosmetic") {
    cosmeticErrors.push(`cosmetic product ${product.id} item ${product.cosmeticKey} is not category cosmetic`);
  }
  if (!cosmeticSlots.has(product.slot)) {
    cosmeticErrors.push(`cosmetic product ${product.id} has invalid slot ${product.slot}`);
  }
  if (!Number.isInteger(product.priceAcoins) || product.priceAcoins < 1) {
    cosmeticErrors.push(`cosmetic product ${product.id} needs a positive integer priceAcoins`);
  }
  if (!Number.isInteger(product.productVersion) || product.productVersion < 1) {
    cosmeticErrors.push(`cosmetic product ${product.id} needs productVersion >= 1`);
  }
}

for (const w of [...result.warnings, ...searchResult.warnings]) console.warn(`  ! ${w}`);

const allResults = [result, staticResult, searchResult, parityResult, spawnKeyResult, defeatResult, recipeResult, upgradeResult];
if (allResults.some((r) => !r.ok) || cosmeticErrors.length > 0) {
  const errors = [...allResults.flatMap((r) => r.errors), ...cosmeticErrors];
  console.error(`Content validation FAILED (${errors.length} error${errors.length > 1 ? "s" : ""}):`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}

const maps = validateAllMaps();
if (!maps.valid) {
  console.error(`Map validation FAILED (${maps.errors.length} error${maps.errors.length > 1 ? "s" : ""}):`);
  for (const e of maps.errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}

const npcPlacement = validateNpcPlacement(data.npcs);
if (npcPlacement.length > 0) {
  console.error(`NPC placement validation FAILED (${npcPlacement.length} error${npcPlacement.length > 1 ? "s" : ""}):`);
  for (const e of npcPlacement) console.error(`  ✗ ${e}`);
  process.exit(1);
}

// Compose plans are authored content too: a plan that no longer matches its map
// would fall back to the defaults in the client, quietly losing the composition.
const compositionErrors = auditCompositionPlans();
if (compositionErrors.length > 0) {
  console.error(
    `Composition validation FAILED (${compositionErrors.length} error${compositionErrors.length > 1 ? "s" : ""}):`,
  );
  for (const e of compositionErrors) console.error(`  ✗ ${e}`);
  process.exit(1);
}

const interactableCount = Object.values(ARCHIVED_MAPS).reduce(
  (n, m) => n + m.interactables.length,
  0,
);
console.log(
  `Composition validation PASSED — ${Object.keys(COMPOSITION_PLAN_JSON).length} authored plan(s).`,
);
console.log(
  `Content validation PASSED — ${data.npcs.length} npcs, ${data.items.length} items, ${cosmeticProducts.length} cosmetic products, ${data.quests.length} quests, ${data.upgrades.length} upgrades, ${data.dialogue.length} dialogue sets, ${crafting.recipes.length} recipes, ${crafting.upgrades.length} gear upgrade rule(s); ${staticData.classes.length} classes, ${staticData.skills.length} skills, ${staticData.monsters.length} monsters, ${staticData.zones.length} zones; ${Object.keys(ARCHIVED_MAPS).length} zone(s) mapped, ${interactableCount} interactable(s).`
);

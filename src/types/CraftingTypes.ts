/** A fixed material input for a crafting recipe. */
export interface CraftingMaterial {
  key: string;
  quantity: number;
}

/** A station-gated recipe from src/data/recipes.json. */
export interface CraftRecipe {
  id: string;
  kind: "craft";
  output: { key: string; quantity: number };
  materials: CraftingMaterial[];
  stampCost: number;
  station: string;
  requiredLevel: number;
}

export interface GearUpgradeRule {
  id: string;
  kind: "upgrade";
  materials: CraftingMaterial[];
  stampCost: number;
  station: string;
  requiredLevel: number;
  maxLevel: number;
  /** Fraction of the item's base stat added per level above 1 (0.1 = +10%). */
  statBonusPerLevel: number;
}

export interface CraftingData {
  version: number;
  recipes: CraftRecipe[];
  upgrades: GearUpgradeRule[];
}

/** One material row with the courier's authoritative owned count. */
export interface CraftingMaterialView {
  key: string;
  name: string;
  icon: string | null;
  owned: number;
  required: number;
  ok: boolean;
}

/** A recipe as displayable, with the server's can-craft decision. */
export interface CraftRecipeView {
  id: string;
  output: {
    key: string;
    name: string;
    icon: string | null;
    description: string;
    rarity: string;
    equipmentSlot: string | null;
  };
  materials: CraftingMaterialView[];
  stampCost: number;
  requiredLevel: number;
  canCraft: boolean;
}

/** The server's answer to `craft_state`. */
/** One owned gear instance the station can upgrade. */
export interface GearUpgradeCandidate {
  itemInstanceId: number;
  itemKey: string;
  name: string;
  icon: string | null;
  equipmentSlot: string | null;
  equipped: boolean;
  gearLevel: number;
  nextLevel: number;
  maxLevel: number;
  /** Current stats after the instance's gear-level scaling. */
  itemStats: Record<string, number>;
  nextItemStats: Record<string, number>;
}

export interface GearUpgradeView {
  requiredLevel: number;
  stampCost: number;
  maxLevel: number;
  statBonusPerLevel: number;
  materials: CraftingMaterialView[];
  /** Materials, Stamps and character level all allow at least one upgrade. */
  canAfford: boolean;
  gear: GearUpgradeCandidate[];
}

export interface CraftingState {
  level: number;
  stamps: number;
  recipes: CraftRecipeView[];
  upgrade: GearUpgradeView | null;
}

/** Ack for a successful gear upgrade. */
export interface GearUpgraded {
  itemInstanceId: number;
  itemKey: string;
  name: string;
  gearLevel: number;
  itemStats: Record<string, number>;
}

/** Ack for a successful craft. */
export interface CraftedItem {
  recipeId: string;
  itemKey: string;
  name: string;
  quantity: number;
  stamps: number;
}

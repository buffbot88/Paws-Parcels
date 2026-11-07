import { HudModal } from "./HudModal.ts";
import type {
  CraftingState,
  CraftRecipeView,
  GearUpgradeCandidate,
  GearUpgradeView,
} from "../types/CraftingTypes.ts";

/**
 * Village crafting station: a read-only rendering of the server's recipe
 * state. The buttons send intent only; every check (station range, level,
 * materials, space) happens server-side, and a rejection arrives as a toast
 * while this list re-renders from the next authoritative state.
 */
export class CraftingPanel {
  static instance: CraftingPanel | null = null;

  private readonly modal: HudModal;
  private readonly statusEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private state: CraftingState | null = null;
  private onCraft: (recipeId: string) => void = () => undefined;
  private onUpgrade: (itemInstanceId: number) => void = () => undefined;

  private constructor() {
    this.modal = new HudModal({
      className: "crafting-panel",
      eyebrow: "Clover Village",
      title: "Crafting Station",
      onOpen: () => this.render(),
    });
    const wrap = document.createElement("div");
    wrap.className = "crafting";
    this.statusEl = document.createElement("p");
    this.statusEl.className = "crafting__status";
    this.statusEl.textContent = "Reading the recipe ledger…";
    this.listEl = document.createElement("div");
    this.listEl.className = "crafting__list";
    wrap.append(this.statusEl, this.listEl);
    this.modal.body.append(wrap);
  }

  static ensure(
    onCraft?: (recipeId: string) => void,
    onUpgrade?: (itemInstanceId: number) => void,
  ): CraftingPanel {
    const panel = (CraftingPanel.instance ??= new CraftingPanel());
    if (onCraft !== undefined) panel.onCraft = onCraft;
    if (onUpgrade !== undefined) panel.onUpgrade = onUpgrade;
    return panel;
  }

  setState(state: CraftingState): void {
    this.state = state;
    this.statusEl.textContent = `Level ${state.level} · ${state.stamps} Stamps`;
    this.render();
  }

  open(): void {
    this.modal.open();
  }

  private render(): void {
    this.listEl.replaceChildren();
    if (this.state === null) {
      this.listEl.append(this.muted("The recipe ledger is still loading."));
      return;
    }
    if (this.state.recipes.length === 0) {
      this.listEl.append(this.muted("No recipes are available at this station."));
    }
    for (const recipe of this.state.recipes) {
      this.listEl.append(this.recipeCard(recipe));
    }
    if (this.state.upgrade !== null) {
      this.listEl.append(this.upgradeSection(this.state.upgrade));
    }
  }

  /** Gear already in the courier's bags, upgradeable one level at a time. */
  private upgradeSection(upgrade: GearUpgradeView): HTMLElement {
    const section = document.createElement("section");
    section.className = "crafting-upgrade";

    const heading = document.createElement("div");
    heading.className = "crafting-upgrade__heading";
    const title = document.createElement("strong");
    title.textContent = "Upgrade Valley gear";
    const rule = document.createElement("span");
    rule.textContent = `+${Math.round(upgrade.statBonusPerLevel * 100)}% base stats per level · max ${upgrade.maxLevel}`;
    heading.append(title, rule);
    section.append(heading);

    const materials = document.createElement("ul");
    materials.className = "crafting-recipe__materials";
    for (const material of upgrade.materials) {
      const row = document.createElement("li");
      row.className = material.ok ? "crafting-material crafting-material--ok" : "crafting-material crafting-material--missing";
      const label = document.createElement("span");
      label.textContent = material.name;
      const count = document.createElement("span");
      count.textContent = `${material.owned} / ${material.required}`;
      row.append(label, count);
      materials.append(row);
    }
    section.append(materials);

    if (upgrade.gear.length === 0) {
      section.append(this.muted("No gear in your bags is ready to upgrade."));
      return section;
    }
    for (const candidate of upgrade.gear) {
      section.append(this.upgradeRow(upgrade, candidate));
    }
    return section;
  }

  private upgradeRow(upgrade: GearUpgradeView, candidate: GearUpgradeCandidate): HTMLElement {
    const row = document.createElement("article");
    row.className = "crafting-gear";
    const heading = document.createElement("div");
    heading.className = "crafting-gear__heading";
    const name = document.createElement("strong");
    name.textContent = candidate.name;
    const level = document.createElement("span");
    level.textContent = candidate.gearLevel >= candidate.maxLevel
      ? `Level ${candidate.gearLevel} · max`
      : `Level ${candidate.gearLevel} → ${candidate.nextLevel}`;
    heading.append(name, level);

    const statLine = document.createElement("p");
    statLine.className = "crafting-gear__stats";
    statLine.textContent = this.statChange(candidate);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "crafting-recipe__button";
    button.textContent = candidate.gearLevel >= candidate.maxLevel ? "Max level" : "Upgrade";
    button.disabled = !upgrade.canAfford || candidate.gearLevel >= candidate.maxLevel;
    if (!upgrade.canAfford && this.state !== null && this.state.level < upgrade.requiredLevel) {
      button.title = `Requires level ${upgrade.requiredLevel}`;
    } else if (!upgrade.canAfford && candidate.gearLevel < candidate.maxLevel) {
      button.title = "Bring more Boar Sinew and Den Amber";
    }
    button.addEventListener("click", () => {
      button.disabled = true;
      button.textContent = "Upgrading…";
      this.onUpgrade(candidate.itemInstanceId);
    });
    row.append(heading, statLine, button);
    return row;
  }

  private statChange(candidate: GearUpgradeCandidate): string {
    const keys = new Set([...Object.keys(candidate.itemStats), ...Object.keys(candidate.nextItemStats)]);
    if (keys.size === 0) return candidate.equipped ? "Equipped" : "In your bags";
    const parts = [...keys].map((key) => {
      const before = candidate.itemStats[key] ?? 0;
      const after = candidate.nextItemStats[key] ?? 0;
      return `${key} +${this.statNumber(before)}${before === after ? "" : ` → +${this.statNumber(after)}`}`;
    });
    return `${parts.join(" · ")}${candidate.equipped ? " · equipped" : ""}`;
  }

  private statNumber(value: number): string {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
  }

  private muted(text: string): HTMLElement {
    const p = document.createElement("p");
    p.className = "crafting__muted";
    p.textContent = text;
    return p;
  }

  private recipeCard(recipe: CraftRecipeView): HTMLElement {
    const card = document.createElement("article");
    card.className = `crafting-recipe${recipe.canCraft ? " crafting-recipe--ready" : ""}`;

    const header = document.createElement("header");
    header.className = "crafting-recipe__header";
    const icon = document.createElement("span");
    icon.className = "crafting-recipe__icon";
    icon.textContent = "⚒";
    icon.setAttribute("aria-hidden", "true");
    const heading = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = recipe.output.name;
    const meta = document.createElement("span");
    meta.textContent = [
      recipe.output.equipmentSlot ?? "gear",
      recipe.output.rarity,
      `level ${recipe.requiredLevel}+`,
    ].join(" · ");
    heading.append(name, meta);
    header.append(icon, heading);

    const description = document.createElement("p");
    description.className = "crafting-recipe__description";
    description.textContent = recipe.output.description;

    const materials = document.createElement("ul");
    materials.className = "crafting-recipe__materials";
    for (const material of recipe.materials) {
      const row = document.createElement("li");
      row.className = material.ok ? "crafting-material crafting-material--ok" : "crafting-material crafting-material--missing";
      const label = document.createElement("span");
      label.textContent = material.name;
      const count = document.createElement("span");
      count.textContent = `${material.owned} / ${material.required}`;
      row.append(label, count);
      materials.append(row);
    }

    const footer = document.createElement("div");
    footer.className = "crafting-recipe__footer";
    const cost = document.createElement("span");
    cost.className = "crafting-recipe__cost";
    cost.textContent = recipe.stampCost > 0 ? `${recipe.stampCost} Stamps` : "No Stamp fee";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "crafting-recipe__button";
    button.textContent = "Craft";
    button.disabled = !recipe.canCraft;
    if (!recipe.canCraft) {
      const missing = recipe.materials.filter((material) => !material.ok).map((material) => material.name);
      button.title =
        (this.state !== null && this.state.level < recipe.requiredLevel)
          ? `Requires level ${recipe.requiredLevel}`
          : missing.length > 0
            ? `Missing ${missing.join(", ")}`
            : "Not enough Stamps";
    }
    button.addEventListener("click", () => {
      button.disabled = true;
      button.textContent = "Crafting…";
      this.onCraft(recipe.id);
    });
    footer.append(cost, button);

    card.append(header, description, materials, footer);
    return card;
  }
}

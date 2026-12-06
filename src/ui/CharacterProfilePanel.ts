import { apiPath } from "../config.ts";
import { MAX_GEAR_LEVEL } from "../game/gear.ts";
import { NetworkSystem } from "../systems/NetworkSystem.ts";

export interface CharacterProfileData {
  character: {
    id: number;
    name: string;
    classId: number;
    level: number;
    experience: number;
    stamps: number;
    courierRank: string;
    hp: number;
    maxHp: number;
    resource: number;
    zoneId: string;
    pos: { x: number; y: number };
  };
  class: {
    name: string;
    role: string;
    primaryResource: string;
    description: string;
  };
  stats: Record<string, number>;
  inventory: {
    slotCount: number;
    items: {
      instanceId: number;
      slot: number | null;
      quantity: number;
      key: string;
      name: string;
      description: string;
      category: string;
      rarity: string;
      icon: string | null;
      equippedSlot: string | null;
      equipmentSlot?: string | null;
      /** Instance gear level (1 = as crafted). */
      gearLevel?: number;
      /** Item stats after server-side gear-level scaling. */
      itemStats?: Record<string, number>;
      /** Server-reported wear, present only on a bound quest parcel. */
      parcel?: {
        condition: "normal" | "fragile" | "urgent";
        integrity: number;
        quality: "pristine" | "good" | "worn" | "damaged";
        travelled: number;
      } | null;
    }[];
  };
  equipment: {
    slot: string;
    itemInstanceId: number;
    itemKey: string;
    name: string;
    description: string;
    rarity: string;
    icon: string | null;
    itemStats: Record<string, number>;
    courierEffects: Record<string, number>;
    gearLevel?: number;
  }[];
  derived: {
    attack: number;
    defense: number;
    speed: number;
    critChance: number;
    critMultiplier: number;
    parcelCapacity: number;
    movementBonus: number;
    fragileProtection: number;
    weatherProtection: number;
    navigationBonus: number;
  };
  skills: {
    skillPoints: number;
    entries: {
      key: string;
      name: string;
      description: string;
      cost: number;
      requiredLevel: number;
      prerequisiteKey: string | null;
      unlocked: boolean;
    }[];
  };
  cosmetics?: {
    entitlements: {
      cosmeticKey: string;
      slot: string;
      name: string;
      source: string;
      equipped: boolean;
    }[];
    loadout: Partial<Record<string, string>>;
  };
}

type ProfileTab = "info" | "inventory" | "skills" | "wardrobe";

const COSMETIC_SLOT_LABELS: Record<string, string> = {
  headwear: "Headwear",
  neck: "Neck",
  badge: "Badge",
};

/** Server-backed character sheet with Info, Inventory, Wardrobe, and Skill Tree tabs. */
export class CharacterProfilePanel {
  static instance: CharacterProfilePanel | null = null;
  private root: HTMLElement | null = null;
  private content: HTMLElement | null = null;
  private status: HTMLElement | null = null;
  private characterId: number | null = null;
  private token: string | null = null;
  private profile: CharacterProfileData | null = null;
  private tab: ProfileTab = "info";
  private busy = false;
  private profileRequest = 0;
  private viewVersion = 0;

  mount(): void {
    CharacterProfilePanel.instance = this;
    if (this.root !== null) return;
    const root = document.createElement("section");
    root.className = "profile-panel";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Courier character profile");
    root.hidden = true;

    const backdrop = document.createElement("button");
    backdrop.type = "button";
    backdrop.className = "profile-panel__backdrop";
    backdrop.setAttribute("aria-label", "Close character profile");
    backdrop.addEventListener("click", () => this.close());

    const card = document.createElement("article");
    card.className = "profile-panel__card";
    const header = document.createElement("header");
    header.className = "profile-panel__header";
    const title = document.createElement("div");
    title.className = "profile-panel__heading";
    const eyebrow = document.createElement("span");
    eyebrow.className = "profile-panel__eyebrow";
    eyebrow.textContent = "COURIER SATCHEL";
    const name = document.createElement("h2");
    name.className = "profile-panel__title";
    name.textContent = "Character";
    title.append(eyebrow, name);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "profile-panel__close";
    close.textContent = "×";
    close.setAttribute("aria-label", "Close character profile");
    close.addEventListener("click", () => this.close());
    header.append(title, close);

    const tabs = document.createElement("nav");
    tabs.className = "profile-panel__tabs";
    for (const [id, label] of [
      ["info", "Character Info"],
      ["inventory", "Inventory"],
      ["wardrobe", "Wardrobe"],
      ["skills", "Skill Tree"],
    ] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "profile-panel__tab";
      button.dataset.tab = id;
      button.textContent = label;
      button.addEventListener("click", () => {
        this.tab = id;
        this.render();
      });
      tabs.appendChild(button);
    }

    const status = document.createElement("p");
    status.className = "profile-panel__status";
    status.setAttribute("aria-live", "polite");
    const content = document.createElement("div");
    content.className = "profile-panel__content";
    card.append(header, tabs, status, content);
    root.append(backdrop, card);
    document.getElementById("hud-overlays")?.appendChild(root);
    this.root = root;
    this.content = content;
    this.status = status;

    document.addEventListener("keydown", this.handleKeyDown);
  }

  open(characterId: number, token: string): void {
    this.mount();
    this.viewVersion += 1;
    this.characterId = characterId;
    this.token = token;
    this.tab = "info";
    this.profile = null;
    if (this.content !== null) this.content.textContent = "";
    const title = this.root?.querySelector<HTMLHeadingElement>(".profile-panel__title");
    if (title !== null && title !== undefined) title.textContent = "Character";
    this.root!.hidden = false;
    this.setStatus("Opening the courier ledger…");
    void this.load();
  }

  close(): void {
    this.viewVersion += 1;
    this.profileRequest += 1;
    if (this.root !== null) this.root.hidden = true;
  }

  /** Refresh the active tab from SQLite after a server-confirmed loot grant. */
  refresh(): void {
    if (this.root !== null && !this.root.hidden) void this.load();
  }

  /** Replace a pending "Equipping gear…"-style status with the server's rejection. */
  showNotice(message: string): void {
    if (this.root !== null && !this.root.hidden) this.setStatus(message);
  }

  destroy(): void {
    this.viewVersion += 1;
    this.profileRequest += 1;
    if (CharacterProfilePanel.instance === this) CharacterProfilePanel.instance = null;
    document.removeEventListener("keydown", this.handleKeyDown);
    this.root?.remove();
    this.root = null;
    this.content = null;
    this.status = null;
  }

  private async load(): Promise<void> {
    if (this.characterId === null || this.token === null) return;
    const request = ++this.profileRequest;
    const characterId = this.characterId;
    const token = this.token;
    try {
      const response = await fetch(apiPath(`/api/characters/${characterId}/profile`), {
        headers: { Authorization: `Bearer ${token}` },
        credentials: "omit",
      });
      const body = (await response.json().catch(() => null)) as { profile?: CharacterProfileData; message?: string } | null;
      if (request !== this.profileRequest) return;
      if (!response.ok || body?.profile === undefined) throw new Error(body?.message ?? "Profile unavailable");
      this.profile = body.profile;
      this.setStatus("");
      this.render();
    } catch (err) {
      if (request !== this.profileRequest) return;
      this.setStatus(err instanceof Error ? err.message : "The courier ledger could not be opened.");
    }
  }

  private render(): void {
    const profile = this.profile;
    const content = this.content;
    if (profile === null || content === null) return;
    const title = this.root?.querySelector<HTMLHeadingElement>(".profile-panel__title");
    if (title) title.textContent = profile.character.name;
    this.root?.querySelectorAll<HTMLButtonElement>(".profile-panel__tab").forEach((button) => {
      button.classList.toggle("profile-panel__tab--active", button.dataset.tab === this.tab);
      button.setAttribute("aria-selected", String(button.dataset.tab === this.tab));
    });
    content.textContent = "";
    if (this.tab === "info") this.renderInfo(content, profile);
    else if (this.tab === "inventory") this.renderInventory(content, profile);
    else if (this.tab === "wardrobe") this.renderWardrobe(content, profile);
    else this.renderSkills(content, profile);
  }

  private renderWardrobe(content: HTMLElement, profile: CharacterProfileData): void {
    const cosmetics = profile.cosmetics ?? { entitlements: [], loadout: {} };
    const slots = ["headwear", "neck", "badge"] as const;

    const loadoutHeading = document.createElement("div");
    loadoutHeading.className = "profile-section-heading";
    const worn = slots.filter((slot) => cosmetics.loadout[slot] !== undefined).length;
    loadoutHeading.append(
      this.text("strong", "Worn Looks"),
      this.text("span", `${worn} / ${slots.length} equipped`),
    );
    content.appendChild(loadoutHeading);

    const loadoutGrid = document.createElement("div");
    loadoutGrid.className = "equipment-grid";
    for (const slot of slots) {
      const key = cosmetics.loadout[slot];
      const owned = cosmetics.entitlements.find((row) => row.cosmeticKey === key);
      const card = document.createElement("article");
      card.className = `equipment-card${key === undefined ? " equipment-card--empty" : ""}`;
      card.append(
        this.text("span", COSMETIC_SLOT_LABELS[slot] ?? slot, "equipment-card__slot"),
        this.text("strong", owned?.name ?? (key === undefined ? "Empty" : key)),
      );
      if (key !== undefined) {
        const action = document.createElement("button");
        action.type = "button";
        action.className = "profile-panel__action";
        action.textContent = "Unequip";
        action.disabled = this.busy;
        action.addEventListener("click", () => {
          NetworkSystem.get().unequipCosmetic(slot);
          this.setStatus("Updating wardrobe…");
        });
        card.appendChild(action);
      }
      loadoutGrid.appendChild(card);
    }
    content.appendChild(loadoutGrid);

    const ownedHeading = document.createElement("div");
    ownedHeading.className = "profile-section-heading";
    ownedHeading.append(
      this.text("strong", "Owned Cosmetics"),
      this.text("span", `${cosmetics.entitlements.length} account-wide`),
    );
    content.appendChild(ownedHeading);

    if (cosmetics.entitlements.length === 0) {
      const empty = document.createElement("p");
      empty.className = "profile-panel__muted";
      empty.textContent =
        "No cosmetics yet. Friendship rewards and future shop looks will show up here. Purchases stay closed for now.";
      content.appendChild(empty);
      return;
    }

    const list = document.createElement("div");
    list.className = "wardrobe-list";
    for (const item of cosmetics.entitlements) {
      const row = document.createElement("article");
      row.className = `wardrobe-row${item.equipped ? " wardrobe-row--equipped" : ""}`;
      const copy = document.createElement("div");
      copy.append(
        this.text("strong", item.name),
        this.text(
          "span",
          `${COSMETIC_SLOT_LABELS[item.slot] ?? item.slot} · ${item.source}${item.equipped ? " · worn" : ""}`,
          "wardrobe-row__meta",
        ),
      );
      row.appendChild(copy);
      const action = document.createElement("button");
      action.type = "button";
      action.className = "profile-panel__action";
      action.disabled = this.busy;
      if (item.equipped) {
        action.textContent = "Unequip";
        action.addEventListener("click", () => {
          NetworkSystem.get().unequipCosmetic(item.slot);
          this.setStatus("Updating wardrobe…");
        });
      } else {
        action.textContent = "Equip";
        action.addEventListener("click", () => {
          NetworkSystem.get().equipCosmetic(item.cosmeticKey);
          this.setStatus("Updating wardrobe…");
        });
      }
      row.appendChild(action);
      list.appendChild(row);
    }
    content.appendChild(list);
  }

  private renderInfo(content: HTMLElement, profile: CharacterProfileData): void {
    const hero = document.createElement("div");
    hero.className = "profile-hero";
    const avatar = document.createElement("div");
    avatar.className = "profile-hero__avatar";
    avatar.textContent = "🐾";
    const copy = document.createElement("div");
    const className = document.createElement("strong");
    className.textContent = profile.class.name;
    const role = document.createElement("span");
    role.textContent = `${profile.class.role} · Level ${profile.character.level} · ${profile.character.courierRank}`;
    copy.append(className, role);
    hero.append(avatar, copy);
    content.appendChild(hero);

    const progress = document.createElement("div");
    progress.className = "profile-progress";
    progress.append(this.text("span", "Experience"), this.text("strong", `${profile.character.experience} XP`));
    content.appendChild(progress);

    const stats = document.createElement("div");
    stats.className = "profile-stat-grid";
    const values: [string, string][] = [
      ["Vitality", `${profile.character.hp} / ${profile.character.maxHp}`],
      ["Stamps", String(profile.character.stamps)],
      ["Attack", String(profile.derived.attack ?? profile.stats.attack ?? 0)],
      ["Defense", String(profile.derived.defense ?? profile.stats.defense ?? 0)],
      ["Speed", String(Math.round(profile.derived.speed ?? profile.stats.speed ?? 0))],
      ["Critical", `${profile.derived.critChance ?? profile.stats.crit_chance ?? 0}%`],
    ];
    for (const [label, value] of values) {
      const item = document.createElement("div");
      item.className = "profile-stat";
      item.append(this.text("span", label), this.text("strong", value));
      stats.appendChild(item);
    }
    content.appendChild(stats);

    const location = document.createElement("p");
    location.className = "profile-panel__muted";
    location.textContent = `${profile.character.zoneId} · tile ${profile.character.pos.x}, ${profile.character.pos.y}`;
    content.appendChild(location);
  }

  private renderInventory(content: HTMLElement, profile: CharacterProfileData): void {
    const gearHeading = document.createElement("div");
    gearHeading.className = "profile-section-heading";
    gearHeading.append(this.text("strong", "Courier Gear"), this.text("span", `${profile.equipment.length} / 6 equipped`));
    content.appendChild(gearHeading);
    const gearGrid = document.createElement("div");
    gearGrid.className = "equipment-grid";
    for (const slot of ["head", "body", "weapon", "accessory", "boots", "courier-bag"]) {
      const equipped = profile.equipment.find((item) => item.slot === slot);
      const card = document.createElement("article");
      card.className = `equipment-card${equipped === undefined ? " equipment-card--empty" : ""}`;
      const label = document.createElement("span");
      label.className = "equipment-card__slot";
      label.textContent = slot === "courier-bag" ? "Courier Bag" : slot.charAt(0).toUpperCase() + slot.slice(1);
      const name = document.createElement("strong");
      name.textContent = equipped?.name ?? "Empty";
      card.append(label, name);
      if (equipped !== undefined) {
        const gearStats = this.gearStatsText(equipped.itemStats);
        const meta = document.createElement("span");
        meta.className = "equipment-card__meta";
        meta.textContent = `Gear Lv ${equipped.gearLevel ?? 1}${gearStats === "" ? "" : ` · ${gearStats}`}`;
        card.appendChild(meta);
      }
      if (equipped !== undefined) {
        const action = document.createElement("button");
        action.type = "button";
        action.className = "profile-panel__action";
        action.textContent = "Unequip";
        action.addEventListener("click", () => {
          NetworkSystem.get().unequipItem(slot);
          this.setStatus("Unequipping gear…");
        });
        card.appendChild(action);
      }
      gearGrid.appendChild(card);
    }
    content.appendChild(gearGrid);

    const bonusHeading = document.createElement("div");
    bonusHeading.className = "profile-section-heading";
    bonusHeading.append(this.text("strong", "Courier Effects"), this.text("span", "From equipped gear"));
    content.appendChild(bonusHeading);
    const bonuses = document.createElement("div");
    bonuses.className = "profile-stat-grid";
    const bonusValues: [string, string][] = [
      ["Satchel space", `+${profile.derived.parcelCapacity}`],
      ["Movement", `+${Math.round(profile.derived.movementBonus * 100)}%`],
      ["Fragile protection", `+${profile.derived.fragileProtection}`],
      ["Weather protection", `+${profile.derived.weatherProtection}`],
      ["Navigation", `+${profile.derived.navigationBonus}`],
      ["Gear speed", String(Math.round(profile.derived.speed))],
    ];
    for (const [label, value] of bonusValues) {
      const item = document.createElement("div");
      item.className = "profile-stat";
      item.append(this.text("span", label), this.text("strong", value));
      bonuses.appendChild(item);
    }
    content.appendChild(bonuses);

    const heading = document.createElement("div");
    heading.className = "profile-section-heading";
    heading.append(this.text("strong", "Inventory"), this.text("span", `${profile.inventory.items.length} / ${profile.inventory.slotCount} slots`));
    content.appendChild(heading);
    const grid = document.createElement("div");
    grid.className = "inventory-grid";
    for (let slot = 0; slot < profile.inventory.slotCount; slot += 1) {
      const item = profile.inventory.items.find((entry) => entry.slot === slot);
      const cell = document.createElement("div");
      cell.className = "inventory-slot";
      cell.setAttribute("role", "group");
      if (item === undefined) {
        cell.classList.add("inventory-slot--empty");
        cell.setAttribute("aria-label", `Empty slot ${slot + 1} — drop an item here`);
        cell.addEventListener("dragover", (event) => event.preventDefault());
        cell.addEventListener("drop", (event) => {
          event.preventDefault();
          const instanceId = Number(event.dataTransfer?.getData("text/plain"));
          if (!Number.isInteger(instanceId) || instanceId < 1) return;
          NetworkSystem.get().moveInventoryItem(instanceId, slot);
          this.setStatus("Moving item…");
        });
      } else {
        cell.draggable = true;
        cell.addEventListener("dragstart", (event) => {
          event.dataTransfer?.setData("text/plain", String(item.instanceId));
        });
        const isGear = item.equipmentSlot !== null && item.equipmentSlot !== undefined;
        const gearLevel = item.gearLevel ?? 1;
        const gearStats = isGear ? this.gearStatsText(item.itemStats) : "";
        const gearDetail = isGear
          ? `Gear Lv ${gearLevel}${gearStats === "" ? "" : ` · ${gearStats}`}`
          : "";
        cell.title = `${item.name}: ${item.description}${gearDetail === "" ? "" : `\n${gearDetail}`}`;
        cell.setAttribute("aria-label", `${item.name}, quantity ${item.quantity}${gearDetail === "" ? "" : `, ${gearDetail}`}`);
        const icon = document.createElement("span");
        icon.className = "inventory-slot__icon";
        icon.textContent = item.icon?.startsWith("material") ? "◆" : item.category === "delivery" ? "✉" : "✦";
        const quantity = document.createElement("span");
        quantity.className = "inventory-slot__quantity";
        quantity.textContent = String(item.quantity);
        cell.append(icon, quantity);
        if (isGear) {
          cell.classList.add("inventory-slot--gear");
          const level = document.createElement("span");
          level.className = "inventory-slot__level";
          level.classList.toggle("inventory-slot__level--upgraded", gearLevel > 1);
          level.textContent = `Lv ${gearLevel}`;
          level.title = `Gear level ${gearLevel} of ${MAX_GEAR_LEVEL}`;
          cell.appendChild(level);
          if (gearStats !== "") {
            const stats = document.createElement("span");
            stats.className = "inventory-slot__stats";
            stats.textContent = gearStats;
            stats.title = `Scaled stats at gear level ${gearLevel}`;
            cell.appendChild(stats);
          }
        }
        if (item.parcel != null) {
          const wear = document.createElement("span");
          wear.className = "inventory-slot__parcel";
          wear.textContent = `${Math.round(item.parcel.integrity)}%`;
          wear.title = `Parcel integrity ${Math.round(item.parcel.integrity)}% · ${item.parcel.quality}`;
          cell.appendChild(wear);
        }
        if (item.equipmentSlot !== null && item.equipmentSlot !== undefined && item.equippedSlot === null) {
          const equip = document.createElement("button");
          equip.type = "button";
          equip.className = "profile-panel__action inventory-slot__action";
          equip.textContent = "Equip";
          equip.addEventListener("click", (event) => {
            event.stopPropagation();
            NetworkSystem.get().equipItem(item.instanceId, item.equipmentSlot ?? undefined);
            this.setStatus("Equipping gear…");
          });
          cell.appendChild(equip);
        }
      }
      grid.appendChild(cell);
    }
    content.appendChild(grid);
  }

  private renderSkills(content: HTMLElement, profile: CharacterProfileData): void {
    const heading = document.createElement("div");
    heading.className = "profile-section-heading";
    heading.append(this.text("strong", `${profile.class.name} Skill Tree`), this.text("span", `${profile.skills.skillPoints} point${profile.skills.skillPoints === 1 ? "" : "s"} available`));
    content.appendChild(heading);
    const tree = document.createElement("div");
    tree.className = "skill-tree";
    for (const skill of profile.skills.entries) {
      const card = document.createElement("article");
      card.className = `skill-tree__node${skill.unlocked ? " skill-tree__node--unlocked" : ""}`;
      const copy = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = skill.name;
      const description = document.createElement("p");
      description.textContent = skill.description;
      const requirement = document.createElement("span");
      requirement.textContent = skill.unlocked ? "Unlocked" : `Level ${skill.requiredLevel} · ${skill.cost} point${skill.cost === 1 ? "" : "s"}`;
      copy.append(name, description, requirement);
      card.appendChild(copy);
      if (!skill.unlocked) {
        const unlock = document.createElement("button");
        unlock.type = "button";
        unlock.className = "profile-panel__action";
        unlock.textContent = "Unlock";
        unlock.disabled = this.busy;
        unlock.addEventListener("click", () => void this.unlock(skill.key));
        card.appendChild(unlock);
      }
      tree.appendChild(card);
    }
    content.appendChild(tree);
  }

  private async unlock(skillKey: string): Promise<void> {
    if (this.characterId === null || this.token === null || this.busy) return;
    const view = this.viewVersion;
    const characterId = this.characterId;
    const token = this.token;
    this.profileRequest += 1;
    this.busy = true;
    this.setStatus("Checking skill requirements…");
    try {
      const response = await fetch(apiPath(`/api/characters/${characterId}/skills/${encodeURIComponent(skillKey)}/unlock`), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        credentials: "omit",
      });
      const body = (await response.json().catch(() => null)) as { profile?: CharacterProfileData; message?: string } | null;
      if (view !== this.viewVersion) return;
      if (!response.ok || body?.profile === undefined) throw new Error(body?.message ?? "Skill cannot be unlocked yet");
      this.profileRequest += 1;
      this.profile = body.profile;
      this.setStatus("");
      this.render();
    } catch (err) {
      if (view === this.viewVersion) this.setStatus(err instanceof Error ? err.message : "Skill cannot be unlocked yet");
    } finally {
      this.busy = false;
      if (this.root !== null && !this.root.hidden) this.render();
    }
  }

  /**
   * Compact display form for the server-scaled item stats. The scaling itself
   * stays server-side; this only labels and rounds the already-scaled values.
   */
  private gearStatsText(stats: Record<string, number> | undefined): string {
    const labels: Record<string, string> = {
      attack: "ATK",
      defense: "DEF",
      speed: "SPD",
      crit_chance: "CRIT",
      critChance: "CRIT",
      crit_multiplier: "CRIT DMG",
    };
    return Object.entries(stats ?? {})
      .filter(([, value]) => Number.isFinite(value) && value !== 0)
      .map(([key, value]) => `${labels[key] ?? key.toUpperCase()} ${Number(value.toFixed(1))}`)
      .join(" · ");
  }

  private text(tag: "span" | "strong", value: string, className?: string): HTMLElement {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className !== undefined) element.className = className;
    return element;
  }

  private setStatus(message: string): void {
    if (this.status === null) return;
    this.status.textContent = message;
    this.status.hidden = message === "";
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && this.root !== null && !this.root.hidden) this.close();
  };
}

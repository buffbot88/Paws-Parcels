import { HudModal } from "./HudModal.ts";
import catalogJson from "../data/cosmetic-products.json" with { type: "json" };

type ShelfProduct = {
  id: string;
  name: string;
  slot: string;
  priceAcoins: number;
  available: boolean;
};

const SLOT_LABELS: Record<string, string> = {
  headwear: "Headwear",
  neck: "Neck",
  badge: "Badge",
};

/** Available catalog rows for the browse-only village shelf. */
export function listCosmeticShelfProducts(): ShelfProduct[] {
  return (catalogJson.products as ShelfProduct[])
    .map((row) => ({
      id: String(row.id),
      name: String(row.name),
      slot: String(row.slot),
      priceAcoins: Number(row.priceAcoins),
      available: row.available === true,
    }))
    .filter((product) => product.available);
}

/**
 * Browse-only cosmetics shelf for village shopkeepers. Prices are shown for
 * orientation; purchases stay closed until commerce go/no-go.
 */
export class CosmeticShopPanel {
  static instance: CosmeticShopPanel | null = null;

  private readonly modal: HudModal;
  private readonly statusEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private keeperName = "Shopkeeper";

  private constructor() {
    this.modal = new HudModal({
      className: "cosmetic-shop-panel",
      eyebrow: "Clover Village",
      title: "Cosmetic Shelf",
      onOpen: () => this.render(),
    });
    const wrap = document.createElement("div");
    wrap.className = "cosmetic-shop";
    this.statusEl = document.createElement("p");
    this.statusEl.className = "cosmetic-shop__status";
    this.listEl = document.createElement("div");
    this.listEl.className = "cosmetic-shop__list";
    wrap.append(this.statusEl, this.listEl);
    this.modal.body.append(wrap);
  }

  static ensure(): CosmeticShopPanel {
    return (CosmeticShopPanel.instance ??= new CosmeticShopPanel());
  }

  open(keeperName: string): void {
    this.keeperName = keeperName;
    this.modal.open();
  }

  private render(): void {
    this.statusEl.textContent = `${this.keeperName} sets out a few looks. Purchases are closed — wear owned cosmetics from your Wardrobe.`;
    this.listEl.replaceChildren();
    const products = listCosmeticShelfProducts();
    if (products.length === 0) {
      const empty = document.createElement("p");
      empty.className = "cosmetic-shop__muted";
      empty.textContent = "The shelf is empty for now.";
      this.listEl.append(empty);
      return;
    }
    for (const product of products) {
      const card = document.createElement("article");
      card.className = "cosmetic-shop__card";
      const copy = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = product.name;
      const meta = document.createElement("span");
      meta.className = "cosmetic-shop__meta";
      meta.textContent = `${SLOT_LABELS[product.slot] ?? product.slot} · ${product.priceAcoins.toLocaleString()} ACoins`;
      copy.append(name, meta);
      const badge = document.createElement("span");
      badge.className = "cosmetic-shop__badge";
      badge.textContent = "Coming soon";
      card.append(copy, badge);
      this.listEl.append(card);
    }
  }
}

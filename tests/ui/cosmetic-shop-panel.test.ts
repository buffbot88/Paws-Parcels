import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import catalog from "../../src/data/cosmetic-products.json" with { type: "json" };
import { listCosmeticShelfProducts } from "../../src/ui/CosmeticShopPanel.ts";

describe("cosmetic shop browse shelf", () => {
  it("lists only available catalog products with prices for the browse UI", () => {
    const shelf = listCosmeticShelfProducts();
    const available = catalog.products.filter((product) => product.available);
    expect(shelf).toHaveLength(available.length);
    for (const product of available) {
      expect(shelf).toContainEqual({
        id: product.id,
        name: product.name,
        slot: product.slot,
        priceAcoins: product.priceAcoins,
        available: true,
      });
    }
    expect(shelf.every((row) => row.priceAcoins > 0)).toBe(true);
  });

  it("opens from the village Shop menu without a purchase path", () => {
    const scene = readFileSync(resolve("src/scenes/OverworldScene.ts"), "utf8");
    expect(scene).toContain('id === "shop"');
    expect(scene).toContain('import("../ui/CosmeticShopPanel.ts")');
    expect(scene).toContain("CosmeticShopPanel.ensure().open");
    expect(scene).not.toMatch(/spendEnabled|Buy now|checkout/i);

    const panel = readFileSync(resolve("src/ui/CosmeticShopPanel.ts"), "utf8");
    expect(panel).toContain("Coming soon");
    expect(panel).toContain("Purchases are closed");
    expect(panel).not.toMatch(/Buy now|Checkout|createOrder|acoins\/spend/i);
  });
});

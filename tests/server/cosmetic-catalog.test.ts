import { describe, expect, it } from "vitest";
import {
  listCosmeticProducts,
  quoteCosmeticProduct,
  getCosmeticProduct,
} from "../../server/src/models/CosmeticCatalog.ts";
import { isKnownCosmetic, slotForCosmetic } from "../../server/src/models/CosmeticEntitlements.ts";

describe("cosmetic product catalog", () => {
  it("exposes server prices for every owned cosmetic key", () => {
    const products = listCosmeticProducts();
    expect(products.length).toBeGreaterThanOrEqual(3);
    for (const product of products) {
      expect(product.priceAcoins).toBeGreaterThan(0);
      expect(Number.isInteger(product.priceAcoins)).toBe(true);
      expect(isKnownCosmetic(product.cosmeticKey)).toBe(true);
      expect(slotForCosmetic(product.cosmeticKey)).toBe(product.slot);
    }
  });

  it("rejects client price and version overrides", () => {
    const product = getCosmeticProduct("cosmetic-flower-crown");
    expect(product).not.toBeNull();
    expect(
      quoteCosmeticProduct({
        productId: "cosmetic-flower-crown",
        offeredPriceAcoins: 1,
      }),
    ).toEqual({ ok: false, reason: "PRICE_MISMATCH" });
    expect(
      quoteCosmeticProduct({
        productId: "cosmetic-flower-crown",
        productVersion: (product?.productVersion ?? 1) + 5,
      }),
    ).toEqual({ ok: false, reason: "VERSION_MISMATCH" });
    expect(
      quoteCosmeticProduct({
        productId: "cosmetic-flower-crown",
        offeredPriceAcoins: product!.priceAcoins,
        productVersion: product!.productVersion,
      }),
    ).toEqual({ ok: true, product });
  });

  it("rejects unknown and unavailable products", () => {
    expect(quoteCosmeticProduct({ productId: "cosmetic-nope" })).toEqual({
      ok: false,
      reason: "UNKNOWN_PRODUCT",
    });
  });
});

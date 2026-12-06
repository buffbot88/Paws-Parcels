import catalogJson from "../../../src/data/cosmetic-products.json" with { type: "json" };

/** Visual-only cosmetic slots. Never feed combat, movement, or rewards. */
export const COSMETIC_SLOTS = ["headwear", "neck", "badge"] as const;
export type CosmeticSlot = (typeof COSMETIC_SLOTS)[number];

export interface CosmeticProduct {
  id: string;
  cosmeticKey: string;
  slot: CosmeticSlot;
  name: string;
  priceAcoins: number;
  available: boolean;
  productVersion: number;
}

export type CatalogQuoteResult =
  | { ok: true; product: CosmeticProduct }
  | {
      ok: false;
      reason:
        | "UNKNOWN_PRODUCT"
        | "UNAVAILABLE"
        | "PRICE_MISMATCH"
        | "VERSION_MISMATCH";
    };

const products: CosmeticProduct[] = (catalogJson.products as CosmeticProduct[]).map((row) => ({
  id: String(row.id),
  cosmeticKey: String(row.cosmeticKey),
  slot: row.slot,
  name: String(row.name),
  priceAcoins: Number(row.priceAcoins),
  available: row.available === true,
  productVersion: Number(row.productVersion),
}));

const byId = new Map(products.map((product) => [product.id, product]));
const byCosmeticKey = new Map(products.map((product) => [product.cosmeticKey, product]));

/** Authoritative sellable cosmetic catalog (prices live here, not on the client). */
export function listCosmeticProducts(options?: { availableOnly?: boolean }): CosmeticProduct[] {
  const availableOnly = options?.availableOnly === true;
  return products.filter((product) => (availableOnly ? product.available : true));
}

export function getCosmeticProduct(productId: string): CosmeticProduct | null {
  return byId.get(productId) ?? null;
}

export function getProductForCosmeticKey(cosmeticKey: string): CosmeticProduct | null {
  return byCosmeticKey.get(cosmeticKey) ?? null;
}

export function slotForCatalogCosmetic(cosmeticKey: string): CosmeticSlot | null {
  const product = byCosmeticKey.get(cosmeticKey);
  if (product === undefined) return null;
  return (COSMETIC_SLOTS as readonly string[]).includes(product.slot) ? product.slot : null;
}

/**
 * Server-side purchase quote. Client-supplied price/version cannot override the
 * catalog; paid spend remains blocked until the Hub debit API exists.
 */
export function quoteCosmeticProduct(input: {
  productId: string;
  offeredPriceAcoins?: number;
  productVersion?: number;
}): CatalogQuoteResult {
  const product = getCosmeticProduct(input.productId);
  if (product === null) return { ok: false, reason: "UNKNOWN_PRODUCT" };
  if (!product.available) return { ok: false, reason: "UNAVAILABLE" };
  if (
    input.productVersion !== undefined &&
    input.productVersion !== product.productVersion
  ) {
    return { ok: false, reason: "VERSION_MISMATCH" };
  }
  if (
    input.offeredPriceAcoins !== undefined &&
    input.offeredPriceAcoins !== product.priceAcoins
  ) {
    return { ok: false, reason: "PRICE_MISMATCH" };
  }
  return { ok: true, product };
}

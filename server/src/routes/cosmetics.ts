import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonResponse } from "../middleware/index.ts";
import { listCosmeticProducts, quoteCosmeticProduct } from "../models/CosmeticCatalog.ts";
import { errorResponse } from "../middleware/index.ts";

/** GET /api/cosmetics/catalog — authoritative prices and availability. */
export async function cosmeticsCatalogHandler(
  _req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  jsonResponse(res, 200, {
    products: listCosmeticProducts().map((product) => ({
      id: product.id,
      cosmeticKey: product.cosmeticKey,
      slot: product.slot,
      name: product.name,
      priceAcoins: product.priceAcoins,
      available: product.available,
      productVersion: product.productVersion,
    })),
  });
}

/**
 * POST /api/cosmetics/quote
 * Body: { productId, offeredPriceAcoins?, productVersion? }
 * Paid purchase stays unavailable; this only proves catalog authority.
 */
export async function cosmeticsQuoteHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = (req as IncomingMessage & { body?: Record<string, unknown> }).body ?? {};
  const productId = typeof body.productId === "string" ? body.productId : "";
  const offeredPriceAcoins =
    typeof body.offeredPriceAcoins === "number" ? body.offeredPriceAcoins : undefined;
  const productVersion =
    typeof body.productVersion === "number" ? body.productVersion : undefined;
  const quote = quoteCosmeticProduct({ productId, offeredPriceAcoins, productVersion });
  if (!quote.ok) {
    errorResponse(res, 400, quote.reason, "Cosmetic product quote rejected");
    return;
  }
  jsonResponse(res, 200, {
    product: quote.product,
    purchaseAvailable: false,
    reason: "PAID_UNAVAILABLE",
  });
}

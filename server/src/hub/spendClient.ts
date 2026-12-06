import { hub as hubConfig } from "../config/index.ts";

export type HubSpendRequest = {
  ashatUserId: string;
  amount: number;
  idempotencyKey: string;
  productId: string;
};

export type HubSpendSuccess = {
  ok: true;
  txnId: string;
  balance: number;
  acoinsDelta: number;
};

export type HubSpendFailure = {
  ok: false;
  reason:
    | "PAID_UNAVAILABLE"
    | "UNAUTHORIZED"
    | "INSUFFICIENT_FUNDS"
    | "USER_NOT_FOUND"
    | "IDEMPOTENCY_CONFLICT"
    | "HUB_ERROR";
  status?: number;
  message?: string;
};

export type HubSpendResult = HubSpendSuccess | HubSpendFailure;

/**
 * Debit Hub ACoins for a Paws cosmetic. Stays unavailable until spendEnabled
 * and credentials are set; purchases must not call this path until then.
 */
export async function spendHubAcoins(
  input: HubSpendRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<HubSpendResult> {
  if (!hubConfig.spendEnabled || !hubConfig.spendUrl || !hubConfig.spendKey) {
    return { ok: false, reason: "PAID_UNAVAILABLE" };
  }
  if (
    !Number.isInteger(input.amount) ||
    input.amount <= 0 ||
    !input.ashatUserId ||
    !input.idempotencyKey ||
    !input.productId
  ) {
    return { ok: false, reason: "HUB_ERROR", message: "invalid spend request" };
  }

  let response: Response;
  try {
    response = await fetchImpl(hubConfig.spendUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${hubConfig.spendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ashat_user_id: input.ashatUserId,
        amount: input.amount,
        idempotency_key: input.idempotencyKey,
        product_id: input.productId,
        game_slug: "paws-and-parcels",
      }),
    });
  } catch (error) {
    return {
      ok: false,
      reason: "HUB_ERROR",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  if (response.status === 401) return { ok: false, reason: "UNAUTHORIZED", status: 401 };
  if (response.status === 402 || response.status === 409) {
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const code =
      typeof body.error === "object" && body.error !== null
        ? String((body.error as { code?: string }).code ?? "")
        : "";
    if (response.status === 402 || code.includes("insufficient")) {
      return { ok: false, reason: "INSUFFICIENT_FUNDS", status: response.status };
    }
    return { ok: false, reason: "IDEMPOTENCY_CONFLICT", status: 409 };
  }
  if (response.status === 404) return { ok: false, reason: "USER_NOT_FOUND", status: 404 };
  if (!response.ok) {
    return { ok: false, reason: "HUB_ERROR", status: response.status };
  }

  const payload = (await response.json()) as Record<string, unknown>;
  const txnId = typeof payload.txn_id === "string" ? payload.txn_id : "";
  const balance = typeof payload.balance === "number" ? payload.balance : NaN;
  const acoinsDelta =
    typeof payload.acoins_delta === "number" ? payload.acoins_delta : -input.amount;
  if (!txnId || !Number.isFinite(balance)) {
    return { ok: false, reason: "HUB_ERROR", message: "malformed spend response" };
  }
  return { ok: true, txnId, balance, acoinsDelta };
}

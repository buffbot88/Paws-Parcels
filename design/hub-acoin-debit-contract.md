# Hub ACoin debit contract (Paws & Parcels)

**Status:** Hub API + Paws client implemented · purchases still disabled  
**Date:** 2026-12-06  
**Depends on:** `reports/b1-b3-hub-acoin-discovery.md`, owner approval 2026-12-06  
Paws paid grants stay `PAID_UNAVAILABLE` until `hub.spendEnabled` is turned on after a separate go/no-go.

## Purpose

Hub remains the sole ACoin wallet and PayPal merchant. Paws calls Hub to debit ACoins before committing an account-wide cosmetic entitlement.

## Endpoint (Hub)

`POST /api/games/paws-and-parcels/acoins/spend`

**Auth:** `Authorization: Bearer <paws_spend_key>` (server-to-server). Not the member browser cookie.

**Body**

```json
{
  "ashat_user_id": "string",
  "amount": 100,
  "idempotency_key": "paws-<accountId>-<productId>-<uuid>",
  "product_id": "cosmetic:item-flower-crown",
  "game_slug": "paws-and-parcels"
}
```

**Success 200**

```json
{
  "ok": true,
  "txn_id": "txn-…",
  "balance": 900,
  "acoins_delta": -100
}
```

Writes `account_transactions` with `kind=acoins_spend`, `game_slug=paws-and-parcels`, and decrements `users.acoins_balance` atomically. Duplicate `idempotency_key` returns the original success without a second debit.

**Errors:** `401` auth, `402` insufficient balance, `404` unknown user, `409` idempotency conflict with different payload, `503` when spend key unset.

## Paws grant workflow

1. Client requests purchase → Paws creates a pending local intent (or rejects if product unavailable).  
2. Paws calls Hub spend with idempotency key (`server/src/hub/spendClient.ts`).  
3. On Hub success, Paws inserts `account_cosmetic_entitlements` with `source=hub_purchase` and `hub_txn_id`.  
4. Hub success + local insert failure → reconcile by `hub_txn_id` / idempotency key; never blind re-spend.  
5. Hub failure → no entitlement.

`hub.spendEnabled` defaults **false**. Quote/purchase routes keep returning `PAID_UNAVAILABLE`.

## Lifecycle webhooks (owner decision #6)

Hub → Paws (Bearer `paws_lifecycle_key` / `hub.lifecycleWebhookKey`):

- `POST /api/hub/lifecycle/ban` `{ ashat_user_id, banned }`
- `POST /api/hub/lifecycle/delete` `{ ashat_user_id }` — **hard-delete** Paws account rows

Soft-fail on Hub: lifecycle notify must not roll back Hub ban/delete if Paws is down.

## Out of scope here

PayPal funding, refunds, monthly pass / VIP (deferred), Rank Arena (post-launch opt-in duel), Combat Power UI (hidden until gear UI).

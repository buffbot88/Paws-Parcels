# Economy legitimacy + PayPal auth readiness (2026-12-06)

Purchases stay **off**. This is funding/auth readiness and currency ownership only.

## Ownership (locked)

| Layer | Currency / money | Authority |
|---|---|---|
| **Hub** | ACoins + PayPal merchant | Hub SQLite wallet + `account_transactions`; REST client-credentials to PayPal |
| **Paws** | Stamps + inventory | Server-only grants/spends via `audit_economy_events`; no ACoin wallet |
| **Cosmetics spend** | ACoins debit API exists | `hub.spendEnabled=false` until separate go/no-go |

No pay-to-win: cosmetics are visual; VIP/Arena/CP deferred per `design/owner-decisions-phase2-commerce.md`.

## Hub PayPal auth status (Alpha)

| Check | Status |
|---|---|
| `payment_encryption_key` | Configured |
| `acoin_payment_settings` row | Seeded (`environment=sandbox`) |
| PayPal REST client id/secret | **Not configured yet** (admin must paste sandbox app credentials) |
| Order/capture code | Present; returns 503 until credentials saved |
| Spend API for Paws | Present; key-gated; purchases disabled in game |
| `GET /api/admin/payments/settings` | Returns sanitized `readiness` object |
| `POST /api/admin/payments/test-auth` | Client-credentials probe only (no order/capture) |

`ready_for_paypal_auth` becomes true only after encryption key + stored client id/secret exist. That still does **not** enable live funding or Paws purchases.

## Owner action to finish auth readiness

1. Create a PayPal **Sandbox** REST app (Business sandbox account).
2. Hub Admin → Payments: set payee email, sandbox client id, client secret, environment=`sandbox`.
3. Click / call `POST /api/admin/payments/test-auth` (admin session + CSRF) and confirm `{ok:true}`.
4. Keep environment on `sandbox` until an explicit live go/no-go.
5. Do **not** flip Paws `hub.spendEnabled` as part of this.

## Paws Stamps legitimacy

- Grants go through server models (`grantStamps`, quest/craft paths) with `audit_economy_events`.
- Admin stamp/XP adjusts are audited.
- Cosmetic `hub_purchase` remains `PAID_UNAVAILABLE`.
- Focused coverage: `tests/server/economy-audit.test.ts`, entitlement paid-path block tests.

## Still out of scope here

PayPal webhooks, refunds/chargebacks, live environment, enabling ACoin packages for players, cosmetic purchase activation.

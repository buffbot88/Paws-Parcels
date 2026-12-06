# B1–B3 Hub / Acoin Discovery (read-only)

**Status:** Discovery complete · **Date:** 2026-12-06  
**Scope:** Authorized read-only inspection of ASHAT Hub on Alpha (`/var/oled/data/AshatHub`) plus local Paws OIDC/account linking. No balances changed, no purchases, no Hub code edits, no secrets disclosed.

Evidence sources: Hub `docs/python-api-contracts.md`, `docs/system-architecture.md`, `services/python-api/proxy.py`, migrations `0001`/`0005`/`0007`, Hub `config.json` (redacted), Paws `server/src/auth/oidc.ts`, `server/src/routes/auth.ts`, `server/src/models/Account.ts`.

---

## B1 — Hub identity and account linking

| Fact | Status | Evidence |
|---|---|---|
| OIDC issuer | **Implemented** | `https://www.agpstudios.org/api/oauth` |
| Live game client | **Implemented** | OIDC client id `paws-and-parcels`; redirect `https://pawsandparcels.agpstudios.org/oidc-callback.html` |
| Stable subject | **Implemented** | ID token `sub` = Hub `user_id`; Paws stores it as `accounts.ashat_user_id` |
| Token trust | **Implemented** | RS256 via JWKS; Paws verifies `iss` + `aud` + `exp` |
| Claims used by Paws | **Implemented** | `sub`, `username`, `role`, `display_name` (email present on token but unused by game link) |
| ACoins on ID token | **Absent** | `issue_token` does not put `acoins_balance` in claims |
| Paws entitlement claim | **Absent** | Only historical `everenfell_s1` claim for retired Everenfell client |
| Game account upsert | **Implemented** | `findOrCreateAccountByAshatId` on OIDC callback |
| Recovery / merge / Hub delete → game | **Unknown** | Hub `DELETE /api/account` removes Hub user; game-side orphan/relink policy not specified |
| Suspended Hub account at login | **Partial** | Hub session APIs enforce active/banned; Paws OIDC path trusts verified token — need explicit policy if Hub bans after issue |

**Identity flow (current):** Hub authorize → Paws `oidc-callback.html` → `POST /api/auth/oidc/callback` → code exchange + JWKS verify → upsert `accounts` by `ashat_user_id` → mint game session JWT.

**Open owner decisions:** account merge when Hub identity changes; behavior when Hub deletes or bans after a game session exists; whether game must re-check Hub status beyond JWT lifetime.

---

## B2 — Acoin wallet and history

| Fact | Status | Evidence |
|---|---|---|
| Wallet owner | **Hub** | `users.acoins_balance INTEGER` (studio-wide, not per-game) |
| Units | **Integer ACoins** | Packages and ledger use whole numbers |
| Funding merchant | **Hub + PayPal** | `POST /api/acoins/order`, `POST /api/acoins/capture`; admin payment settings |
| Fixed packages | **Implemented** | `{1000→$1.00, 5000→$5.00, 10000→$10.00}` USD cents |
| Member balance read | **Hub portal** | `GET /api/account/summary` → `user.acoins_balance` (session cookie) |
| Purchase history | **Implemented** | `GET /api/account/transactions`; kinds `acoins_purchase`, `acoins_spend`, `game_purchase`, `referral_bonus` |
| Credit paths found | **Implemented** | PayPal capture; referral bonus credits both sides |
| **Game-facing spend / debit API** | **Absent** | `proxy.py` wall-stats comment: *“ACoins are studio-wide, not per-game, so there is deliberately no per-game spend here.”* Ledger `acoins_spend` kind exists; no handler writes it |
| Balance via OIDC / game server | **Absent** | ID token has no balance; no service-to-service wallet API found |
| Concurrent overspend protection for games | **N/A until spend exists** | Capture path uses SQLite single-writer around credit; spend path missing |

**Ledger map**

```
Hub users.acoins_balance  ← authoritative balance
Hub acoin_orders          ← PayPal funding orders
Hub account_transactions  ← member-visible movement history
Paws SQLite               ← no ACoin tables (Stamps/economy only)
```

**Responsibility split today:** Hub owns funding, balance, and history UI. Paws owns gameplay currency and character inventory. Nothing currently deducts ACoins for a Paws cosmetic grant.

---

## B3 — Cross-system consistency (gap analysis)

Desired commerce path (cosmetics for ACoins) cannot close without a new Hub capability or an explicit owner decision to keep spend Hub-only (portal) and push entitlements into the game.

| Failure mode | Current reality |
|---|---|
| Game spends ACoins | **Impossible** — no debit API |
| Hub deducts, game never learns | **Unimplemented** — no entitlement push/webhook to Paws |
| Game grants cosmetic, Hub never charged | **Risk if invented locally** — would make Paws a second wallet (forbidden by plan) |
| Duplicate purchase / retry | PayPal capture is idempotent on completed orders; game grant idempotency **not designed** |
| Refund / dispute | Hub purchase policy text: no refunds for digital content/currency; no automated entitlement reversal into Paws |
| Catalog authority | Hub games list is homepage metadata only; Paws item definitions are not sellable products |

**Source-of-truth proposal (for later approval, not implemented):**

1. Hub remains sole ACoin wallet and PayPal merchant of record.  
2. Cosmetic *product catalog + ownership* live in Paws (account-wide entitlements), with `hub_txn_id` / idempotency key on every paid grant.  
3. Spend requires a **new Hub server-to-server API** (service auth, idempotent debit, ledger `acoins_spend` + `game_slug=paws-and-parcels`) that Paws calls inside a durable pending→committed grant workflow.  
4. Until that Hub API exists, Paws may ship **entitlement/equip infrastructure and free/admin grants only** — no player ACoin spend, no purchase UI activation.

---

## Implications for Phase 2 (game repo)

Allowed without Hub payment edits / monetization activation:

- Account-wide cosmetic entitlement + character loadout schema and authority checks (Track C1 / B5 prep).
- Grant provenance fields ready for future Hub transaction ids.
- Documentation of the required Hub debit contract (request Hub owners separately).

Blocked until Hub changes + owner go/no-go:

- Player ACoin spend from Paws.
- PayPal sandbox/live activation from the game.
- Monthly pass / VIP commerce.

---

## Evidence checklist

- [x] Hub OIDC client `paws-and-parcels` registered  
- [x] Hub ACoins order/capture + packages documented in source  
- [x] Hub balance + transaction ledger documented  
- [x] Confirmed **no** per-game spend endpoint in Hub proxy  
- [x] Confirmed Paws has no ACoin / entitlement ownership tables yet  
- [ ] Sandbox spend concurrency tests — blocked (API absent)  
- [ ] End-to-end Hub deduct ↔ game grant recovery — blocked (API absent)

# Hub spend + lifecycle implementation (2026-12-06)

**Authorization:** owner approved Hub debit plan (#5) and decision set (#6).  
**Purchases:** still disabled (`hub.spendEnabled` default false / `PAID_UNAVAILABLE`).

## Hub (Alpha AshatHub)

Live on `ashat-python-api.service` after restart:

- `POST /api/games/paws-and-parcels/acoins/spend` — Bearer `paws_spend_key`, idempotent debit
- Soft-fail lifecycle notify on Hub ban/status and account delete
- Config keys: `paws_spend_key`, `paws_lifecycle_url`, `paws_lifecycle_key`
- Module: `services/python-api/paws_game_api.py`
- Tests: `tests/test_paws_spend.py` (4 passed)
- Smoke: wrong bearer → `401 invalid_spend_token`
- Ops copy of shared secrets (mode 600): `storage/paws-hub-s2s.json` (not for git)

**Note:** AshatHub checkout changes are uncommitted on Alpha (`buffbot88/AGPStudios`). Commit/push there separately.

## Paws (this repo)

- Decisions: `design/owner-decisions-phase2-commerce.md`
- Contract: `design/hub-acoin-debit-contract.md`
- `server/src/hub/spendClient.ts` — flag-gated spend helper
- `POST /api/hub/lifecycle/ban` + `/delete` — hard-delete + ban mirror
- Config: `hub.*` in `server_config.example.json`
- Focused tests passed under Node 24 helper

## Still off / deferred

- VIP / monthly pass
- Ranked Arena (post-launch opt-in duel only; no P2W ranked rewards)
- Combat Power UI (hide until gear UI)
- Enabling `hub.spendEnabled` / cosmetic purchase activation

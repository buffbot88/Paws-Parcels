# Paws & Parcels — Dungeon Design

> Companion docs: [`BuildPlan.md`](../BuildPlan.md), [`decisions.md`](decisions.md),
> [`monsters.md`](monsters.md), [`combat.md`](combat.md), [`crafting.md`](crafting.md),
> [`database-schema.md`](database-schema.md).
> Status: ⬜ planned (Phase 6 implementation).

---

## 1. Principles

- **Instanced:** each run creates a private zone copy; no interference between parties.
- **Entry gated:** level requirement + quest-chain prerequisite.
- **Cozy difficulty:** failure = respawn at dungeon entrance or instance reset; no
  permanent loss, no inventory drop, no XP penalty.
- **Rewards focused on materials:** gear-crafting + upgrade materials, not guaranteed
  best-in-slot drops.

## 2. Instance lifecycle

1. **Create:** player (or party leader) interacts with the dungeon entrance → server
   creates a `dungeon_run` with `state: created`.
2. **Enter:** all party members join the instance zone.
3. **Run:** party clears encounters in sequence; boss is the final encounter.
4. **Complete:** boss defeated → rewards granted via `loot_received` + `quest_updated`
   (if applicable). Run transitions to `state: completed`.
5. **Fail:** all party members defeated → option to respawn at dungeon entrance
   (keeps progress) or reset (abandon run). Run transitions to `state: failed` on reset.
6. **Destroy:** instance cleaned up after 5 minutes idle or on party leave.

## 3. First MVP dungeon: Den of the Great Boar

- **Entry requirements:** level 3+; quest chain "Pip's First Delivery" completed.
- **Solo or party:** up to 3 players.
- **Zone size:** ~20×20 tiles, 2–3 rooms.

### Encounter structure

| Room | Monster(s) | Notes |
|---|---|---|
| Entrance den | 2 Wild Boars + 1 Meadow Hare | Introductory trash |
| Fox run | 2 Valley Foxes + 1 Black Grouse | Fast + ranged threat |
| The Den (boss) | **Great Boar** (unique boss) | See below |

### Boss: Great Boar

- **Key:** `monster-great-boar`
- **Level:** 4
- **HP:** 130
- **Attack:** 10
- **Defense:** 4
- **Abilities:** (tuned 2026-11-07 against level-3 base stats — see
  `tests/data/dungeon-balance.test.ts`)
  - Tusk Slam (melee AoE in a 1-tile radius, 135% damage, 7 s cooldown)
  - Charge Stomp (roots the closest player within 3 tiles for 2 s, 10 s cooldown)
- **Loot table:**

| Item | Chance | Quantity |
|---|---|---|
| item-great-boar-tusk | 100% | 1 |
| item-boar-sinew | 100% | 1 |
| item-den-amber | 75% | 1 |
| item-valley-helmet | 100% | 1 |
| item-valley-bow | 45% | 1 |
| item-valley-cloak | 45% | 1 |
| item-boar-hide | 80% | 2 |

Den Sentinels drop `item-boar-hide` (50%), `item-boar-tusk` (15%), `item-boar-sinew`
(60%) and `item-den-amber` (35%). Counting the two Sentinels and the boss, a full clear
yields an expected 2.2 sinew and 1.45 amber, so crafting the set and taking one piece to
gear level 3 takes roughly four to five clears rather than a long material grind.

## 4. Rewards

- **Gear-crafting materials:** `item-great-boar-tusk`, `item-boar-sinew`, `item-den-amber` —
  the upgrade materials the Valley Set recipes and gear upgrades consume.
- **Unique gear:** the Valley Set (`item-valley-helmet`, `item-valley-bow`,
  `item-valley-cloak`) drops only here; the helmet is guaranteed.
- **Monster materials:** `item-boar-hide`, `item-boar-tusk` — general crafting.
- **XP:** per-encounter + 120 on boss completion.
- **Stamps:** 8 on boss completion.

Authored values live in `src/data/monsters.json` and are pinned by
`tests/data/dungeon-rewards.test.ts`.

## 5. Failure and respawn

- **During run (non-boss):** party member defeated → respawns at dungeon entrance with
  full HP; run continues. No item/XP loss.
- **During boss:** party member defeated → respawns at entrance; if all members are
  defeated simultaneously = party wipe → option to retry from boss room entrance or
  abandon.
- **Abandon:** instance destroyed; no rewards; run marked `failed` in DB.
- **Cozy rule:** no permanent consequence for failure. Retry as many times as desired.
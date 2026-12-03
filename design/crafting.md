# Paws & Parcels — Crafting Design

> Companion docs: [`BuildPlan.md`](../BuildPlan.md), [`decisions.md`](decisions.md),
> [`monsters.md`](monsters.md), [`dungeons.md`](dungeons.md),
> [`database-schema.md`](database-schema.md).
> Status: 🟢 built (Phase 6, Slices C and D: crafting and gear upgrades).

---

## 1. Principles

- **Server-validated:** all recipes are validated server-side (materials present, station
  in range, level cap respected).
- **Station-gated:** crafting requires being near a crafting station (placed in the world).
- **Gear materials come from dungeons** (boss drops, rare spawns); upgrade materials come
  from monsters + dungeons.
- **No gambling/crate mechanics:** recipes have fixed inputs and deterministic outputs.

## 2. Material types

| Type | Source | Used for |
|---|---|---|
| Gear material | Dungeon boss drops | Crafting new gear items |
| Upgrade material | Monster drops + dungeon | Upgrading existing gear level |
| Base material | Monster drops (common) | Low-level gear + consumables |

## 3. Crafting station (built)

One station in Clover Village beside the post office counter: `object-crafting-station`
at (35, 23), on the frontage in front of its workbench. A player within 2 tiles of the station can open the crafting UI and use
recipes; the server re-checks the station and the range on every craft. The panel is
`src/ui/CraftingPanel.ts`, the model is `server/src/models/Crafting.ts`, and the socket
messages are `craft_state` → `crafting_state` and `craft` → `crafted` +
`inventory_updated`.

## 4. First recipe set

### Gear crafting

| Output | Materials required | Station |
|---|---|---|
| `item-valley-helmet` (head, gear) | 2 × `item-boar-hide`, 2 × `item-boar-sinew`, 1 × `item-den-amber` | Village station |
| `item-valley-bow` (weapon, gear) | 1 × `item-great-boar-tusk`, 2 × `item-boar-sinew`, 2 × `item-den-amber` | Village station |
| `item-valley-cloak` (body, gear) | 3 × `item-boar-hide`, 1 × `item-boar-sinew`, 2 × `item-den-amber` | Village station |

All three recipes require level 3 and have no Stamp fee; the materials come from the
Den, so the gear set is the reward loop for the first dungeon. Recipes are static data
in `src/data/recipes.json` and validated by `validateRecipes` in `npm run validate`.
The server checks the recipe, level, unlocked (never locked parcel) stacks, Stamps and
output space, then removes materials, inserts the output and writes `craft:` audit rows
in one transaction. A shortage of space rolls everything back with `INVENTORY_FULL`.

Gear items provide base stat bonuses when equipped (`valley-helmet` = +6 defense,
`valley-bow` = +8 attack, `valley-cloak` = +5 defense and 1 weather protection).

### Gear upgrades (built)

| Input | Output | Materials |
|---|---|---|
| Any owned gear instance | Gear level +1 | 2 × `item-boar-sinew`, 1 × `item-den-amber` |

Max gear level = 3. Each level above 1 adds **+10%** to the instance's base stats,
applied by the server when deriving equipment stats and shown scaled in inventory and
the station panel. The level is stored per instance in `inventory_items.stack_meta` as
`{ "gearLevel": n }`, so it survives moving, equipping, unequipping and re-equipping;
another copy of the same item stays at its own level. Upgrades require level 3, are
station-gated, cost no Stamps for now, and are audited as `item_upgrade` with reason
`upgrade:<instanceId>:<level>`. Failure codes: `GEAR_NOT_OWNED`, `GEAR_MAX_LEVEL`,
`LEVEL_REQUIRED`, `INSUFFICIENT_MATERIALS`, `INSUFFICIENT_STAMPS`.

## 5. Server-side validation

1. **Station check:** player must be within 2 tiles of a valid crafting station.
2. **Materials check:** inventory must contain all required items in the required
   quantities.
3. **Output check:** inventory must have a free slot for the output.
4. **Level/class check:** gear may have level or class restrictions.
5. **Transaction:** remove materials, create output item, log audit event.

All checks are server-side; the client only displays the recipe UI with requirements.
The `error` message `INSUFFICIENT_MATERIALS` or `INVENTORY_FULL` is returned on failure.

## 6. Future recipes (post-MVP)

- Consumables (potions, food buffs) — Phase 8+.
- Cosmetic crafting (dyes, accessories) — Phase 8+.
- Higher-tier gear requiring dungeon materials from multiple zones.
- Enchanting (add special properties to gear) — Phase 8+.
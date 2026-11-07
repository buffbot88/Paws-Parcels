# Paws & Parcels — Inventory & Equipment Design

> Companion docs: [`BuildPlan.md`](../BuildPlan.md), [`decisions.md`](decisions.md),
> [`combat.md`](combat.md), [`network-protocol.md`](network-protocol.md),
> [`database-schema.md`](database-schema.md).
> Status: ✅ **Phase 5 complete** — server-authoritative inventory, six gear slots,
> equip/unequip/move transactions with audit events, and parcel-condition wear with
> navigation-aware routes. Weather integration is descoped to Phase 7 ([`weather.md`](weather.md),
> proposed, not built).

---

## 1. Principles

- **Server-authoritative:** inventory contents, slots, stacks, and equipment live on the
  server (`inventories`, `inventory_items`, `equipment` — see
  [`database-schema.md`](database-schema.md)); the client only renders snapshots.
- **Ownership is enforced:** every transaction validates that the item instance belongs to
  the authenticated character before anything mutates.
- **JSON-authored stats:** item definitions, gear stats, and courier effects originate in
  `src/data/items.json`; SQLite stores ownership and slot state only.
- **Audited:** item grants (loot, quest rewards, admin grants) and every equip/unequip/
  move transaction write to `audit_economy_events` / the admin audit log.
- **Locked parcels:** quest-bound parcels are locked instances — they cannot be equipped,
  moved, or dropped until delivered.

## 2. Six equipment slots

| Slot | Key | Example gear |
|---|---|---|
| Head | `head` | `item-courier-cap-gear` (Courier Cap) |
| Body | `body` | `item-courier-coat` (Courier Coat) |
| Weapon | `weapon` | `item-training-blade` (Training Blade) |
| Accessory | `accessory` | `item-route-compass` (Route Compass) |
| Boots | `boots` | `item-trail-boots` (Trail Boots) |
| Courier bag | `courier-bag` | `item-courier-satchel` (Courier Satchel) |

Exactly one authored item exists per slot, and no quest, loot, or shop source grants gear yet —
today a character can only receive gear from an admin grant.

Gear definitions carry `equipment_slot`, `equipment_stats` (combat), `courier_effects`
(courier), `required_class`, and `required_level`. The item catalog is editable at
runtime via the Admin Item Editor (durable `source='admin'` rows — see `knowledge.md`).

## 3. WebSocket actions

Implemented in `server/src/ws/gameServer.ts`; payload shapes and failure codes in
[`network-protocol.md`](network-protocol.md):

| Intent | Validates | Success response |
|---|---|---|
| `move_item` | owned, unlocked, unequipped, target slot empty + within capacity | `inventory_updated` |
| `equip_item` | owned, unlocked, unequipped, correct slot category, class + level requirements | `inventory_updated` (atomic swap with slot gear) |
| `unequip_item` | slot filled, effective inventory slot available | `inventory_updated` |
| `request_inventory` | — | full `inventory_updated` snapshot |

Error codes: `ITEM_NOT_OWNED`, `ITEM_LOCKED`, `ITEM_EQUIPPED`, `INVALID_SLOT`,
`SLOT_OCCUPIED`, `CLASS_RESTRICTED`, `LEVEL_REQUIRED`, `NOT_EQUIPPED`, `INVENTORY_FULL`.

`inventory_updated` is idempotent and always carries the **complete** inventory +
equipment state, derived stats, effective slot capacity, and Stamps — the client never
patches partial state.

## 4. Derived effects

Equipment stats are folded into the server-computed combat math (attack/defense feed the
[`combat.md`](combat.md) damage formula) and into courier gameplay:

- **Satchel space** (`parcelCapacity`) — adds inventory slots, one per point (the Courier
  Satchel therefore holds six more loose items). It does not cap how many parcels are carried:
  a bound parcel simply occupies one of those slots.
- **Movement** — speed modifiers from gear.
- **Parcel condition** (`server/src/models/ParcelCondition.ts`) — a bound parcel starts at
  100 integrity and loses wear per server-accepted tile: normal 0.25, urgent 0.35, fragile
  0.75. `navigationBonus` divides the charged distance (a route compass halves wear at 1.0);
  `fragileProtection` divides fragile wear only. Delivery quality (pristine ≥ 90, good ≥ 70,
  worn ≥ 40, damaged below) scales Stamps and XP by 1 / 0.9 / 0.7 / 0.5.
- **Weather** — proposed, not built: [`weather.md`](weather.md). Weather multiplies parcel
  wear and `weatherProtection` divides the excess; fog instead eats the navigation bonus.

## 5. Client UI

- Basic drag-and-drop inventory presentation (DOM-over-canvas, per the locked UI
  decision); equipment slots render from the same `inventory_updated` snapshot.
- Admin panel integration: the Item Database / Item Editor screens author the catalog;
  the admin player-detail Inventory tab reads through
  `GET /api/characters/:id/profile`.
- Locked parcel slots show the server-reported integrity and quality band; the quest log
  repeats the same numbers on the delivery card.

## 6. Phase 5 status

- ✅ Parcel-condition degradation and the navigation bonus — `ParcelCondition.ts`, §4.
- ✅ Parcel integrity in the inventory and the quest log, read from the server snapshot.
- 🗃 Weather-system integration — **descoped from Phase 5** (2026-11-07). The design in
  [`weather.md`](weather.md) stays proposed and unbuilt; it is listed on the Phase 7 slate.

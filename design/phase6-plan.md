# Paws & Parcels — Phase 6 Plan: First Dungeon and Crafting

> Companion docs: [`dungeons.md`](dungeons.md), [`crafting.md`](crafting.md),
> [`equipment.md`](equipment.md), [`monsters.md`](monsters.md), [`combat.md`](combat.md),
> [`architecture.md`](architecture.md), [`network-protocol.md`](network-protocol.md),
> [`database-schema.md`](database-schema.md), [`BuildPlan.md`](../BuildPlan.md).
>
> **Status: ✅ approved 2026-11-07 — Slices A, B and B2 built, plus the Den's unique reward
> gear and upgrade materials; the status-effect system (D3) is implemented. Crafting
> (Slice C's station/recipes) and gear upgrades (Slice D) remain.** Decisions D1–D7 stand as revised; Slices B–B2–E remain. Phase 6 stays ⬜ planned in `BuildPlan.md` and `ROADMAP.md`
> until its gate passes, and dungeons/crafting must not be described as playable yet.

---

## 1. Goal and definition of done

Phase 6 adds the first instanced dungeon and the first crafting loop, both server-authoritative.

**Done when** a Courier-rank character can:

1. walk to a dungeon entrance in Clover Village, enter a **private** instance of
   *Den of the Great Boar*, fight three encounters, and defeat the Great Boar — which
   fights with two real abilities, Tusk Slam and Charge Stomp — receiving boss loot +
   Stamps + XP;
2. leave or be defeated without losing progress (cozy rule: no permanent consequence);
3. take the boss drops and common monster materials to the Clover Village crafting
   station, see only recipes they can actually attempt, craft a Valley Set gear item,
   and have the materials removed, the item granted, and the transaction audited;
4. see the crafted gear in the inventory, equip it, and have its stats apply.

**Not included** (see §7): parties, a general status-effect system beyond the two boss
abilities, consumables, enchanting, gear sets, dungeon difficulty tiers, a market/shop loop.

---

## 2. Decisions to approve before implementation

| # | Decision | Proposal | Alternative |
|---|---|---|---|
| **D1** | Instance id scheme | `<template>#run-<id>`, e.g. `zone-den-of-the-great-boar#run-17`. The suffix makes each run a distinct `ZoneStore`/`MonsterStore` key without changing either store. | A separate `DungeonStore` keyed by run id (more code, two presence models). |
| **D2** | Party support | **Solo only in Phase 6.** `dungeon_runs.owner_character_id` is the only member; occupancy is capped at 1. `party_id` stays nullable and unused. | Build a party system first (much larger; it is on the post-MVP backlog). |
| **D3** | Boss abilities | **Ship both abilities on a minimal status-effect system** (§3.6): Tusk Slam is a radius-1 AoE at 150% damage; Charge Stomp roots its target for 3 s. Root is the *only* status — one `rootedUntil` timestamp on the player, memory-only, no registry, no stacking, no damage-over-time. Adds ~2–3 engineer-days (§10). | Defer both (the previous decision): the Great Boar ships as a tuned melee elite, slowing Phase 6 by ~25–35%. |
| **D4** | Entry gate | Level 3+ **and** the Clover Village Courier Circuit finished (rank `Courier`, i.e. not `Trainee`). `dungeons.md` names "Pip's First Delivery", which does not exist as authored content. | A new dedicated prerequisite quest. |
| **D5** | Crafting outputs | Author the three items `crafting.md` names — `item-valley-helmet` (head), `item-valley-bow` (weapon), `item-valley-cloak` (body) — as new equipment in `items.json`, replacing the "planned" placeholders that were removed from `equipment.md` §2. *Revised 2026-11-07:* the Great Boar also drops the three pieces directly (helmet guaranteed, bow/cloak 45%), so the Den is a real reward source and not only a material run. Slice C still decides whether the station recipes craft the same pieces or consume the Den materials for upgrades (§10). | Reuse the six existing courier items as outputs (no new goals, and the materials would compete with nothing). |
| **D6** | Gear upgrades | Include the upgrade path (gear level 1–3, +10% base stat per level, 2 × `item-boar-hide` + 50 Stamps). Gear level lives in `inventory_items.stack_meta` as `{ "gearLevel": n }` (no migration). | Defer upgrades to Phase 6.1 to shrink the slice. |
| **D7** | Dungeon art | Reuse the Clover Village ground pipeline plus a dark vignette/tint overlay; props from the existing village pack. No new asset pack, no new sprite sheets. `REQUIRES BROWSER VERIFICATION`. | Wait for the "shared dungeon interaction mini-pack" the asset audit lists as missing. |

Two content mismatches the plan resolves rather than repeats:

- `dungeons.md` names `item-great-boar-tusk`; `crafting.md` uses `item-boar-tusk`. **Proposal:**
  keep the existing common `item-boar-tusk` (Wild Boar drop) and add `item-great-boar-tusk`
  as the boss-only trophy, used by the weapon recipe's higher tier (§5).
- `crafting.md` lists `3 × item-grouse-feather` for the bow; the material exists and drops
  from Black Grouse today, so that recipe is authored as written.

---

## 3. Architecture

### 3.1 Instance zones

The dungeon template is ordinary authored content: a `zones.json` entry with
`kind: "dungeon"`, `isSafe: false`, a map file, and `monsterSpawns` — exactly like
Happy Valley. The instance is a run id appended to that key (D1).

Server changes:

- `server/src/ws/zoneData.ts` — `loadZoneData` currently rejects any key absent from
  `zones.json`. Split it into `parseInstanceId(zoneId)` → `{ template, runId? }`, and
  resolve geometry/capacity from the **template** while keeping the instance key for
  presence and monster state. Instance capacity comes from the run (1 in Phase 6), never
  from `zones.json`'s shared-world `maxPlayers`.
- `server/src/ws/zoneStore.ts` — no change: instance ids are just keys.
- `server/src/ws/monsterStore.ts` — no change: monsters are keyed by the zone string, so
  two runs of the same template never share a monster instance.
- `server/src/ws/gameServer.ts` — `handleJoinZone` must accept an instance key only when
  the session holds that run (see §3.2). A cold `join_zone` to an instance id the player
  does not own is rejected; otherwise a client could roam into someone else's boss fight.

### 3.2 Run lifecycle

`dungeon_runs` already exists in migration `001_initial_schema.sql` and is unused today, so
no migration is needed for the lifecycle. New `server/src/models/Dungeon.ts`:

- `createRun(characterId, templateKey)` → validates the entry gate (D4), refuses when the
  character already owns an unfinished run, inserts `state: "created"`, returns
  `{ runId, instanceZoneId }`.
- `enterRun(characterId, runId)` → `created → active`, stamps `entered_at`.
- `completeRun(runId)` → `active → completed`, stamps `completed_at`, grants the boss
  completion rewards exactly once (idempotent on re-entry).
- `failRun(runId)` / `destroyRun(runId)` → terminal states; the instance key is released.
- `idleRuns()` → runs with nobody connected past the idle window (5 minutes per
  `dungeons.md` §2), for the cleanup tick.
- `runForCharacter(characterId)` → the active/created run, used by `join_zone` validation.

`run_meta` records cleared encounters and the boss state, so a reconnect mid-run keeps
progress without a new table.

Cleanup runs on the existing 20 Hz/1 Hz server tick: when a run has no connected player for
the idle window, remove its players from `ZoneStore`, drop its monsters, and mark it
`destroyed`.

### 3.3 Entering and leaving

- **Enter:** the player interacts with `object-dungeon-entrance` (new map interactable,
  `kind: "dungeon"`). The server validates range (2 tiles, like every other interaction),
  calls `createRun`, sends `dungeon_updated { runId, zoneId, state: "created" }`, then the
  client's existing `onServerZoneRedirect` path performs `join_zone` with the instance id.
  `handleJoinZone` accepts it because the character owns the run.
- **Exit:** a map interactable `object-dungeon-exit` near the entrance room, or defeating
  the boss, both transition back to `zone-clover-village` at the entrance tile through the
  normal transition path. Leaving early keeps the run open until the idle window closes it
  (so a disconnect does not brick a run).
- **Defeat inside:** respawns at the instance's own spawn tile with full HP, run stays
  `active` (`dungeons.md` §5). No item/XP loss.

### 3.4 Crafting

New `server/src/models/Crafting.ts` plus `src/data/recipes.json`:

```json
{
  "version": 1,
  "recipes": [
    {
      "id": "recipe-valley-helmet",
      "kind": "craft",
      "output": { "key": "item-valley-helmet", "quantity": 1 },
      "materials": [
        { "key": "item-deer-antler", "quantity": 2 },
        { "key": "item-boar-hide", "quantity": 3 }
      ],
      "stampCost": 0,
      "station": "object-crafting-station",
      "requiredLevel": 1
    }
  ],
  "upgrades": [
    { "id": "upgrade-gear", "kind": "upgrade", "materials": [{ "key": "item-boar-hide", "quantity": 2 }], "stampCost": 50, "maxLevel": 3, "statBonusPerLevel": 0.1 }
  ]
}
```

Server validation order (all server-side, no client trust):

1. recipe id exists and the station id matches an interactable **in the player's zone**;
2. the player is within 2 tiles of that station (`getObjectPosition`, generalized off the
   two hardcoded maps in `server/src/index.ts` into the map registry);
3. every material is owned in the required quantity (stack-aware; locked parcels are
   never materials);
4. Stamps suffice (`characters.stamps`), then the output slot fits;
5. atomic transaction: remove materials, create output, spend Stamps, write
   `audit_economy_events` (`craft`, `stamp_spend`), then answer with `inventory_updated`.

Upgrades (D6) validate ownership + `gearLevel < 3`, then bump `stack_meta.gearLevel` and
audit. Derived stats read the gear level and scale the item's base stats by
`1 + 0.1 × (level − 1)`.

New failure codes: `RECIPE_UNKNOWN`, `NOT_AT_STATION`, `INSUFFICIENT_MATERIALS`,
`INSUFFICIENT_STAMPS`, `INVENTORY_FULL`, `GEAR_MAX_LEVEL`, `GEAR_NOT_OWNED`.
`INVENTORY_FULL` already exists in the equipment vocabulary and is reused.

### 3.5 Client

- `src/ui/CraftingPanel.ts` — DOM panel in the existing `profile-panel` visual language:
  recipe list with owned/required counts, craft button, upgrade tab for equipped gear,
  status line for server rejections. Opened by interacting with the station.
- `src/ui/DungeonPanel.ts` (or a `HudModal` variant) — entry confirmation with the gate
  requirements, and the run state (encounters cleared, boss HP).
- `src/net/GameSocket.ts` — `craft(recipeId)` and `upgradeGear(itemInstanceId)` senders;
  `NetDungeonState` + `normalizeDungeonState`; `onDungeonUpdated` callback.
- `src/scenes/OverworldScene.ts` — resolve `MAPS[template]` for instance ids (strip the
  `#run-` suffix), and skip NPC resolution for dungeon zones.
- `src/game/Maps.ts` — register the dungeon map; `MAP_DIMENSIONS` gains the template.
- Interaction: add `dungeon` and `crafting-station` to `InteractableKind`, and route those
  targets to the new panels instead of flavour lines.

### 3.6 Minimal status effects (D3 revision)

Root is the only status the two abilities need, so the system is one timestamp, not a
registry. Anything richer (slow, stun, DoT, stacking, gear-applied effects) is out of scope.

**Data.** `monster_definitions` gains an `abilities` JSON column (migration
`018_monster_abilities.sql`), synced from a new `abilities` array in `src/data/monsters.json`
exactly like `loot_table` is today. Two kinds only:

```json
[
  { "id": "tusk-slam", "kind": "aoe", "damageMultiplier": 1.5, "radius": 1, "cooldownMs": 6000 },
  { "id": "charge-stomp", "kind": "root", "durationMs": 3000, "range": 2, "cooldownMs": 9000 }
]
```

Every existing monster gets `[]`, so the five Happy Valley critters behave exactly as they
do today and `MonsterDefinitionRow` stays backward-compatible.

**Runtime state.**

- `ZonePlayer.rootedUntil: number` — ms epoch, `0` when free. Set by the server only.
- `MonsterInstance.abilityCooldowns: Record<string, number>` — per-ability `lastUsedAt`.
- `MonsterAttackEvent` gains `ability?: string` and `status?: { kind: "root"; durationMs: number }`.

**Rules.**

1. An ability fires only when the monster already has a valid target in its ability range;
   it replaces that tick's basic attack rather than adding to it.
2. Cooldowns are per ability per monster. Charge Stomp and Tusk Slam cannot chain into
   themselves; a monster with both on cooldown falls back to its normal attack.
3. Abilities never target an invulnerable (freshly respawned) courier and never crit;
   damage still comes from `computeDamage`, just multiplied.
4. Root refreshes to `max(current, now + durationMs)` — re-application never stacks and
   never shortens an existing root.
5. Root stops **movement only**: `move_intent` is rejected with `IMMOBILIZED`; attacking,
   interacting, chatting and inventory actions keep working. The cozy rule holds — a root
   can cost time, never progress.
6. Root is cleared on defeat respawn, zone change and instance exit, and is never written
   to SQLite; a restart cannot leave a courier stuck.
7. Abilities live in the deterministic AI path only. The world-brain may still move/attack,
   but it cannot trigger abilities — the AI-free boundary from `decisions.md` §1 holds.

**Client.** `combat_event` already carries an `ability` string; it now also carries the
optional `status` block. The status card shows a "Rooted" chip until `until`, and local
movement input is ignored during the root so the player is not spamming rejected intents —
the server rejection remains the authority.

**Content validation.** `validateMonsterAbilities` (in `scripts/validate-content.ts`) fails
the build on an unknown kind, a non-positive radius/duration, or a duplicate ability id, so
a typo cannot silently ship a dead ability.

---

## 4. Content to author

| File | Addition |
|---|---|
| `src/data/zones.json` | `zone-den-of-the-great-boar` (`kind: dungeon`, `isSafe: false`, ~24×18) |
| `src/data/maps/den-of-the-great-boar.json` | ASCII map, spawn, `monsterSpawns` (2 boars + hare, 2 foxes + grouse, boss), entrance/exit interactables, transition back to the village |
| `src/data/monsters.json` | `monster-great-boar` (level 4, ~200 HP, 12 attack, 6 defense, boss loot table), a `boss: true` flag so the server can mark the run complete, and its `abilities` array (§3.6) |
| `server/src/migrations/018_monster_abilities.sql` | `abilities TEXT NOT NULL DEFAULT '[]'` on `monster_definitions` |
| `src/data/items.json` | `item-great-boar-tusk`, `item-valley-crown-shard`, `item-valley-helmet`, `item-valley-bow`, `item-valley-cloak` |
| `src/data/recipes.json` | 3 craft recipes + 1 upgrade recipe (new catalog) |
| `src/data/maps/clover-village.json` | `object-crafting-station` near the shop counter, `object-dungeon-entrance` on the Happy Valley road |

Dungeon loot from `dungeons.md` §3 is authored as-is: tusk 100%, crown shard 50%,
boar hide 80% × 2–3, deer antler 60% × 1–2. Boss completion also grants 25 Stamps and the
encounter XP already flows through the existing monster XP path.

---

## 5. Protocol additions

`design/network-protocol.md` gains:

- **C→S:** `enter_dungeon { templateId }`, `leave_dungeon {}`, `craft { recipeId }`,
  `upgrade_gear { itemInstanceId }`, `request_recipes {}`.
- **S→C:** `dungeon_updated { runId, zoneId, state, encountersCleared, bossHp, bossMaxHp }`,
  `recipes_updated { recipes, upgrade }`, plus the existing `server_zone_redirect` for the
  instance switch and `inventory_updated` for post-craft state.
- **S→C:** `combat_event` keeps its existing `ability` field (now `tusk_slam` /
  `charge_stomp` as well as `monster_attack`) and gains an optional
  `status: { kind: "root", until }` on the affected courier.
- **C→S:** no new frame. A rooted `move_intent` is rejected with the new `IMMOBILIZED` code.

Every new frame is documented with its failure codes in the same payload table as the
existing 13 C→S / 15 S→C messages.

---

## 6. Implementation slices (each ends green)

### Slice A — Instance infrastructure (no content yet)

- `parseInstanceId` in `zoneData.ts`; instance-capacity resolution; `handleJoinZone`
  ownership check; `models/Dungeon.ts` lifecycle + `dungeon_runs` read/write;
  idle-run cleanup tick.
- Tests: two runs never share monsters; a non-owner `join_zone` to an instance is
  rejected; created → active → completed/failed/destroyed transitions; idle cleanup.
- Built (2026-11-07): `server/src/ws/instanceId.ts`, `server/src/models/Dungeon.ts`, instance
  resolution + template-only join refusal in `zoneData.ts`, join-ownership + template-keyed
  monster seeding + idle cleanup in `gameServer.ts`, the dungeon template zone and map
  skeleton, and `tests/server/dungeon-{runs,instances}.test.ts` (18 tests).
- Gate: `npm run typecheck` + focused `tests/server/dungeon-*.test.ts`.

### Slice B — Den of the Great Boar

- Dungeon map + zone entry + spawns + boss definition + loot; entry interaction and gate;
  completion rewards; client map resolution + dungeon panel + exit interaction.
- Tests: entry gate rejects level 2 and Trainee; boss defeat marks the run complete and
  grants the tusk exactly once; defeat inside respawns at the dungeon spawn without
  failing the run; leaving early leaves the run open.
- Gate: focused server tests + `npm run validate` (new map/zone parity).
- Built (2026-11-07, Slice B2 as well): migration 018 adds `monster_definitions.abilities`;
  `MonsterStore` fires Tusk Slam (radius-1 AoE at 150%) and Charge Stomp (range-2 root) on
  per-ability cooldowns in the deterministic AI only; `rootedUntil` blocks movement with
  `IMMOBILIZED`, refreshes rather than stacks, and clears on defeat or rejoin. The status
  card shows a Rooted chip and the scene stops sending movement while rooted. Tests:
  `tests/server/monster-abilities.test.ts` (unit + root lifecycle),
  `tests/data/monster-abilities-validation.test.ts`. Fight feel and the chip remain
  `REQUIRES BROWSER VERIFICATION`.
- Den rewards built (2026-11-07): `item-valley-helmet`, `item-valley-bow` and
  `item-valley-cloak` (level 3, rare, head/weapon/body) drop only from the Great Boar, along
  with `item-boar-sinew` and `item-den-amber`; the sentinels drop the materials at a lower
  rate. The tusk and sinew are guaranteed, the helmet is guaranteed, and the bow/cloak are
  45% each. Pinned by `tests/data/dungeon-rewards.test.ts`. Gear upgrades and the crafting
  recipe that consumes these materials are still Slices D and C.
- Great Boar tuning (2026-11-07, live browser pass): level-ups do not raise combat stats,
  so a gated level-3 courier fights with base class numbers. The boss was retuned from
  220 HP / 13 attack / 7 defense / 6 s Slam / 9 s Stomp / 3 s root to 130 HP / 10 attack /
  4 defense / 7 s Slam at 135% / 10 s Stomp at a 2 s root and 3-tile reach. In the real
  client a base-stat bear took the boss from 130 to 28 HP in 90 s with one instance
  respawn; before the pass the same bear died twice and removed under half the boss's HP.
  The dungeon objective card was also moved above the skill bar, which it overlapped during
  the fight. `tests/data/dungeon-balance.test.ts` pins the winnability envelope. The ranged
  pass never reached the boss (driver navigation, not the encounter), so ranged feel and the
  moved card remain `REQUIRES BROWSER VERIFICATION`.
- Earlier build note (Slice B): the Den map with two Sentinels and the Great Boar, the village
  `object-dungeon-den` entrance, the level-3/Courier gate in `DungeonEntrance.ts`, the
  `enter_dungeon` flow, boss completion (Stamps + XP once), instance respawn on defeat, and
  the client objective panel. `tests/server/dungeon-entry.test.ts` covers the gate and
  completion; the panel and fight feel are `REQUIRES BROWSER VERIFICATION`.

### Slice B2 — Boss abilities (minimal status effects, D3)

- `018_monster_abilities.sql` + `abilities` in `monsters.json` + `syncMonsters` and
  `MonsterDefinitionRow` parsing; the two kinds in §3.6.
- `MonsterStore` ability path (per-ability cooldowns, AoE radius, root target selection,
  invuln skip, fallback to the basic attack); `GameServer` applies damage/root and
  broadcasts `combat_event`; `move_intent` rejects a rooted courier with `IMMOBILIZED`;
  root clears on defeat respawn and zone change.
- Client: root chip on the status card, `combat_event.status` handling, local input pause,
  and ability names in the damage/flash feedback.
- Tests: cooldown gating per ability, AoE radius and multi-target hits, invuln skip, root
  expiry/refresh/clear-on-defeat, movement rejection, and payload shape (≈20 tests).
- Gate: focused server tests + `npm run validate`; the chip and the fight's feel are
  `REQUIRES BROWSER VERIFICATION`.

### Slice C — Crafting

- Built 2026-11-07: `src/data/recipes.json` (three Valley Set recipes), `validateRecipes`
  in `validate-content`, `Crafting.ts` (atomic removal/output/Stamp transaction), the
  `object-crafting-station` in Clover Village at (40,23), `craft_state`/`craft` socket
  messages gated by station range, and `CraftingPanel.ts` in the `hud-modal` shell.
- Recipes consume Den materials: helm 2 hide + 2 sinew + 1 amber, bow 1 great tusk +
  2 sinew + 2 amber, cloak 3 hide + 1 sinew + 2 amber; level 3, no Stamp fee.
- Tests: `tests/server/crafting.test.ts` (success, shortage without partial spend,
  locked parcel excluded, level, unknown recipe, Stamp spend + audit, full-inventory
  rollback, state counts), `tests/server/crafting-ws.test.ts` (station gate, unknown
  recipe, success payloads), `tests/data/crafting-recipes.test.ts` (catalog, station,
  Den inputs). Panel layout and click feel remain `REQUIRES BROWSER VERIFICATION`.
- Gate: `npm run verify`.

### Slice D — Gear upgrades (D6) — built 2026-11-07

- Gear level lives per instance in `stack_meta.gearLevel`; `src/game/gear.ts` owns the
  shared parse/scale/merge helpers, and `getDerivedEquipmentStats` plus the inventory
  snapshot apply `1 + 0.1 × (level − 1)` to base stats.
- One rule in `recipes.json` (`upgrade-gear`): 2 × Boar Sinew + 1 × Den Amber, level 3,
  no Stamp fee, max level 3, station `object-crafting-station`. `upgradeGear` checks
  ownership, level, cap, materials and Stamps, then consumes and writes the level and
  `item_upgrade` audit row in one transaction.
- Socket `upgrade_gear` re-checks station range, refreshes live session stats when the
  upgraded item is equipped, and returns `gear_upgraded` + inventory + refreshed state.
  `CraftingPanel` lists owned gear with current → next stats and an Upgrade button.
- Tests: `tests/server/crafting.test.ts` (level written, sinew/amber consumed, cap,
  shortage without partial spend, foreign gear, level gate, derived-stat scaling through
  re-equip, audit), `tests/server/crafting-ws.test.ts` (station gate + ack payloads),
  `tests/data/crafting-recipes.test.ts` (rule catalog and validation). Panel layout and
  click feel remain `REQUIRES BROWSER VERIFICATION`.

### Slice E — Documentation and full gate

- `design/dungeons.md` / `design/crafting.md` status → built with the deviations from §2;
  `network-protocol.md`, `database-schema.md` (`dungeon_runs` now used, `stack_meta`
  documented for gear level), `equipment.md`, `BuildPlan.md` Phase 6 checklist,
  `ROADMAP.md`, `README.md`, `knowledge.md`, `design/AI-HANDOFF.md`.
- Gate: `npm run verify`.

---

## 7. Explicit non-goals for Phase 6

- Parties, group loot, shared instances, matchmaking (`party_id` stays unused).
- A general status-effect system: no registry, stacking, DoT, slow, stun or gear-applied
  statuses. Only the two boss abilities in §3.6.
- Telegraphed wind-ups and dodge mechanics — abilities fire on cooldown with no wind-up
  animation in Phase 6.
- Consumables, crafting stations beyond the village one, recipe discovery/levels.
- Selling gear for Stamps, a shop UI, market/mail.
- Dungeon art beyond the reuse in D7; new sprites remain Phase 7.
- Difficulty tiers, daily lockouts, or anything that can permanently fail a run.

---

## 8. Risks and how the plan handles them

| Risk | Handling |
|---|---|
| Instance ids leaking into shared-world paths (`zones.json` capacity, client map lookup, admin tools) | One `parseInstanceId` helper used by every resolver; admin player-detail shows the template name, not the raw instance key. |
| Two runs mutating the same SQLite run row | Ownership check in `join_zone` + a single active run per character (`createRun` refuses otherwise). |
| Boss tuning without abilities | Ship the tuned melee elite, keep the ability text in `dungeons.md` marked deferred, and tune from real fights (`REQUIRES BROWSER VERIFICATION`). |
| Crafting economy inflation | Fixed recipes, no RNG, upgrade capped at 3, Stamps sink 50/level, `audit_economy_events` rows for every craft/spend. |
| Content authoring drift (`crafting.md` vs `items.json` keys) | The §2 mismatch resolution plus `validateRecipes` in `scripts/validate-content.ts` — a recipe that names a missing item fails the build. |
| Root reads as a bug (input silently stops) | 3 s cap, single target, cleared on defeat/zone change, a visible status chip, and a named `IMMOBILIZED` rejection instead of a silent drop. |
| Ability burst makes the boss unfair | Per-ability cooldowns (6 s slam, 9 s stomp), no crits on abilities, damage from the same `computeDamage` formula, tuned in-browser (`REQUIRES BROWSER VERIFICATION`). |
| `abilities` schema/sync drift | Column defaults to `'[]'` for every existing monster; `validateMonsterAbilities` fails the build on an unknown kind or bad value. |
| Scope creep into a party system | D2 is written down as a decision; `dungeon_runs.party_id` remains untouched. |

---

## 9. Open questions for the approver

1. D2 solo-only vs. building the party system now.
2. D4 entry gate (Courier rank) vs. a new dedicated prerequisite quest.
3. D6 upgrade path in Phase 6 vs. Phase 6.1.
4. Station placement: near the shop counter as `crafting.md` says, or in the Post Office
   forecourt where couriers already gather.

---

## 10. Added scope for the status-effect revision

Measured against the code as it stands after Slice A. The cheap part is the data; the
costly part is proving the root interacts correctly with movement, respawn and instance
cleanup.

| Area | Files | Est. new/changed LOC | Est. tests |
| --- | --- | --- | --- |
| Migration + `monsters.json` sync + `MonsterDefinitionRow.abilities` | 3 | ~60 | 3 |
| `MonsterStore` ability path (cooldown, AoE radius, root target) | 1 | ~90 | 6 |
| `GameServer` apply + `IMMOBILIZED` + clear on defeat/zone | 1 | ~50 | 4 |
| `validateMoveIntent` immobilised verdict | 1 | ~15 | 2 |
| Client root chip + input pause + ability feedback | 3 (+CSS) | ~70 | 1–2 |
| `validateMonsterAbilities` content check | 1 | ~30 | 3 |
| Docs (`network-protocol.md`, `combat.md`, `dungeons.md`, this plan) | 4 | — | link check |
| **Total** | ~14 | **~315 LOC** | **≈20 tests** |

Effort: roughly **2–3 engineer-days on top of Slice B** — about the size of Slice A's model
work plus one client pass, and **~25–35 % added to Phase 6**. Two of those days are Slice
B2's tests and in-browser tuning, not the feature itself.

Cheaper alternatives if that estimate is unwelcome:

1. **Root only** — drop Tusk Slam's AoE and keep a single-target heavy hit. Saves the radius
   path and about half a day, but the boss reads as a big Wild Boar.
2. **AoE only** — drop the root, and no status system is needed at all. Saves ~1.5 days, but
   Charge Stomp becomes another damage button and D3 reverts to "deferred".
3. **Both, no client chip** — fastest to ship, but a rooted courier with no feedback is
   exactly the "feels like a bug" risk in §8, so it is not recommended.

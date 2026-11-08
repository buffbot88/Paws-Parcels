# Paws & Parcels — Weather Design (proposed)

> Companion docs: [`equipment.md`](equipment.md), [`quests.md`](quests.md),
> [`architecture.md`](architecture.md), [`network-protocol.md`](network-protocol.md),
> [`decisions.md`](decisions.md).
> **Status: 📐 proposed — nothing here is implemented, and it was descoped from Phase 5 on
> 2026-11-07 (candidate home: the Phase 7 content slate).** Approval moves the decisions into
> `decisions.md` §1 and the messages into `network-protocol.md`.

---

## 1. What weather is for

Weather exists to make the *route* matter, not to make the world hostile. It is the remaining
courier effect: `weatherProtection` is already derived, persisted, displayed and
authored on the Courier Coat, but no system consumes it. Weather gives that stat a job and
gives long deliveries a reason to feel different from short ones.

It is **not** a survival system: no temperature, no damage, no cancelled deliveries, no
timers, no effect on combat numbers. Cozy rule: weather can make a delivery worth less, never
make it impossible.

## 2. Rules

| Rule | Consequence |
|---|---|
| **Server-authoritative** | The server picks the weather, owns its timings, and applies every gameplay effect. No client message can set or influence weather. |
| **Deterministic** | Weather is a pure function of `(content seed, zone id, window index, now)`. No RNG state is stored; two servers with the same content agree, and tests assert exact sequences. |
| **Zone-scoped** | Each zone has its own weather. Clover Village and Happy Valley do not share a sky. |
| **Windowed** | Weather only changes on fixed window boundaries (default 6 minutes), so a player never sees it flip mid-delivery. |
| **Outdoors-only kinds** | The kind list is authored per zone in content; an interior or safe-zone override is content, not code. |
| **Fail-safe** | Missing, corrupt, or unknown content resolves to `clear` with a `1.0` multiplier — exactly today's behaviour. |
| **AI-free** | No model chooses weather. The optional AI systems never write world state (`decisions.md` §1, `AI-HANDOFF.md`). |

## 3. Content model — `src/data/weather.json`

Authored, versioned, and validated like every other catalog:

```json
{
  "version": 1,
  "windowSeconds": 360,
  "seed": 20261107,
  "defaultKind": "clear",
  "kinds": [
    { "key": "clear", "label": "Clear skies", "advisory": "A good day for a long route.",
      "wearMultiplier": 1.0, "weight": 10, "minWindows": 2, "intensity": [0, 0] },
    { "key": "rain",  "label": "Rain", "advisory": "Parcels take on water — keep them covered.",
      "wearMultiplier": 1.5, "weight": 5, "minWindows": 1, "intensity": [0.4, 1] },
    { "key": "fog",   "label": "Fog", "advisory": "The compass helps less in fog.",
      "wearMultiplier": 1.25, "navigationPenalty": 0.5, "weight": 3, "minWindows": 1, "intensity": [0.3, 1] },
    { "key": "wind",  "label": "Gusty wind", "advisory": "Hold on to the parcel.",
      "wearMultiplier": 1.35, "weight": 3, "minWindows": 1, "intensity": [0.4, 1] }
  ],
  "zones": {
    "zone-clover-village": { "allowed": ["clear", "rain", "fog", "wind"] },
    "zone-happy-valley":   { "allowed": ["clear", "rain", "wind"] }
  }
}
```

Validator rules (extend `scripts/validate-content.ts`; it already validates quests/maps):

- `windowSeconds` is an integer in `60..1800`; `seed` a finite integer.
- `kinds[].key` unique and slug-safe; `label` and `advisory` non-empty.
- `wearMultiplier >= 1` (weather can only add wear), `weight > 0`, `minWindows` in `1..12`.
- `intensity` is `[low, high]` with `0 <= low <= high <= 1`.
- `defaultKind` names exactly one defined kind.
- Every `zones` key exists in `zones.json`, every `allowed` list is non-empty, references
  defined kinds, and contains `defaultKind`.
- A zone with no entry gets `clear` — authoring weather is opt-in per zone.

## 4. Deterministic selection

```text
windowMs      = windowSeconds * 1000
windowIndex   = floor((now - EPOCH_MS) / windowMs)
draw          = mulberry32(hash(seed, zoneId, windowIndex))   // one 32-bit mix
kind          = weightedPick(allowedKinds, draw)
```

- `EPOCH_MS` is a fixed constant (2026-01-01T00:00:00Z), never "server start time", so a
  restart lands in the same window with the same weather.
- **No immediate repeats:** if the drawn kind equals the previous window's kind and that run
  is shorter than the kind's `minWindows`, redraw with the next weight slice (bounded at 4
  attempts, then take the next kind in weighted order). `minWindows: 2` on `clear` is what
  gives the world stretches of calm instead of flicker.
- `intensity` is a second draw inside the kind's range, quantized to `0.05`, so the penalty
  does not jitter per frame.
- The function is pure and lives in `server/src/models/Weather.ts`; the client never
  recomputes it (presentation only), which keeps one authority and one clock.

## 5. Server lifecycle and protocol

- `WeatherService` (new, `server/src/ws/weatherService.ts`) holds the current window per
  occupied zone and checks it **once a second** from the existing 20 Hz tick — one integer
  comparison per zone per second, not per tick.
- On a window boundary it recomputes and broadcasts to that zone:

```json
{
  "type": "weather_updated",
  "zoneId": "zone-happy-valley",
  "kind": "rain",
  "label": "Rain",
  "advisory": "Parcels take on water — keep them covered.",
  "intensity": 0.7,
  "windowIndex": 14512,
  "startedAt": 1794067200000,
  "endsAt": 1794067560000
}
```

- On `join_zone` the server sends one targeted `weather_updated` after the snapshot, so a
  client always knows the sky without a new join payload field.
- Payload carries **no gameplay numbers**: multipliers, thresholds and protection math stay
  server-side. The client renders `kind`/`intensity` and can show `label` + `advisory`.
- No client→server weather intent exists. Unknown message types already error; a forged
  `weather` field is ignored.
- Clients that ignore the message keep working (the established compatibility rule in
  `network-protocol.md`).
- Transitions log once per zone per window at INFO with `zoneId`, `kind`, `windowIndex`.

## 6. Delivery penalties

Weather has exactly **one** gameplay effect in the MVP: it multiplies parcel wear. It never
touches Stamps/XP directly, so condition → quality → reward stays the single pipeline
(`ParcelCondition.ts`, `equipment.md` §4) with one place to test.

### 6.1 Wear factor and the protection curve

```text
weatherFactor = 1 + (kind.wearMultiplier - 1) / (1 + max(0, weatherProtection))
```

Protection divides the **excess** only, so gear can never make weather beneficial and the
curve cannot go below `1.0`:

| Kind (base) | protection 0 | 1 | 2 | 3 |
|---|---|---|---|---|
| Rain (1.50) | 1.500 | 1.250 | 1.167 | 1.125 |
| Wind (1.35) | 1.350 | 1.175 | 1.117 | 1.087 |
| Fog (1.25) | 1.250 | 1.125 | 1.083 | 1.063 |

The Courier Coat (`weatherProtection: 1`) therefore cancels half of every weather penalty —
meaningful without trivialising it. Protection stacks through the existing
`getDerivedEquipmentStats` fold, so nothing new is needed to sum gear.

### 6.2 Fog is a navigation problem, not a protection problem

```text
effectiveNavigation = max(0, navigationBonus - kind.navigationPenalty)
wearPerTile = PARCEL_WEAR_PER_TILE[condition] * weatherFactor / (1 + effectiveNavigation)
```

Fog does not add wear of its own beyond `1.25`; it *eats the compass*. With a Route Compass
(`navigationBonus: 1`) in fog (`navigationPenalty: 0.5`) the courier keeps half the bonus.
This keeps the gear roles distinct: rain/wind reward the coat, fog punishes relying on the
compass, and the satchel remains the fragile-parcel specialist.

### 6.3 What weather never does

- Never cancels, expires or resets a delivery (only defeat and `timeLimitSeconds` do).
- Never extends or shortens an urgent deadline.
- Never changes movement speed, combat, loot, XP rates or friendship.
- Never applies to a zone with no content entry (that zone is `clear`).

### 6.4 Worked example — one 30-tile leg, normal and fragile parcels

| Parcel | Weather | Gear | Wear | Integrity | Quality |
|---|---|---|---|---|---|
| normal | clear | — | 7.50 | 92.5 | pristine |
| normal | rain | — | 11.25 | 88.75 | good |
| normal | rain | Courier Coat | 9.375 | 90.63 | pristine |
| fragile | clear | — | 22.5 | 77.5 | good |
| fragile | rain | — | 33.75 | 66.25 | worn |
| fragile | rain | Courier Coat | 28.13 | 71.88 | good |
| fragile | rain | Coat + Compass | 14.06 | 85.94 | good |

Same route, same parcel: the coat buys back a quality band, and the compass halves what is
left. Nothing here is a new reward path — it is the courier pipeline feeling the sky.

## 7. Integration with the parcel module

Current API (built): `recordParcelTravel(characterId, tiles = 1)` charges `tiles × wearPerTile`.

Required change, kept small:

```ts
recordParcelTravel(characterId, tiles = 1, weatherFactor = 1)
```

- The pending buffer stores **worn tiles** (`tiles × weatherFactor`) and raw `travelled`
  separately, so a weather change mid-route attributes each step correctly instead of
  re-pricing the whole route at settle time.
- `settleParcelTravel`, batching (1 s / 12 tiles), clamping and the 4-decimal storage are
  unchanged.
- The caller is `handleMoveIntent`, which already knows the session's zone: it asks
  `WeatherService.factorFor(zoneId, condition)` — a cached per-window number, so the move path
  does one map lookup and no DB read.
- `weatherProtection`/`navigationBonus` are read once per flush by the existing
  `getInventoryState` call in `ParcelCondition`.

## 8. Client presentation

- **3D renderer:** rain streaks + ground darkening, fog desaturation/vignette, wind drift on
  foliage and banners; intensity scales the effect. Interpolate over ~3 s at a boundary so it
  arrives rather than snaps.
- **HUD:** a small chip beside the status card — `Rain · parcels 1.5× wear` is *not* shown as
  a number; show `label` + `advisory` from content, keeping numbers server-side.
- **Sprite renderer:** HUD chip only; no particle work (the 2D path stays parity-only).
- Respect `prefers-reduced-motion`: no particle storm, tint-only presentation.
- `GameSocket` normalizes the message like `normalizeQuests`: unknown `kind` → `clear`, so a
  newer server cannot break an older client.

## 9. Persistence, restarts, failure modes

- **No table, no migration.** Weather is derived, not stored: `(seed, zoneId, windowIndex)`
  is enough to reproduce it, so restarts and reconnects are consistent for free.
- **No write path**, therefore no write storm and no audit surface (weather is not economy).
- Content missing/corrupt → `clear`, factor `1` (same fail-safe posture as `GameplayRates`).
- Optional tuning knob: `server_settings` key `weather.enabled` (default `true`) to turn
  penalties off for an event or a debugging session without editing content.

## 10. Tests

| Test | Asserts |
|---|---|
| Sequence determinism | same `(seed, zone, now)` → identical kind/intensity across 200 windows and across two module instances |
| Run length | a kind never repeats more than `minWindows` in a row; `clear` holds ≥ 2 windows |
| Boundaries | `startedAt`/`endsAt` tile exactly at window edges; `now = endsAt` starts the next window |
| Zone isolation | village and valley sequences differ; `allowed` filtering is respected |
| Zone without entry | resolves to `clear` with factor 1 |
| Protection curve | `1 + (base-1)/(1+p)` for p = 0,1,2,3; never below 1 |
| Fog vs compass | `navigationPenalty` subtracts, floors at 0, other kinds leave navigation alone |
| Wear integration | rain with/without coat changes delivered quality on the same 30-tile route |
| Mid-route change | 15 tiles clear + 15 tiles rain equals the sum, not a re-priced whole route |
| Fail-safe | malformed content → `clear`; unknown kind in a client payload → `clear` |
| No client influence | a client `weather` field in any message changes nothing |

Browser-only (`REQUIRES BROWSER VERIFICATION`): rain/fog/wind read at gameplay camera height,
the boundary crossfade, the HUD chip copy, and reduced-motion behaviour.

## 11. Rollout (each step shippable)

1. **Content + pure model** — `weather.json`, `Weather.ts`, validator, sequence tests. No
   runtime effect; ships dark.
2. **Server service + protocol** — 1 Hz check, `weather_updated`, join message, transition
   logs, `weather.enabled` knob; tests at the WS boundary.
3. **Wear wiring** — `weatherFactor` through `recordParcelTravel`, protection and fog math,
   the worked-example test. This is the step that changes gameplay.
4. **Presentation** — 3D effects, HUD chip, normalization; then the browser verification pass.

## 12. Open questions (need your call before step 2)

1. **Should the safe hub suffer penalties?** Recommended: yes, weather and wear apply in
   Clover Village too (its routes are short, so it reads as flavour), but no monster or combat
   effects. Alternative: village weather is visual-only.
2. **Should weather touch movement speed?** Recommended: no — it would make the server tick
   and client prediction disagree about pacing, and it punishes exploration.
3. **Seasonal rotation?** Recommended: no season system in this pass; `seed` + `windowSeconds`
   already give long-term variety, and seasons deserve their own content axis later.
4. **Renderer depth parity?** Recommended: HUD chip only; there is one world renderer, so
   weather must not grow a second effects pipeline.

## 13. Boundaries

- Weather is presentation + one wear multiplier. It never becomes a second authority over
  quests, combat, inventory, or rewards.
- The design adds no migration, no table, no admin editor, and no AI hook.
- Nothing here changes `ParcelCondition`'s decision that wear never destroys a parcel.

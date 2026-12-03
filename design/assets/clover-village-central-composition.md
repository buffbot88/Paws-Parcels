# Clover Village central composition — what the plaza still needs

Status: **living checklist** · primary reference: `design/CloverVillage.png` (Local Map view) ·
zone: `zone-clover-village` · plaza anchor: Courier Square at `(37, 28)`

Visual state (2026-11-08): garden, statue, benches, lanterns and planter placement are approved
from the wide 3/4 camera. The approved hero GLBs are now wired into the shipped 3D renderer;
the retired sprite renderer is no longer reachable. The square is **closed to further decoration**;
the open work is the village connection (§9) and browser walk review.

This is the list we check assets against. Every 3D asset is still built and approved one at a
time through Ultima3D and recorded in `design/assets/clover-village-3d-manifest.json`; this file
records *why* each one exists, where it goes, and whether the composition still matches the
concept.

## 1. The reference, read precisely

The concept is not a generic plaza. It is a specific composition, and these are the elements that
have to survive translation into the 3/4 gameplay camera:

**Post Office (north edge, hero)**
- two storeys, teal / green pitched roof with a lighter ridge
- envelope emblem in the gable, prominent horizontal "POST OFFICE" sign board
- glowing warm windows, red banners flanking the door, stone plinth and porch steps
- postal decoration: mail sack / parcel stack by the door, post box at the frontage
- status: **GLB built and approved** (`post-office-v4`); postal dressing is still 2D cutouts

**Circular garden (centre, heart)**
- a *round* flower bed, not a square planter: raised stone edging holding a mounded bed
- clover motif read in the planting/inlay, four-leaf symmetry
- layered flowers in three heights — low carpet, mid tufts, taller back planting
- concentric cobblestone paths wrapping the bed, with paths leaving at the cardinal throats
- the rabbit courier statue as the focal point, seen against the Post Office steps
- benches and lanterns ringing the bed, facing inward
- status: **built** — edging ring, statue, planting, benches and lanterns (§6.1–§6.4); the shipped
  3D renderer now loads those approved models, and the flat 2D benches and lamp posts are retired

**What must not change**
- the plaza stays a *round garden inside a paved square*, not a flat open plaza
- the statue stays the visual centre of the village, not a prop off to one side
- shops keep facing the plaza so the ring of frontages stays intact

## 2. Hard constraints (do not design around these later)

| Constraint | Value | Source |
|---|---|---|
| Tile size | 48 px = 1 tile = 1 world unit | `src/game/tileGrid.ts` |
| Camera | fov 30°, pitch 55°, yaw 0, vertical ground span 10.2 tiles | `src/render3d/camera3d.ts` |
| Visible ground | ≈18 × 10 tiles at 960×540 | `design/world-map.md` |
| Plaza | centre `(37, 28)`, radius 7.6 tiles | `design/world-map.md`, `cloverVillagePlacements.ts` |
| Spawn | `(37, 31)` — must stay walkable and unobstructed | map + placement notes |
| Post Office | footprint x33–41 / y15–22, door faces the plaza | manifest `post-office-v4` |
| Recipe facing | fronts authored toward +Y, placed with `rotation.y = PI` | manifest + `prototype-garden.ts` |
| Root transform | translation-only, origin at ground contact | manifest convention |

Consequences worth stating out loud:

- **A 10-tile camera span sets the detail floor.** Anything under ~0.25 tiles reads as a speck.
  The statue has to be at least ~2 tiles tall to be legible from the play camera, which is why it
  is a hero asset and not dressing.
- **yaw 0 means the plaza is seen from the south.** The statue must read from the south face;
  its back does not need the same detail.
- **The bed sits between the spawn and the Post Office door.** Blocking the bed is correct (it is
  a garden), but the walkable ring around it must keep the door reachable from the spawn. That is
  a route check, not a taste call — see §6.
- **Do not move the spawn or the door** to make room for the garden.

## 3. Ownership rule (GLB vs. game-side dressing)

`src/prototype/gardenStage.ts` owns flat frontage dressing; hero assets are GLBs. To keep the
plaza from turning into a mixed-media collage, the rule for this area is:

- **GLB** — anything the player walks past inside the plaza ring: statue, bed edging, bed
  planting, benches, lanterns, cobble inlay, postal props at the Post Office frontage.
- **Dressing (2D)** — anything outside the plaza or on the far side of a building: shop signs,
  background greenery, cottage laundry, distant fences.

Resolved inconsistency: the four benches and four plaza lamp posts near `(37, 28)` are still 2D
cutouts in the shipped map, and at this camera height a flat bench beside a 3D statue looks wrong.
One reusable bench GLB and one reusable lantern GLB now stand in for them in the prototype
(§6.4); the shipped 3D renderer uses the GLBs and filters those cutouts only after every model
loads. The retired sprite renderer no longer keeps them.

## 4. Composition map (proposed tile coordinates)

Provisional, and deliberately conservative around the spawn:

| Element | Placement | Size |
|---|---|---|
| Garden bed centre | `(37, 26.2)` → world `(37.5, 26.7)` | radius 3.0 tiles |
| Raised stone edging | outer face at r 3.0 (centreline r 2.855) | height 0.30, thickness 0.22, cap 0.07 |
| Rabbit courier statue | `(37, 27.2)`, facing the spawn side | plinth r 0.42 × h 0.50, total height 2.59 |
| Bed planting | inside r 2.9 | three tiers, tallest at the north back |
| Concentric cobble rings | r 3.4, 4.2, 5.0 | 0.02 lift, walkable |
| Benches | 4 at r 5.4, 90° apart, facing in | 2.2 × 0.9 |
| Lantern posts | 4 at r 6.2 on the path throats | height 3.2 |
| Path thumbs | north to Post Office steps, south to spawn, east/west to shops | 2.2 wide |
| Clover medallions | one on the bed apex, one at each path throat | diameter 1.2 |

Why `y = 26.2` and not the geometric plaza centre `y = 28`: the spawn at `(37, 31)` is 4.8 tiles
from `(37,26.2)` and only 3.0 from `(37,28)`. Centring the bed on the plaza would put the spawn
against the edging. This offset keeps a 1.8-tile walking gap on the south side and matches the
concept, where the bed sits just south of the Post Office steps rather than dead-centre in the
paving.

## 5. Asset checklist

`status`: **done** = approved GLB in the manifest · **cutout** = exists only as 2D art ·
**missing** = nothing yet · **partial** = something exists but does not match the concept.

### 5.1 The garden itself (priority)

| # | Asset id | Concept role | Collision | Status |
|---|---|---|---|---|
| 1 | `garden-edging-ring` | raised stone edge that defines the bed | solid ring, uninterrupted (whole bed unwalkable) | **done** (technical) |
| 2 | `rabbit-courier-statue` | focal point: standing bunny mailman — cap, satchel, ribboned parcel — on a carved-clover plinth | cylinder r 0.42, plinth h 0.50 | **built** (§6.3) |
| 3 | `garden-bed-planting` | three-tier flowers + clover motif mass | none (sits inside edging) | missing |
| 4 | `cobble-inlay-rings` | concentric paving bands around the bed | none (walkable, 0.02 lift) | missing |
| 5 | `clover-medallion` | clover emblem inlay, bed apex + path throats | none | missing |
| 6 | `bench-clover` | seating on the southern flanks, facing in | box 2.2 × 0.62 | **done**, approved visually (§6.4) |
| 7 | `lantern-post-clover` | warm light behind the seating, plus the porch pair | thin cylinder | **done**, approved visually (§6.4) |
| 8 | `paving-thumb-north` / `-south` / `-east` / `-west` | connect the ring to the shops and roads | none | partial (flat texture only) |

### 5.2 Post Office frontage (supporting)

| # | Asset id | Concept role | Collision | Status |
|---|---|---|---|---|
| 9 | `post-office-v4` | the hero building | full footprint | **done** |
| 10 | `parcel-stack` | mail sacks / parcels by the door | box, 0.9 tiles | **built** (`parcel_stack_v1`, 5,608 tris, manifest `parcel-stack-v1`) |
| 11 | `post-box` | red/enamelled post box at the frontage | thin box | **built** (`post_box_v1`, 6,080 tris, manifest `post-box-v1`; the mailbox GLB is still a different prop) |
| 12 | `notice-board-clover` | quest board with clover header | thin box | cutout |
| 13 | `stamp-bunting` | small pennant line over the porch | none | missing |

### 5.3 Frame (already partly there)

| # | Asset id | Concept role | Collision | Status |
|---|---|---|---|---|
| 14 | `village-tree-v3` | canopy framing the square | trunk only | done, visual withheld |
| 15 | `village-tree-v3-b` | yaw/scale variant so the frame does not repeat | trunk only | missing |
| 16 | `cafe-biscuit-v2` | west frontage | full footprint | **done** |
| 17 | hedge / topiary arc | soft edge between paving and lawns | solid | missing |
| 18 | `planter-box` | seasonal planters at shop doors | solid | cutout |

### 5.4 Explicitly *not* on this list

- no fountains, no clock tower, no second statue — the concept has one focal point
- no flat plaza resurfacing; the current paving texture stays until the cobble inlay exists
- no new gameplay systems: the garden is scenery plus collision, nothing else

## 6. Build order

One asset at a time. No asset starts until the previous one is validated, rendered, placed at its
final coordinate in the prototype, and recorded in the manifest.

1. **`garden-edging-ring`** — establishes the radius everything else measures from. **Built:**
   816 tris, 1 primitive, 2 stones merged into one 1024 atlas, outer face r 3.0, height 0.30.
   *Accept:* validate pass, ≤3,000 tris, 1 atlas/1 primitive, height reads as "raised" from the
   play camera, ring closes with no walk gap (solid bed, see §6.1).
2. **`rabbit-courier-statue`** — the hero. *Accept:* silhouette legible at the 10-tile camera span,
   satchel and letter readable from the south, stone plinth grounds it, collision cylinder matches
   the plinth, ≤6,000 tris, one shared atlas.
3. **`garden-bed-planting`** — **Built** as an Ultima3D GLB (new `flower_bed` builder): 16,634
   tris, 1 primitive, 11 palette slots (soil, three leaf tones, seven bloom colours), soil domed to
   0.245 under the cap, planted reach 2.61 inside the 2.64 soil edge, top 0.59. 170 leaf rosettes,
   250 ground pads, 480 bloom heads in 12 colour-grouped masses, 30 clover. *Accept:* reads as a
   planted bed from the play camera, no soil margin inside the kerb, no leaf through the stone.
4. **`cobble-inlay-rings`** + **`clover-medallion`** — *Accept:* ring seams do not z-fight with the
   paving, 0.02 lift, walkable, no collision.
5. **`bench-clover`** → 6. **`lantern-post-clover`** — **Built:** one GLB each, instanced rather
   than modelled per seat (§6.4). The shipped map keeps its 2D cutouts until the garden ships.
6. **Postal dressing** (9–13) — last, because it is the smallest and it sits against an approved
   building.
7. **Frame pass** — second tree variant, hedge arc, planters.

### Route check (required, not optional)

Adding a solid bed inside the plaza changes walkability. Before the ring is placed in the real
map, confirm:

- spawn `(37, 31)` → Post Office door remains reachable in a straight-ish line around the bed's
  east or west side;
- the four path throats connect to the existing roads without squeezing under 2 tiles;
- no NPC home tile, quest target or delivery drop point ends up inside the bed or edging.

That check touches `src/data/maps/clover-village.json` content and must be proven by
`npm run validate` plus an in-game walk, not by reasoning about coordinates.

### 6.1 `garden-edging-ring` — built and placed (technical pass)

New Ultima3D builder `stone_kerb` (32nd builder, with a `kerb_continuity` validate check and
`tests/kerb_test.py`). Recipe: `Ultima3D output/export/garden_edging_ring.recipe.json`.

| Measure | Value |
|---|---|
| Triangles / primitives | 816 / 1 — 68 blocks, 34 per course, cap course bonded half a block over |
| Bounds | 6.035 × 6.034 × 0.305 tiles, origin at ground |
| Radius | centreline 2.855, **outer face 3.0**, inner face 2.71 |
| Materials | `kerb_stone` base + `kerb_stone_light` cap, baked into one 1024 atlas |
| Collision (auto) | convex hull = solid disc r 3.0 × 0.30 — the whole bed is unwalkable |
| Validation | every check passes; `kerb_continuity` 0.64° largest joint hole per course |

Review placement: `prototype-garden.html?garden=1` at world `(37.5, 0, 27.7)` (tile
`(37, 27.2)`), no rotation. Shots: `tmp/kerb/shot_bed1.png` (player camera) and
`tmp/kerb/shot_bed_pull.png` (pull=1.8). Nothing here changes the shipped map, collision or
dressing.

### 6.2 Route check — measured, not argued

`tmp/kerb/route-check.ts` blocks the tiles whose centre falls inside the bed circle, then
flood-fills the shipped `clover-village.json` rows from the spawn `(37, 31)`:

| Check | Result |
|---|---|
| Bed footprint | 28 tiles, x 35–39 / y 24–29 |
| Reachable tiles from spawn | 3057 (3059 without the bed) |
| NPCs (6) | all reachable, none standing in the bed |
| Interactables (10) | all reachable, including `object-counter` at `(37, 23)` |
| Transitions (1) | reachable |
| Village quests (32) | every giver and target reachable |

The conflict was space, not reachability. At the first placement the Post Office's measured south
face (z ≈ 22.9) sat 0.8 tiles from the ring's outer face (z 23.7): one free map row, and the
door frontage read cramped.

**Decision: `(37, 27.2)`, radius unchanged at 3.0.** Re-running the probe there gives:

| Measure | At `(37, 26.2)` | At `(37, 27.2)` |
|---|---|---|
| Apron between porch and edging | 0.8 tiles / 1 map row | 1.8 tiles / **2 map rows** |
| Bed tiles | 28 (y 24–29) | 28 (y 25–30) |
| Reachable tiles from spawn | 3057 | 3057 |
| Facade-throat free run | 1 tile | 2 tiles |

The spawn `(37, 31)` now sits one row south of the bed instead of three, but the south side of the
square stays open 8 tiles, so the player walks out and around rather than into the stone. Everything
else — NPCs, interactables, transitions, all 32 quest targets, the Post Office counter — remains
reachable, which is the reason to keep the radius rather than shrink the garden.

Still `REQUIRES BROWSER VERIFICATION`: a real walk out of spawn, and the feel of the throat
between porch and bed.

### 6.3 `rabbit-courier-statue` — built and placed (technical pass)

New Ultima3D builder `courier_statue` (34th). One object, **4,614 tris**, five palette slots:
stone light, stone mid, stone dark, seal green, parcel stone.

| Measure | Value |
|---|---|
| Figure | standing bunny mailman, 2.09 tall above the plinth, leaning ~6° forward |
| Plinth | r 0.42, h 0.50, tapered, cap lip, base ring in dark stone |
| Total height | 2.59 |
| Horizontal reach | 0.468 (satchel) inside the bed's 0.52 reserved centre |
| Facing | turned 180° in the builder so it faces the spawn side; the shipped loader keeps `yaw: 0` |
| Validation | `courier_statue_fits` pass, `triangle_budget` pass |

A mailman commemorated as a statue, not a living NPC: everything is stone, and three
silhouette cues carry the read — **long upright ears, satchel at the hip, parcel in both
paws**.

- **Postal cap** — low crown on the brow, peaked brim, button on top. The ears rise behind
  it, so the cap never fights the rabbit read.
- **Uniform in stone, not tailoring** — jacket lapels, belt, two buttons, dark strap across
  the chest. Enough to say "uniform" at ten tiles; no cloth detail.
- **Parcel** — squared box held forward by both paws, green ribbon bands across it and a
  small postal stamp on the face. The only colour besides the plinth's clover.
- **Satchel** — brought to the front-side of the hip, so the camera sees it beside the parcel
  instead of behind the body.
- **Standing on legs** — the first pass sat the rabbit down and it read as a lump; longer legs
  and a raised torso make the standing pose legible from the play camera.
- **Proportions** — chunky chibi: big round head (widened with cheek masses and a raised muzzle
  so the face survives the camera), oversized ears, short body. It is a village monument, so it is
  deliberately softer than an anatomical model.
- **Lean** — the whole figure pivots ~6° at the hips toward the viewer, so he reads as offering the
  parcel to someone arriving rather than standing at attention. Applied before the 180° turn, so
  the lean faces the play camera.

Bed side of the same change: `flower_bed` gained `clear_radius` (a plinth hole, so rosettes,
pads, clover and blooms all stay off the stone) and three bloom lift tiers plus 34
`tall_blooms`, giving the low greenery / medium flowers / few tall stems the reference asks
for. Clearance around the plinth was tightened from 0.60 to **0.52**, so the flowers reach almost
to the base without clipping the 0.46 stone footprint. The bed is 17,466 tris, planted reach 2.607
inside the 2.64 soil edge, tallest stem 0.671.

Still `REQUIRES BROWSER VERIFICATION`: whether the parcel, cap and satchel read at the
far edge of the camera span, and whether the statue holds as the focal point on the walk-up.

### 6.4 Plaza furnishings — built and placed (technical pass)

Two new Ultima3D builders complete the square: `bench` (slatted timber, iron caps) and
`lantern_post` (timber post, iron frame, warm glazed head). Both validate clean with their own
checks — `bench_seat` and `lantern_head` — and export as one primitive on one baked atlas.

| Asset | Tris | Width × depth × height | Read at gameplay distance |
|---|---|---|---|
| `bench-clover` | 240 | 2.206 × 0.616 × 1.023 | three open-jointed seat planks, deep end frames capped in iron, five-slat back leaned 9° |
| `lantern-post-clover` | 236 | 0.390 × 0.390 × 2.308 | iron shoe, tapered octagonal post with two collars, glazed head 1.73–2.07, hipped roof and finial |

Placement lives in `src/prototype/gardenStage.ts` as `GARDEN_BENCHES`, `GARDEN_LANTERNS` and
`GARDEN_PLANTERS`, and is instanced by `src/prototype-garden.ts` from the two GLBs. The shipped
loader mirrors those transforms in `src/game/cloverVillageGlb.ts`:

| Element | Count | Placement |
|---|---|---|
| Bench | 4 | the ring pair mirrored at ±45° from south, 3.85 from the bed centre, yawed to face the statue; plus the plaza's south-edge pair at (32.2, 33.6) and (40.2, 33.4), the same model at scale 1, each standing on a cutout that still supplies its collision |
| Lantern | 4 | 0.85 behind each bench back; the porch pair reuses the same GLB |
| Planter | 2 | 1.85 past each bench's outer end, the existing procedural planter at 0.72 |

The north apron and the two-tile throat in front of the porch carry no furnishings; the porch
lamps stay at x 35.55 / 39.45, outside the path. The lamps are light-only in the dressing layer —
each one still owns a warm point light — so the square has a single lamp design everywhere.

Route check: `tmp/kerb/furnishing-check.ts` blocks the bed plus the benches, lamps and planters,
then flood-fills the shipped `clover-village.json` from the spawn.

| Check | Result |
|---|---|
| Blocked tiles | 32 — bed 28, benches 4, planters 2, lamps 0 (they share the bench tiles) |
| Reachable tiles from spawn | 3,055 |
| NPCs (6) / interactables (10) / transitions (1) | all reachable |
| Post Office counter (37,23) | reachable, 27-tile walk from spawn |
| Spawn row (y 31) | clear east–west; nothing furnished sits on it |

The first pass put the planters at the benches' south ends, i.e. on the spawn row. That sealed the
square's east–west exits and left `npc-pip` unreachable, so the lamps moved behind the bench backs
and the planters past the outer ends. The check reads the placement constants directly, so it
cannot drift from the scene.

Still `REQUIRES BROWSER VERIFICATION`: walking spawn → porch around both sides of the ring, and
whether the bench and lamp scale holds while moving past them.

## 7. Decisions (answered)

1. **Bench and lantern parity** — promote to instanced GLBs: one reusable bench GLB and one lantern
   GLB, instanced around the plaza. No flat cutouts next to the statue.
2. **Statue pose** — standing bunny mailman in a postal cap and stone uniform, courier satchel at
   the hip, ribboned parcel held in both paws, on a carved-clover stone plinth, facing the spawn
   side. Revises the earlier seated-with-envelope pose.
3. **Bed walkability** — solid, raised, non-walkable bed with uninterrupted planting; players walk
   around it on the cobbles. This supersedes the "two walk gaps" wording that used to sit in §5.1
   and §6.
4. **Bench and lantern placement** — two benches on the southern flanks, facing the statue, with a
   lamp behind each and a planter at each outer end. The north throat stays clear, and no furnishing
   sits on the spawn row. One bench GLB and one lantern GLB are instanced; planters reuse the
   existing procedural planter rather than becoming a third new asset.
5. **The square stops here.** No further decorative objects in the central plaza. The
   *garden* ring is circular; the *village plaza* is not, and the paving has to keep running
   outward to the shops and the southern road. Connection is a context change, not more props (§9).
6. **Postal dressing is frontage, not plaza.** Mailbox, parcel stack, notice board and signage stay
   tight to the Post Office building; none of it scatters around the garden.

Nothing is open on the garden bed itself: the placement is `(37, 27.2)`, the planting is the
`garden-bed-planting` GLB (§6.2), and the bunny mailman is the `rabbit-courier-statue` GLB standing
in the planting's reserved centre (§6.3).

## 8. Verification

- technical: Ultima3D validate + GLB bounds + manifest entry, then P&P `typecheck`, `test`,
  `validate`, `build`
- composition: same-camera screenshot next to the concept framing — `REQUIRES BROWSER
  VERIFICATION`; no automated test can approve whether the plaza *feels* like the reference
- the shipped 3D path is wired, but browser walk checks remain required; the prototype stays
  available for composition review, and nothing is deployed or pushed without explicit permission

## 9. Village connection — the next pass (open)

Approved as-is, the square is no longer the unit of work: how it meets the rest of Clover Village
is. The circular boundary visible in the wide shots is a **prototype artifact, not a layout plan**.

- `src/prototype/plazaStage.ts` lays the ground itself: `CircleGeometry(7.6, 56)` of cobble at the
  plaza centre, plus an outer stone `RingGeometry(7.55, 8.25)` added so the plaza "sits in the
  meadow instead of floating on it". That stone ring is the crisp circular edge in the screenshot.
- The shipped renderer does not draw that ring. `src/game/terrainSurface.ts` derives paving from
  local `P` density in the ASCII map, and the generator fills a disc of r 7.6 at `(37,28)` with the
  road arms attached — so in game the paving is a disc *plus* three long arms, with no stone
  boundary anywhere. The prototype's disc is the same radius but carries no arms, and substitutes a
  stone ring for them.

Measured on the shipped map (flood fill of `P` tiles from the spawn `(37, 31)`): **396 paved tiles**
joined to the square, bounding `x14–66 / y23–74`.

| Arm | Run from the square | Ends at |
|---|---|---|
| South | 43 tiles | the gate at `(37, 74)`, then Happy Valley |
| West | 14 tiles | `(17, 29)`, the café frontage side |
| North | the 9-tile porch strip at `y23` | the Post Office door |
| East | paved to `x44`, then a spur south `y33–39` | toward Scholars Row / the Moss garden |

So the connection is present in the data and absent from the *view*: the prototype stops at r 7.6,
where the only thing at the boundary is the stone ring.

Next pass (prototype stage only — shipped map, collision and dressing untouched):

1. drive the ground from the shipped map's paved tiles instead of the disc + ring;
2. **done** — the café, Research Shop and Florist frontages are authored GLBs standing on their
   measured footprints, replacing the context-only massing, so the four throats are judged against
   real buildings. `src/prototype/villageContext.ts` owns the placement metadata (model, scale,
   front offset, setback) and `buildingPlacement()` derives the world transform from the map tile
   row; the asset records live in `clover-village-3d-manifest.json`;
3. re-run the reachability probe against that ground — the throats are then the map's own, not a
   drawn circle — and re-shoot from the same wide camera.
4. **done** — the environment pass now derives its dressing from the map too: canopies instance
   the terrain planner's own `T`-tile plan, hedge rows follow each `W` plot and leave its
   road-facing side open, and lamps/benches sit on grass verges beside the real road arms. See
   `src/prototype/villageDressing.ts`; the plaza's own garden furniture is deliberately outside
   these bands, so nothing is placed twice.

The garden, statue, benches and lamps do not move. Postal dressing stays scoped to the Post Office
frontage (decision 6). The shipped 3D path now loads the approved models; the 2D fallback remains,
and the walk checks still gate visual sign-off.

`REQUIRES BROWSER VERIFICATION`: whether the plaza reads as part of the village rather than a
platform, and whether the four arms carry the eye outward at gameplay camera height.

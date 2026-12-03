# Ultima3D recipe conventions (Clover Village)

Learned building the Post Office v4 and Café Biscuit v2. Follow these on every
new asset so exports land at the origin instead of floating or rotated.

## 0. Toolchain

Every shipped 3D asset comes from **Ultima3D** —
<https://github.com/buffbot88/Ultima3D> — and nothing else. The project's 3D art
pipeline is that tool at whatever revision is checked out locally; hand-built
Three.js geometry stays limited to the dev prototypes and game-side dressing.

- Run it from the Ultima3D checkout. The Python host needs no build step:
  `python -m ultima3d.skill call <tool> '<json>'` starts the loopback daemon and
  calls one tool.
- Daemon (verified running 2026-11-08, repo revision `18df2bf`):
  `GET http://127.0.0.1:8791/health`, `/status`, `/tools`, and
  `POST /call` with `{"tool": "<name>", "args": {...}}`. Loopback only; it has
  no auth unless `ULTIMA3D_DAEMON_TOKEN` is set.
- 61 tools are registered: the 15 procedural asset tools (`create_3d`,
  `refine_asset`, `set_geometry`, `set_material`, `render_asset`,
  `validate_asset`, `check_assertions`, `finalize_asset`, `save_recipe`, …),
  live-Blender, Godot, GIMP and the pipeline tools. Blender 5.2 LTS is required
  and was reported as 5.2.3 LTS.
- One server process has a 40-minute session budget (`ULTIMA3D_SESSION_MINUTES`).
  Past it every call is refused, so batch a pass into one session instead of
  leaving the worker up between days.
- `finalize_asset` writes `<name>.glb`, `<name>_LOD1.glb`,
  `<name>_collision.glb`, the baked PBR channel PNGs and `asset.json` under
  `$ULTIMA3D_OUT/export`. Copy only the finalized GLB into
  `public/experimental/` and record it in
  `design/assets/clover-village-3d-manifest.json`; keep the `.recipe.json`
  beside the existing ones in `design/assets/recipes/`.
- The game never reads an unfinalized export. A GLB reaches the map only after
  `validate_asset` passes the triangle budget and the asset is reviewed in
  `prototype-garden.html` at gameplay scale and lighting.

## 1. First recipe node owns the export root frame

`_join_and_normalize` joins all meshes with the **first-created** object as the
active one, then applies scale only (`location=False, rotation=False`). The
joined asset therefore inherits the first node's location and rotation as its
GLB root transform, minus a ground-snap on Z.

**Rule: the first node in the recipe must sit at x=0, y=0 with no rotation.**
A small Z offset is harmless (ground-snap lifts the root so min-Z sits at 0,
e.g. Café Biscuit v2 roots at `[0, 0.06, 0]`). A rotated or off-axis first
node bakes a rotated/offset root into every export: Café Biscuit v1 shipped a
root of `t=[0.3, 4.14, -3.03]` plus a ~180° quaternion because its first node
was an angled awning bracket beam, and the building floated high and rotated
in-game.

Practical pattern: start every recipe with a ground-level, axis-aligned
foundation element (footing pad, root mound, base slab) at `[0, 0, ~0]`, then
name later nodes so file order is also creation order. Dictionary insertion
order is creation order — keep it that way and don't rely on alphabetical
luck.

How to check an export: parse the GLB JSON chunk and confirm the root node
has no rotation and ~zero translation, and that POSITION min/max span the
intended footprint with min-Y at ~0:

```python
import json, struct
d = open('asset.glb','rb').read()
ln = struct.unpack('<I', d[12:16])[0]
js = json.loads(d[20:20+ln])
print(js['nodes'][0].get('translation'), js['nodes'][0].get('rotation'))
```

## 2. Reported "ignored" location params are still applied

`refine_asset` reports `location` as ignored for builders whose signature
doesn't name it (e.g. `roof`), but the worker reads it from kwargs anyway.
Trust the renders, not the ignored list — but prefer builders that declare
what they use.

## 3. `detail` is a reserved profile key — never a builder number

`create_3d` intercepts a `detail` param and maps it through
`DETAIL_PROFILES` (`draft` / `game` / `hero`) before the builder ever sees
it. Passing a number (e.g. `detail: 1` for the tree rocks) raises
`ValueError: unknown detail` and **aborts the build partway**, leaving the
earlier nodes live in the scene. That partial scene still validates,
renders, and finalizes — the tree's 15-node stub passed at 1652 tris and
exported a 3-unit object with 45 per-node textures (32MB). Always pass
`detail: 'game'` (or omit it) and re-verify node/object counts after every
build.

## 4. Shared palette first

Before inventing a material, reuse the village palette (`stucco_lower`,
`stucco_upper`, `timber`, `timber_dark`, `stone`, `glow_window`,
`door_wood`, `lantern_metal`). New materials need a reason (café:
`terracotta`, `awning_rose`, `sage`). Baked exports gain a `_baked` suffix;
the recipe names are the source of truth.

## 4. Per-asset workflow (all seven steps, every asset)

1. `create_3d` from a full recipe (a fresh full-recipe build exports cleaner
   than a long `refine_asset`/`set_geometry` chain).
2. `render_asset` and inspect front + 3/4 views.
3. `refine_asset` / rebuild until the art direction reads.
4. `validate_asset` against the 8000-tri budget.
5. `finalize_asset` (embed-baked GLB + collision + 1024px textures).
6. Test the GLB in the Three.js prototype at gameplay scale and lighting.
7. `save_recipe` + record the asset in
   `design/assets/clover-village-3d-manifest.json`.

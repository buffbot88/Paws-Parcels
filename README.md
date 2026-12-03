# Paws &amp; Parcels

<p>
  <a href="https://github.com/buffbot88/Paws-Parcels/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/buffbot88/Paws-Parcels/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <img alt="Phaser 4" src="https://img.shields.io/badge/Phaser-4-8a2be2" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-7-3178c6" />
  <img alt="Vite 8" src="https://img.shields.io/badge/Vite-8-646cff" />
  <img alt="Node 24" src="https://img.shields.io/badge/Node-24-339933" />
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-persisted-003b57" />
  <img alt="Server authoritative" src="https://img.shields.io/badge/server-authoritative-b5651d" />
</p>

> **A cozy browser-based 2.5D online RPG (MMORPG-lite).** Tiny animal couriers share a magical
> forest: they run parcels, meet villagers, fight the occasional critter, craft gear and build
> friendships. Deliveries are the point of the game; everything else supports them.

The world is drawn in 3D — billboard cutouts on a fixed 3/4 perspective camera over authored tile
data — with the entire interface as DOM above the canvas. Multiplayer presence, movement, combat,
inventory, quests and rewards are all **server-authoritative**; the client renders state and sends
intent.

**Contents:** [What it is](#what-it-is) · [Stack](#stack-at-a-glance) · [Quick start](#quick-start) ·
[Commands](#commands) · [Architecture](#architecture-at-a-glance) · [Dev surfaces](#dev-surfaces) ·
[Sign-in](#sign-in-production) · [AI engine](#ai-game-engine-phase-4-experimental) ·
[Structure](#project-structure) · [Verification &amp; CI](#verification-and-ci) ·
[Admin](#admin-control-panel) · [Phase status](#phase-status) · [Docs](#design-docs)

## What it is

- **Deliveries first.** Pip's counter, the tutorial circuit and every side quest build on running
  something from one villager to another. Loot, levels and combat exist to make those runs
  interesting, not to replace them.
- **A shared village, not a lobby.** Couriers see each other move in Clover Village over one
  WebSocket; the server decides where everyone is.
- **Cozy on purpose.** No PvP, no timers that punish you for leaving, no monsters inside the safe
  hub. Defeat drops you back at the village spawn with full HP.
- **Authored, not generated at runtime.** Maps, props, art and content are committed files; the
  optional AI layer falls back deterministically whenever it is unavailable.

## Stack at a glance

| Layer | Choice |
|---|---|
| Client engine | Phaser 4 with a three.js 3D world renderer |
| Language / build | TypeScript, Vite 8, Node ≥ 24 |
| UI | DOM over canvas — HTML/CSS panels, HUD and menus layered above the game |
| Server | Node/TS process: HTTP API + WebSocket, one port in production |
| Persistence | SQLite (server-side). Player state, ownership, progression and audit history |
| Content | Versioned JSON in `src/data/`, synced into server lookup tables at boot/migrate |
| Auth | ASHAT Hub OIDC → the game server verifies the id_token and mints its own session JWT |
| Tests | Vitest (client + server, ~940 cases), Playwright for browser/visual checks |
| Hosting | Single process serving client + API + WS (Render / Fly.io / VPS / Oracle Always-Free) |

## Quick start

```bash
# 1. Clone (private repo — ask to be added as a collaborator)
git clone https://github.com/buffbot88/Paws-Parcels.git
cd Paws-Parcels

# 2. Git LFS: three vector sources are ~560 MB in total
git lfs install
git lfs pull

# 3. Dependencies (locked, reproducible)
npm ci

# 4. Local config with your own secrets
cp server_config.example.json server_config.json
# fill in auth.jwtSecret and the OIDC client details — ask the owner, these are never committed

# 5. Run the two processes
npm run dev          # client      http://localhost:5173
npm run dev:server   # API + WS    http://localhost:3001
```

`oraclehost_id_rsa`, `server_config.json` and `public/server_config.json` are deliberately absent
from Git (SSH key plus real DB/JWT secrets) — request them from the owner.

> **Windows note:** this folder name contains `&` (`Paws&Parcels`), which breaks npm's
> `node_modules/.bin` PATH shims. Project scripts call tools through explicit
> `node node_modules/...` paths — keep them that way when adding scripts.

Runtime SQLite databases are created and migrated outside Git at the path configured in
`server_config.json` (the example uses `persist/paws-and-parcels.sqlite`). Never commit production
databases, account data, tokens or secrets; Git is source control, not a database backup.

## Commands

### Everyday

| Command | Action |
|---|---|
| `npm run dev` | Vite dev server (client on 5173) |
| `npm run dev:server` | Game/API server (3001); `start:server` is the deploy alias |
| `npm run build` | Production build to `dist/` (includes version stamp + catalogs) |
| `npm run preview` | Serve the production build locally |
| `npm run migrate` | Apply SQLite migrations + sync static content |
| `npm test` | Vitest unit/integration suites |
| `npm run test:watch` | Vitest in watch mode |

### Verification

| Command | Action |
|---|---|
| `npm run typecheck` | `tsc --noEmit` |
| `npm run validate` | Content + composition validation (`src/data`) |
| `npm run verify` | typecheck → test → validate → build (the full local gate) |
| `npm run release:smoke` | Verify live `/`, `/game`, and hashed asset cache headers |
| `npm run e2e` | Playwright browser suite |
| `npm run visual:baseline` | Playwright visual baseline |

### Content, art and review

| Command | Action |
|---|---|
| `npm run assets:inventory` | Rebuild the tracked asset inventory from the reference archive |
| `npm run assets:browse` | Generate the compact `/BrowseAssets` catalog |
| `npm run assets:catalog` | Build the standalone Asset Catalog site |
| `npm run tiles:render` | Render the authored tileset PNGs |
| `npm run tiles:tune` | Auto-tune tile render parameters |
| `npm run composition:render` | Rasterize the terrain planners' output to `artifacts/composition/` |
| `npm run visual:review -- --image <png>` | Dry-run Visual Director report from the local VL model |
| `npm run visual:latest` | Review the newest capture pair, archive the report under `reports/` |
| `npm run visual:history` | Compare archived reports into `reports/visual-history.json` |
| **Ctrl+Shift+V in-game (admin)** | Capture a `paws-visual-*.png`/`.json` pair for review |

Open `http://localhost:5173/BrowseAssets/` after `npm run dev` to browse the compact crawler
catalog. Diagnostic captures and reports describe observations; they never change runtime
authority.

## Architecture at a glance

```
browser                         node (one process in production)
┌──────────────────────┐        ┌────────────────────────────────────────┐
│ Phaser 4 + DOM UI    │  HTTP  │ API: auth, content, profile, admin     │
│ NetworkSystem        │◀──────▶│ WS: authoritative movement, presence,  │
│ GameSocket           │  WS    │     combat, inventory, quests          │
│ (renders, sends      │        │                                        │
│  intent only)        │        │ SQLite: players, items, quests, audit  │
└──────────────────────┘        └────────────────────────────────────────┘
```

- **The server decides.** Position validation and movement, combat/HP/damage/loot/respawn,
  inventory and currency, quests and deliveries, friendship, ownership checks and persistence are
  never client-authoritative.
- **The client may** render server state, send intent, and store non-authoritative preferences
  (UI and audio settings only).
- **Transports are split.** Raw transport lives in `src/net/GameSocket.ts`; game-facing sync lives
  in `src/systems/NetworkSystem.ts` — see `design/network-ownership.md`.
- **Maps are ASCII + JSON.** `src/data/maps/*.json` holds collision; visuals are placements derived
  from it. Decoration never rewrites the map or collision.

## Dev surfaces

| Surface | What it is |
|---|---|
| `/game` default 3D view | The shipped world, including the approved Clover Village hero GLBs (Post Office, shops, garden, benches, lanterns, mailbox) |
| `prototype-garden.html?garden=1&labels=0` | The Post Office garden/plaza study: real Ultima3D hero models, real camera and lighting rig. `?pull=2.0` widens the review framing, `?annotate=1` shows ownership callouts |
| `prototype-plaza.html` | Earlier plaza stage harness |

The prototypes are **dev-only and never shipped** — they exist to judge composition, scale and
lighting against the real gameplay camera before an asset reaches the map. Composition decisions
and what is still open live in
[`design/assets/clover-village-central-composition.md`](design/assets/clover-village-central-composition.md).

## Sign-in (production)

- **OIDC issuer:** ASHAT Hub — discovery
  `https://www.agpstudios.org/api/oauth/.well-known/openid-configuration`, issuer
  `https://www.agpstudios.org/api/oauth` (RS256 id_tokens verified against the Hub's JWKS).
- **Flow:** `GET /api/auth/login-url` → Hub authorize page → redirect to `oidc-callback.html` with
  `code` → the game server exchanges it at the Hub token endpoint (PKCE) → verifies the id_token →
  upserts the account → mints the session JWT.
- **Status:** live end-to-end; the authorize form, PKCE exchange and token verification are all
  verified against the deployed Hub.
- The Hub's `oauth_clients` row for `paws-and-parcels` registers
  `https://pawsandparcels.agpstudios.org/oidc-callback.html`.

Sessions persist locally for 24 hours. Gameplay state never lives in browser storage.

## AI game engine (Phase 4 experimental)

The game runs its **own** power-managed [LFM2.5-VL-450M](https://huggingface.co) instance (Q8 plus
vision projector) for monster decisions and NPC dialogue — deliberately separate from the ASHAT
Hub's always-on model pair (ports 3001/3002 are never touched). It spawns on demand, warms in ~5s,
spins down after 10 minutes idle, and wakes when a player joins or talks. Monster AI gets one
world-brain call per zone per 5s (with an ASCII mini-map as vision); `POST /api/npc/talk` adds AI
dialogue with an optional canvas screenshot. Every failure falls back to the deterministic monster
AI or canned dialogue — the game never blocks on the model.

Config lives under `ai` in `server_config.json` (see `server_config.example.json`): `enabled`
(default false), `port` (3101), `modelPath`/`mmprojPath`, `idleMs`, `requestTimeoutMs`, and the
NPC/monster token and rate-limit knobs. Code: `server/src/ai/` (`ModelInstance`, `GameBrain`,
`MonsterBrain`, `prompts`, `image`).

## Project structure

```
public/               favicon, OIDC callback, client config, experimental GLBs
reference/assets/     raw art archive; three >100 MB vector sources are Git LFS
Asset Catalog/        browsable local image catalog and classification review site
admin.html            Admin Control Panel entry (second Vite build entry)
prototype-*.html      dev-only composition harnesses (never shipped)
src/
  data/               content JSON (npcs, items, quests, upgrades, dialogue) + maps/
  entities/           Player, NPC
  game/               config, constants, map registry, camera framing, terrain/prop composition
  net/                transport (GameSocket)
  render3d/           three.js world renderer (fixed 3/4 camera, billboards, ground, shadows)
  scenes/             Boot → Preloader → Overworld
  prototype/          prototype stage layers (plaza/garden dressing)
  styles/             tokens, primitives, HUD/menu/profile/admin CSS
  systems/            content + map validators, input, interaction, dialogue, network sync
  ui/                 DOM panels: inventory, map, dialogue, HUD, account flows
  admin/              Admin Control Panel (screens, router, API client, tokens)
  types/              typed models matching the data schemas
tests/                Vitest suites (content, map, systems, data, render parity)
scripts/              validation, asset inventory, tile render/review, composition render
design/               locked decisions, world map, protocols, schema, AI handoff, asset docs
server/               Node/TS server (HTTP + WebSocket, SQLite, migrations, admin API)
```

## Verification and CI

Run the full local gate before handing off a change:

```bash
npm run verify   # typecheck && test && validate && build
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the same four steps on every pull
request and on pushes to `main`, on Node 24 with `npm ci` against the lockfile and read-only repo
permissions. It is a **checks-only** workflow: it builds but never publishes, deploys or writes to
a database — hosting stays a manual/deploy-config concern. Bookkeeping steps mirror a clean
checkout, including copying `server_config.test.example.json` into place.

The [release cache smoke workflow](.github/workflows/release-smoke.yml) checks a staging origin
with the repository variable `STAGING_BASE_URL` (Settings → Secrets and variables → Actions →
Variables). It runs manually and on a daily schedule, and it is read-only: it never deploys. Run it
manually before promoting a release; a scheduled run is skipped until the variable is configured.
It uses the same `npm run release:smoke` entry headers check documented above.

What CI does **not** cover: the Playwright browser suites (`npm run e2e`, needed browsers are not
installed in the job), the live staging smoke check when no staging origin is configured, and the
Ultima3D asset builders, which are validated in their own repository
([buffbot88/Ultima3D](https://github.com/buffbot88/Ultima3D) — the project's only 3D asset pipeline,
driven through its loopback daemon on `127.0.0.1:8791`) before a GLB lands here.
Anything requiring visual judgement, live input or gameplay feel is `REQUIRES BROWSER VERIFICATION`.

## Admin Control Panel

Internal management surface for the live game. Access derives from the ASHAT Hub account role
(`admin.roleTiers` in `server_config.json`: none < support < moderator < admin < developer) layered
with the per-role permission matrix. Every mutation writes to the append-only `admin_audit_log`
with before/after state, reason, environment and request ID. Suspend/ban immediately blocks HTTP and
WS auth and disconnects live sessions. Dangerous actions need typed confirmation (`BAN <username>`)
and, for Level 3 operations, a fresh single-use step-up token; mutations are CSRF-checked and
settings changes require a reason.

The **Item Database** and **Item Editor** author the item catalog directly — search, filter, edit
presentation and equipment stats, inspect an item's usage blast radius, archive/restore with audit.
Panel edits live in `item_definitions` and survive the boot-time JSON sync.

Reach it at `http://localhost:5173/admin.html` under `npm run dev`, or `/admin.html` from serving
the build.

## Phase status

> Full picture: [`ROADMAP.md`](ROADMAP.md) · authoritative plan: [`BuildPlan.md`](BuildPlan.md)

**Offline foundation (earlier single-player plan, built):**

- Phase 0 — Pre-Production · ✅
- Phase 1 — Project Foundation (Vite + TS + Phaser 4 boot, responsive layout) · ✅
- Phase 2 — World &amp; Player Movement (both zones, WASD/touch, collision, camera, transitions) · ✅
- Phase 3 — NPCs &amp; Interaction (dialogue panel, mailbox, signs, prompts) · ✅

**Online plan (current):**

- Phase 0 — Pivot documentation · ✅
- Phase 1 — Online foundation (server, SQLite, Hub OIDC) · ✅
- Phase 2 — Multiplayer village (presence + authoritative movement) · ✅
- Phase 3 — Classes and combat (Happy Valley monsters, respawn) · ✅
- Phase 4A/4B — Tutorial circuit and village side quests · ✅
- Phase 5 — Inventory and equipment (slots, gear, parcel condition) · ✅
- Phase 6 — First dungeon and crafting · planned (not implemented)
- Phase 7 — 2.5D presentation and content · in progress (3D renderer, composition passes)
- Phase 8 — Testing and online release · planned

## Design docs

| Doc | What |
|---|---|
| [`BuildPlan.md`](BuildPlan.md) | Authoritative build plan: phases, scope, architecture |
| [`ROADMAP.md`](ROADMAP.md) | Phase status and what comes next |
| [`design/architecture.md`](design/architecture.md) | Client/server/SQLite responsibilities, HTTP, WS, lifecycle |
| [`design/decisions.md`](design/decisions.md) | Locked decisions (2.5D, authority, classes, zones) |
| [`design/network-protocol.md`](design/network-protocol.md) | WS/HTTP messages, payloads, validation, failure cases |
| [`design/network-ownership.md`](design/network-ownership.md) | Transport vs. game-facing sync boundaries |
| [`design/database-schema.md`](design/database-schema.md) | SQLite entities, keys, ownership, auth/secrets |
| [`design/world-map.md`](design/world-map.md) | Zones, landmarks, spawn/monster rules |
| [`design/combat.md`](design/combat.md) · [`design/quests.md`](design/quests.md) · [`design/equipment.md`](design/equipment.md) | Combat, quest chains, inventory and gear |
| [`design/monsters.md`](design/monsters.md) · [`design/dungeons.md`](design/dungeons.md) · [`design/crafting.md`](design/crafting.md) | Critters, instances, recipes (planned) |
| [`design/weather.md`](design/weather.md) | Server-authoritative weather design — proposed, not built |
| [`design/assets/clover-village-central-composition.md`](design/assets/clover-village-central-composition.md) | What the central square needs, what is built, what is open |
| [`design/assets/ultima3d-recipe-conventions.md`](design/assets/ultima3d-recipe-conventions.md) | GLB authoring conventions (origin, facing, atlas, budget) |
| [`design/AI-HANDOFF.md`](design/AI-HANDOFF.md) | Current implementation, deferred systems, protected boundaries |
| [`AGENTS.md`](AGENTS.md) · [`VOWS.md`](VOWS.md) | Repository rules and development practices for contributors |
| [`design/npcs.md`](design/npcs.md) · [`design/classes.md`](design/classes.md) | NPC cards, lore and the three courier classes |

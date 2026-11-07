#!/usr/bin/env node
/**
 * Offline Phase 1 generator for the new full-GLB Clover Village layout.
 *
 * Writes ONLY to tmp/ for review — the shipped map, migrations, NPC data,
 * placements and the mailbox experiment are untouched, and nothing here is
 * loaded by the game. Run: node scripts/generate-clover-village-phase1.mjs
 *
 * Outputs:
 *   tmp/clover-village-phase1.json               the preview tile map
 *   tmp/clover-village-phase1.meta.json          doors/bridges/districts/future hooks
 *   tmp/clover-village-phase1.composition.json   draft composition regions
 *   tmp/clover-village-phase1-preview.png        tile preview with markers
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PHASE1_COURTYARD,
  PHASE1_H,
  PHASE1_NPC_HOMES,
  PHASE1_SPAWN,
  PHASE1_STALLS,
  PHASE1_W,
  buildPhase1Layout,
} from "./lib/clover-village-phase1-layout.mjs";
import { encodePNG } from "./lib/png.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const tmpDir = resolve(here, "../tmp");
mkdirSync(tmpDir, { recursive: true });

const { map, meta } = buildPhase1Layout();

writeFileSync(resolve(tmpDir, "clover-village-phase1.json"), `${JSON.stringify(map, null, 1)}\n`);
writeFileSync(resolve(tmpDir, "clover-village-phase1.meta.json"), `${JSON.stringify(meta, null, 1)}\n`);

const compositionDraft = {
  version: 1,
  zone: "zone-clover-village",
  note: "PHASE 1 DRAFT (offline review only): adds the market courtyard, the stream corridor, the mill clearing and the settling-pond shore to the shipped region plan. Not loaded by the game.",
  cellTiles: 12,
  treeline: { class: "dense", band: 5 },
  bands: { open: 0, light: 0.4, normal: 1, dense: 1.7 },
  regions: [
    { class: "open", shape: "ellipse", center: { x: 37, y: 29 }, radius: { x: 12, y: 10 }, note: "Courier Square and its three road mouths." },
    { class: "open", shape: "ellipse", center: { x: 62, y: 29 }, radius: { x: 8, y: 6 }, note: "Market courtyard: paving, stalls and room for future systems. Nothing scatters here." },
    { class: "open", shape: "ellipse", center: { x: 13, y: 10 }, radius: { x: 6, y: 5 }, note: "Mill clearing: the wheel, the race head and the falls viewpoint stay readable." },
    { class: "light", shape: "ellipse", center: { x: 14, y: 40 }, radius: { x: 10, y: 16 }, note: "West lanes." },
    { class: "light", shape: "ellipse", center: { x: 33, y: 56 }, radius: { x: 9, y: 7 }, note: "South approach from the gate." },
    { class: "light", shape: "ellipse", center: { x: 24, y: 12 }, radius: { x: 8, y: 5 }, note: "Stream head: open banks so the water reads from the burrow road bridge." },
    { class: "light", shape: "ellipse", center: { x: 28, y: 28 }, radius: { x: 6, y: 8 }, note: "Stream middle reach: banks and foliage frame the cafe-arm bridge." },
    { class: "light", shape: "ellipse", center: { x: 31, y: 42 }, radius: { x: 6, y: 5 }, note: "Settling pond shore: future gathering/delivery bank stays open." },
    { class: "dense", shape: "ellipse", center: { x: 19, y: 17 }, radius: { x: 9, y: 8 }, note: "North-west thicket." },
    { class: "dense", shape: "ellipse", center: { x: 21, y: 62 }, radius: { x: 12, y: 7 }, note: "South-west wood." },
    { class: "dense", shape: "ellipse", center: { x: 49, y: 51 }, radius: { x: 8, y: 6 }, note: "Inner grove between the square and the south-east water." },
    { class: "light", shape: "ellipse", center: { x: 52, y: 63 }, radius: { x: 9, y: 6 }, note: "SE pond shore." },
    { class: "light", shape: "rect", center: { x: 62, y: 20 }, radius: { x: 9, y: 12 }, note: "North-east meadow: contrast in front of the eastern tree belt." },
  ],
  entrances: [
    { tile: { x: 45, y: 27 }, outward: { x: 1, y: 0 }, note: "East road, the way in from Happy Valley." },
    { tile: { x: 29, y: 29 }, outward: { x: -1, y: 0 }, note: "West road along the shop row." },
    { tile: { x: 38, y: 36 }, outward: { x: 0, y: 1 }, note: "The southern gate." },
    { tile: { x: 59, y: 29 }, outward: { x: -1, y: 0 }, note: "Market courtyard mouth off the east arm (new)." },
  ],
  scatter: { canopyDensity: 0.85, canopySpacing: 1.6, clusterSpacing: 1.3, patchDensity: 0.06, patchSpacing: 5, patchClearance: 2 },
  blockingCover: { minHeightTiles: 1.5 },
};
writeFileSync(
  resolve(tmpDir, "clover-village-phase1.composition.json"),
  `${JSON.stringify(compositionDraft, null, 1)}\n`,
);

// --- Tile preview PNG (8 px per tile, palette matches render-composition) ---
const CODE_COLORS = {
  G: [143, 201, 138], P: [217, 176, 124], F: [216, 178, 138], W: [141, 122, 104],
  "~": [111, 183, 217], T: [76, 143, 79], B: [90, 168, 94], X: [226, 139, 196],
};
const PX = 8;
const rgba = Buffer.alloc(PHASE1_W * PX * PHASE1_H * PX * 4);
const paint = (tx, ty, [r, g, b]) => {
  for (let py = 0; py < PX; py++) {
    for (let px = 0; px < PX; px++) {
      const o = (((ty * PX + py) * PHASE1_W * PX) + tx * PX + px) * 4;
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = 255;
    }
  }
};
const paintInset = (tx, ty, [r, g, b]) => {
  for (let py = 2; py < PX - 2; py++) {
    for (let px = 2; px < PX - 2; px++) {
      const o = (((ty * PX + py) * PHASE1_W * PX) + tx * PX + px) * 4;
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = 255;
    }
  }
};
for (let y = 0; y < PHASE1_H; y++) {
  for (let x = 0; x < PHASE1_W; x++) {
    paint(x, y, CODE_COLORS[map.rows[y][x]] ?? [255, 0, 255]);
  }
}
// Courtyard outline so the new district reads at a glance.
for (let x = PHASE1_COURTYARD.x0; x <= PHASE1_COURTYARD.x1; x++) {
  paintInset(x, PHASE1_COURTYARD.y0, [255, 79, 216]);
  paintInset(x, PHASE1_COURTYARD.y1, [255, 79, 216]);
}
for (let y = PHASE1_COURTYARD.y0; y <= PHASE1_COURTYARD.y1; y++) {
  paintInset(PHASE1_COURTYARD.x0, y, [255, 79, 216]);
  paintInset(PHASE1_COURTYARD.x1, y, [255, 79, 216]);
}
for (const s of PHASE1_STALLS) paintInset(s.x, s.y, [255, 214, 10]);
paintInset(PHASE1_SPAWN.x, PHASE1_SPAWN.y, [57, 211, 83]);
for (const b of meta.buildings) paintInset(b.door.x, b.door.y, [255, 214, 10]);
for (const t of Object.values(PHASE1_NPC_HOMES)) paintInset(t.x, t.y, [255, 255, 255]);
for (const t of [...meta.bridges.crossingNorth, ...meta.bridges.crossingWest]) {
  paintInset(t.x, t.y, [255, 79, 216]);
}
writeFileSync(resolve(tmpDir, "clover-village-phase1-preview.png"), encodePNG(PHASE1_W * PX, PHASE1_H * PX, rgba));

// --- Console reconciliation summary ---
const tileAt = (x, y) => map.rows[y][x];
console.log("wrote tmp/clover-village-phase1.json (+ meta, composition draft, preview png)");
console.log("tile counts:", JSON.stringify(meta.tileCounts));
console.log("--- fixed contracts ---");
console.log(`spawn (${map.spawn.x},${map.spawn.y}) on "${tileAt(map.spawn.x, map.spawn.y)}"`);
for (const t of map.transitions) {
  console.log(`transition ${t.id} (${t.x},${t.y}) -> ${t.toZone} spawn (${t.spawn.x},${t.spawn.y})`);
}
console.log("--- doors (footprint W, door P) ---");
for (const b of meta.buildings) {
  console.log(`${b.name} x${b.x0}-${b.x1} y${b.y0}-${b.y1} door (${b.door.x},${b.door.y}) on "${tileAt(b.door.x, b.door.y)}"`);
}
console.log("--- NPC homes (pinned) ---");
for (const [id, t] of Object.entries(meta.npcHomes)) {
  console.log(`${id} (${t.x},${t.y}) on "${tileAt(t.x, t.y)}"`);
}
console.log("--- bridges (P tiles flanked by water) ---");
console.log("north crossing y=12:", meta.bridges.crossingNorth.map((t) => `(${t.x},${t.y})`).join(" "));
console.log("west crossing y=29:", meta.bridges.crossingWest.map((t) => `(${t.x},${t.y})`).join(" "));
console.log("--- quest search objects ---");
for (const id of ["object-hollow-oak", "object-pond-edge", "object-post-counter", "object-rabbit-burrows"]) {
  const o = map.interactables.find((i) => i.id === id);
  console.log(`${id} (${o.x},${o.y}) on "${tileAt(o.x, o.y)}"`);
}
console.log("--- districts ---");
for (const d of meta.districts) console.log(`${d.name} @ (${d.anchor.x},${d.anchor.y})`);
console.log("ok — all pins walkable + reachable from spawn (asserted in builder)");

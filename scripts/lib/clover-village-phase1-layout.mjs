/**
 * Phase 1 offline layout builder for the new full-GLB Clover Village.
 *
 * OFFLINE ONLY: nothing here is loaded by the game. The shipped map
 * (src/data/maps/clover-village.json) is untouched; the generator script
 * writes this layout to tmp/ for review.
 *
 * Fixed contracts (must never move): spawn (37,31), transition (37,74) ->
 * Happy Valley (20,1), the six NPC home tiles from npcs.json, and the ten
 * shipped interactable ids/positions (quest search objects reference them).
 *
 * New in Phase 1: Market Square in the east with an open courtyard, an
 * organic stream from the NW pond to a settling pond with two walkable
 * bridge crossings, and a watermill + waterfall cliff in the NW district.
 */

const W = 75;
const H = 75;

export const PHASE1_W = W;
export const PHASE1_H = H;

export const PHASE1_SPAWN = { x: 37, y: 31 };
const PLAZA = { x: 37, y: 28, r: 7.6 };

export const PHASE1_BUILDINGS = [
  { name: "post-office", x0: 33, y0: 15, x1: 41, y1: 22, door: { x: 37, y: 23 } },
  { name: "cafe", x0: 15, y0: 25, x1: 19, y1: 28, door: { x: 17, y: 29 } },
  { name: "research-shop", x0: 51, y0: 22, x1: 56, y1: 26, door: { x: 54, y: 27 } },
  { name: "florist", x0: 55, y0: 35, x1: 59, y1: 38, door: { x: 57, y: 39 } },
  { name: "market", x0: 60, y0: 24, x1: 65, y1: 27, door: { x: 62, y: 28 } },
  { name: "mill", x0: 13, y0: 7, x1: 14, y1: 8, door: { x: 13, y: 9 } },
  { name: "cottage-nw", x0: 14, y0: 43, x1: 16, y1: 46, door: { x: 15, y: 47 } },
  { name: "cottage-ne", x0: 55, y0: 45, x1: 57, y1: 47, door: { x: 56, y: 48 } },
];

/** NPC home tiles — pinned to npcs.json, verified by the preview test. */
export const PHASE1_NPC_HOMES = {
  "npc-pip": { x: 37, y: 24, code: "P" },
  "npc-fern": { x: 40, y: 30, code: "P" },
  "npc-biscuit": { x: 19, y: 30, code: "P" },
  "npc-lumi": { x: 52, y: 28, code: "P" },
  "npc-maple": { x: 56, y: 40, code: "P" },
  "npc-moss": { x: 46, y: 45, code: "G" },
};

export const PHASE1_GARDEN = { x0: 40, y0: 40, x1: 52, y1: 47 };

/** Open shopping courtyard south/west of the market hall (all walkable P). */
export const PHASE1_COURTYARD = { x0: 59, y0: 28, x1: 66, y1: 31 };

/**
 * Vendor stall set-piece slots inside the courtyard. Visuals only — the tiles
 * stay walkable P with gaps at (62,29) and (61-62,30) so the courtyard never
 * traps the courier. Placements (Phase 2) must respect these gaps.
 */
export const PHASE1_STALLS = [
  { x: 60, y: 29 },
  { x: 64, y: 29 },
  { x: 60, y: 31 },
  { x: 64, y: 31 },
];
export const PHASE1_COURTYARD_GAPS = [
  { x: 62, y: 29 },
  { x: 61, y: 30 },
  { x: 62, y: 30 },
];

/**
 * Organic stream centerline: overlapping blobs with varied radii so the
 * banks read natural instead of canal-straight. Runs from the NW pond's east
 * bank to the settling pond west of the garden. Carved BEFORE roads so the
 * two road crossings emerge as walkable bridge tiles.
 */
export const PHASE1_STREAM_BLOBS = [
  { x: 12, y: 9, r: 1.5 },
  { x: 16, y: 10, r: 1.6 },
  { x: 20, y: 10, r: 1.8 },
  { x: 24, y: 11, r: 1.3 },
  { x: 26, y: 13, r: 1.3 },
  { x: 27, y: 16, r: 1.7 },
  { x: 27, y: 19, r: 1.5 },
  { x: 28, y: 22, r: 1.7 },
  { x: 28, y: 25, r: 1.5 },
  { x: 27, y: 28, r: 1.4 },
  { x: 28, y: 31, r: 1.5 },
  { x: 29, y: 34, r: 1.6 },
  { x: 30, y: 37, r: 1.4 },
  { x: 30, y: 40, r: 1.5 },
  { x: 31, y: 42, r: 2.0 },
  { x: 32, y: 44, r: 2.6 },
];

/** Shipped interactables — ids, positions, flavor preserved verbatim. */
export function phase1Interactables() {
  return [
    {
      id: "object-counter",
      kind: "counter",
      label: "Post Office Counter",
      x: 37,
      y: 23,
      lines: [
        "The post office front desk stands open beneath the big timber sign. Deliveries begin here.",
      ],
    },
    {
      id: "object-post-counter",
      kind: "counter",
      label: "Counter Corner",
      x: 36,
      y: 23,
      lines: ["A brass glint catches your eye at the corner of the counter."],
    },
    {
      id: "object-crafting-station",
      kind: "crafting-station",
      label: "Village Crafting Station",
      x: 35,
      y: 23,
      lines: [
        "A sturdy workbench of oak and brass, kept tidy beside the post office counter.",
        "Den hide, sinew and amber wait in labelled drawers. Bring the materials and the station does the rest.",
      ],
    },
    {
      id: "object-dungeon-den",
      kind: "dungeon",
      label: "Den of the Great Boar",
      x: 15,
      y: 60,
      lines: [
        "A root-choked burrow sinks beneath the old oak on the square's edge.",
        "Something very large snorts in the dark below. The air smells of loam, tusks, and trouble.",
      ],
    },
    {
      id: "object-quest-board",
      kind: "quest-board",
      label: "Quest Board",
      x: 41,
      y: 30,
      lines: [
        "A corkboard of quest cards stands at the edge of Courier Square — check back often.",
      ],
    },
    {
      id: "object-mailbox",
      kind: "mailbox",
      label: "Mailbox",
      x: 32,
      y: 23,
      lines: [
        "Your little green mailbox. It's empty right now — nothing to claim yet.",
      ],
    },
    {
      id: "object-shop",
      kind: "shop",
      label: "Research Shop Shelf",
      x: 53,
      y: 28,
      lines: [
        "Lumi's outdoor shelf glimmers with lenses, jars, and shiny things… for now.",
      ],
    },
    {
      id: "object-welcome-sign",
      kind: "sign",
      label: "Welcome Sign",
      x: 39,
      y: 8,
      lines: [
        "Welcome to Clover Village! Letters, parcels, and very organized hedgehogs.",
      ],
    },
    {
      id: "object-rabbit-burrows",
      kind: "sign",
      label: "Rabbit Burrows",
      x: 18,
      y: 11,
      lines: [
        "The rabbits are watching you very carefully. Something shiny may be tucked nearby.",
      ],
    },
    {
      id: "object-pond-edge",
      kind: "sign",
      label: "Pond Edge",
      x: 49,
      y: 56,
      lines: [
        "The pond laps softly at the bank. A damp notebook could be hiding among the reeds.",
      ],
    },
    {
      id: "object-hollow-oak",
      kind: "sign",
      label: "Hollow Oak",
      x: 14,
      y: 59,
      lines: [
        "An ancient oak with a doorway-sized hollow. The legend of the golden acorn lives here.",
      ],
    },
    {
      id: "object-picnic-blanket",
      kind: "sign",
      label: "Picnic Blanket",
      x: 65,
      y: 57,
      lines: [
        "A checkered blanket, a full basket, and nobody around. The biscuits look fresh.",
      ],
    },
  ];
}

/** Deterministic PRNG (mulberry32) so regeneration is byte-stable. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fail(message) {
  throw new Error(`clover-village phase-1 layout FAILED: ${message}`);
}

/**
 * Build the Phase 1 preview layout. Pure: no fs, no game imports.
 * Returns { map, meta } where meta records doors, bridges, water route,
 * courtyard gaps and district anchors for the composition draft.
 */
export function buildPhase1Layout() {
  const rng = mulberry32(71);
  const grid = Array.from({ length: H }, () => Array.from({ length: W }, () => "G"));

  const set = (x, y, code) => {
    if (x >= 0 && x < W && y >= 0 && y < H) grid[y][x] = code;
  };
  const get = (x, y) => {
    if (x < 0 || x >= W || y < 0 || y >= H) return "T";
    return grid[y][x];
  };
  const hline = (y, x0, x1, code = "P") => {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) set(x, y, code);
  };
  const vline = (x, y0, y1, code = "P") => {
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) set(x, y, code);
  };
  const rect = (x0, y0, x1, y1, code) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, code);
  };

  // 1. Forest border + dense woodland bands (same as the shipped generator).
  rect(0, 0, W - 1, 3, "T");
  rect(0, H - 4, W - 1, H - 1, "T");
  rect(0, 0, 3, H - 1, "T");
  rect(W - 4, 0, W - 1, H - 1, "T");

  const CLEAR_OF = [
    { x: 37, y: 28, r: 24 }, // village district around the plaza
    { x: 17, y: 9, r: 8 }, // rabbit burrow clearing
    { x: 8, y: 7, r: 7 }, // NW pond
    { x: 14, y: 58, r: 8 }, // hollow oak clearing
    { x: 65, y: 57, r: 7 }, // picnic clearing
    { x: 55, y: 63, r: 9 }, // SE pond
    { x: 15, y: 45, r: 7 }, // NW cottage lawn
    { x: 56, y: 47, r: 7 }, // NE cottage lawn
    { x: 62, y: 29, r: 10 }, // market courtyard clearing (new)
    { x: 13, y: 9, r: 6 }, // watermill clearing (new)
    { x: 18, y: 10, r: 5 }, // stream head
    { x: 26, y: 12, r: 4 }, // stream upper reach
    { x: 27, y: 20, r: 4 }, // stream middle reach
    { x: 28, y: 28, r: 4 }, // stream plaza reach
    { x: 29, y: 36, r: 4 }, // stream lower reach
    { x: 32, y: 44, r: 5 }, // settling pond
  ];
  const inClearing = (x, y) => CLEAR_OF.some((c) => Math.hypot(x - c.x, y - c.y) < c.r);

  const FOREST_BANDS = [
    { cx0: 5, cy0: 5, cx1: 69, cy1: 18 },
    { cx0: 5, cy0: 52, cx1: 69, cy1: 69 },
    { cx0: 5, cy0: 19, cx1: 24, cy1: 51 },
    { cx0: 60, cy0: 19, cx1: 69, cy1: 51 },
    { cx0: 25, cy0: 48, cx1: 55, cy1: 51 },
  ];
  for (let i = 0; i < 90; i++) {
    const band = FOREST_BANDS[i % FOREST_BANDS.length];
    const cx = band.cx0 + Math.floor(rng() * (band.cx1 - band.cx0 + 1));
    const cy = band.cy0 + Math.floor(rng() * (band.cy1 - band.cy0 + 1));
    const r = 2 + Math.floor(rng() * 4);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 2 || x >= W - 2 || y < 2 || y >= H - 2) continue;
        if (inClearing(x, y)) continue;
        if (rng() < 0.62) set(x, y, "T");
      }
    }
  }

  for (let i = 0; i < 240; i++) {
    const x = 4 + Math.floor(rng() * (W - 8));
    const y = 4 + Math.floor(rng() * (H - 8));
    if (Math.hypot(x - PLAZA.x, y - PLAZA.y) < 12) continue;
    if (get(x, y) === "G" && rng() < 0.75) set(x, y, "B");
  }
  for (let i = 0; i < 190; i++) {
    const x = 4 + Math.floor(rng() * (W - 8));
    const y = 4 + Math.floor(rng() * (H - 8));
    if (Math.hypot(x - PLAZA.x, y - PLAZA.y) < 13) continue;
    if (get(x, y) === "G" && rng() < 0.7) set(x, y, "X");
  }

  // 2. Water: NW pond, organic stream, settling pond, SE pond.
  function blob(cx, cy, r) {
    const R = Math.ceil(r) + 2;
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 4 || x >= W - 4 || y < 4 || y >= H - 4) continue;
        const d = Math.hypot(dx, dy);
        const wobble = 0.72 + 0.46 * Math.sin(dx * 1.7 + dy * 0.9);
        if (d < r * wobble) set(x, y, "~");
      }
    }
  }
  blob(8, 7, 3.4);
  hline(11, 7, 9, "~"); // pond outlet neck (footbridge art sits over it)
  for (const s of PHASE1_STREAM_BLOBS) blob(s.x, s.y, s.r);
  blob(55, 63, 5.2);

  // 3. Roads — carved after water so the two crossings stay connected.
  vline(37, 3, 21);
  vline(38, 3, 21);
  hline(12, 12, 37); // west branch (BRIDGE 1 crosses the stream here)
  vline(17, 10, 12);
  for (let y = PLAZA.y - 9; y <= PLAZA.y + 9; y++) {
    for (let x = PLAZA.x - 9; x <= PLAZA.x + 9; x++) {
      const d = Math.hypot(x - PLAZA.x, y - PLAZA.y);
      if (d <= PLAZA.r) set(x, y, "P");
      else if (d <= PLAZA.r + 1 && get(x, y) === "T") set(x, y, "B");
    }
  }
  hline(29, 17, 30); // west arm to the café (BRIDGE 2 crosses here)
  hline(27, 45, 62); // east arm, extended to the market courtyard (new)
  vline(44, 31, 39);
  hline(39, 44, 57);
  vline(37, 36, 74);
  vline(38, 36, 74);
  hline(49, 15, 56);
  vline(15, 47, 49);
  vline(56, 48, 49);
  vline(50, 49, 56);
  hline(56, 50, 66);
  hline(57, 16, 36); // hollow oak trail
  vline(15, 57, 58);
  set(14, 58, "P");
  vline(14, 58, 59);
  set(39, 43, "P");
  set(40, 43, "P");
  rect(35, 70, 40, 74, "P");
  hline(70, 36, 39);
  set(19, 30, "P");
  set(52, 28, "P");
  set(56, 40, "P");
  vline(13, 9, 12); // mill spur path (new)
  rect(
    PHASE1_COURTYARD.x0,
    PHASE1_COURTYARD.y0,
    PHASE1_COURTYARD.x1,
    PHASE1_COURTYARD.y1,
    "P",
  ); // market courtyard (new)

  // 4. Buildings — real collision footprints over the roads.
  for (const b of PHASE1_BUILDINGS) {
    rect(b.x0, b.y0, b.x1, b.y1, "W");
    set(b.door.x, b.door.y, "P");
    if (get(b.door.x, b.door.y + 1) === "T") set(b.door.x, b.door.y + 1, "P");
  }

  // 5. Plaza flower bed + garden beds.
  // Ground marking only: `X` is decorative (Tiles.ts), so the bed's collision
  // comes from the edging ring's footprint in src/game/propCollision.ts.
  rect(36, 27, 38, 28, "X");
  for (let y = PHASE1_GARDEN.y0 + 1; y <= PHASE1_GARDEN.y1 - 1; y++) {
    for (let x = PHASE1_GARDEN.x0 + 1; x <= PHASE1_GARDEN.x1 - 1; x++) {
      if ((x + y) % 3 === 0 && get(x, y) !== "P") set(x, y, "X");
      else if ((x * y) % 5 === 0 && get(x, y) === "G") set(x, y, "B");
    }
  }
  set(PHASE1_NPC_HOMES["npc-moss"].x, PHASE1_NPC_HOMES["npc-moss"].y, "G");
  // Bushy banks around every water tile (ponds + the organic stream).
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      if (get(x, y) !== "~") continue;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (get(nx, ny) === "G" && rng() < 0.5) set(nx, ny, "B");
      }
    }
  }

  // 6. Landmark pads — guarantee key tiles are walkable.
  const interactables = phase1Interactables();
  const KEY_TILES = [
    PHASE1_SPAWN,
    ...PHASE1_BUILDINGS.map((b) => b.door),
    ...Object.values(PHASE1_NPC_HOMES),
    ...interactables.map((o) => ({ x: o.x, y: o.y })),
    { x: 39, y: 8 },
    { x: 18, y: 11 },
    { x: 49, y: 56 },
    { x: 14, y: 59 },
    { x: 65, y: 57 },
    { x: 37, y: 74 },
    { x: 40, y: 43 },
    { x: 62, y: 30 }, // market courtyard heart
    { x: 13, y: 10 }, // mill approach
  ];
  const pad = (pt) => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const code = get(pt.x + dx, pt.y + dy);
        if (code === "T" || code === "~") set(pt.x + dx, pt.y + dy, "G");
      }
    }
  };
  for (const pt of KEY_TILES) pad(pt);
  for (const { x, y, code } of Object.values(PHASE1_NPC_HOMES)) {
    if (code === "P") set(x, y, "P");
  }
  // Courtyard gaps stay paved after padding.
  for (const g of PHASE1_COURTYARD_GAPS) set(g.x, g.y, "P");

  const rows = grid.map((row) => row.join(""));
  if (rows.length !== H || rows.some((r) => r.length !== W)) fail("grid shape");

  const map = {
    id: "zone-clover-village",
    name: "Clover Village",
    width: W,
    height: H,
    rows,
    spawn: { ...PHASE1_SPAWN },
    transitions: [
      {
        id: "trans-clover-valley",
        label: "Happy Valley",
        x: 37,
        y: 74,
        toZone: "zone-happy-valley",
        spawn: { x: 20, y: 1 },
      },
    ],
    interactables,
  };

  // 7. Self-check: walkability, footprints, reachability, contracts.
  const COLLIDE = new Set(["W", "~", "T"]);
  const walkable = (x, y) =>
    x >= 0 && x < W && y >= 0 && y < H && !COLLIDE.has(get(x, y));
  const assert = (cond, message) => {
    if (!cond) fail(message);
  };

  assert(walkable(PHASE1_SPAWN.x, PHASE1_SPAWN.y), "spawn walkable");
  assert(walkable(37, 74), "transition walkable");

  for (const b of PHASE1_BUILDINGS) {
    for (let y = b.y0; y <= b.y1; y++) {
      for (let x = b.x0; x <= b.x1; x++) {
        assert(get(x, y) === "W", `${b.name} footprint solid at (${x},${y})`);
      }
    }
    assert(walkable(b.door.x, b.door.y), `${b.name} door walkable`);
  }

  // Bridge crossings: walkable road tiles flanked by water on both sides.
  const bridgeTiles = [];
  for (const [y, x0, x1] of [[12, 12, 37], [29, 17, 30]]) {
    for (let x = x0; x <= x1; x++) {
      if (get(x, y) === "P" && (get(x, y - 1) === "~" || get(x, y + 1) === "~")) {
        bridgeTiles.push({ x, y });
      }
    }
  }
  const bridge1 = bridgeTiles.filter((t) => t.y === 12);
  const bridge2 = bridgeTiles.filter((t) => t.y === 29);
  assert(bridge1.length >= 2, `bridge 1 spans the stream (found ${bridge1.length})`);
  assert(bridge2.length >= 2, `bridge 2 spans the stream (found ${bridge2.length})`);

  // The stream must read as water but never touch the plaza disc.
  let waterCount = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (get(x, y) !== "~") continue;
      waterCount++;
      // Water may kiss the plaza's grass ring, but never the paved disc itself.
      assert(
        Math.hypot(x - PLAZA.x, y - PLAZA.y) > PLAZA.r,
        `stream stays clear of the plaza at (${x},${y})`,
      );
    }
  }
  assert(waterCount > 60, `stream + ponds hold water (found ${waterCount})`);

  const targets = [
    ...Object.entries(PHASE1_NPC_HOMES).map(([id, t]) => [id, t.x, t.y]),
    ...interactables.map((o) => [o.id, o.x, o.y]),
    ...PHASE1_BUILDINGS.map((b) => [`door-${b.name}`, b.door.x, b.door.y]),
    ["garden-opening", 40, 43],
    ["market-courtyard", 62, 30],
    ["mill-approach", 13, 10],
    ["picnic", 65, 57],
    ["hollow-oak", 14, 59],
    ["transition", 37, 74],
  ];
  for (const [id, x, y] of targets) {
    assert(walkable(x, y), `${id} tile (${x},${y}) walkable`);
  }
  const seen = new Set([`${PHASE1_SPAWN.x},${PHASE1_SPAWN.y}`]);
  const queue = [[PHASE1_SPAWN.x, PHASE1_SPAWN.y]];
  while (queue.length > 0) {
    const [cx, cy] = queue.shift();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx;
      const ny = cy + dy;
      const key = `${nx},${ny}`;
      if (seen.has(key) || !walkable(nx, ny)) continue;
      seen.add(key);
      queue.push([nx, ny]);
    }
  }
  const unreachable = targets.filter(([, x, y]) => !seen.has(`${x},${y}`));
  assert(unreachable.length === 0, `all landmarks reachable, got ${JSON.stringify(unreachable)}`);

  const counts = {};
  for (const row of rows) for (const c of row) counts[c] = (counts[c] ?? 0) + 1;

  const meta = {
    seed: 71,
    tileCounts: counts,
    buildings: PHASE1_BUILDINGS,
    npcHomes: PHASE1_NPC_HOMES,
    bridges: { crossingNorth: bridge1, crossingWest: bridge2 },
    waterRoute: PHASE1_STREAM_BLOBS,
    courtyard: PHASE1_COURTYARD,
    stalls: PHASE1_STALLS,
    courtyardGaps: PHASE1_COURTYARD_GAPS,
    districts: [
      { name: "Courier Plaza", anchor: { x: 37, y: 28 } },
      { name: "Post Terrace", anchor: { x: 37, y: 19 } },
      { name: "Cafe Corner", anchor: { x: 17, y: 30 } },
      { name: "Scholars Row (research + market)", anchor: { x: 58, y: 28 } },
      { name: "Willowbank (florist + garden + ponds)", anchor: { x: 50, y: 50 } },
      { name: "Burrow Woods (pond + mill + falls)", anchor: { x: 12, y: 10 } },
      { name: "Hollow Trail", anchor: { x: 20, y: 58 } },
    ],
    waterfallCliffAnchor: { x: 7, y: 4 },
    futureHooks: [
      "Mill race channel tiles reserved west of the mill for a future crafting flow.",
      "Courtyard gap tiles must stay walkable when stall set pieces land (Phase 2).",
      "Settling pond south bank (32,46) reserved as a future gathering/delivery point.",
    ],
  };

  return { map, meta };
}

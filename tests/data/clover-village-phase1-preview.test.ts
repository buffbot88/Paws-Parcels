/**
 * Phase 1 OFFLINE preview tests for the new Clover Village layout.
 *
 * These validate the builder output in memory — they never touch the shipped
 * map, NPC data, migrations or placements. If this layout is ever promoted to
 * replace the live village, its assertions graduate into map-validation.test.ts.
 */
import { describe, expect, it } from "vitest";
import {
  PHASE1_BUILDINGS,
  PHASE1_COURTYARD,
  PHASE1_COURTYARD_GAPS,
  PHASE1_NPC_HOMES,
  PHASE1_SPAWN,
  buildPhase1Layout,
} from "../../scripts/lib/clover-village-phase1-layout.mjs";
import { validateMapData } from "../../src/systems/MapValidator.ts";
import npcsJson from "../../src/data/npcs.json";
import type { NPC } from "../../src/types/NPCtypes.ts";

const { map, meta } = buildPhase1Layout();

/**
 * Tile-code-only walkability for the PREVIEW geography. The shared
 * isWalkableTile also overlays propBlockedTiles from the SHIPPED placements,
 * which belong to the old geography (e.g. the shipped quest-board set piece
 * sits on (41,30), a shipped lamp blocks (29,29)). Phase 2 re-authors
 * placements for this layout; until then tile codes are the contract here.
 */
const TILE_COLLIDE = new Set(["W", "~", "T"]);
function tileWalkable(x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
  return !TILE_COLLIDE.has(map.rows[y][x]);
}

function reachableFromSpawn(): Set<string> {
  const key = (x: number, y: number) => `${x},${y}`;
  const seen = new Set([key(map.spawn.x, map.spawn.y)]);
  const queue: [number, number][] = [[map.spawn.x, map.spawn.y]];
  while (queue.length > 0) {
    const [cx, cy] = queue.shift()!;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      if (!tileWalkable(cx + dx, cy + dy)) continue;
      const k = key(cx + dx, cy + dy);
      if (seen.has(k)) continue;
      seen.add(k);
      queue.push([cx + dx, cy + dy]);
    }
  }
  return seen;
}

describe("phase-1 preview — layout validity", () => {
  it("stays on the approved 75x75 footprint", () => {
    expect(map.width).toBe(75);
    expect(map.height).toBe(75);
    expect(map.rows).toHaveLength(75);
    expect(map.rows.every((r) => r.length === 75)).toBe(true);
  });

  it("passes the shared map validator", () => {
    const result = validateMapData(map);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("keeps the spawn and zone-transition contracts", () => {
    expect(map.spawn).toEqual(PHASE1_SPAWN);
    expect(map.transitions).toHaveLength(1);
    expect(map.transitions[0]).toMatchObject({
      id: "trans-clover-valley",
      x: 37,
      y: 74,
      toZone: "zone-happy-valley",
      spawn: { x: 20, y: 1 },
    });
    expect(tileWalkable(37, 31)).toBe(true);
    expect(tileWalkable(37, 74)).toBe(true);
  });

  it("keeps all eight building footprints solid with walkable doors", () => {
    expect(PHASE1_BUILDINGS.map((b) => b.name)).toEqual([
      "post-office",
      "cafe",
      "research-shop",
      "florist",
      "market",
      "mill",
      "cottage-nw",
      "cottage-ne",
    ]);
    for (const b of PHASE1_BUILDINGS) {
      for (let y = b.y0; y <= b.y1; y++) {
        for (let x = b.x0; x <= b.x1; x++) {
          expect(tileWalkable(x, y), `${b.name} wall (${x},${y})`).toBe(false);
        }
      }
      expect(tileWalkable(b.door.x, b.door.y), `${b.name} door`).toBe(true);
    }
  });

  it("keeps every NPC home tile pinned and walkable", () => {
    const npcs = npcsJson.npcs as NPC[];
    for (const [id, t] of Object.entries(PHASE1_NPC_HOMES)) {
      const shipped = npcs.find((n) => n.id === id);
      expect(shipped?.homeTile, `${id} matches npcs.json`).toEqual({ x: t.x, y: t.y });
      expect(tileWalkable(t.x, t.y), `${id} walkable`).toBe(true);
    }
  });

  it("keeps every quest search object and tutorial interactable", () => {
    const ids = new Set(map.interactables.map((o) => o.id));
    for (const id of [
      "object-counter",
      "object-post-counter",
      "object-quest-board",
      "object-mailbox",
      "object-shop",
      "object-welcome-sign",
      "object-rabbit-burrows",
      "object-pond-edge",
      "object-hollow-oak",
      "object-picnic-blanket",
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });
});

describe("phase-1 preview — new systems", () => {
  it("spans the stream with two walkable bridge crossings", () => {
    expect(meta.bridges.crossingNorth.length).toBeGreaterThanOrEqual(2);
    expect(meta.bridges.crossingWest.length).toBeGreaterThanOrEqual(2);
    for (const t of [...meta.bridges.crossingNorth, ...meta.bridges.crossingWest]) {
      expect(tileWalkable(t.x, t.y), `bridge (${t.x},${t.y})`).toBe(true);
    }
  });

  it("keeps the market courtyard fully walkable with stall gaps", () => {
    for (let y = PHASE1_COURTYARD.y0; y <= PHASE1_COURTYARD.y1; y++) {
      for (let x = PHASE1_COURTYARD.x0; x <= PHASE1_COURTYARD.x1; x++) {
        expect(tileWalkable(x, y), `courtyard (${x},${y})`).toBe(true);
      }
    }
    for (const g of PHASE1_COURTYARD_GAPS) {
      expect(map.rows[g.y][g.x], `gap (${g.x},${g.y}) paved`).toBe("P");
    }
  });

  it("keeps the stream clear of the plaza disc", () => {
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        if (map.rows[y][x] !== "~") continue;
        expect(Math.hypot(x - 37, y - 28) > 7.6, `water (${x},${y})`).toBe(true);
      }
    }
  });

  it("reaches every door, NPC, object, courtyard and bridge from spawn", () => {
    const seen = reachableFromSpawn();
    const has = (x: number, y: number) => seen.has(`${x},${y}`);
    for (const b of PHASE1_BUILDINGS) expect(has(b.door.x, b.door.y), `door-${b.name}`).toBe(true);
    for (const [id, t] of Object.entries(PHASE1_NPC_HOMES)) expect(has(t.x, t.y), id).toBe(true);
    for (const o of map.interactables) expect(has(o.x, o.y), o.id).toBe(true);
    for (const t of [...meta.bridges.crossingNorth, ...meta.bridges.crossingWest]) {
      expect(has(t.x, t.y), `bridge (${t.x},${t.y})`).toBe(true);
    }
    expect(has(62, 30), "market-courtyard").toBe(true);
    expect(has(37, 74), "transition").toBe(true);
  });
});

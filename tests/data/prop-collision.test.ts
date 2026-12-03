import { describe, expect, it } from "vitest";
import { propBlockedTiles } from "../../src/game/propCollision.ts";
import { CLOVER_GARDEN_BED } from "../../src/game/cloverVillageGlb.ts";
import { CloverVillageTextureKeys, getCloverVillageSetPieceDefinitions } from "../../src/game/cloverVillagePlacements.ts";
import { PLAYABLE_MAPS } from "../../src/game/Maps.ts";
import { TILES } from "../../src/game/Tiles.ts";
import npcsJson from "../../src/data/npcs.json" with { type: "json" };

describe("prop collision", () => {
  it("blocks the base of solid props and leaves greenery passable", () => {
    const blocked = propBlockedTiles("zone-clover-village");
    const pieces = getCloverVillageSetPieceDefinitions();
    const baseTile = (piece: { tileX: number; baseTileY: number }): string =>
      `${Math.floor(piece.tileX)},${Math.ceil(piece.baseTileY) - 1}`;
    for (const lamp of pieces.filter((p) => p.texture === CloverVillageTextureKeys.lampPost)) {
      expect(blocked.has(baseTile(lamp)), `lamp at ${lamp.tileX},${lamp.baseTileY}`).toBe(true);
    }
    const greenery = pieces.filter((p) => p.texture === CloverVillageTextureKeys.greenery);
    expect(greenery.length).toBeGreaterThan(0);
    // Greenery adds no blocking of its own: none of its base tiles is blocked unless a solid prop shares it.
    expect(greenery.some((p) => !blocked.has(baseTile(p)))).toBe(true);
  });

  it("blocks the whole garden bed out to the edging ring's outer face", () => {
    // The kerb is a 3D GLB with no cutout placement and its flower tiles do not
    // collide, so the disc has to come from here; otherwise the courier walks
    // onto the stone and renders inside the planting.
    const blocked = propBlockedTiles("zone-clover-village");
    const { x, z, radius } = CLOVER_GARDEN_BED;
    let inside = 0;
    for (let y = Math.floor(z - radius); y <= Math.ceil(z + radius); y += 1) {
      for (let x0 = Math.floor(x - radius); x0 <= Math.ceil(x + radius); x0 += 1) {
        if (Math.hypot(x0 + 0.5 - x, y + 0.5 - z) > radius) continue;
        inside += 1;
        expect(blocked.has(`${x0},${y}`), `bed tile ${x0},${y}`).toBe(true);
      }
    }
    expect(inside).toBeGreaterThan(24);
    // The tile the courier stood inside the ring on, in the east approach frame.
    expect(blocked.has("39,25")).toBe(true);
  });

  it("keeps both flank lanes from the spawn row to the apron walkable", () => {
    // Courier Square circulates around the bed on two flank lanes: the west lane
    // (x32-34) and the east lane (x40-41). Both run from the spawn row (y31) up
    // to the apron (y24), and row 24 links them past Pip's tile. One prop in
    // either mouth turns the far side into a dead end, which is exactly what the
    // mailbox's contact strip did at row 30 before it moved to the frontage.
    const map = PLAYABLE_MAPS["zone-clover-village"];
    expect(map, "clover village is playable").toBeDefined();
    const blocked = propBlockedTiles("zone-clover-village");
    const open = (x: number, y: number): boolean =>
      !(TILES.find((t) => t.code === map!.rows[y]?.[x])?.collides ?? true) &&
      !blocked.has(`${x},${y}`);

    for (const x of [32, 33, 34]) {
      for (let y = 24; y <= 31; y += 1) expect(open(x, y), `west lane ${x},${y}`).toBe(true);
    }
    for (const x of [40, 41]) {
      for (let y = 24; y <= 31; y += 1) expect(open(x, y), `east lane ${x},${y}`).toBe(true);
    }
    for (let x = 32; x <= 41; x += 1) {
      expect(open(x, 24), `apron walk ${x},24`).toBe(true);
      expect(open(x, 23), `porch frontage ${x},23`).toBe(true);
    }
    // The plaza's outer ends run out to the west lawn instead of stopping on
    // nothing: the square's four lamp cutouts were superseded by the GLB
    // lanterns (artless) but kept their contact strips, ghost-walling the spawn
    // row and the apron row at x29-31.
    for (const y of [24, 25, 31, 32]) {
      for (let x = 29; x <= 31; x += 1) expect(open(x, y), `plaza west end ${x},${y}`).toBe(true);
    }
  });

  it("is empty for a zone without placements", () => {
    expect(propBlockedTiles("zone-nowhere").size).toBe(0);
  });

  for (const map of Object.values(PLAYABLE_MAPS)) {
    it(`${map.id}: every NPC, exit, object and monster spawn stays reachable from spawn`, () => {
      const blocked = propBlockedTiles(map.id);
      const walkable = (x: number, y: number): boolean =>
        !(TILES.find((t) => t.code === map.rows[y]?.[x])?.collides ?? true) && !blocked.has(`${x},${y}`);
      const seen = new Set([`${map.spawn.x},${map.spawn.y}`]);
      const queue: [number, number][] = [[map.spawn.x, map.spawn.y]];
      while (queue.length > 0) {
        const [x, y] = queue.pop() as [number, number];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const key = `${x + dx},${y + dy}`;
          if (!seen.has(key) && walkable(x + dx, y + dy)) {
            seen.add(key);
            queue.push([x + dx, y + dy]);
          }
        }
      }
      const reachable = (x: number, y: number): boolean =>
        [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => seen.has(`${x + (dx ?? 0)},${y + (dy ?? 0)}`));
      const unreachable = [
        ...npcsJson.npcs.filter((n) => n.homeZone === map.id).filter((n) => !reachable(n.homeTile.x, n.homeTile.y)).map((n) => n.id),
        ...map.transitions.filter((t) => !reachable(t.x, t.y)).map((t) => t.id),
        ...map.interactables.filter((o) => !reachable(o.x, o.y)).map((o) => o.id),
        ...(map.monsterSpawns ?? []).filter((s) => !reachable(s.x, s.y)).map((s) => s.id),
      ];
      expect(unreachable).toEqual([]);
    });
  }
});

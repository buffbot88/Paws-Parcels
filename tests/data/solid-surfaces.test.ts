/**
 * Which solid tiles get their own 3D treatment.
 *
 * Water and walls are solid in the tile map whatever the world draws, so these
 * decisions are what keeps "solid ⇒ visible" true now that they have geometry
 * instead of a flat square: every water tile is surfaced, every wall tile is
 * built, except the ones a building model already stands on.
 */
import { describe, expect, it } from "vitest";
import cloverVillageJson from "../../src/data/maps/clover-village.json";
import {
  CLOVER_VILLAGE_BUILDING_FOOTPRINTS,
  CLOVER_VILLAGE_GLB_PLACEMENTS,
} from "../../src/game/cloverVillageGlb.ts";
import { wallTiles, waterTiles } from "../../src/game/solidTiles.ts";
import type { MapData } from "../../src/game/Maps.ts";

const CLOVER = cloverVillageJson as unknown as MapData;

const buildingFootprintTiles = CLOVER_VILLAGE_BUILDING_FOOTPRINTS.reduce(
  (total, rect) => total + (rect.x1 - rect.x0 + 1) * (rect.y1 - rect.y0 + 1),
  0,
);

describe("solid surfaces", () => {
  it("surfaces every water tile exactly once", () => {
    const water = waterTiles(CLOVER);
    const expected = CLOVER.rows.reduce(
      (count, row) => count + [...row].filter((code) => code === "~").length,
      0,
    );
    expect(water).toHaveLength(expected);
    expect(water.length).toBeGreaterThan(0);
    expect(new Set(water.map((tile) => `${tile.x},${tile.y}`)).size).toBe(water.length);
    for (const tile of water) expect(CLOVER.rows[tile.y]?.[tile.x]).toBe("~");
  });

  it("walls every wall tile and only walls wall tiles", () => {
    const walls = wallTiles(CLOVER);
    const expected = CLOVER.rows.reduce(
      (count, row) => count + [...row].filter((code) => code === "W").length,
      0,
    );
    expect(walls).toHaveLength(expected);
    for (const tile of walls) expect(CLOVER.rows[tile.y]?.[tile.x]).toBe("W");
  });

  it("leaves a building's floor to the building model", () => {
    const walls = new Set(
      wallTiles(CLOVER, CLOVER_VILLAGE_BUILDING_FOOTPRINTS).map((tile) => `${tile.x},${tile.y}`),
    );
    for (const rect of CLOVER_VILLAGE_BUILDING_FOOTPRINTS) {
      for (let y = rect.y0; y <= rect.y1; y += 1) {
        for (let x = rect.x0; x <= rect.x1; x += 1) {
          // The footprint really is solid ground in the map...
          expect(CLOVER.rows[y]?.[x]).toBe("W");
          // ...and the zone builder must not raise a block under the model.
          expect(walls.has(`${x},${y}`)).toBe(false);
        }
      }
    }
    // The village's unfurnished wall structures still get real geometry.
    const remaining = wallTiles(CLOVER, CLOVER_VILLAGE_BUILDING_FOOTPRINTS);
    expect(remaining.length).toBeGreaterThan(0);
    expect(wallTiles(CLOVER).length).toBe(remaining.length + buildingFootprintTiles);
  });

  it("attaches each footprint to the building that stands on it", () => {
    const buildings = CLOVER_VILLAGE_GLB_PLACEMENTS.filter((placement) => placement.kind === "building");
    expect(buildings).toHaveLength(4);
    expect(CLOVER_VILLAGE_BUILDING_FOOTPRINTS).toHaveLength(4);
    for (const building of buildings) {
      const footprint = building.footprint;
      expect(footprint).toBeDefined();
      if (footprint === undefined) continue;
      // The model's authored transform is the centre of its footprint.
      const centreX = (footprint.x0 + footprint.x1 + 1) / 2;
      const centreZ = (footprint.y0 + footprint.y1 + 1) / 2;
      expect(Math.abs(building.x - centreX)).toBeLessThan(0.6);
      expect(Math.abs(building.z - centreZ)).toBeLessThan(0.6);
    }
  });
});

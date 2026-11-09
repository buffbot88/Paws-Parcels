/**
 * Solid tiles must be visible.
 *
 * The 3D world hides the sprite camera, so the tile map's own square is never
 * drawn. Every colliding tile therefore has to be painted by the 3D zone
 * builder, unless authored foliage already stands over it. These tests pin the
 * exact bug that rule exists for: walls and water were solid and invisible, all
 * over the village.
 */
import { describe, expect, it } from "vitest";
import cloverVillageJson from "../../src/data/maps/clover-village.json";
import happyValleyJson from "../../src/data/maps/happy-valley.json";
import { blockingTilesNeedingArt } from "../../src/game/blockingArt.ts";
import { CLOVER_VILLAGE_TERRAIN } from "../../src/game/cloverVillagePlacements.ts";
import { HAPPY_VALLEY_TERRAIN } from "../../src/game/happyValleyPlacements.ts";
import { COMPOSITION_BY_ZONE } from "../../src/game/compositionPlans.ts";
import { COMPOSITION_DEFAULTS } from "../../src/game/terrainComposition.ts";
import { terrainPlanInput } from "../../src/game/terrainAssets.ts";
import { buildTerrainPlan } from "../../src/game/terrainSurface.ts";
import { CLOVER_VILLAGE_PROP_SIZING } from "../../src/game/propSizing.ts";
import { TILES, TILE_INDEX } from "../../src/game/Tiles.ts";
import type { MapData } from "../../src/game/Maps.ts";

const CLOVER = cloverVillageJson as unknown as MapData;
const VALLEY = happyValleyJson as unknown as MapData;

const cloverPlan = buildTerrainPlan(
  CLOVER,
  terrainPlanInput(CLOVER_VILLAGE_TERRAIN, {
    composition: COMPOSITION_BY_ZONE[CLOVER.id] ?? COMPOSITION_DEFAULTS,
    sizing: CLOVER_VILLAGE_PROP_SIZING,
  }),
);
const cloverCoveredCodes = new Set(CLOVER_VILLAGE_TERRAIN.coveredBlockingCodes ?? []);
const cloverArt = blockingTilesNeedingArt(
  CLOVER,
  cloverCoveredCodes,
  cloverPlan.coveredBlockingTiles,
);
const cloverKeys = new Set(cloverArt.map((tile) => `${tile.x},${tile.y}`));

function isSolid(code: string): boolean {
  const index = TILE_INDEX[code];
  return index !== undefined && TILES[index]?.collides === true;
}

/** Solid tiles in a map, and how many of them authored foliage already covers. */
function countSolid(map: MapData, coveredCodes: ReadonlySet<string>, covered: ReadonlySet<string>) {
  let solid = 0;
  let coveredSolid = 0;
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      const code = map.rows[y]?.[x];
      if (code === undefined || !isSolid(code)) continue;
      solid += 1;
      if (coveredCodes.has(code) && covered.has(`${x},${y}`)) coveredSolid += 1;
    }
  }
  return { solid, coveredSolid };
}

describe("solid tile art", () => {
  it("paints every solid tile that authored art does not cover", () => {
    const { solid, coveredSolid } = countSolid(CLOVER, cloverCoveredCodes, cloverPlan.coveredBlockingTiles);
    // The invariant: solid ⇒ drawn. Nothing else may be skipped.
    expect(cloverArt).toHaveLength(solid - coveredSolid);
    expect(cloverKeys.size).toBe(cloverArt.length);
    expect(coveredSolid).toBeGreaterThan(0);
  });

  it("paints water and walls, which have no 3D art of their own", () => {
    // These are the invisible-but-solid tiles: the pond and the village walls.
    let water = 0;
    let walls = 0;
    for (let y = 0; y < CLOVER.height; y += 1) {
      for (let x = 0; x < CLOVER.width; x += 1) {
        const code = CLOVER.rows[y]?.[x];
        if (code === "~") {
          water += 1;
          expect(cloverKeys.has(`${x},${y}`)).toBe(true);
        } else if (code === "W") {
          walls += 1;
          expect(cloverKeys.has(`${x},${y}`)).toBe(true);
        }
      }
    }
    expect(water).toBeGreaterThan(0);
    expect(walls).toBeGreaterThan(0);
  });

  it("leaves a tree to its canopy when the canopy is actually there", () => {
    for (const tile of cloverArt.filter((entry) => entry.code === "T")) {
      const key = `${tile.x},${tile.y}`;
      expect(cloverPlan.coveredBlockingTiles.has(key)).toBe(false);
      // Only cover-rule exemptions (reserved tiles) may fall through to the
      // plain square, and those are reported rather than silently dropped.
      expect(cloverPlan.uncoveredBlocking.some((t) => t.x === tile.x && t.y === tile.y)).toBe(true);
    }
    // Only the trees the plan itself reports as uncovered keep a square; the
    // rest of the forest mass is authored canopy. Together with the loop above,
    // this pins the painted trees to exactly the reported gaps.
    const uncoveredTrees = cloverPlan.uncoveredBlocking.filter(
      (tile) => CLOVER.rows[tile.y]?.[tile.x] === "T",
    ).length;
    expect(cloverArt.filter((tile) => tile.code === "T")).toHaveLength(uncoveredTrees);
  });

  it("never paints a tile the courier can walk through", () => {
    for (const tile of cloverArt) {
      expect(isSolid(tile.code)).toBe(true);
    }
  });

  it("falls back to painting every solid tile in a zone with no authored cover", () => {
    const valleyPlan = buildTerrainPlan(VALLEY, terrainPlanInput(HAPPY_VALLEY_TERRAIN));
    const noCover = new Set(HAPPY_VALLEY_TERRAIN.coveredBlockingCodes ?? []);
    const valleyArt = blockingTilesNeedingArt(VALLEY, noCover, valleyPlan.coveredBlockingTiles);
    const { solid } = countSolid(VALLEY, noCover, valleyPlan.coveredBlockingTiles);
    expect(valleyArt).toHaveLength(solid);
    expect(solid).toBeGreaterThan(0);
  });
});

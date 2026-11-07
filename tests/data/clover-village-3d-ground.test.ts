import { describe, expect, it } from "vitest";
import {
  CLOVER_CONTEXT_BUILDINGS,
  CLOVER_MAP,
  buildingPlacement,
  cloverVillageGround,
} from "../../src/prototype/villageContext.ts";

const ground = cloverVillageGround();
const tileKey = (x: number, y: number): string => `${x},${y}`;
const walkableGround = new Set(ground.tiles.map((tile) => tileKey(tile.tileX, tile.tileY)));

function reachableFrom(x: number, y: number): Set<string> {
  const seen = new Set<string>([tileKey(x, y)]);
  const queue: Array<[number, number]> = [[x, y]];
  while (queue.length > 0) {
    const [cx, cy] = queue.shift() as [number, number];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const next = tileKey(cx + dx, cy + dy);
      if (seen.has(next) || !walkableGround.has(next)) continue;
      seen.add(next);
      queue.push([cx + dx, cy + dy]);
    }
  }
  return seen;
}

describe("Clover Village 3D ground", () => {
  it("renders every map P tile exactly once", () => {
    const mapPaths = CLOVER_MAP.rows.flatMap((row, y) =>
      [...row].flatMap((code, x) => (code === "P" ? [`${x},${y}`] : [])),
    );
    const rendered = ground.tiles.map((tile) => tileKey(tile.tileX, tile.tileY));
    expect(rendered.length).toBe(mapPaths.length);
    expect(new Set(rendered).size).toBe(mapPaths.length);
    expect(new Set(rendered)).toEqual(new Set(mapPaths));
    expect(ground.paved.length + ground.paths.length).toBe(mapPaths.length);
  });

  it("keeps the square cobbled and the approaches as roads", () => {
    const paved = new Set(ground.paved.map((tile) => tileKey(tile.tileX, tile.tileY)));
    const paths = new Set(ground.paths.map((tile) => tileKey(tile.tileX, tile.tileY)));
    expect(paved.has(tileKey(37, 30))).toBe(true);
    for (const point of [[37, 74], [17, 29], [54, 27], [57, 39], [37, 23]] as const) {
      expect(paths.has(tileKey(point[0], point[1]))).toBe(true);
    }
  });

  it("connects the spawn to every road end and context door", () => {
    const reachable = reachableFrom(37, 31);
    for (const target of [
      { x: 37, y: 74 },
      { x: 17, y: 29 },
      { x: 54, y: 27 },
      { x: 57, y: 39 },
      { x: 37, y: 23 },
    ]) {
      expect(reachable.has(tileKey(target.x, target.y))).toBe(true);
    }
  });

  it("places context buildings on their verified W footprints with walkable doors", () => {
    for (const building of CLOVER_CONTEXT_BUILDINGS) {
      expect(building.door.x).toBeGreaterThanOrEqual(building.x0);
      expect(building.door.x).toBeLessThanOrEqual(building.x1);
      expect(building.door.y).toBe(building.y1 + 1);
      for (let y = building.y0; y <= building.y1; y += 1) {
        for (let x = building.x0; x <= building.x1; x += 1) {
          expect(CLOVER_MAP.rows[y]?.[x]).toBe("W");
        }
      }
      expect(walkableGround.has(tileKey(building.door.x, building.door.y))).toBe(true);
    }
  });

  it("parks authored GLBs on the verified plots, front wall at the door row", () => {
    const models = new Set<string>();
    for (const building of CLOVER_CONTEXT_BUILDINGS) {
      expect(building.model, building.id).toMatch(/^\/experimental\/.+\.glb$/);
      expect(models.has(building.model), building.model).toBe(false);
      models.add(building.model);
      expect(building.modelScale, building.id).toBeGreaterThan(0);
      expect(building.frontOffset, building.id).toBeGreaterThan(0);
      expect(building.setback, building.id).toBeGreaterThanOrEqual(0);
      expect(building.setback, building.id).toBeLessThan(1);

      const placement = buildingPlacement(building);
      const footprintWidth = building.x1 - building.x0 + 1;
      expect(placement.x, building.id).toBe(building.x0 + footprintWidth / 2);
      expect(placement.scale, building.id).toBe(building.modelScale);
      expect(placement.yaw, building.id).toBeCloseTo(Math.PI);
      const frontRow = building.y1 + 1 - building.setback;
      expect(placement.z + building.frontOffset * building.modelScale, building.id)
        .toBeCloseTo(frontRow);
      expect(frontRow, building.id).toBeLessThanOrEqual(building.y1 + 1 + 0.001);
    }
  });
});

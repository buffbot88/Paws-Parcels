/**
 * Solid tiles that get their own 3D treatment.
 *
 * Collision comes from the tile map, so a `~` or a `W` is solid whatever the
 * world draws. The flat tileset square was a stopgap that made those tiles
 * visible; this module says which tiles now have real geometry instead:
 *
 *   - water gets an animated surface (`render3d/water3d.ts`);
 *   - a wall gets a wall block (`render3d/walls3d.ts`) — unless it lies inside an
 *     authored building footprint, where the building model already stands. A
 *     block there would be a plinth poking out of the building's own walls.
 *
 * Anything not handled here (an uncovered forest tile) still falls back to the
 * plain square, so `solid ⇒ visible` holds either way.
 *
 * Pure — no Phaser, no three — so the decisions are testable in node.
 */
import type { MapData } from "./Maps.ts";

/** A tile coordinate. */
export interface TilePoint {
  readonly x: number;
  readonly y: number;
}

/** An inclusive rectangle of tiles. */
export interface TileRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** The tile catalog's code for water. */
const WATER_CODE = "~";
/** The tile catalog's code for a wall (buildings are built on these). */
const WALL_CODE = "W";

function tilesOfCode(map: MapData, code: string): TilePoint[] {
  const tiles: TilePoint[] = [];
  for (let y = 0; y < map.height; y += 1) {
    const row = map.rows[y];
    if (row === undefined) continue;
    for (let x = 0; x < map.width; x += 1) {
      if (row[x] === code) tiles.push({ x, y });
    }
  }
  return tiles;
}

/** Every water tile in a zone, in row-major order. */
export function waterTiles(map: MapData): TilePoint[] {
  return tilesOfCode(map, WATER_CODE);
}

/** Whether a tile lies inside an inclusive rectangle. */
export function containsTile(rect: TileRect, x: number, y: number): boolean {
  return x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1;
}

/**
 * Wall tiles that need geometry build on them.
 *
 * `buildingFootprints` is the set of rectangles whose floor a loaded building
 * model already covers. Passing none (the billboard fallback, or a zone with no
 * authored buildings) walls every wall tile instead.
 */
export function wallTiles(
  map: MapData,
  buildingFootprints: readonly TileRect[] = [],
): TilePoint[] {
  return tilesOfCode(map, WALL_CODE).filter(
    (tile) => !buildingFootprints.some((rect) => containsTile(rect, tile.x, tile.y)),
  );
}

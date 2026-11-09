/**
 * Which solid tiles still need a painted surface.
 *
 * Collision does not follow the art: the tile map blocks every `W`, `~` and `T`
 * tile whatever the renderer draws. The 2D world used to paint each blocking
 * tile's square itself, which is what made a wall look solid and a pond look
 * like water. The shipped world hides the sprite camera, so that square only
 * exists if the 3D zone builder paints it — without this rule the pond and all
 * the wall tiles were solid, invisible ground.
 *
 * The rule is the old per-tile visibility rule, kept in one place so the
 * collision layer, the 3D builder and the audit cannot drift: a blocking tile
 * needs art unless a zone both suppresses its code (`coveredBlockingCodes`) *and*
 * actually has authored art over this particular tile. Suppression is per code
 * because forest mass replaces the square; coverage is per tile because the
 * cover rule deliberately leaves reserved tiles bare.
 *
 * Pure — no Phaser — so the tile decision is testable without a browser.
 */
import { TILES, TILE_INDEX } from "./Tiles.ts";
import type { MapData } from "./Maps.ts";

/** One solid tile whose surface art no authored layer provides. */
export interface BlockingArtTile {
  readonly x: number;
  readonly y: number;
  readonly code: string;
  /** Frame index into `tileset-main`. */
  readonly index: number;
}

/**
 * The solid tiles a zone has to paint, in row-major order.
 *
 * `coveredCodes` is the zone's `coveredBlockingCodes`; `coveredTiles` is the
 * terrain plan's `coveredBlockingTiles` (`"x,y"` keys) for the same tile map.
 */
export function blockingTilesNeedingArt(
  map: MapData,
  coveredCodes: ReadonlySet<string>,
  coveredTiles: ReadonlySet<string>,
): BlockingArtTile[] {
  const art: BlockingArtTile[] = [];
  for (let y = 0; y < map.height; y += 1) {
    const row = map.rows[y];
    if (row === undefined) continue;
    for (let x = 0; x < map.width; x += 1) {
      const code = row[x];
      if (code === undefined) continue;
      const index = TILE_INDEX[code];
      if (index === undefined) continue;
      const tile = TILES[index];
      if (tile === undefined || !tile.collides) continue;
      if (coveredCodes.has(code) && coveredTiles.has(`${x},${y}`)) continue;
      art.push({ x, y, code, index });
    }
  }
  return art;
}

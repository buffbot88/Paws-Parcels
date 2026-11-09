/**
 * Walls, as real geometry instead of a flat tile square.
 *
 * Every `W` tile outside a building footprint was solid ground with nothing over
 * it: the tile square was its only art, and the 3D world never painted it. Here
 * each those tiles gets a low stone block — a textured top plus only the side
 * faces that are actually exposed — merged into one geometry for the zone.
 *
 * Height is deliberately modest (a garden wall, not a building): these tiles are
 * the village's small unfurnished structures, and the authored buildings are GLBs
 * standing on their own footprints, not wall blocks.
 */
import * as THREE from "three";
import { TILE_SIZE } from "../game/tileGrid.ts";
import { TILE_INDEX } from "../game/Tiles.ts";
import { TextureKeys } from "../game/GameConstants.ts";
import { buildQuadGeometry, FLAT_PITCH, type QuadSpec } from "./geometry3d.ts";
import { frameUvRect, type Texture3DCache } from "./texture3d.ts";
import type { TilePoint } from "../game/solidTiles.ts";

/** Top of a wall block, in tiles. Low enough to read as a wall from this camera. */
export const WALL_HEIGHT_TILES = 0.6;

/** Sun-facing sides keep the tile's colour; the far sides sit back in shade. */
const SIDE_SHADE: readonly [number, number, number, number] = [0.7, 0.74, 0.76, 1];
const DARK_SHADE: readonly [number, number, number, number] = [0.52, 0.57, 0.62, 1];

/** A built set of wall blocks: add the group, free it. */
export interface WallBlocks {
  readonly group: THREE.Group;
  dispose(): void;
}

/** Build wall blocks for the given tiles, or null when there is nothing to draw. */
export function buildWallBlocks(
  tiles: readonly TilePoint[],
  cache: Texture3DCache,
): WallBlocks | null {
  if (tiles.length === 0) return null;
  const texture = cache.get(TextureKeys.TilesetMain);
  const sheet = cache.size(TextureKeys.TilesetMain);
  if (texture === null || sheet === null || sheet.width <= 0 || sheet.height <= 0) return null;

  // The wall tile's own art, cropped out of the tileset sheet.
  const columns = Math.max(1, Math.floor(sheet.width / TILE_SIZE));
  const index = TILE_INDEX.W ?? 3;
  const uv = frameUvRect({
    cutX: (index % columns) * TILE_SIZE,
    cutY: Math.floor(index / columns) * TILE_SIZE,
    cutWidth: TILE_SIZE,
    cutHeight: TILE_SIZE,
    source: sheet,
  });

  const present = new Set(tiles.map((tile) => `${tile.x},${tile.y}`));
  const quads: QuadSpec[] = [];
  const height = WALL_HEIGHT_TILES;
  for (const tile of tiles) {
    const centreX = tile.x + 0.5;
    const centreZ = tile.y + 0.5;
    // Top face: the wall's visible cap, textured like the tile itself.
    quads.push({
      x: centreX,
      y: height,
      z: centreZ,
      width: 1,
      height: 1,
      pitch: FLAT_PITCH,
      uv,
    });
    // Side faces, only where the neighbouring tile is not also a wall: an
    // enclosed face is never seen and would only cost fill.
    const faces = [
      { dx: 0, dy: -1, yaw: Math.PI, x: centreX, z: centreZ - 0.5, rgba: SIDE_SHADE },
      { dx: 0, dy: 1, yaw: 0, x: centreX, z: centreZ + 0.5, rgba: SIDE_SHADE },
      { dx: -1, dy: 0, yaw: -Math.PI / 2, x: centreX - 0.5, z: centreZ, rgba: DARK_SHADE },
      { dx: 1, dy: 0, yaw: Math.PI / 2, x: centreX + 0.5, z: centreZ, rgba: SIDE_SHADE },
    ] as const;
    for (const face of faces) {
      if (present.has(`${tile.x + face.dx},${tile.y + face.dy}`)) continue;
      quads.push({
        x: face.x,
        y: height / 2,
        z: face.z,
        width: 1,
        height,
        yaw: face.yaw,
        uv,
        rgba: face.rgba,
      });
    }
  }

  const geometry = buildQuadGeometry(quads);
  const material = new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, toneMapped: false });
  const group = new THREE.Group();
  group.name = "wall-blocks";
  group.add(new THREE.Mesh(geometry, material));

  return {
    group,
    dispose(): void {
      geometry.dispose();
      material.dispose();
      group.clear();
    },
  };
}

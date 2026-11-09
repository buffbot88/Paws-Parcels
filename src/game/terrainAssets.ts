/**
 * Terrain materials, and the single conversion into `buildTerrainPlan`.
 *
 * The authored ground is drawn by the 3D zone builder (`render3d/zone3d.ts`);
 * this module keeps the per-zone description both it and the tilemap read, so
 * collision and the visible surface cannot disagree about a tile. The old 2D
 * surface renderer is retired with the rest of the sprite world.
 */
// From `tileGrid.ts`, not `GameConfig.ts`: the latter imports Phaser, which would
// make this module (and `terrainPlanInput`) unimportable from the node tests.
import { TILE_SIZE } from "./tileGrid.ts";
import { buildTerrainPlan, type FringeEdge } from "./terrainSurface.ts";
import type { ReservedTile, ZoneComposition } from "./terrainComposition.ts";

/** Boundary-side keys of the grass fringe kit. */
export type FringeMaterials = Readonly<Record<FringeEdge, readonly string[]>>;

/**
 * Everything `buildTerrainPlan` needs from a zone's materials and options.
 *
 * Exported so the scene can build the very same plan for the tilemap pass
 * without repeating the wiring — one plan, one answer.
 */
export function terrainPlanInput(
  materials: TerrainMaterials,
  options: {
    reserved?: readonly ReservedTile[];
    composition?: ZoneComposition;
    sizing?: Readonly<Record<string, { w: number; h: number }>>;
  } = {},
): Parameters<typeof buildTerrainPlan>[1] {
  const foliageSizes = (materials.foliage ?? []).map((key) => {
    const spec = options.sizing?.[key];
    if (spec === undefined) return { tiles: 0, widthTiles: 0 };
    return { tiles: spec.h / TILE_SIZE, widthTiles: spec.w / TILE_SIZE };
  });
  return {
    foliage: foliageSizes.length > 0 ? foliageSizes : undefined,
    foliageVariants: materials.foliage?.length ?? 1,
    reserved: options.reserved ?? [],
    composition: options.composition,
    coveredBlockingCodes: materials.coveredBlockingCodes,
  };
}

export interface TerrainMaterials {
  /** Opaque continuous ground surface, drawn under everything else. */
  base: string;
  /**
   * Grass island shape scattered over the base (from the same art family), and
   * the clump that rounds the seam's inside corners.
   */
  patch?: string;
  /** Road fill. Must be a centre/fill tile — see `road_5` below. */
  path: string;
  /** Paved plaza surface; falls back to `path` when a zone has none. */
  plaza?: string;
  /** Grass fringes per boundary side, two variants each. */
  fringes?: FringeMaterials;
  /** Forest cover variants for the blocking `T` mass. */
  foliage?: readonly string[];
  /**
   * Blocking tile codes whose visible art is now supplied by authored layers,
   * so the procedural tile map must stop painting its flat square over them.
   * Collision is unaffected — it stays authoritative in the ASCII map.
   */
  coveredBlockingCodes?: readonly string[];
}

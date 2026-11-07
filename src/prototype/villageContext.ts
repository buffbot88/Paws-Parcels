/**
 * Prototype-only context data for the 3D Clover Village review stage.
 *
 * The ground is not authored here: `buildTerrainPlan` classifies the shipped
 * map's `P` tiles with the same rule the game renderer uses, so the prototype
 * cannot invent a route the map does not have. The three shop frontages are
 * authored Ultima3D GLBs placed at the generator's verified `W` footprints.
 */
import villageMap from "../data/maps/clover-village.json" with { type: "json" };
import { buildTerrainPlan } from "../game/terrainSurface.ts";
import type { MapData } from "../game/Maps.ts";

export const CLOVER_MAP = villageMap as unknown as MapData;

export interface GroundTile {
  readonly tileX: number;
  readonly tileY: number;
  readonly quarterTurns: number;
}

export interface CloverGround {
  /** Dense `P` core: the square's cobble. */
  readonly paved: readonly GroundTile[];
  /** `P` corridors: roads and porches, rendered as packed dirt. */
  readonly paths: readonly GroundTile[];
  /** Every rendered walkable ground tile, for reachability checks. */
  readonly tiles: readonly GroundTile[];
}

/**
 * The map's own ground surface, using the shipped planner's parking rule.
 * `buildTerrainPlan` also plans foliage, but only its `paved` / `paths` arrays
 * are consumed here; no prototype-specific paving rule exists.
 */
export function cloverVillageGround(): CloverGround {
  const plan = buildTerrainPlan(CLOVER_MAP);
  const paved = plan.paved.map(toGroundTile);
  const paths = plan.paths.map(toGroundTile);
  return { paved, paths, tiles: [...paved, ...paths] };
}

function toGroundTile(tile: {
  tileX: number;
  tileY: number;
  quarterTurns: number;
}): GroundTile {
  return { tileX: tile.tileX, tileY: tile.tileY, quarterTurns: tile.quarterTurns };
}

export interface ContextBuilding {
  readonly id: "cafe" | "research-shop" | "florist";
  readonly name: string;
  /** Authored GLB, authored 1 unit = 1 tile with its front toward recipe +Y. */
  readonly model: string;
  /** Uniform scale that fits the authored model inside the verified footprint. */
  readonly modelScale: number;
  /** Local +Y distance from the model origin to its authored front wall. */
  readonly frontOffset: number;
  /** Gap between the front wall and the footprint's door row. */
  readonly setback: number;
  /** Inclusive map footprint, matching scripts/generate-clover-village.mjs. */
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** Walkable tile immediately in front of the door. */
  readonly door: { readonly x: number; readonly y: number };
}

export interface BuildingPlacement {
  /** World-space centre of the model origin. */
  readonly x: number;
  readonly z: number;
  readonly scale: number;
  /** Half turn: recipe +Y front becomes world +Z, facing the plaza. */
  readonly yaw: number;
}

/**
 * Authored frontages at the generator's real footprints, never relocated for
 * framing. The café GLB is authored larger than its five-by-four plot, so it
 * is scaled to the plot depth; the other two are authored at plot scale.
 */
export const CLOVER_CONTEXT_BUILDINGS: readonly ContextBuilding[] = [
  {
    id: "cafe",
    name: "Café Biscuit",
    model: "/experimental/cafe_biscuit.glb",
    modelScale: 0.59,
    frontOffset: 3.63,
    setback: 0,
    x0: 15,
    y0: 25,
    x1: 19,
    y1: 28,
    door: { x: 17, y: 29 },
  },
  {
    id: "research-shop",
    name: "Research Shop",
    model: "/experimental/research_shop.glb",
    modelScale: 1,
    frontOffset: 2.2,
    setback: 0.2,
    x0: 51,
    y0: 22,
    x1: 56,
    y1: 26,
    door: { x: 54, y: 27 },
  },
  {
    id: "florist",
    name: "Maple's Florist",
    model: "/experimental/florist_shop.glb",
    modelScale: 1,
    frontOffset: 1.7,
    setback: 0.2,
    x0: 55,
    y0: 35,
    x1: 59,
    y1: 38,
    door: { x: 57, y: 39 },
  },
];

/** Park an authored shop on its verified footprint, front wall at the door row. */
export function buildingPlacement(building: ContextBuilding): BuildingPlacement {
  const tilesWide = building.x1 - building.x0 + 1;
  return {
    x: building.x0 + tilesWide / 2,
    z: building.y1 + 1 - building.setback - building.frontOffset * building.modelScale,
    scale: building.modelScale,
    yaw: Math.PI,
  };
}

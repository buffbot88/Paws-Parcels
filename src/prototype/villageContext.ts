/**
 * Prototype-only context data for the 3D Clover Village review stage.
 *
 * The ground is not authored here: `buildTerrainPlan` classifies the shipped
 * map's `P` tiles with the same rule the game renderer uses, so the prototype
 * cannot invent a route the map does not have. The buildings are context-only
 * massing at the generator's verified footprints; they are not shipped art.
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
  readonly sign: string;
  /** Inclusive map footprint, matching scripts/generate-clover-village.mjs. */
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** Walkable tile immediately in front of the door. */
  readonly door: { readonly x: number; readonly y: number };
  readonly wallColor: number;
  readonly roofColor: number;
  readonly trimColor: number;
  readonly awningColor: number;
  readonly doorColor: number;
}

/** Context-only frontages at the generator's real footprints, never relocated for framing. */
export const CLOVER_CONTEXT_BUILDINGS: readonly ContextBuilding[] = [
  {
    id: "cafe",
    name: "Café Biscuit",
    sign: "CAFÉ BISCUIT",
    x0: 15,
    y0: 25,
    x1: 19,
    y1: 28,
    door: { x: 17, y: 29 },
    wallColor: 0xe8d7b7,
    roofColor: 0xa8583c,
    trimColor: 0x6b4a34,
    awningColor: 0xc9918e,
    doorColor: 0x543b2b,
  },
  {
    id: "research-shop",
    name: "Research Shop",
    sign: "RESEARCH SHOP",
    x0: 51,
    y0: 22,
    x1: 56,
    y1: 26,
    door: { x: 54, y: 27 },
    wallColor: 0xd9c9a7,
    roofColor: 0x4d6a57,
    trimColor: 0x5b4432,
    awningColor: 0x89a890,
    doorColor: 0x4c3928,
  },
  {
    id: "florist",
    name: "Maple's Florist",
    sign: "FLORIST",
    x0: 55,
    y0: 35,
    x1: 59,
    y1: 38,
    door: { x: 57, y: 39 },
    wallColor: 0xf0dfd1,
    roofColor: 0x7c5b78,
    trimColor: 0x6a4b3c,
    awningColor: 0xd9a6ae,
    doorColor: 0x583d31,
  },
];

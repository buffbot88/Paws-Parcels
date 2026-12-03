/**
 * Authored GLB placements for the shipped Clover Village 3D world.
 *
 * These are the approved hero assets from `design/assets/clover-village-3d-manifest.json`.
 * The coordinates are intentionally pure data so the node test suite can pin the
 * positions without a browser or three.js. `src/render3d/cloverVillageGlb.ts` is
 * the loader/renderer; this module answers only where each asset stands.
 *
 * The 2D cutout renderer keeps its own placements in `cloverVillagePlacements.ts`.
 * When the GLBs load, `isReplacedByCloverGlb` names the cutouts they supersede so
 * the two layers never draw the same building twice.
 */
import { CloverVillageTextureKeys } from "./cloverVillagePlacements.ts";

export type CloverGlbKind = "building" | "garden" | "furnishing" | "prop";

/** A building's map footprint, in tiles, inclusive of both edges. */
export interface CloverGlbFootprint {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface CloverGlbPlacement {
  readonly id: string;
  readonly model: string;
  readonly x: number;
  readonly z: number;
  readonly scale: number;
  readonly yaw: number;
  readonly kind: CloverGlbKind;
  /**
   * The solid (`W`) tiles this building stands on.
   *
   * The zone builder reads it so it never raises a wall block under a building
   * whose model already covers the floor.
   */
  readonly footprint?: CloverGlbFootprint;
}

/** Garden centre shared by the kerb, planting and statue, in world units. */
export const CLOVER_GARDEN_BED = { x: 37.5, z: 27.7, radius: 3.0 } as const;

/** The bench model; any GLB using it supersedes a bench cutout on the same spot. */
const BENCH_MODEL = "/experimental/bench_clover.glb";

/**
 * Yaw that turns a bench's seat toward the statue.
 *
 * The ring pair already follows this rule (its yaw is the bearing from the bed),
 * so a plaza-edge bench faces the garden instead of the road.
 */
function facingTheBed(x: number, z: number): number {
  return Math.atan2(x - CLOVER_GARDEN_BED.x, z - CLOVER_GARDEN_BED.z);
}

const BENCH_BEARING = Math.PI / 4;
const BENCH_RADIUS = 3.85;
/** Lamp stands just behind the bench back, on the same bearing. */
const LANTERN_OFFSET = 0.85;
const PORCH_LANTERNS = [
  { x: 35.55, z: 23.05 },
  { x: 39.45, z: 23.05 },
] as const;

function onBedRadius(radius: number, bearing: number): { x: number; z: number } {
  return {
    x: CLOVER_GARDEN_BED.x + Math.sin(bearing) * radius,
    z: CLOVER_GARDEN_BED.z + Math.cos(bearing) * radius,
  };
}

function mirrorAcrossSouth(point: { x: number; z: number }): { x: number; z: number } {
  return { x: CLOVER_GARDEN_BED.x * 2 - point.x, z: point.z };
}

const SE_BENCH = { ...onBedRadius(BENCH_RADIUS, BENCH_BEARING), yaw: BENCH_BEARING };
const NW_BENCH = { ...mirrorAcrossSouth(SE_BENCH), yaw: -BENCH_BEARING };
const SE_LANTERN = {
  x: SE_BENCH.x + Math.sin(BENCH_BEARING) * LANTERN_OFFSET,
  z: SE_BENCH.z + Math.cos(BENCH_BEARING) * LANTERN_OFFSET,
};
const NW_LANTERN = mirrorAcrossSouth(SE_LANTERN);

/**
 * The Post Office GLB's authored root is 1 unit = 1 tile. Its footprint is
 * x33–41 / y15–22 and the +0.325 z offset centres its 8.15-unit depth on that
 * footprint, exactly as the approved prototype places it.
 */
const POST_OFFICE = {
  x: 37.5,
  z: 18.5 + 0.325,
  scale: 1,
  yaw: Math.PI,
} as const;

/**
 * The three context shops use `buildingPlacement()` in the prototype: their
 * front wall sits one setback behind the footprint's door row. The values below
 * are the resulting world transforms recorded in the 3D manifest.
 */
const SHOP_PLACEMENTS = {
  cafe: { x: 17.5, z: 26.8583, scale: 0.59, yaw: Math.PI },
  research: { x: 54, z: 24.6, scale: 1, yaw: Math.PI },
  florist: { x: 57.5, z: 37.1, scale: 1, yaw: Math.PI },
} as const;

export const CLOVER_VILLAGE_GLB_PLACEMENTS: readonly CloverGlbPlacement[] = [
  {
    id: "post-office",
    model: "/experimental/clover_post_office_v4.glb",
    ...POST_OFFICE,
    kind: "building",
    footprint: { x0: 33, y0: 15, x1: 41, y1: 22 },
  },
  {
    id: "cafe-biscuit",
    model: "/experimental/cafe_biscuit.glb",
    ...SHOP_PLACEMENTS.cafe,
    kind: "building",
    footprint: { x0: 15, y0: 25, x1: 19, y1: 28 },
  },
  {
    id: "research-shop",
    model: "/experimental/research_shop.glb",
    ...SHOP_PLACEMENTS.research,
    kind: "building",
    footprint: { x0: 51, y0: 22, x1: 56, y1: 26 },
  },
  {
    id: "florist",
    model: "/experimental/florist_shop.glb",
    ...SHOP_PLACEMENTS.florist,
    kind: "building",
    footprint: { x0: 55, y0: 35, x1: 59, y1: 38 },
  },
  {
    id: "garden-edging",
    model: "/experimental/garden_edging_ring.glb",
    x: CLOVER_GARDEN_BED.x,
    z: CLOVER_GARDEN_BED.z,
    scale: 1,
    yaw: 0,
    kind: "garden",
  },
  {
    id: "garden-planting",
    model: "/experimental/garden_bed_planting.glb",
    x: CLOVER_GARDEN_BED.x,
    z: CLOVER_GARDEN_BED.z,
    scale: 1,
    yaw: 0,
    kind: "garden",
  },
  {
    id: "courier-statue",
    model: "/experimental/courier_statue.glb",
    x: CLOVER_GARDEN_BED.x,
    z: CLOVER_GARDEN_BED.z,
    scale: 1,
    // The statue is authored facing the play camera: the ribboned parcel is
    // held forward. Keep the approved zero rotation.
    yaw: 0,
    kind: "garden",
  },
  {
    id: "bench-south-east",
    model: BENCH_MODEL,
    x: SE_BENCH.x,
    z: SE_BENCH.z,
    scale: 1,
    yaw: SE_BENCH.yaw,
    kind: "furnishing",
  },
  {
    id: "bench-south-west",
    model: BENCH_MODEL,
    x: NW_BENCH.x,
    z: NW_BENCH.z,
    scale: 1,
    yaw: NW_BENCH.yaw,
    kind: "furnishing",
  },
  {
    id: "bench-plaza-west",
    model: BENCH_MODEL,
    // The plaza's south-edge pair, promoted from 2D cutouts to the ring's model.
    // Each stands exactly on its cutout's base line: the cutout keeps supplying
    // collision, the model supplies the art (`isReplacedByCloverGlb`).
    x: 32.2,
    z: 33.6,
    scale: 1,
    yaw: facingTheBed(32.2, 33.6),
    kind: "furnishing",
  },
  {
    id: "bench-plaza-east",
    model: BENCH_MODEL,
    x: 40.2,
    z: 33.4,
    scale: 1,
    yaw: facingTheBed(40.2, 33.4),
    kind: "furnishing",
  },
  {
    id: "lantern-south-east",
    model: "/experimental/lantern_post_clover.glb",
    x: SE_LANTERN.x,
    z: SE_LANTERN.z,
    scale: 1,
    yaw: 0,
    kind: "furnishing",
  },
  {
    id: "lantern-south-west",
    model: "/experimental/lantern_post_clover.glb",
    x: NW_LANTERN.x,
    z: NW_LANTERN.z,
    scale: 1,
    yaw: 0,
    kind: "furnishing",
  },
  {
    id: "lantern-porch-west",
    model: "/experimental/lantern_post_clover.glb",
    x: PORCH_LANTERNS[0].x,
    z: PORCH_LANTERNS[0].z,
    scale: 1,
    yaw: 0,
    kind: "furnishing",
  },
  {
    id: "lantern-porch-east",
    model: "/experimental/lantern_post_clover.glb",
    x: PORCH_LANTERNS[1].x,
    z: PORCH_LANTERNS[1].z,
    scale: 1,
    yaw: 0,
    kind: "furnishing",
  },
  {
    id: "mailbox",
    model: "/experimental/clover_mailbox.glb",
    // The authored mailbox is 1.66 units tall; the 2D prop is 1.1 tiles. It
    // stands on the Post Office's west shoulder, against the wall: postal
    // dressing is frontage (composition §7.6), and out on the plaza its
    // footprint shut the garden's west approach.
    x: 32.3,
    z: 22.9,
    scale: 1.1 / 1.66,
    yaw: Math.PI,
    kind: "prop",
  },
];

/**
 * The footprints of the buildings that actually ship, for the zone builder.
 *
 * Only buildings carry one: a bench or a lantern stands on ground the terrain
 * already draws, so it has no floor to cover.
 */
export const CLOVER_VILLAGE_BUILDING_FOOTPRINTS: readonly CloverGlbFootprint[] =
  CLOVER_VILLAGE_GLB_PLACEMENTS.flatMap((placement) =>
    placement.footprint === undefined ? [] : [placement.footprint],
  );

/** Cutouts that the authored hero models replace outright. */
const REPLACED_TEXTURES: ReadonlySet<string> = new Set([
  CloverVillageTextureKeys.postOffice,
  CloverVillageTextureKeys.postOfficeSign,
  CloverVillageTextureKeys.cafe,
  CloverVillageTextureKeys.cafeSign,
  CloverVillageTextureKeys.cafeFront,
  CloverVillageTextureKeys.shop,
  CloverVillageTextureKeys.researchSign,
  CloverVillageTextureKeys.florist,
  CloverVillageTextureKeys.floristSign,
  CloverVillageTextureKeys.mailbox,
  CloverVillageTextureKeys.flowerFront,
]);

/**
 * The four old plaza lamps around the square; route lamps stay.
 *
 * The plaza lamp cutouts are gone from the placements, so this only guards a
 * future re-add: it suppresses *art*, never collision (`propCollision.ts` reads
 * the placements directly). That mismatch is what left four invisible lamp walls
 * across the spawn row and the apron row until the cutouts were deleted.
 */
const REPLACE_LAMP_RADIUS = 9;

/**
 * Whether a 2D set piece is superseded by a loaded GLB.
 *
 * Only call this when the GLBs actually loaded. If a model is unavailable the
 * caller keeps every cutout, so a partial load can never leave a missing hero.
 */
export function isReplacedByCloverGlb(piece: {
  readonly texture: string;
  readonly tileX: number;
  readonly baseTileY: number;
}): boolean {
  if (REPLACED_TEXTURES.has(piece.texture)) return true;
  const distance = Math.hypot(
    piece.tileX - CLOVER_GARDEN_BED.x,
    piece.baseTileY - CLOVER_GARDEN_BED.z,
  );
  // A bench cutout is superseded only once a bench GLB stands on the same spot:
  // the model draws and the cutout keeps supplying the collision. Deriving this
  // from the placements instead of a hand-kept list is what keeps art and blocking
  // together — the old list silently hid the east square bench while its contact
  // strip still blocked x39-40 at rows 32-33.
  if (piece.texture === CloverVillageTextureKeys.bench) {
    return CLOVER_VILLAGE_GLB_PLACEMENTS.some(
      (placement) =>
        placement.model === BENCH_MODEL &&
        Math.hypot(piece.tileX - placement.x, piece.baseTileY - placement.z) < 0.75,
    );
  }
  if (piece.texture === CloverVillageTextureKeys.lampPost) {
    return distance <= REPLACE_LAMP_RADIUS;
  }
  return false;
}

/**
 * Map-derived environment dressing for the 3D Clover Village prototype.
 *
 * Everything here is planned from the shipped map, not painted by hand:
 *
 *  - **Trees** come from `buildTerrainPlan`'s own `T`-tile canopy plan, so the
 *    forest edge, interior thickets and entrance framing match the map's
 *    composition instead of forming a second, unrelated scatter.
 *  - **Hedges** follow the `W` building footprints. The road-facing side is
 *    detected from adjacent `P` tiles and left open; the other three sides get
 *    a clipped row one tile out, which gives each plot a garden edge without
 *    walling off its door.
 *  - **Roadside lamps and benches** sit on grass verges selected from the real
 *    path network, spread across distance bands so the south road, the shop
 *    road and the forest road all receive some dressing.
 *
 * Pure and three.js-free so the plan can be asserted in the node test
 * environment. Rendering lives in `plazaStage.ts`.
 */
import type { MapData } from "../game/Maps.ts";
import { buildTerrainPlan, hash01 } from "../game/terrainSurface.ts";
import { CLOVER_MAP } from "./villageContext.ts";

/** Ground codes that can carry a hedge or a roadside prop. */
const GRASS_CODES: ReadonlySet<string> = new Set(["G", "B", "X"]);
/** Ground codes a tree may stand on. `T` is the blocking forest mass. */
const TREE_CODES: ReadonlySet<string> = new Set(["G", "B", "X", "T"]);

/** World-space centre of Courier Square, used only for distance bands. */
const PLAZA = { x: 37.5, z: 28.5 } as const;

/**
 * Height and width the forest plan reserves per tree, in tiles. The palm model
 * is 8.22 x 4.28; the plan keeps the old canopy's width so the line stays a
 * tree line rather than a plantation of touching crowns.
 */
const TREE_HEIGHT_TILES = 8.22;
const TREE_WIDTH_TILES = 6.0;

export interface TreeDressing {
  /** Trunk anchor, world space. */
  readonly x: number;
  readonly z: number;
  readonly scale: number;
  readonly yaw: number;
}

export interface HedgeDressing {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
}

export interface RoadsideDressing {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  /** The path tile the prop dresses, kept for tests and inspection. */
  readonly pathX: number;
  readonly pathY: number;
}

export interface VillageDressingPlan {
  readonly trees: readonly TreeDressing[];
  readonly hedges: readonly HedgeDressing[];
  readonly lamps: readonly RoadsideDressing[];
  readonly benches: readonly RoadsideDressing[];
}

interface Footprint {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface VergeSite {
  readonly x: number;
  readonly z: number;
  readonly pathX: number;
  readonly pathY: number;
  /** Dominant compass arm of the path tile around the square. */
  readonly arm: "n" | "s" | "e" | "w";
  /** Distance from the square's centre, in tiles. */
  readonly distance: number;
  readonly roll: number;
}

function codeAt(map: MapData, x: number, y: number): string | null {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return null;
  return map.rows[y]?.[x] ?? null;
}

function grassAt(map: MapData, x: number, y: number): boolean {
  const code = codeAt(map, x, y);
  return code !== null && GRASS_CODES.has(code);
}

/** Contiguous `W` footprints, including the two background cottages. */
function buildingFootprints(map: MapData): Footprint[] {
  const seen = new Set<string>();
  const footprints: Footprint[] = [];
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      if (codeAt(map, x, y) !== "W" || seen.has(`${x},${y}`)) continue;
      const queue: Array<[number, number]> = [[x, y]];
      seen.add(`${x},${y}`);
      const tiles: Array<[number, number]> = [];
      while (queue.length > 0) {
        const [cx, cy] = queue.pop() as [number, number];
        tiles.push([cx, cy]);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          const key = `${nx},${ny}`;
          if (seen.has(key) || codeAt(map, nx, ny) !== "W") continue;
          seen.add(key);
          queue.push([nx, ny]);
        }
      }
      if (tiles.length < 6) continue;
      const xs = tiles.map((tile) => tile[0]);
      const ys = tiles.map((tile) => tile[1]);
      footprints.push({
        x0: Math.min(...xs),
        y0: Math.min(...ys),
        x1: Math.max(...xs),
        y1: Math.max(...ys),
      });
    }
  }
  return footprints;
}

type Side = "n" | "s" | "e" | "w";

/** Counts how much pavement touches each face, so the entrance can be detected. */
function sidePavement(map: MapData, footprint: Footprint): Record<Side, number> {
  const counts: Record<Side, number> = { n: 0, s: 0, e: 0, w: 0 };
  for (let x = footprint.x0; x <= footprint.x1; x += 1) {
    if (codeAt(map, x, footprint.y0 - 1) === "P") counts.n += 1;
    if (codeAt(map, x, footprint.y1 + 1) === "P") counts.s += 1;
  }
  for (let y = footprint.y0; y <= footprint.y1; y += 1) {
    if (codeAt(map, footprint.x0 - 1, y) === "P") counts.w += 1;
    if (codeAt(map, footprint.x1 + 1, y) === "P") counts.e += 1;
  }
  return counts;
}

/**
 * A hedge row one tile outside a building's walls.
 *
 * The face with the most adjacent pavement is the frontage, so it is skipped:
 * a hedge across a shop door would be a visual and gameplay obstacle. Interior
 * corner tiles are skipped too, which keeps the row from poking through the
 * neighbouring wall's line.
 */
function hedgeRows(map: MapData, footprints: readonly Footprint[]): HedgeDressing[] {
  const hedges: HedgeDressing[] = [];
  for (const footprint of footprints) {
    const counts = sidePavement(map, footprint);
    const front = (Object.keys(counts) as Side[]).reduce((best, side) =>
      counts[side] > counts[best] ? side : best,
    );
    for (const side of ["n", "s", "e", "w"] as const) {
      if (side === front) continue;
      const alongX = side === "n" || side === "s";
      const from = alongX ? footprint.x0 + 1 : footprint.y0 + 1;
      const to = alongX ? footprint.x1 - 1 : footprint.y1 - 1;
      for (let along = from; along <= to; along += 1) {
        const targetX =
          side === "w" ? footprint.x0 - 1 : side === "e" ? footprint.x1 + 1 : along;
        const targetY =
          side === "n" ? footprint.y0 - 1 : side === "s" ? footprint.y1 + 1 : along;
        if (!grassAt(map, targetX, targetY)) continue;
        const roll = hash01(targetX, targetY, 0x51a7 + side.charCodeAt(0));
        hedges.push({
          x:
            side === "w"
              ? footprint.x0 - 0.38
              : side === "e"
                ? footprint.x1 + 1.38
                : along + 0.5,
          z:
            side === "n"
              ? footprint.y0 - 0.38
              : side === "s"
                ? footprint.y1 + 1.38
                : along + 0.5,
          yaw: alongX ? 0 : Math.PI / 2,
          scaleX: 1.02 + roll * 0.12,
          scaleY: 0.86 + roll * 0.16,
          scaleZ: 0.45 + roll * 0.08,
        });
      }
    }
  }
  return hedges;
}

/** Distance from the square's centre, for spreading roadside props outward. */
function distanceFromPlaza(x: number, y: number): number {
  return Math.hypot(x + 0.5 - PLAZA.x, y + 0.5 - PLAZA.z);
}

/** Is any tile within `radius` of (x, y) a wall? */
function nearWall(map: MapData, x: number, y: number, radius: number): boolean {
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      if (codeAt(map, x + dx, y + dy) === "W") return true;
    }
  }
  return false;
}

/** Grass verges beside the path network, with one entry per side that fits. */
function vergeSites(map: MapData): VergeSite[] {
  const sites: VergeSite[] = [];
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      if (codeAt(map, x, y) !== "P") continue;
      const distance = distanceFromPlaza(x, y);
      if (distance < 12) continue;
      if (nearWall(map, x, y, 2)) continue;
      const dx = x + 0.5 - PLAZA.x;
      const dy = y + 0.5 - PLAZA.z;
      const arm: VergeSite["arm"] = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "e" : "w") : dy > 0 ? "s" : "n";
      for (const [ox, oy] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
        if (!grassAt(map, x + ox, y + oy)) continue;
        sites.push({
          x: x + ox + 0.5,
          z: y + oy + 0.5,
          pathX: x,
          pathY: y,
          arm,
          distance,
          roll: hash01(x, y, 0x2d91 + ox * 5 + oy * 11),
        });
      }
    }
  }
  return sites;
}

const LAMP_BANDS: ReadonlyArray<readonly [number, number]> = [[12, 22], [22, 32], [32, 44], [44, 66]];
const BENCH_BANDS: ReadonlyArray<readonly [number, number]> = [[20, 34], [34, 48], [48, 66]];

function inBand(distance: number, band: readonly [number, number]): boolean {
  return distance >= band[0] && distance < band[1];
}

/** The best-scoring verge in one band, so each road arm gets one stop. */
function bestSite(
  sites: readonly VergeSite[],
  band: readonly [number, number],
  arm?: VergeSite["arm"],
): VergeSite | null {
  let best: VergeSite | null = null;
  for (const site of sites) {
    if (!inBand(site.distance, band)) continue;
    if (arm !== undefined && site.arm !== arm) continue;
    if (best === null || site.roll > best.roll) best = site;
  }
  return best;
}

function roadsidePlan(
  sites: readonly VergeSite[],
  trees: readonly TreeDressing[],
): { lamps: RoadsideDressing[]; benches: RoadsideDressing[] } {
  const lamps: RoadsideDressing[] = [];
  const benches: RoadsideDressing[] = [];
  const farFromTrees = (site: VergeSite, radius: number): boolean =>
    trees.every((tree) => Math.hypot(tree.x - site.x, tree.z - site.z) >= radius);

  // One lamp per distance band on every arm that actually has a verge there.
  for (const band of LAMP_BANDS) {
    for (const arm of ["s", "n", "e", "w"] as const) {
      const site = bestSite(sites, band, arm);
      if (site === null || !farFromTrees(site, 1.6)) continue;
      if (lamps.some((lamp) => Math.hypot(lamp.x - site.x, lamp.z - site.z) < 5)) continue;
      lamps.push({ x: site.x, z: site.z, yaw: 0, pathX: site.pathX, pathY: site.pathY });
    }
  }

  // Benches are sparser and face the path they sit beside. Each band takes the
  // best verge that is clear of a tree, a lamp and the previous bench; the
  // first candidates are often already taken by a lamp in the same band.
  for (const band of BENCH_BANDS) {
    const candidates = sites
      .filter((site) => inBand(site.distance, band))
      .sort((a, b) => b.roll - a.roll);
    for (const site of candidates) {
      if (!farFromTrees(site, 2.4)) continue;
      if (lamps.some((lamp) => Math.hypot(lamp.x - site.x, lamp.z - site.z) < 3.5)) continue;
      if (benches.some((bench) => Math.hypot(bench.x - site.x, bench.z - site.z) < 10)) continue;
      const dx = site.pathX + 0.5 - site.x;
      const dz = site.pathY + 0.5 - site.z;
      benches.push({
        x: site.x,
        z: site.z,
        yaw: Math.atan2(-dx, -dz),
        pathX: site.pathX,
        pathY: site.pathY,
      });
      break;
    }
  }
  return { lamps, benches };
}

/** The full map-derived dressing plan for one village. */
export function buildVillageDressing(map: MapData = CLOVER_MAP): VillageDressingPlan {
  const canopy = buildTerrainPlan(map, {
    foliage: [{ tiles: TREE_HEIGHT_TILES, widthTiles: TREE_WIDTH_TILES }],
    foliageVariants: 1,
  });

  const trees: TreeDressing[] = [];
  for (const piece of canopy.foliage) {
    const code = codeAt(map, piece.tileX, piece.tileY);
    if (code === null || !TREE_CODES.has(code)) continue;
    trees.push({
      x: piece.tileX + 0.5,
      // Sit the trunk just south of the tile centre, so the canopy overhangs
      // the tile's front edge the way the authored trees do.
      z: piece.tileY + 0.62,
      scale: 0.55 + (piece.scale - 0.4) * 2.4 + hash01(piece.tileX, piece.tileY, 0x7e11) * 0.06,
      yaw: hash01(piece.tileX, piece.tileY, 0x4b2f) * Math.PI * 2,
    });
  }

  const hedges = hedgeRows(map, buildingFootprints(map));
  const sites = vergeSites(map);
  const { lamps, benches } = roadsidePlan(sites, trees);

  return { trees, hedges, lamps, benches };
}

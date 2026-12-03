/**
 * Dev-only Post Office garden prototype: the dressing layer for the immediate
 * frontage, composed around the real Post Office hero GLB at the player camera.
 *
 * Ownership split (v4):
 *  - The building GLB owns architecture and fixed facade detail: walls, roof,
 *    gable + envelope emblem, windows and shutters, doors and arch, banners,
 *    lantern heads, flowerboxes, plinth and porch.
 *  - This module owns everything in front of it: paving transitions, beds,
 *    planters, lantern posts, fence and placed parcels.
 * The building's own freestanding bushes, crates, noticeboard and pillar box
 * were removed from the asset so this layer composes the entrance alone.
 *
 * Composition: the plaza is one square around a central garden. The planting
 * lives inside the kerb ring at GARDEN_BED (soil, clover, drifts, tall
 * accents), and the paving and the porch apron stay clear for movement,
 * benches and lanterns. The old frontage crescent beds are gone: they put the
 * flowers beside the garden instead of in it.
 */
import * as THREE from "three";
import { buildPlazaStage, type PlazaStage, type VillageModels } from "./plazaStage.ts";
import type { ContextBuilding } from "./villageContext.ts";

const POST_OFFICE_X = 37.5;
/**
 * Parked focus. At the shipped camera (30° fov, 55° pitch) this keeps the
 * whole facade and the sign in frame while the roof runs off the top edge,
 * and leaves the frontage beds the bottom ~40% of the shot.
 */
const DOOR_Z = 22.5;

/**
 * The central garden bed: the centre and radius the kerb GLB, the planting and
 * the statue all measure from. Tile (37, 27.2) -> world centre is tile + 0.5.
 * Moved south from the first placement so the porch keeps a 2-tile apron.
 */
export const GARDEN_BED = { x: 37.5, z: 27.7, radius: 3.0 } as const;

/**
 * Plaza furnishings around the bed. A bench and a lantern sit on each southern
 * flank, mirrored across the south axis, so the approach to the square reads as
 * a gateway rather than a barricade. One bench GLB and one lantern GLB are
 * repeated for both sides; nothing here is modelled per seat.
 *
 * Bench centres sit 3.85 from the bed centre (outer kerb r 3.0) so the seat
 * front clears the stone by about half a tile, and each bench turns to face the
 * statue. Lanterns stand 4.6 out on the same flank, just past the bench's outer
 * end. The planters sit at the benches' south ends, where they tie the paving
 * into the bed without closing the walk that circles the ring. The north apron
 * and the two-tile throat between porch and garden carry no furnishings.
 */
const BENCH_BEARING = Math.PI / 4;
const BENCH_RADIUS = 3.85;
/** Lamp stands just behind the bench back, on the same bearing, so it lights the seat. */
const LANTERN_OFFSET = 0.85;
/** The pair framing the porch, where the threshold path meets the plaza. */
const PORCH_LANTERNS = [{ x: 35.55, z: 23.05 }, { x: 39.45, z: 23.05 }] as const;

export interface GardenFurnishing {
  readonly x: number;
  readonly z: number;
  /** Yaw that turns a +Y-authored GLB to face inward. */
  readonly yaw: number;
}

function onBedRadius(radius: number, bearing: number): { x: number; z: number } {
  return {
    x: GARDEN_BED.x + Math.sin(bearing) * radius,
    z: GARDEN_BED.z + Math.cos(bearing) * radius,
  };
}

function mirrorAcrossSouth(p: { x: number; z: number }): { x: number; z: number } {
  return { x: GARDEN_BED.x * 2 - p.x, z: p.z };
}

const SE_BENCH = { ...onBedRadius(BENCH_RADIUS, BENCH_BEARING), yaw: BENCH_BEARING };
const SE_LANTERN = {
  x: SE_BENCH.x + Math.sin(BENCH_BEARING) * LANTERN_OFFSET,
  z: SE_BENCH.z + Math.cos(BENCH_BEARING) * LANTERN_OFFSET,
};
// Planters sit just past the benches' outer ends, clear of the spawn row: the
// south walk out of spawn has to stay open east-west, so nothing furnished goes
// there. At 1.85 along the seat line they also clear the seat itself, so the
// pot never reads as sitting on the armrest from the play camera.
const SE_PLANTER = {
  x: SE_BENCH.x + Math.cos(BENCH_BEARING) * 1.85 + Math.sin(BENCH_BEARING) * 0.15,
  z: SE_BENCH.z - Math.sin(BENCH_BEARING) * 1.85 + Math.cos(BENCH_BEARING) * 0.15,
  scale: 0.72,
};

/** Two benches, mirrored about the south axis, facing the statue. */
export const GARDEN_BENCHES: readonly GardenFurnishing[] = [
  SE_BENCH,
  { ...mirrorAcrossSouth(SE_BENCH), yaw: -BENCH_BEARING },
];

/** One lamp behind each bench plus the pair framing the porch. */
export const GARDEN_LANTERNS: readonly GardenFurnishing[] = [
  { ...SE_LANTERN, yaw: 0 },
  { ...mirrorAcrossSouth(SE_LANTERN), yaw: 0 },
  { ...PORCH_LANTERNS[0], yaw: 0 },
  { ...PORCH_LANTERNS[1], yaw: 0 },
];

/** Planters at the benches' south ends, connecting paving to garden. */
export const GARDEN_PLANTERS: readonly { x: number; z: number; scale: number }[] = [
  SE_PLANTER,
  { ...mirrorAcrossSouth(SE_PLANTER), scale: SE_PLANTER.scale },
];

/** Deterministic PRNG so the dressing is identical on every load. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasTexture(size: number, paint: (ctx: CanvasRenderingContext2D, s: number) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("garden stage needs a 2D canvas context");
  paint(ctx, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

/** Dark turned soil. */
function makeSoilTexture(): THREE.CanvasTexture {
  return canvasTexture(256, (ctx, s) => {
    ctx.fillStyle = "#57412e";
    ctx.fillRect(0, 0, s, s);
    const rand = mulberry32(4242);
    for (let k = 0; k < 1100; k += 1) {
      const v = rand();
      ctx.fillStyle = v > 0.6 ? "rgba(112, 88, 58, 0.5)" : "rgba(38, 27, 18, 0.6)";
      ctx.beginPath();
      ctx.arc(rand() * s, rand() * s, 1 + rand() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

/** Gravel/dirt fringe that softens the hard paving edge. */
function makeFringeTexture(): THREE.CanvasTexture {
  return canvasTexture(256, (ctx, s) => {
    ctx.clearRect(0, 0, s, s);
    const rand = mulberry32(9911);
    for (let k = 0; k < 2600; k += 1) {
      const v = rand();
      ctx.fillStyle =
        v > 0.72
          ? `rgba(${150 + rand() * 30},${132 + rand() * 26},${108 + rand() * 22},${0.5 + rand() * 0.5})`
          : `rgba(${96 + rand() * 30},${78 + rand() * 24},${56 + rand() * 20},${0.4 + rand() * 0.55})`;
      const x = rand() * s;
      const y = rand() * s;
      const r = 0.8 + rand() * 2.4;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

/** Warm flagstones for the approach path: bigger, softer than plaza cobble. */
function makeFlagstoneTexture(): THREE.CanvasTexture {
  return canvasTexture(512, (ctx, s) => {
    ctx.fillStyle = "#57432f";
    ctx.fillRect(0, 0, s, s);
    const rand = mulberry32(5150);
    const tones: Array<[number, number, number]> = [
      [198, 176, 143], [186, 164, 132], [206, 184, 150], [174, 152, 122],
      [192, 168, 134], [166, 146, 118],
    ];
    let y = 0;
    while (y < s) {
      const h = 40 + rand() * 34;
      let x = -rand() * 30;
      while (x < s) {
        const w = 54 + rand() * 58;
        const t = tones[Math.floor(rand() * tones.length)] ?? tones[0];
        const shade = 0.9 + rand() * 0.18;
        ctx.fillStyle = `rgb(${Math.round(t[0] * shade)},${Math.round(t[1] * shade)},${Math.round(t[2] * shade)})`;
        ctx.beginPath();
        ctx.roundRect(x + 3, y + 3, w - 6, h - 6, 12 + rand() * 8);
        ctx.fill();
        // Worn sheen across the upper face.
        ctx.fillStyle = "rgba(255, 244, 224, 0.10)";
        ctx.beginPath();
        ctx.roundRect(x + 8, y + 7, w * 0.5, (h - 6) * 0.34, 7);
        ctx.fill();
        x += w;
      }
      y += h;
    }
    // Grain.
    for (let k = 0; k < 2400; k += 1) {
      ctx.fillStyle = "rgba(70, 56, 40, 0.14)";
      ctx.fillRect(rand() * s, rand() * s, 1.5, 1.5);
    }
  });
}

/** Soft dirt apron that melts stone into meadow. */
function makeApronTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("garden stage needs a 2D canvas context");
  const grad = ctx.createRadialGradient(128, 128, 26, 128, 128, 126);
  grad.addColorStop(0, "rgba(136, 108, 74, 0.95)");
  grad.addColorStop(0.55, "rgba(130, 102, 70, 0.78)");
  grad.addColorStop(0.85, "rgba(122, 96, 66, 0.26)");
  grad.addColorStop(1, "rgba(122, 96, 66, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const rand = mulberry32(777);
  for (let k = 0; k < 700; k += 1) {
    ctx.fillStyle = rand() > 0.5 ? "rgba(96, 74, 52, 0.3)" : "rgba(168, 138, 100, 0.24)";
    ctx.beginPath();
    ctx.arc(rand() * 256, rand() * 256, 1 + rand() * 5, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * An irregular foliage clump: a squashed, non-uniformly scaled mass at a
 * random angle. A row of round icosahedra reads as bubbles; flattened ellipses
 * overlapping at varied orientations read as leafy growth, and they cost the
 * same one mesh each.
 */
function clump(
  parent: THREE.Object3D,
  rand: () => number,
  color: number,
  x: number,
  y: number,
  z: number,
  radius: number,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(radius, 1), plantMat(color));
  mesh.position.set(x, y, z);
  mesh.scale.set(1.05 + rand() * 0.45, 0.4 + rand() * 0.3, 0.8 + rand() * 0.35);
  mesh.rotation.set((rand() - 0.5) * 0.3, rand() * Math.PI * 2, (rand() - 0.5) * 0.3);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

const leafDiscMaterial = new Map<number, THREE.MeshStandardMaterial>();

/** A broad, thin leaf (hosta-like) that gives the carpet a different outline. */
function leafDisc(
  parent: THREE.Object3D,
  rand: () => number,
  color: number,
  x: number,
  z: number,
  size: number,
): void {
  let material = leafDiscMaterial.get(color);
  if (!material) {
    material = new THREE.MeshStandardMaterial({ color, roughness: 0.9, side: THREE.DoubleSide });
    leafDiscMaterial.set(color, material);
  }
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(size, 7), material);
  mesh.position.set(x, 0.09 + rand() * 0.05, z);
  mesh.rotation.set(-Math.PI / 2 + (rand() - 0.5) * 0.22, 0, rand() * Math.PI * 2);
  mesh.scale.set(1, 1.35, 1);
  mesh.castShadow = true;
  parent.add(mesh);
}

function bloom(color: number, x: number, y: number, z: number, parent: THREE.Object3D, size = 0.085): void {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(size, 9, 7),
    new THREE.MeshStandardMaterial({ color, roughness: 0.65 }),
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  parent.add(mesh);
}

/**
 * Planting vocabulary. A bed built only from icosahedra reads as a row of
 * shrub balls, so the beds mix three silhouettes: rounded leafy mounds
 * (clump), flat pointed blades gathered into tufts and ferny fronds, and
 * flowers that read as shapes — cups, hanging bells and pom heads — instead of
 * dots. Materials and blade geometries are interned because the beds place
 * hundreds of small meshes; they must not allocate a material per leaf.
 */
const plantMaterials = new Map<string, THREE.MeshStandardMaterial>();

function plantMat(color: number, roughness = 0.95): THREE.MeshStandardMaterial {
  const key = `${color}:${roughness}`;
  const cached = plantMaterials.get(key);
  if (cached) return cached;
  const material = new THREE.MeshStandardMaterial({ color, roughness, flatShading: true });
  plantMaterials.set(key, material);
  return material;
}

const bladeGeometries: Array<THREE.BufferGeometry | undefined> = [];

/** A flat, pointed leaf on a 3-sided cone: base at the origin, tip toward +Y. */
function bladeGeometry(variant: number): THREE.BufferGeometry {
  const cached = bladeGeometries[variant];
  if (cached) return cached;
  const height = [0.17, 0.24, 0.14][variant] ?? 0.17;
  const width = [0.062, 0.074, 0.05][variant] ?? 0.062;
  const geometry = new THREE.ConeGeometry(width, height, 3);
  geometry.scale(1, 1, 0.3);
  geometry.translate(0, height / 2, 0);
  bladeGeometries[variant] = geometry;
  return geometry;
}

interface BladeOptions {
  variant?: number;
  scale?: number;
  yaw?: number;
  lean?: number;
}

/** One leaf blade; it pivots at its base, so `lean` fans it out of the ground. */
function blade(
  parent: THREE.Object3D,
  color: number,
  x: number,
  y: number,
  z: number,
  options: BladeOptions = {},
): THREE.Mesh {
  const mesh = new THREE.Mesh(bladeGeometry(options.variant ?? 0), plantMat(color));
  mesh.position.set(x, y, z);
  mesh.scale.setScalar(options.scale ?? 1);
  mesh.rotateY(options.yaw ?? 0);
  mesh.rotateX(options.lean ?? 0.35);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

const BLADE_GREENS = [0x4a7842, 0x557f47, 0x446f3c, 0x5f9150] as const;

/**
 * A leafy plant: a rosette of blades at mixed angles and lean. From the player
 * camera this is the shape that reads as foliage — the outer blades fan out and
 * the inner ones stand up — where a lone rounded mass reads as a pebble.
 */
function rosette(
  parent: THREE.Object3D,
  rand: () => number,
  x: number,
  z: number,
  scale: number,
  palette: readonly number[] = BLADE_GREENS,
  y = 0.02,
  blades = 8,
): void {
  const yaw0 = rand() * Math.PI * 2;
  for (let i = 0; i < blades; i += 1) {
    const outer = i >= blades * 0.4;
    blade(
      parent,
      palette[i % palette.length] ?? 0x4c7f45,
      x + (rand() - 0.5) * 0.16,
      y,
      z + (rand() - 0.5) * 0.16,
      {
        variant: i % 3,
        scale: (outer ? 1.15 : 0.75) * scale * (0.85 + rand() * 0.4),
        yaw: yaw0 + (i / blades) * Math.PI * 2 + rand() * 0.6,
        lean: outer ? 0.8 + rand() * 0.5 : 0.08 + rand() * 0.35,
      },
    );
  }
}

/**
 * An arching grass clump: long blades that lean out past horizontal, so the bed
 * gets a soft, drooping silhouette above the upright planting.
 */
function grassFountain(
  parent: THREE.Object3D,
  rand: () => number,
  x: number,
  z: number,
  scale: number,
  color: number,
): void {
  const yaw0 = rand() * Math.PI * 2;
  const blades = 7 + Math.floor(rand() * 3);
  for (let i = 0; i < blades; i += 1) {
    blade(parent, color, x + (rand() - 0.5) * 0.1, 0.04, z + (rand() - 0.5) * 0.1, {
      variant: 1,
      scale: (1.3 + rand() * 0.7) * scale,
      yaw: yaw0 + (i / blades) * Math.PI * 2 + rand() * 0.5,
      lean: 1.15 + rand() * 0.6,
    });
  }
}

/** A rosette of blades: the soft, leafy counterpart to a rounded mound. */
function tuft(
  parent: THREE.Object3D,
  rand: () => number,
  x: number,
  z: number,
  palette: readonly number[] = BLADE_GREENS,
  scale = 1,
  blades = 5,
  y = 0.03,
): void {
  const yaw0 = rand() * Math.PI * 2;
  for (let i = 0; i < blades; i += 1) {
    blade(
      parent,
      palette[i % palette.length] ?? 0x5d9a52,
      x + (rand() - 0.5) * 0.08,
      y,
      z + (rand() - 0.5) * 0.08,
      {
        variant: i % 3,
        scale: (0.8 + rand() * 0.55) * scale,
        yaw: yaw0 + (i / blades) * Math.PI * 2 + rand() * 0.5,
        lean: 0.6 + rand() * 0.55,
      },
    );
  }
}

/**
 * A ferny frond: paired blades stepping along a curving line, shrinking toward
 * the tip. From the player camera it reads as a feather, not another blob.
 */
function frond(
  parent: THREE.Object3D,
  rand: () => number,
  x: number,
  z: number,
  angle: number,
  size: number,
  color: number,
): void {
  const steps = 4;
  for (let i = 0; i < steps; i += 1) {
    const t = (i + 1) / (steps + 1);
    const lift = 0.1 + Math.sin(t * Math.PI * 0.8) * 0.3 * size;
    const along = size * 0.7 * t;
    for (const s of [-1, 1]) {
      blade(
        parent,
        color,
        x + Math.sin(angle) * along + Math.cos(angle) * s * 0.06,
        lift,
        z + Math.cos(angle) * along - Math.sin(angle) * s * 0.06,
        {
          variant: 2,
          scale: (0.85 - t * 0.3) * size,
          yaw: angle + s * 1.25 + rand() * 0.18,
          lean: 1.12 + rand() * 0.22,
        },
      );
    }
  }
}

const cupGeometry = (() => {
  const geometry = new THREE.ConeGeometry(0.055, 0.12, 5, 1, true);
  geometry.rotateX(Math.PI); // mouth up: a flowering cup rather than a dot
  geometry.translate(0, 0.06, 0);
  return geometry;
})();

/** A cup flower in the foliage. Flipped, it hangs like a bell. */
function cup(
  parent: THREE.Object3D,
  rand: () => number,
  color: number,
  x: number,
  y: number,
  z: number,
  size = 1,
  flip = false,
): void {
  const mesh = new THREE.Mesh(cupGeometry, plantMat(color, 0.7));
  mesh.position.set(x, y, z);
  mesh.scale.setScalar(size);
  if (flip) mesh.rotation.x = Math.PI;
  mesh.rotation.z += (rand() - 0.5) * 0.5;
  mesh.castShadow = true;
  parent.add(mesh);
}

/**
 * A planted drift: one dominant colour packed into a tight ellipse with a few
 * accent blooms. Grouping the colour is what makes it read as a gardener's
 * clump rather than confetti scattered over soil.
 */
function flowerDrift(
  parent: THREE.Object3D,
  rand: () => number,
  cx: number,
  cz: number,
  spreadX: number,
  spreadZ: number,
  count: number,
  main: number,
  accent: number,
): void {
  for (let i = 0; i < count; i += 1) {
    const x = cx + (rand() - 0.5) * spreadX;
    const z = cz + (rand() - 0.5) * spreadZ;
    // Sits on top of the foliage, in a narrow height band, so a drift reads as
    // one flowering clump instead of dots floating over the bed.
    const y = 0.16 + rand() * 0.14;
    const color = rand() < 0.82 ? main : accent;
    if (rand() < 0.72) cup(parent, rand, color, x, y, z, 1.15 + rand() * 0.6);
    else bloom(color, x, y, z, parent, 0.06 + rand() * 0.03);
  }
}

/** Tall flowering spike: the storybook accent that lifts the bed silhouette. */
function foxglove(
  parent: THREE.Object3D,
  rand: () => number,
  x: number,
  z: number,
  height: number,
  color: number,
  lean = 0,
): void {
  const stem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.016, 0.026, height, 5),
    plantMat(0x4f6b3c, 0.9),
  );
  stem.position.set(x, height / 2, z);
  stem.rotation.z = lean;
  stem.castShadow = true;
  parent.add(stem);
  // Base leaves, so the stem never reads as a bare twig above the soil.
  for (let k = 0; k < 4; k += 1) {
    blade(
      parent,
      0x4c7f45,
      x + (rand() - 0.5) * 0.08,
      0.02,
      z + (rand() - 0.5) * 0.08,
      { variant: k % 3, scale: 0.85 + rand() * 0.3, yaw: rand() * Math.PI * 2, lean: 0.9 + rand() * 0.4 },
    );
  }
  // Blossoms packed densely from a third of the way up: a column of bells, not
  // beads spaced along a stick.
  for (let k = 0; k < 11; k += 1) {
    const t = k / 10;
    const y = height * (0.26 + t * 0.72);
    const ring = t * Math.PI * 2.4 + rand() * 0.6;
    const reach = 0.035 + (1 - t) * 0.025;
    cup(
      parent,
      rand,
      k % 5 === 4 ? 0xf4f1de : color,
      x + Math.cos(ring) * reach + lean * y * 0.5,
      y,
      z + Math.sin(ring) * reach,
      0.95 + (1 - t) * 0.5,
      true,
    );
  }
}

/** Pom-headed allium: a thin stem and a pale sphere head. */
function allium(
  parent: THREE.Object3D,
  rand: () => number,
  x: number,
  z: number,
  height: number,
  color: number,
): void {
  const stem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.018, height, 4),
    plantMat(0x59804a, 0.9),
  );
  stem.position.set(x, height / 2, z);
  stem.rotation.z = (rand() - 0.5) * 0.14;
  stem.castShadow = true;
  parent.add(stem);
  const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.072, 1), plantMat(color, 0.8));
  head.position.set(x + stem.rotation.z * height * 0.5, height + 0.02, z);
  head.scale.set(1, 0.82, 1);
  head.castShadow = true;
  parent.add(head);
  // Small florets break the head's silhouette, so it reads as an allium rather
  // than a bead on a stick.
  for (let k = 0; k < 5; k += 1) {
    const floret = new THREE.Mesh(new THREE.IcosahedronGeometry(0.03, 0), plantMat(color, 0.75));
    const ang = (k / 5) * Math.PI * 2 + rand();
    floret.position.set(x + Math.cos(ang) * 0.062, height + 0.02 + (rand() - 0.5) * 0.04, z + Math.sin(ang) * 0.062);
    floret.castShadow = true;
    parent.add(floret);
  }
}

/**
 * The approach path: warm flagstones that widen toward the plaza and taper to
 * the double doors, with a soft wavy edge. It reads as the funnel the beds
 * point along, and breaks the flat expanse of plaza cobble in the near field.
 */
function makeApproachPath(): THREE.Mesh {
  const points: THREE.Vector2[] = [];
  const zStart = 22.85;
  // Ends tucked under the kerb, so the path delivers the player to the garden
  // instead of running on beneath it.
  const zEnd = GARDEN_BED.z - GARDEN_BED.radius + 0.2;
  const steps = 22;
  // West edge, north to south.
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const halfWidth = 1.28 + t * t * 1.62 + Math.sin(t * 7) * 0.1;
    // Shape space is (x, -z): the -90° X rotation maps y onto -z.
    points.push(new THREE.Vector2(-halfWidth, -(zStart + (zEnd - zStart) * t)));
  }
  // East edge, south back to north.
  for (let i = steps; i >= 0; i -= 1) {
    const t = i / steps;
    const halfWidth = 1.28 + t * t * 1.62 + Math.sin(t * 6.1 + 1.7) * 0.1;
    points.push(new THREE.Vector2(halfWidth, -(zStart + (zEnd - zStart) * t)));
  }
  const shape = new THREE.Shape(points);
  const geometry = new THREE.ShapeGeometry(shape, 8);
  const texture = makeFlagstoneTexture();
  texture.repeat.set(0.42, 0.42);
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ map: texture, roughness: 0.9 }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(POST_OFFICE_X, 0.058, 0);
  mesh.receiveShadow = true;
  return mesh;
}

/** Water barrel with dark iron bands. */
function makeBarrel(): THREE.Group {
  const barrel = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.32, 0.28, 0.8, 12),
    new THREE.MeshStandardMaterial({ color: 0x6b4e2e, roughness: 0.85 }),
  );
  body.position.y = 0.4;
  body.castShadow = true;
  body.receiveShadow = true;
  barrel.add(body);
  const bandMat = new THREE.MeshStandardMaterial({ color: 0x2e2a26, roughness: 0.6, metalness: 0.4 });
  for (const by of [0.19, 0.62]) {
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.31, 0.022, 6, 18), bandMat);
    band.rotation.x = Math.PI / 2;
    band.position.y = by;
    barrel.add(band);
  }
  return barrel;
}

/** Crate cluster: one stack plus a leaning lid, scaled for the porch. */
function makeCrates(): THREE.Group {
  const crates = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x8a6a42, roughness: 0.9 });
  const lower = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.42, 0.5), mat);
  lower.position.y = 0.21;
  lower.rotation.y = 0.12;
  const upper = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.34, 0.42), mat);
  upper.position.set(0.04, 0.6, -0.02);
  upper.rotation.set(0.05, 0.38, 0.08);
  const lid = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 0.44), mat);
  lid.position.set(0.62, 0.06, 0.12);
  lid.rotation.set(0.02, -0.5, 0.06);
  for (const c of [lower, upper, lid]) {
    c.castShadow = true;
    c.receiveShadow = true;
    crates.add(c);
  }
  return crates;
}

/** Outbound post: stacked parcels and a couple of mail sacks. */
function makeParcels(rand: () => number): THREE.Group {
  const props = new THREE.Group();
  const paperMat = new THREE.MeshStandardMaterial({ color: 0xcaa26c, roughness: 0.9 });
  const paperMat2 = new THREE.MeshStandardMaterial({ color: 0xb98f57, roughness: 0.9 });
  const sackMat = new THREE.MeshStandardMaterial({ color: 0xa38d64, roughness: 1 });
  const sizes: Array<[number, number, number]> = [
    [0.5, 0.36, 0.42],
    [0.42, 0.3, 0.36],
    [0.34, 0.26, 0.3],
  ];
  let y = 0;
  for (let k = 0; k < sizes.length; k += 1) {
    const dims = sizes[k] ?? [0.4, 0.3, 0.35];
    const box = new THREE.Mesh(new THREE.BoxGeometry(dims[0], dims[1], dims[2]), k % 2 === 0 ? paperMat : paperMat2);
    y += dims[1] / 2;
    box.position.set((rand() - 0.5) * 0.12, y, (rand() - 0.5) * 0.12);
    box.rotation.y = (rand() - 0.5) * 0.4;
    box.castShadow = true;
    box.receiveShadow = true;
    props.add(box);
    y += dims[1] / 2;
  }
  for (let k = 0; k < 2; k += 1) {
    const sack = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 10), sackMat);
    sack.scale.set(1, 0.74, 1);
    sack.position.set(0.62 + k * 0.42, 0.2, 0.1 - k * 0.22);
    sack.rotation.z = (k === 0 ? 1 : -1) * 0.1;
    sack.castShadow = true;
    sack.receiveShadow = true;
    props.add(sack);
  }
  return props;
}

/** Terracotta planter with a clipped round shrub. */
function makePlanter(rand: () => number, scale = 1): THREE.Group {
  const planter = new THREE.Group();
  const pot = new THREE.Mesh(
    new THREE.CylinderGeometry(0.32 * scale, 0.24 * scale, 0.4 * scale, 12),
    new THREE.MeshStandardMaterial({ color: 0xa85f3c, roughness: 0.9 }),
  );
  pot.position.y = 0.2 * scale;
  pot.castShadow = true;
  pot.receiveShadow = true;
  planter.add(pot);
  // A loose potted plant rather than a ball on a pot: a low mass, a rosette of
  // leaves over it, and cups above that.
  clump(planter, rand, 0x3f7d3c, 0, 0.6 * scale, 0, 0.34 * scale).scale.y = 0.5;
  rosette(planter, rand, 0, 0, 0.85 * scale, BLADE_GREENS, 0.55 * scale, 8);
  // Loose blades over the rim, so a potted shrub never reads as a ball on a
  // pot; the cups give it a flowering edge.
  tuft(planter, rand, 0.05, 0.1, BLADE_GREENS, 0.62 * scale, 4, 0.5 * scale);
  for (let k = 0; k < 3; k += 1) {
    cup(
      planter,
      rand,
      k === 1 ? 0xe9c46a : 0xd9697a,
      (rand() - 0.5) * 0.46,
      (0.6 + rand() * 0.2) * scale,
      (rand() - 0.5) * 0.36,
      0.7 + rand() * 0.3,
    );
  }
  return planter;
}

/**
 * Grass fringe: blades hugging the path edges and the outside of the kerb, plus
 * clover patches at the rim. Nothing here lands on paving the player walks, so
 * the square stays clear around the garden.
 */
function scatterFringe(parent: THREE.Object3D, rand: () => number): void {
  // Porch threshold: blades along both edges of the approach path.
  for (let k = 0; k < 26; k += 1) {
    const side = rand() > 0.5 ? 1 : -1;
    const t = rand();
    const halfWidth = 1.28 + t * t * 1.62;
    const x = POST_OFFICE_X + side * (halfWidth + 0.1 + rand() * 0.2);
    const z = 22.9 + t * 1.6;
    tuft(parent, rand, x, z, BLADE_GREENS, 0.7 + rand() * 0.3, 3, 0.02);
  }
  // Bed rim: tufts tucked against the outside of the kerb, never on open cobble.
  for (let k = 0; k < 30; k += 1) {
    const a = (k / 30) * Math.PI * 2 + rand() * 0.14;
    const d = GARDEN_BED.radius + 0.14 + rand() * 0.2;
    tuft(
      parent,
      rand,
      GARDEN_BED.x + Math.cos(a) * d,
      GARDEN_BED.z + Math.sin(a) * d,
      BLADE_GREENS,
      0.62 + rand() * 0.26,
      3,
      0.02,
    );
    if (k % 3 === 0) {
      const patch = new THREE.Mesh(
        new THREE.CircleGeometry(0.07 + rand() * 0.07, 7),
        plantMat(0x4f7a3f, 1),
      );
      patch.rotation.x = -Math.PI / 2;
      patch.position.set(
        GARDEN_BED.x + Math.cos(a + 0.12) * (d + 0.04),
        0.054,
        GARDEN_BED.z + Math.sin(a + 0.12) * (d + 0.04),
      );
      parent.add(patch);
    }
  }
}

export function buildGardenStage(
  mailbox: THREE.Object3D | null,
  postOffice: THREE.Object3D | null,
  authoredShops: Partial<Record<ContextBuilding["id"], THREE.Object3D>> = {},
  villageModels: Partial<VillageModels> = {},
  postalProps: { parcelStack?: THREE.Object3D | null; postBox?: THREE.Object3D | null } = {},
): PlazaStage {
  // The dressing layer owns the threshold, so the porch mailbox copy stands down.
  const base = buildPlazaStage(
    mailbox,
    postOffice,
    { porchMailbox: false, villageModels },
    authoredShops,
  );
  const group = base.group;
  const rand = mulberry32(20261105);

  // --- Soften the plaza-to-frontage seam ------------------------------------
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(13, 8.5),
    new THREE.MeshBasicMaterial({ map: makeApronTexture(), transparent: true, depthWrite: false }),
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.set(POST_OFFICE_X, 0.02, 24.6);
  group.add(apron);

  // A darker, finer gravel band right under the porch so the step reads soft.
  const gravel = new THREE.Mesh(
    new THREE.PlaneGeometry(8.2, 1.5),
    new THREE.MeshStandardMaterial({ map: makeFringeTexture(), transparent: true, roughness: 1 }),
  );
  gravel.rotation.x = -Math.PI / 2;
  gravel.position.set(POST_OFFICE_X, 0.048, 22.75);
  gravel.receiveShadow = true;
  group.add(gravel);

  // --- Approach path, laid over the plaza cobble -------------------------
  group.add(makeApproachPath());

  // --- Central garden bed -----------------------------------------------------
  // The planting belongs inside the kerb ring at GARDEN_BED, not in frontage
  // beds. prototype-garden.ts loads the `garden_bed_planting` GLB with the kerb
  // ring, so the bed and its stone boundary are reviewed as one composition.

  // --- Lantern light ----------------------------------------------------------
  // The posts themselves are one instanced GLB (`lantern_post_clover.glb`),
  // placed by the prototype at GARDEN_LANTERNS so the porch and the square share
  // a single lamp design. This layer owns only the warm light each post throws
  // and the planting at their feet.
  for (const [index, lan] of PORCH_LANTERNS.entries()) {
    const glow = new THREE.PointLight(0xffb877, 9, 11, 2);
    glow.position.set(lan.x, 2.0, lan.z + 0.1);
    group.add(glow);

    // A herb tuft and a small pale drift at each post's feet: the warm spot
    // beside the lamp is where the eye settles coming up the path.
    const foot = index === 0 ? -1 : 1;
    tuft(group, rand, lan.x + foot * 0.26, 23.32, BLADE_GREENS, 1.05, 5, 0.02);
    frond(group, rand, lan.x + foot * 0.1, 23.4, 1.2 - foot * 0.9, 0.9, 0x6da25a);
    flowerDrift(group, rand, lan.x + foot * 0.16, 23.42, 0.34, 0.26, 4, 0xf4f1de, 0xe9c46a);
  }

  // Plaza lamps stand just past each bench; a shorter throw lights the seating
  // without washing out the bed behind it.
  for (const lan of GARDEN_LANTERNS.slice(0, GARDEN_LANTERNS.length - PORCH_LANTERNS.length)) {
    const glow = new THREE.PointLight(0xffb877, 6, 8, 2);
    glow.position.set(lan.x, 2.0, lan.z);
    group.add(glow);
  }

  // --- Planters tying the benches into the garden ------------------------------
  for (const spot of GARDEN_PLANTERS) {
    const planter = makePlanter(rand, spot.scale);
    planter.position.set(spot.x, 0, spot.z);
    group.add(planter);
  }

  // --- Porch props: work cluster west, outbound east --------------------------
  const barrel = makeBarrel();
  barrel.position.set(36.05, 0, 23.2);
  group.add(barrel);
  const crates = makeCrates();
  crates.position.set(35.35, 0, 23.15);
  crates.rotation.y = 0.4;
  group.add(crates);
  if (postalProps.parcelStack) {
    // The authored parcel-stack GLB replaces the procedural cubes and sacks it
    // was standing in for; it lands on the same porch spot at the same yaw.
    const stack = postalProps.parcelStack;
    // Nudged off the procedural spot so the skid clears the porch planter bush.
    stack.position.set(39.3, 0, 23.35);
    stack.rotation.y = -0.25;
    stack.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    group.add(stack);
  } else {
    const parcels = makeParcels(rand);
    parcels.position.set(38.95, 0, 23.18);
    parcels.rotation.y = -0.25;
    group.add(parcels);
  }

  if (postalProps.postBox) {
    // The enamel pillar box stands on the paving east of the steps, slot turned
    // toward the path throat so it reads from the walk rather than the wall.
    // Stood off the parcel stack so the sack does not read as part of it, with
    // the slot turned to the path throat rather than the shop wall.
    const box = postalProps.postBox;
    box.position.set(41.05, 0, 25.15);
    box.rotation.y = -0.15;
    box.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    group.add(box);
  }

  // --- Planters: paired at the porch, then stepping down the path -------------
  const planterL = makePlanter(rand, 0.8);
  planterL.position.set(36.35, 0, 23.55);
  group.add(planterL);
  const planterR = makePlanter(rand, 0.8);
  planterR.position.set(38.65, 0, 23.55);
  group.add(planterR);
  const planterMid = makePlanter(rand, 0.68);
  planterMid.position.set(34.75, 0, 25.55);
  group.add(planterMid);
  const planterMid2 = makePlanter(rand, 0.64);
  planterMid2.position.set(40.2, 0, 25.6);
  group.add(planterMid2);

  // --- Grass fringe softening every dressed edge ------------------------------
  scatterFringe(group, rand);

  return {
    group,
    focus: { x: POST_OFFICE_X, z: DOOR_Z },
    setLabelsVisible: base.setLabelsVisible,
  };
}

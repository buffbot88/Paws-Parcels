/**
 * The Post Office plaza diorama: prototype stage, dev-only.
 *
 * Real geography (tiles match `src/data/maps/clover-village.json`): the plaza
 * disc at (37,28), the Post Office footprint x33-41 y15-22 with its door at
 * (37,23), the spawn at (37,31).
 *
 * What is real here: the lighting rig (golden-hour sun with shadows), the
 * camera, the canvas-painted ground textures, the GLB mailbox, the GLB Post
 * Office hero building, the interaction badge. The courier capsule is still a
 * scale stand-in, labelled in 3D and in the page banner.
 */
import * as THREE from "three";
import {
  CLOVER_CONTEXT_BUILDINGS,
  buildingPlacement,
  cloverVillageGround,
  type ContextBuilding,
  type GroundTile,
} from "./villageContext.ts";
import { buildVillageDressing, type VillageDressingPlan } from "./villageDressing.ts";
import { makeCobbleTexture, makeDirtTexture, makeGrassTexture } from "./textures.ts";

/** Tile (x, y) to world-space centre. One tile is one unit. */
function tileCentre(x: number, y: number): { x: number; z: number } {
  return { x: x + 0.5, z: y + 0.5 };
}

export function labelSprite(text: string, scale = 1): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("plaza stage needs a 2D canvas context");
  ctx.fillStyle = "rgba(18, 26, 20, 0.82)";
  ctx.beginPath();
  ctx.roundRect(4, 4, 504, 88, 18);
  ctx.fill();
  ctx.strokeStyle = "#e8c46a";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = "#f6efdc";
  ctx.font = "600 34px Georgia, serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 256, 50);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, fog: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(4.4 * scale, 0.825 * scale, 1);
  sprite.renderOrder = 20;
  return sprite;
}

/** The "E" keycap badge the game floats over interactables. */
function badgeSprite(): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 96;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("plaza stage needs a 2D canvas context");
  ctx.beginPath();
  ctx.roundRect(6, 6, 84, 84, 20);
  ctx.fillStyle = "rgba(24, 36, 26, 0.92)";
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = "#e8c46a";
  ctx.stroke();
  ctx.fillStyle = "#f6efdc";
  ctx.font = "bold 52px Georgia, serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("E", 48, 52);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, fog: false }));
  sprite.scale.set(0.85, 0.85, 1);
  sprite.renderOrder = 21;
  return sprite;
}

export interface PlazaStage {
  readonly group: THREE.Group;
  /** Where the player camera should park for the money shot. */
  readonly focus: { x: number; z: number };
  setLabelsVisible(visible: boolean): void;
}

export interface PlazaStageOptions {
  /**
   * The second mailbox copy stands on the Post Office porch. The garden
   * prototype dresses that threshold itself, so it turns this one off to keep
   * the entrance composed by one layer only. Defaults to on.
   */
  readonly porchMailbox?: boolean;
  /** Authored models the map-derived environment dressing instances. */
  readonly villageModels?: Partial<VillageModels>;
}

export interface VillageModels {
  readonly tree: THREE.Object3D | null;
  readonly bench: THREE.Object3D | null;
  readonly lantern: THREE.Object3D | null;
}

/**
 * The forest is ~460 authored canopies. One InstancedMesh per distance band
 * keeps the whole tree line at two draw calls; only the near band casts
 * shadows, which is where the player camera can actually see them.
 */
/**
 * One InstancedMesh per model part per distance band: the palm is many parts
 * (trunk, rings, crownshaft, every frond), and instancing only its first mesh
 * would drop the rest. Near band casts shadows; the far band does not.
 */
function addTrees(
  group: THREE.Group,
  tree: THREE.Object3D,
  plan: VillageDressingPlan,
  plazaC: { x: number; z: number },
): void {
  tree.updateMatrixWorld(true);
  const parts: Array<{
    geometry: THREE.BufferGeometry;
    material: THREE.Material | THREE.Material[];
    base: THREE.Matrix4;
  }> = [];
  tree.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    parts.push({ geometry: mesh.geometry, material: mesh.material, base: mesh.matrixWorld.clone() });
  });
  if (parts.length === 0) return;

  const near = plan.trees.filter(
    (piece) => Math.hypot(piece.x - plazaC.x, piece.z - plazaC.z) <= 28,
  );
  const far = plan.trees.filter((piece) => !near.includes(piece));
  const matrix = new THREE.Matrix4();
  const local = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  const addBand = (pieces: typeof plan.trees, castShadow: boolean): void => {
    if (pieces.length === 0) return;
    for (const part of parts) {
      const instanced = new THREE.InstancedMesh(part.geometry, part.material, pieces.length);
      for (const [index, piece] of pieces.entries()) {
        position.set(piece.x, 0, piece.z);
        rotation.setFromAxisAngle(up, piece.yaw);
        scale.setScalar(piece.scale);
        local.compose(position, rotation, scale);
        matrix.multiplyMatrices(local, part.base);
        instanced.setMatrixAt(index, matrix);
      }
      instanced.instanceMatrix.needsUpdate = true;
      instanced.castShadow = castShadow;
      instanced.receiveShadow = true;
      instanced.computeBoundingSphere();
      group.add(instanced);
    }
  };

  addBand(near, true);
  addBand(far, false);
}

/** Clipped hedge rows around building plots (except their road-facing side). */
function addHedges(group: THREE.Group, plan: VillageDressingPlan): void {
  if (plan.hedges.length === 0) return;
  const geometry = new THREE.IcosahedronGeometry(0.5, 1);
  geometry.translate(0, 0.5, 0);
  const material = new THREE.MeshStandardMaterial({
    color: 0x3f6b3a,
    roughness: 0.95,
    flatShading: true,
  });
  const instanced = new THREE.InstancedMesh(geometry, material, plan.hedges.length);
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  for (const [index, hedge] of plan.hedges.entries()) {
    position.set(hedge.x, 0, hedge.z);
    rotation.setFromAxisAngle(new THREE.Vector3(0, 1, 0), hedge.yaw);
    scale.set(hedge.scaleX, hedge.scaleY, hedge.scaleZ);
    matrix.compose(position, rotation, scale);
    instanced.setMatrixAt(index, matrix);
  }
  instanced.instanceMatrix.needsUpdate = true;
  instanced.castShadow = true;
  instanced.receiveShadow = true;
  instanced.computeBoundingSphere();
  group.add(instanced);
}

/** Lamps and benches on the grass verges of the map's own roads. */
function addRoadside(
  group: THREE.Group,
  plan: VillageDressingPlan,
  models: Partial<VillageModels>,
): void {
  const place = (model: THREE.Object3D | null | undefined, spot: { x: number; z: number; yaw: number }, scale = 1): void => {
    if (model === null || model === undefined) return;
    const instance = model.clone(true);
    instance.position.set(spot.x, 0, spot.z);
    instance.rotation.y = spot.yaw;
    instance.scale.setScalar(scale);
    instance.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    group.add(instance);
  };
  for (const lamp of plan.lamps) place(models.lantern, lamp);
  for (const bench of plan.benches) place(models.bench, bench);
}

/**
 * One merged ground mesh for a set of map tiles, with world-space UVs so the
 * texture repeats across tile seams instead of restarting on every tile.
 * The geometry is the map's own `P` set: no disc, ring or drawn connector.
 */
function groundMesh(
  tiles: readonly GroundTile[],
  texture: THREE.Texture,
  uvScale: number,
  y: number,
): THREE.Mesh {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (const [index, tile] of tiles.entries()) {
    const x = tile.tileX;
    const z = tile.tileY;
    const base = index * 4;
    positions.push(x, 0, z, x + 1, 0, z, x + 1, 0, z + 1, x, 0, z + 1);
    uvs.push(
      x * uvScale, z * uvScale,
      (x + 1) * uvScale, z * uvScale,
      (x + 1) * uvScale, (z + 1) * uvScale,
      x * uvScale, (z + 1) * uvScale,
    );
    indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ map: texture, roughness: 1, metalness: 0 }),
  );
  mesh.position.y = y;
  mesh.receiveShadow = true;
  return mesh;
}

export function buildPlazaStage(
  mailbox: THREE.Object3D | null,
  postOffice: THREE.Object3D | null,
  options: PlazaStageOptions = {},
  authoredShops: Partial<Record<ContextBuilding["id"], THREE.Object3D>> = {},
): PlazaStage {
  const group = new THREE.Group();
  const labels: THREE.Object3D[] = [];
  const tag = (sprite: THREE.Sprite, x: number, y: number, z: number): void => {
    sprite.position.set(x, y, z);
    group.add(sprite);
    labels.push(sprite);
  };

  // --- Ground: the shipped map's own paving ---------------------------------
  // `buildTerrainPlan` classifies every `P` tile with the same rule the game
  // uses: the dense core is cobble, the corridors are packed dirt. The old
  // circle, ring and hand-drawn arms are gone, so the visible routes are the
  // walkable routes, all the way to Happy Valley and the three shop doors.
  const ground = cloverVillageGround();
  const plazaC = tileCentre(37, 28);
  const grass = makeGrassTexture();
  grass.repeat.set(110, 110);
  const meadow = new THREE.Mesh(
    new THREE.PlaneGeometry(220, 220),
    new THREE.MeshStandardMaterial({ map: grass, roughness: 1, metalness: 0 }),
  );
  meadow.rotation.x = -Math.PI / 2;
  meadow.position.set(37.5, 0, 37.5);
  meadow.receiveShadow = true;
  group.add(meadow);
  group.add(groundMesh(ground.paths, makeDirtTexture(), 1 / 3, 0.02));
  group.add(groundMesh(ground.paved, makeCobbleTexture(), 0.4, 0.03));

  // --- Post Office: the Ultima3D hero building ------------------------------
  // Footprint x33-41 y15-22 (9 x 8 tiles), door at (37,23) facing the plaza.
  // The GLB is authored 1 unit = 1 tile (9.3 wide, 7.9 deep, 7.45 tall), so it
  // drops in unscaled. Blender +Y (facade) exports to glTF -Z, hence the half
  // turn to face the plaza; the +0.325 z-offset centres its 8.15u depth on the
  // footprint. No longer a stand-in.
  const poC = tileCentre(37, 18);
  if (postOffice !== null) {
    const po = postOffice;
    po.position.set(poC.x, 0, poC.z + 0.325);
    po.rotation.y = Math.PI;
    po.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    group.add(po);
    tag(labelSprite("POST OFFICE — ULTIMA3D HERO"), poC.x, 8.6, poC.z + 0.5);
  }

  // --- Authored shop buildings: verified footprints, real 3D art -----------
  // Café Biscuit, the Research Shop and Maple's Florist are authored GLBs.
  // Each is scaled to its plot and parked so the authored front wall sits just
  // behind the footprint's door row; no procedural massing stands in any more.
  for (const b of CLOVER_CONTEXT_BUILDINGS) {
    const model = authoredShops[b.id];
    if (model === undefined) continue;
    const placement = buildingPlacement(b);
    const instance = model.clone(true);
    instance.position.set(placement.x, 0, placement.z);
    instance.rotation.y = placement.yaw;
    instance.scale.setScalar(placement.scale);
    instance.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    instance.updateMatrixWorld(true);
    group.add(instance);
    const bounds = new THREE.Box3().setFromObject(instance);
    tag(
      labelSprite(`${b.name.toUpperCase()} — AUTHORED HERO`, 0.5),
      placement.x,
      bounds.max.y + 0.55,
      placement.z,
    );
  }

  // --- Map-derived environment dressing -------------------------------------
  // The canopy positions are the map's own `T`-tile plan; hedges follow the
  // building plots; lamps and benches stand on the grass verges of real roads.
  // This is the layer that turns the plaza and frontages into a village rather
  // than buildings on a lawn.
  const dressing = buildVillageDressing();
  const villageModels = options.villageModels ?? {};
  const treeModel = villageModels.tree;
  if (treeModel !== undefined && treeModel !== null) {
    addTrees(group, treeModel, dressing, plazaC);
  }
  addHedges(group, dressing);
  addRoadside(group, dressing, villageModels);

  // --- The real GLB mailbox, twice: plaza edge + PO porch --------------------
  if (mailbox !== null) {
    const spots = options.porchMailbox === false
      ? [tileCentre(33, 30)]
      : [tileCentre(33, 30), tileCentre(36, 23)];
    for (const [i, s] of spots.entries()) {
      const model = mailbox.clone(true);
      // The shipped model is 1.66u tall; the authored prop is 1.1 tiles.
      model.scale.setScalar(1.1 / 1.66);
      model.position.set(s.x, 0, s.z);
      model.rotation.y = Math.PI;
      model.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });
      group.add(model);
      if (i === 0) {
        // The interaction badge is real UI, not a stand-in tag: it stays up
        // in clean captures.
        const badge = badgeSprite();
        badge.position.set(s.x, 2.2, s.z);
        group.add(badge);
      }
    }
  }

  // --- Courier scale reference at the true spawn -----------------------------
  const spawn = tileCentre(37, 31);
  const courier = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.34, 1.06, 6, 14),
    new THREE.MeshStandardMaterial({ color: 0x7d9bbf, roughness: 0.7 }),
  );
  courier.position.set(spawn.x, 0.9, spawn.z);
  courier.castShadow = true;
  group.add(courier);
  tag(labelSprite("courier scale (1.7u)", 0.62), spawn.x, 2.7, spawn.z);

  // --- Golden-hour rig -------------------------------------------------------
  const sky = new THREE.HemisphereLight(0xfff0d8, 0x3f6136, 0.75);
  group.add(sky);
  const sun = new THREE.DirectionalLight(0xffdfae, 2.4);
  sun.position.set(plazaC.x - 17, 25, plazaC.z - 11);
  sun.target.position.set(plazaC.x, 0, plazaC.z);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -30;
  sun.shadow.camera.right = 30;
  sun.shadow.camera.top = 30;
  sun.shadow.camera.bottom = -30;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 90;
  sun.shadow.bias = -0.0004;
  group.add(sun, sun.target);
  // Cool bounce from the shaded side so shadow faces stay readable.
  const fill = new THREE.DirectionalLight(0xbcd0e8, 0.35);
  fill.position.set(plazaC.x + 14, 9, plazaC.z + 12);
  group.add(fill);

  return {
    group,
    focus: { x: plazaC.x, z: 25.8 },
    setLabelsVisible(visible: boolean): void {
      for (const label of labels) label.visible = visible;
    },
  };
}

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
  cloverVillageGround,
  type GroundTile,
} from "./villageContext.ts";
import { makeCobbleTexture, makeDirtTexture, makeGrassTexture } from "./textures.ts";

/** Tile (x, y) to world-space centre. One tile is one unit. */
function tileCentre(x: number, y: number): { x: number; z: number } {
  return { x: x + 0.5, z: y + 0.5 };
}

function labelSprite(text: string, scale = 1): THREE.Sprite {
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

/** Gabled roof: ridge runs east-west, slopes face the road and the square. */
function gableRoofGeometry(width: number, depth: number, height: number): THREE.BufferGeometry {
  const w = width / 2;
  const d = depth / 2;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [-w, 0, -d, w, 0, -d, w, 0, d, -w, 0, d, -w, height, 0, w, height, 0],
      3,
    ),
  );
  geometry.setIndex([
    0, 4, 5, 0, 5, 1, // back slope
    3, 2, 5, 3, 5, 4, // front slope
    0, 3, 4, // west gable
    1, 5, 2, // east gable
    0, 1, 2, 0, 2, 3, // soffit
  ]);
  geometry.computeVertexNormals();
  return geometry;
}

/** Painted board for a context frontage, so the block identifies itself in-frame. */
function frontageSign(text: string, trimColor: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("plaza stage needs a 2D canvas context");
  ctx.fillStyle = "#2b2118";
  ctx.fillRect(0, 0, 512, 128);
  ctx.strokeStyle = `#${trimColor.toString(16).padStart(6, "0")}`;
  ctx.lineWidth = 10;
  ctx.strokeRect(7, 7, 498, 114);
  ctx.fillStyle = "#f7edd7";
  ctx.font = "600 50px Georgia, serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 256, 68);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function buildPlazaStage(
  mailbox: THREE.Object3D | null,
  postOffice: THREE.Object3D | null,
  options: PlazaStageOptions = {},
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

  // --- Context frontages: real footprints, review-only massing --------------
  // Not hero art and not shipped. Each block sits inside its verified `W`
  // footprint, faces the road at its door tile, and leaves the square's
  // composed centre untouched. The real buildings replace these later.
  for (const b of CLOVER_CONTEXT_BUILDINGS) {
    const width = b.x1 - b.x0 + 1;
    const depth = b.y1 - b.y0 + 1;
    const cx = b.x0 + width / 2;
    const cz = b.y0 + depth / 2;
    const frontZ = b.y1 + 1;
    const wallHeight = b.id === "research-shop" ? 3 : 2.55;
    const roofHeight = b.id === "florist" ? 1.1 : 1.35;
    const wallDepth = depth - 0.34;
    const wallFront = cz + wallDepth / 2;
    const frontage = new THREE.Group();

    const foundation = new THREE.Mesh(
      new THREE.BoxGeometry(width - 0.18, 0.3, depth - 0.18),
      new THREE.MeshStandardMaterial({ color: 0x8d8478, roughness: 1 }),
    );
    foundation.position.set(cx, 0.15, cz);
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(width - 0.34, wallHeight, wallDepth),
      new THREE.MeshStandardMaterial({ color: b.wallColor, roughness: 0.92 }),
    );
    wall.position.set(cx, 0.3 + wallHeight / 2, cz);
    const roof = new THREE.Mesh(
      gableRoofGeometry(width + 0.7, depth + 0.7, roofHeight),
      new THREE.MeshStandardMaterial({ color: b.roofColor, roughness: 0.9, flatShading: true }),
    );
    roof.position.set(cx, 0.3 + wallHeight, cz);

    const door = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 1.75, 0.12),
      new THREE.MeshStandardMaterial({ color: b.doorColor, roughness: 0.8 }),
    );
    door.position.set(b.door.x + 0.5, 0.3 + 0.875, wallFront + 0.015);
    const awning = new THREE.Mesh(
      new THREE.BoxGeometry(Math.min(width - 1.2, 2.8), 0.07, 1),
      new THREE.MeshStandardMaterial({ color: b.awningColor, roughness: 0.95 }),
    );
    awning.position.set(cx, 0.3 + 2.05, wallFront + 0.4);
    awning.rotation.x = 0.16;
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(Math.min(width - 1.2, 2.9), 0.58),
      new THREE.MeshStandardMaterial({ map: frontageSign(b.sign, b.trimColor), roughness: 0.82 }),
    );
    sign.position.set(cx, 0.3 + wallHeight - 0.38, wallFront + 0.07);

    for (const side of [-1, 1]) {
      const window = new THREE.Mesh(
        new THREE.BoxGeometry(0.95, 0.85, 0.1),
        new THREE.MeshStandardMaterial({
          color: 0xf1cf8a,
          emissive: 0x6d4518,
          emissiveIntensity: 0.35,
          roughness: 0.55,
        }),
      );
      window.position.set(cx + side * width * 0.29, 0.3 + 1.5, wallFront + 0.02);
      frontage.add(window);
    }

    frontage.add(foundation, wall, roof, door, awning, sign);
    frontage.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    group.add(frontage);
    tag(
      labelSprite(`${b.name.toUpperCase()} — CONTEXT`, 0.5),
      cx,
      0.3 + wallHeight + roofHeight + 0.85,
      cz,
    );
  }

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

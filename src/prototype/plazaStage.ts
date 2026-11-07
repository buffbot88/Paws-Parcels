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

  // --- Ground: meadow, dirt arms, cobbled plaza -----------------------------
  const grass = makeGrassTexture();
  grass.repeat.set(30, 30);
  const meadow = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new THREE.MeshStandardMaterial({ map: grass, roughness: 1, metalness: 0 }),
  );
  meadow.rotation.x = -Math.PI / 2;
  meadow.position.set(37.5, 0, 28.5);
  meadow.receiveShadow = true;
  group.add(meadow);

  const dirt = makeDirtTexture();
  const path = (cx: number, cz: number, w: number, l: number): void => {
    const tex = dirt.clone();
    tex.needsUpdate = true;
    tex.repeat.set(w / 3, l / 3);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, l),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cx, 0.015, cz);
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  // North arm (plaza to the Post Office porch), south arm (to the gate),
  // west arm (to the café), east arm (toward Scholars Row).
  path(37.5, 25.5, 3, 6);
  path(37.5, 33.5, 3, 8);
  path(32.5, 28.5, 7, 3);
  path(42.5, 28.5, 7, 3);

  const cobble = makeCobbleTexture();
  cobble.repeat.set(6, 6);
  const plazaC = tileCentre(37, 28);
  const plaza = new THREE.Mesh(
    new THREE.CircleGeometry(7.6, 56),
    new THREE.MeshStandardMaterial({ map: cobble, roughness: 0.94, metalness: 0 }),
  );
  plaza.rotation.x = -Math.PI / 2;
  plaza.position.set(plazaC.x, 0.03, plazaC.z);
  plaza.receiveShadow = true;
  group.add(plaza);

  // Stone edging ring so the plaza sits in the meadow instead of floating on it.
  const edging = new THREE.Mesh(
    new THREE.RingGeometry(7.55, 8.25, 64),
    new THREE.MeshStandardMaterial({ color: 0x8d867c, roughness: 0.95, metalness: 0 }),
  );
  edging.rotation.x = -Math.PI / 2;
  edging.position.set(plazaC.x, 0.028, plazaC.z);
  edging.receiveShadow = true;
  group.add(edging);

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
  sun.shadow.camera.left = -19;
  sun.shadow.camera.right = 19;
  sun.shadow.camera.top = 19;
  sun.shadow.camera.bottom = -19;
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

/**
 * The storybook animal figure, built from a `FigureSpec`.
 *
 * Rounded primitives only — spheres, capsules, cones, one torus for the bow —
 * because the target is a cozy stylized look that reads at the game camera, not
 * a sculpted hero mesh: big head, soft body, stubby limbs, clear silhouette.
 * Everything is authored in code so the cast has one material language and a
 * look change (a Salon visit, an NPC's own colours) never needs new art.
 *
 * Conventions this module keeps:
 *   - feet sit on y = 0, so the caller places the group at ground level;
 *   - the figure faces +Z (toward the camera) at rotation.y = 0;
 *   - height is `spec.heightTiles` in world units, so it matches the shared
 *     entity sizing bands.
 *
 * Lighting: figures use `MeshLambertMaterial`, so the character layer owns one
 * hemisphere key/fill rig (`createFigureLights`). The rest of the world is
 * unlit `MeshBasicMaterial` and is unaffected.
 */
import * as THREE from "three";
import type { FigureSpec } from "../game/characterFigure.ts";

/** The rig every figure shades under; add once to the scene, not per figure. */
export function createFigureLights(): THREE.Group {
  const rig = new THREE.Group();
  rig.name = "figure-lights";
  rig.add(new THREE.HemisphereLight(0xfff4e2, 0x46583c, 1.35));
  const key = new THREE.DirectionalLight(0xffe6c2, 1.5);
  // Same NW key as the village rig, so character shading agrees with the GLBs.
  key.position.set(-0.6, 1, -0.4);
  rig.add(key);
  return rig;
}

/** One built figure: a group to place, a tick to animate, and a teardown. */
export interface AnimalFigure {
  readonly group: THREE.Group;
  /** Advance the idle/walk cycle. `facingRadians` faces the model along +Z at 0. */
  update(dtSeconds: number, moving: boolean, facingRadians: number): void;
  /** Fade the whole figure (a monster's puff would need this; heroes stay at 1). */
  setOpacity(opacity: number): void;
  dispose(): void;
}

interface Limb {
  readonly pivot: THREE.Group;
}

/** Build one figure. Same spec in, same figure out. */
export function buildAnimalFigure(spec: FigureSpec): AnimalFigure {
  const root = new THREE.Group();
  root.name = `figure-${spec.body}-${spec.role}`;
  // A rig inside the root carries the walk bob, so the caller's ground position
  // stays exact and the feet never sink into the tile.
  const rig = new THREE.Group();
  root.add(rig);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.MeshLambertMaterial[] = [];
  const track = <T extends THREE.BufferGeometry>(geometry: T): T => {
    geometries.push(geometry);
    return geometry;
  };
  const paint = (colour: string): THREE.MeshLambertMaterial => {
    const material = new THREE.MeshLambertMaterial({ color: new THREE.Color(colour) });
    materials.push(material);
    return material;
  };

  // --- Proportions, all derived from the declared height --------------------
  const height = spec.heightTiles;
  const headDiameter = height * spec.headShare;
  const headRadius = headDiameter / 2;
  const legHeight = height * 0.14;
  const torsoHeight = height * 0.4;
  const torsoRadius = (height * spec.girth) / 2;
  const torsoCentre = legHeight + torsoHeight / 2;
  const headCentre = legHeight + torsoHeight * 0.86 + headRadius * 0.8;

  const fur = paint(spec.palette.fur);
  const markings = paint(spec.palette.markings);
  const eyes = paint(spec.palette.eyes);
  const outfit = paint(spec.palette.outfit);
  const trim = paint(spec.palette.trim);

  const add = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    position: readonly [number, number, number],
    scale: readonly [number, number, number] = [1, 1, 1],
    parent: THREE.Object3D = rig,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(track(geometry), material);
    mesh.position.set(position[0], position[1], position[2]);
    mesh.scale.set(scale[0], scale[1], scale[2]);
    parent.add(mesh);
    return mesh;
  };

  const sphere = (): THREE.SphereGeometry => new THREE.SphereGeometry(1, 18, 14);
  const capsule = (radius: number, length: number): THREE.CapsuleGeometry =>
    new THREE.CapsuleGeometry(radius, length, 4, 12);

  // --- Body -----------------------------------------------------------------
  add(sphere(), outfit, [0, torsoCentre, 0], [torsoRadius, torsoHeight / 2, torsoRadius * 0.82]);
  // The coat shows at the chest, the way the 2D villager art reads.
  add(sphere(), markings, [0, torsoCentre - torsoHeight * 0.06, torsoRadius * 0.6], [
    torsoRadius * 0.6,
    torsoHeight * 0.32,
    torsoRadius * 0.42,
  ]);

  // --- Legs (pivots so a walk can swing them) --------------------------------
  const legRadius = height * 0.058;
  const legLength = Math.max(0.01, legHeight - legRadius * 2);
  const leg = (side: number): Limb => {
    const pivot = new THREE.Group();
    pivot.position.set(side * height * 0.1, legHeight, 0);
    rig.add(pivot);
    const mesh = new THREE.Mesh(track(capsule(legRadius, legLength)), fur);
    mesh.position.y = -legLength / 2 - legRadius * 0.4;
    pivot.add(mesh);
    const foot = new THREE.Mesh(track(sphere()), fur);
    foot.scale.set(legRadius * 1.15, legRadius * 0.75, legRadius * 1.5);
    foot.position.set(0, -legHeight + legRadius * 0.55, legRadius * 0.35);
    pivot.add(foot);
    return { pivot };
  };
  const legLeft = leg(-1);
  const legRight = leg(1);

  // --- Arms -----------------------------------------------------------------
  const armRadius = height * 0.05;
  const armLength = Math.max(0.01, height * 0.24);
  const shoulderY = torsoCentre + torsoHeight * 0.2;
  const arm = (side: number): Limb => {
    const pivot = new THREE.Group();
    pivot.position.set(side * (torsoRadius + armRadius * 0.5), shoulderY, 0);
    rig.add(pivot);
    const mesh = new THREE.Mesh(track(capsule(armRadius, armLength)), spec.role === "courier" ? outfit : fur);
    mesh.position.y = -armLength / 2;
    pivot.add(mesh);
    const paw = new THREE.Mesh(track(sphere()), fur);
    paw.scale.setScalar(armRadius * 1.15);
    paw.position.y = -armLength;
    pivot.add(paw);
    return { pivot };
  };
  const armLeft = arm(-1);
  const armRight = arm(1);

  // --- Head -----------------------------------------------------------------
  const head = new THREE.Group();
  head.position.set(0, headCentre, 0);
  rig.add(head);
  const headMesh = new THREE.Mesh(track(sphere()), fur);
  headMesh.scale.setScalar(headRadius);
  head.add(headMesh);

  // Muzzle, nose, eyes: the face is what makes the figure read as an animal.
  const muzzle = new THREE.Mesh(track(sphere()), markings);
  muzzle.scale.set(headRadius * 0.5, headRadius * 0.36, headRadius * spec.muzzleShare * 1.3);
  muzzle.position.set(0, -headRadius * 0.2, headRadius * 0.78);
  head.add(muzzle);
  const nose = new THREE.Mesh(track(sphere()), eyes);
  nose.scale.setScalar(headRadius * 0.13);
  nose.position.set(0, -headRadius * 0.16, headRadius * (0.78 + spec.muzzleShare * 0.9));
  head.add(nose);

  const highlight = new THREE.MeshBasicMaterial({ color: 0xffffff });
  materials.push(highlight as unknown as THREE.MeshLambertMaterial);
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(track(sphere()), eyes);
    eye.scale.set(headRadius * 0.12, headRadius * 0.14, headRadius * 0.08);
    eye.position.set(side * headRadius * 0.4, headRadius * 0.1, headRadius * 0.86);
    head.add(eye);
    const glint = new THREE.Mesh(track(sphere()), highlight);
    glint.scale.setScalar(headRadius * 0.045);
    glint.position.set(
      side * headRadius * 0.4 - headRadius * 0.03,
      headRadius * 0.15,
      headRadius * 0.94,
    );
    head.add(glint);
  }

  // Ears: round for the bear, upright points for the cat and fox.
  for (const side of [-1, 1]) {
    if (spec.ears === "round") {
      const outer = new THREE.Mesh(track(sphere()), fur);
      outer.scale.set(headRadius * 0.3, headRadius * 0.3, headRadius * 0.16);
      outer.position.set(side * headRadius * 0.62, headRadius * 0.72, -headRadius * 0.04);
      head.add(outer);
      const inner = new THREE.Mesh(track(sphere()), markings);
      inner.scale.set(headRadius * 0.17, headRadius * 0.17, headRadius * 0.08);
      inner.position.set(side * headRadius * 0.62, headRadius * 0.7, headRadius * 0.04);
      head.add(inner);
      continue;
    }
    const earHeight = headRadius * (spec.ears === "tufted" ? 0.66 : 0.6);
    const earRadius = headRadius * (spec.ears === "tufted" ? 0.27 : 0.24);
    const outer = new THREE.Mesh(track(new THREE.ConeGeometry(earRadius, earHeight, 12)), fur);
    outer.position.set(side * headRadius * 0.56, headRadius * 0.78, 0);
    outer.rotation.z = side * 0.24;
    head.add(outer);
    const inner = new THREE.Mesh(
      track(new THREE.ConeGeometry(earRadius * 0.55, earHeight * 0.8, 10)),
      markings,
    );
    inner.position.set(side * headRadius * 0.56, headRadius * 0.76, headRadius * 0.06);
    inner.rotation.z = side * 0.24;
    head.add(inner);
    if (spec.ears === "tufted") {
      const tuft = new THREE.Mesh(track(new THREE.ConeGeometry(earRadius * 0.4, earHeight * 0.45, 8)), markings);
      tuft.position.set(side * headRadius * 0.6, headRadius * 1.06, 0);
      tuft.rotation.z = side * 0.3;
      head.add(tuft);
    }
  }

  // --- Tail -----------------------------------------------------------------
  const tail = new THREE.Group();
  tail.position.set(0, torsoCentre, -torsoRadius * 0.95);
  rig.add(tail);
  if (spec.tail === "nub") {
    const nub = new THREE.Mesh(track(sphere()), markings);
    nub.scale.setScalar(height * 0.07);
    tail.add(nub);
  } else if (spec.tail === "long") {
    const length = height * 0.32;
    const tailMesh = new THREE.Mesh(track(capsule(height * 0.033, length)), fur);
    tailMesh.position.set(0, length * 0.4, -length * 0.3);
    tailMesh.rotation.x = -0.9;
    tail.add(tailMesh);
    const tip = new THREE.Mesh(track(sphere()), markings);
    tip.scale.setScalar(height * 0.04);
    tip.position.set(0, length * 0.68, -length * 0.72);
    tail.add(tip);
  } else {
    const length = height * 0.34;
    const bushy = new THREE.Mesh(track(new THREE.ConeGeometry(height * 0.09, length, 14)), fur);
    bushy.position.set(0, length * 0.32, -length * 0.42);
    bushy.rotation.x = -2.1;
    tail.add(bushy);
    const tip = new THREE.Mesh(track(sphere()), markings);
    tip.scale.setScalar(height * 0.075);
    tip.position.set(0, length * 0.5, -length * 0.78);
    tail.add(tip);
  }

  // --- Class gear ------------------------------------------------------------
  if (spec.gear.pauldrons) {
    for (const side of [-1, 1]) {
      const plate = new THREE.Mesh(track(sphere()), trim);
      plate.scale.set(height * 0.11, height * 0.055, height * 0.11);
      plate.position.set(side * torsoRadius * 0.95, shoulderY + height * 0.02, 0);
      rig.add(plate);
    }
  }
  if (spec.gear.satchel) {
    const bag = new THREE.Mesh(track(new THREE.BoxGeometry(height * 0.16, height * 0.14, height * 0.08)), trim);
    bag.position.set(torsoRadius * 0.8, torsoCentre - torsoHeight * 0.12, torsoRadius * 0.3);
    bag.rotation.z = 0.12;
    rig.add(bag);
  }
  if (spec.gear.staff) {
    const staff = new THREE.Mesh(track(new THREE.CylinderGeometry(height * 0.016, height * 0.02, height * 1.12, 8)), trim);
    staff.position.set(torsoRadius + height * 0.16, height * 0.56, height * 0.02);
    staff.rotation.z = 0.05;
    rig.add(staff);
    const focus = new THREE.Mesh(track(sphere()), markings);
    focus.scale.setScalar(height * 0.05);
    focus.position.set(torsoRadius + height * 0.13, height * 1.1, height * 0.02);
    rig.add(focus);
  }
  if (spec.gear.bow) {
    const bow = new THREE.Mesh(
      track(new THREE.TorusGeometry(height * 0.24, height * 0.015, 8, 24, Math.PI * 1.15)),
      trim,
    );
    bow.position.set(torsoRadius + height * 0.1, shoulderY, height * 0.04);
    bow.rotation.z = Math.PI * 0.42;
    rig.add(bow);
  }
  if (spec.gear.quiver) {
    const quiver = new THREE.Mesh(track(new THREE.CylinderGeometry(height * 0.05, height * 0.045, height * 0.26, 10)), trim);
    quiver.position.set(-torsoRadius * 0.55, torsoCentre + torsoHeight * 0.18, -torsoRadius * 0.7);
    quiver.rotation.x = 0.5;
    rig.add(quiver);
  }

  // --- Animation ------------------------------------------------------------
  let phase = 0;
  const update = (dtSeconds: number, moving: boolean, facingRadians: number): void => {
    phase += Math.max(0, dtSeconds) * (moving ? 10 : 2.4);
    const swing = moving ? Math.sin(phase) * 0.55 : Math.sin(phase * 0.5) * 0.05;
    armLeft.pivot.rotation.x = swing;
    armRight.pivot.rotation.x = -swing;
    legLeft.pivot.rotation.x = -swing * 0.8;
    legRight.pivot.rotation.x = swing * 0.8;
    rig.position.y = moving
      ? Math.abs(Math.sin(phase)) * 0.02
      : Math.sin(phase * 0.5) * 0.006;
    head.rotation.z = Math.sin(phase * 0.35) * 0.02;
    tail.rotation.y = Math.sin(phase * 0.6) * 0.25;
    root.rotation.y = facingRadians;
  };

  return {
    group: root,
    update,
    setOpacity(opacity: number): void {
      const alpha = Math.max(0, Math.min(1, opacity));
      for (const material of materials) {
        const fading = alpha < 1;
        if (material.transparent !== fading) {
          material.transparent = fading;
          material.needsUpdate = true;
        }
        material.opacity = alpha;
      }
    },
    dispose(): void {
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      root.clear();
    },
  };
}

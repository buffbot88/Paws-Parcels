/**
 * The authored Clover Village hero assets, loaded into the shipped 3D scene.
 *
 * This is the promotion of the approved prototype models: the Post Office, the
 * café / Research Shop / Florist frontages, the central garden, its benches and
 * lanterns, and the mailbox. It only builds a `THREE.Group`; Phaser still owns
 * simulation, collision, input and the network.
 */
import * as THREE from "three";
import {
  CLOVER_VILLAGE_GLB_PLACEMENTS,
  type CloverGlbPlacement,
} from "../game/cloverVillageGlb.ts";

export interface CloverVillageGlb {
  readonly group: THREE.Group;
  dispose(): void;
}

async function loadModel(
  loader: { loadAsync: (path: string) => Promise<{ scene: THREE.Object3D }> },
  placement: CloverGlbPlacement,
): Promise<THREE.Object3D | null> {
  try {
    const gltf = await loader.loadAsync(placement.model);
    console.info(`[village-glb] loaded ${placement.id}`);
    return gltf.scene;
  } catch (error) {
    console.warn(`[village-glb] ${placement.id} unavailable`, error);
    return null;
  }
}

/**
 * Load every approved model, place it at its authored transform, and add the
 * village's golden-hour rig and ground shadow receiver.
 *
 * Returns `null` if any model fails, so the caller can leave the complete 2D
 * cutout village in place rather than ship a half-built square.
 */
export async function buildCloverVillageGlb(): Promise<CloverVillageGlb | null> {
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const loader = new GLTFLoader();
  const models = await Promise.all(
    CLOVER_VILLAGE_GLB_PLACEMENTS.map((placement) => loadModel(loader, placement)),
  );
  if (models.some((model) => model === null)) return null;

  const group = new THREE.Group();
  group.name = "clover-village-glb";

  // The billboard world is unlit; the GLBs carry baked PBR maps and need a rig.
  // The same NW key as the prototype keeps shadows falling SE.
  const sky = new THREE.HemisphereLight(0xfff0d8, 0x3f6136, 0.85);
  group.add(sky);

  const sun = new THREE.DirectionalLight(0xffdfae, 2.2);
  sun.position.set(20.5, 32, 18.5);
  sun.target.position.set(37.5, 0, 28);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -40;
  sun.shadow.camera.right = 40;
  sun.shadow.camera.top = 40;
  sun.shadow.camera.bottom = -40;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 100;
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004;
  group.add(sun, sun.target);

  const fill = new THREE.DirectionalLight(0xbcd0e8, 0.35);
  fill.position.set(51, 9, 40);
  group.add(fill);

  // The ground layer is unlit MeshBasicMaterial, so a transparent shadow
  // receiver is how the village gets contact shadows without changing the
  // authored cutout colours.
  const shadowGround = new THREE.Mesh(
    new THREE.PlaneGeometry(96, 96),
    new THREE.ShadowMaterial({ opacity: 0.28 }),
  );
  shadowGround.rotation.x = -Math.PI / 2;
  shadowGround.position.set(37.5, 0.05, 37.5);
  shadowGround.receiveShadow = true;
  shadowGround.renderOrder = 1;
  group.add(shadowGround);

  for (const [index, placement] of CLOVER_VILLAGE_GLB_PLACEMENTS.entries()) {
    const source = models[index];
    if (source === null || source === undefined) return null;
    const instance = source.clone(true);
    instance.name = `clover-glb-${placement.id}`;
    instance.position.set(placement.x, 0, placement.z);
    instance.rotation.y = placement.yaw;
    instance.scale.setScalar(placement.scale);
    instance.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    });
    group.add(instance);
  }

  return {
    group,
    dispose(): void {
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      const textures = new Set<THREE.Texture>();
      group.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        geometries.add(mesh.geometry);
        const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of list) {
          materials.add(material);
          for (const value of Object.values(material as unknown as Record<string, unknown>)) {
            if (value instanceof THREE.Texture) textures.add(value);
          }
        }
      });
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      for (const texture of textures) texture.dispose();
      group.clear();
    },
  };
}

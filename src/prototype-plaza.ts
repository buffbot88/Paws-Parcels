/**
 * Dev-only Post Office plaza prototype (see prototype-plaza.html).
 *
 * Boots a bare Three.js stage — no Phaser, no auth, no server — with the
 * player's own camera (CAMERA_3D) parked on the plaza, the golden-hour
 * lighting rig, and the GLB mailbox + Post Office pipeline. Capture with
 * `?labels=0` for a clean frame.
 *
 * Query params: focus=x,y · labels=0|1 (default 1).
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { CAMERA_3D, placeCamera } from "./render3d/camera3d.ts";
import { GAME_HEIGHT, GAME_WIDTH } from "./game/GameConfig.ts";
import { buildPlazaStage } from "./prototype/plazaStage.ts";
import {
  CLOVER_CONTEXT_BUILDINGS,
  type ContextBuilding,
} from "./prototype/villageContext.ts";

const params = new URLSearchParams(window.location.search);
const showLabels = params.get("labels") !== "0";
const focusParam = params.get("focus")?.split(",").map(Number) ?? [];

const host = document.getElementById("plaza-stage");
if (host === null) throw new Error("prototype-plaza.html needs #plaza-stage");

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(GAME_WIDTH, GAME_HEIGHT);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
host.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fc08a);
scene.fog = new THREE.Fog(0xa8c096, 46, 110);

const camera = new THREE.PerspectiveCamera(
  CAMERA_3D.fovDeg,
  GAME_WIDTH / GAME_HEIGHT,
  CAMERA_3D.nearTiles,
  CAMERA_3D.farTiles,
);

async function boot(): Promise<void> {
  let mailbox: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/clover_mailbox.glb");
    mailbox = gltf.scene;
    console.info("[plaza-prototype] mailbox GLB loaded");
  } catch (error) {
    console.warn("[plaza-prototype] mailbox GLB unavailable", error);
  }
  let postOffice: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/clover_post_office.glb");
    postOffice = gltf.scene;
    console.info("[plaza-prototype] post office GLB loaded");
  } catch (error) {
    console.warn("[plaza-prototype] post office GLB unavailable", error);
  }
  const authoredShops: Partial<Record<ContextBuilding["id"], THREE.Object3D>> = {};
  await Promise.all(
    CLOVER_CONTEXT_BUILDINGS.map(async (building) => {
      try {
        const gltf = await new GLTFLoader().loadAsync(building.model);
        authoredShops[building.id] = gltf.scene;
      } catch (error) {
        console.warn(`[plaza-prototype] ${building.id} GLB unavailable`, error);
      }
    }),
  );
  let villageTree: THREE.Object3D | null = null;
  let bench: THREE.Object3D | null = null;
  let lantern: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/village_tree_v3.glb");
    villageTree = gltf.scene;
  } catch (error) {
    console.warn("[plaza-prototype] village canopy GLB unavailable", error);
  }
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/bench_clover.glb");
    bench = gltf.scene;
  } catch (error) {
    console.warn("[plaza-prototype] bench GLB unavailable", error);
  }
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/lantern_post_clover.glb");
    lantern = gltf.scene;
  } catch (error) {
    console.warn("[plaza-prototype] lantern post GLB unavailable", error);
  }
  const stage = buildPlazaStage(
    mailbox,
    postOffice,
    { villageModels: { tree: villageTree, bench, lantern } },
    authoredShops,
  );
  stage.setLabelsVisible(showLabels);
  scene.add(stage.group);
  const focus =
    focusParam.length === 2 && focusParam.every((n) => Number.isFinite(n))
      ? { x: focusParam[0] as number, z: focusParam[1] as number }
      : stage.focus;
  placeCamera(camera, CAMERA_3D, focus);
  (window as { __plazaReady?: boolean }).__plazaReady = true;
  // Dev-only inspection handle (pixel sampling, camera checks). Never shipped.
  (window as { __plazaDebug?: unknown }).__plazaDebug = { scene, camera, renderer };
  renderer.setAnimationLoop(() => {
    renderer.render(scene, camera);
  });
}

void boot();

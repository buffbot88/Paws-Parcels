/**
 * Dev-only Post Office garden prototype (see prototype-garden.html).
 *
 * Same rules as the plaza prototype: bare Three.js stage, the player's own
 * camera (CAMERA_3D), the golden-hour rig, GLB mailbox + Post Office v4,
 * plus the dressing layer that owns the frontage.
 *
 * Query params:
 *  - labels=0|1   hide the dev tags (default 1)
 *  - focus=x,z    override the parked focus point
 *  - pull=<n>     review-only: slide the camera back along its own axis by n×
 *                 (1 = shipped framing). Does not change fov, pitch or yaw.
 *  - view=wide    review-only: fill the browser with a 16:9 village overview
 *                 showing the square and all three authored shop frontages.
 *  - annotate=1   review-only: overlay the GLB / dressing ownership callouts.
 *  - rebuild=1    review-only A/B: stand the research shop rebuilt from its
 *                 saved recipe with the updated Ultima3D beside the shipped
 *                 GLB, so the re-baked atlas is judged in the same light.
 *                 The rebuilt model comes from `tmp/` (gitignored, dev-only).
 *  - garden=1     review-only: park the Ultima3D kerb ring, the
 *                 `garden_bed_planting` GLB (soil, clover, dense planting) and the
 *                 `courier_statue` GLB at the central bed (GARDEN_BED), so the
 *                 garden reads as the village
 *                 centrepiece against the Post Office, with the bench and lantern
 *                 GLBs instanced around it. Placement is review-only
 *                 until the route check in
 *                 design/assets/clover-village-central-composition.md is
 *                 approved; nothing here changes the shipped map.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { CAMERA_3D, placeCamera } from "./render3d/camera3d.ts";
import { GAME_HEIGHT, GAME_WIDTH } from "./game/GameConfig.ts";
import {
  buildGardenStage,
  GARDEN_BED,
  GARDEN_BENCHES,
  GARDEN_LANTERNS,
} from "./prototype/gardenStage.ts";
import {
  CLOVER_CONTEXT_BUILDINGS,
  buildingPlacement,
  type ContextBuilding,
} from "./prototype/villageContext.ts";
import { labelSprite } from "./prototype/plazaStage.ts";

const params = new URLSearchParams(window.location.search);
const showLabels = params.get("labels") !== "0";
const focusParam = params.get("focus")?.split(",").map(Number) ?? [];
const pull = Math.min(Math.max(Number(params.get("pull") ?? "1") || 1, 0.5), 3);
const annotate = params.get("annotate") === "1";

/**
 * Dev-only scale test for the village tree hero asset (v1): stands east of
 * the Post Office so all three approved assets read in one frame.
 */
const treeVariant = params.get("tree");
const treeTest = treeVariant === "1" || treeVariant === "2" || treeVariant === "3" || treeVariant === "4";
/**
 * Dev-only placement test for the garden edging ring: the solid, raised bed
 * boundary that will make the garden the centre of the plaza.
 */
const gardenTest = params.get("garden") === "1";
/** Review-only wide framing for judging the village as a connected environment. */
const wideView = params.get("view") === "wide";
/**
 * Review-only A/B of one asset rebuilt from its saved recipe: `tmp/u3d-rebuild.mjs`
 * writes the export, and `tmp/` is gitignored, so the dev server serves it and
 * no build step ever copies it into `dist`.
 */
const rebuildCompare = params.get("rebuild") === "1";
const REBUILT_SHOP_MODEL = "/tmp/review/research_shop_v1_rebuild.glb";
/** Gap between the shipped shop's origin and its twin's, in tiles. */
const REBUILT_SHOP_OFFSET = 7;
/** Midpoint of the shipped shop and its twin: the framing that shows both. */
const REBUILD_FOCUS = (() => {
  const shipped = CLOVER_CONTEXT_BUILDINGS.find((b) => b.id === "research-shop");
  if (shipped === undefined) return null;
  const spot = buildingPlacement(shipped);
  return { x: spot.x + REBUILT_SHOP_OFFSET / 2, z: spot.z };
})();
/** Bed centre, shared with the dressing layer: tile (37, 27.2) -> tile + 0.5. */
const GARDEN_CENTRE = { x: GARDEN_BED.x, z: GARDEN_BED.z };

const host = document.getElementById("plaza-stage");
if (host === null) throw new Error("prototype-garden.html needs #plaza-stage");

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(GAME_WIDTH, GAME_HEIGHT);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
host.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fc08a);
scene.fog = wideView
  ? new THREE.Fog(0xa8c096, 90, 180)
  : new THREE.Fog(0xa8c096, 46, 110);

const camera = new THREE.PerspectiveCamera(
  CAMERA_3D.fovDeg,
  GAME_WIDTH / GAME_HEIGHT,
  CAMERA_3D.nearTiles,
  CAMERA_3D.farTiles,
);

// Review-only A/B: drop the dev banner so the tags on both shops are legible in
// the capture.
if (rebuildCompare) document.querySelector(".prototype-note")?.remove();

// Review-only wide mode: fill the browser with the 16:9 stage and drop the
// dev banner, so the capture is the village rather than the page chrome.
if (wideView) {
  const width = Math.min(window.innerWidth, 1600);
  const height = Math.round((width * 9) / 16);
  renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  host.style.width = `${width}px`;
  host.style.height = `${height}px`;
  document.querySelector(".prototype-note")?.remove();
}

async function boot(): Promise<void> {
  let mailbox: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/clover_mailbox.glb");
    mailbox = gltf.scene;
  } catch (error) {
    console.warn("[garden-prototype] mailbox GLB unavailable", error);
  }
  let postOffice: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/clover_post_office_v4.glb");
    postOffice = gltf.scene;
    console.info("[garden-prototype] post office v4 GLB loaded");
  } catch (error) {
    console.warn("[garden-prototype] post office v4 GLB unavailable", error);
  }
  let parcelStack: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/parcel_stack_v1.glb");
    parcelStack = gltf.scene;
    console.info("[garden-prototype] parcel stack GLB loaded (porch dressing)");
  } catch (error) {
    console.warn("[garden-prototype] parcel stack GLB unavailable", error);
  }
  let postBox: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/post_box_v1.glb");
    postBox = gltf.scene;
    console.info("[garden-prototype] post box GLB loaded (frontage dressing)");
  } catch (error) {
    console.warn("[garden-prototype] post box GLB unavailable", error);
  }
  let villageTree: THREE.Object3D | null = null;
  try {      const gltf = await new GLTFLoader().loadAsync("/experimental/clover_palm_v1.glb");
      villageTree = gltf.scene;
      console.info("[garden-prototype] village palm GLB loaded (map-derived forest)");
  } catch (error) {
    console.warn("[garden-prototype] village canopy GLB unavailable", error);
  }
  let bench: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/bench_clover.glb");
    bench = gltf.scene;
    console.info("[garden-prototype] bench GLB loaded");
  } catch (error) {
    console.warn("[garden-prototype] bench GLB unavailable", error);
  }
  let lantern: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync("/experimental/lantern_post_clover.glb");
    lantern = gltf.scene;
    console.info("[garden-prototype] lantern post GLB loaded");
  } catch (error) {
    console.warn("[garden-prototype] lantern post GLB unavailable", error);
  }
  let tree: THREE.Object3D | null = null;
  if (treeTest) {
    try {
      const gltf = await new GLTFLoader().loadAsync(
        treeVariant === "4"
          ? "/experimental/village_tree_v3.glb"
          : treeVariant === "3"
            ? "/experimental/village_tree_v2b.glb"
          : treeVariant === "2"
            ? "/experimental/village_tree_v2.glb"
            : "/experimental/village_tree.glb",
      );
      tree = gltf.scene;
      console.info("[garden-prototype] village tree GLB loaded (scale test)");
    } catch (error) {
      console.warn("[garden-prototype] village tree GLB unavailable", error);
    }
  }
  const authoredShops: Partial<Record<ContextBuilding["id"], THREE.Object3D>> = {};
  await Promise.all(
    CLOVER_CONTEXT_BUILDINGS.map(async (building) => {
      try {
        const gltf = await new GLTFLoader().loadAsync(building.model);
        authoredShops[building.id] = gltf.scene;
        console.info(`[garden-prototype] ${building.id} GLB loaded at its verified footprint`);
      } catch (error) {
        console.warn(`[garden-prototype] ${building.id} GLB unavailable`, error);
      }
    }),
  );
  let rebuiltShop: THREE.Object3D | null = null;
  if (rebuildCompare) {
    try {
      const gltf = await new GLTFLoader().loadAsync(REBUILT_SHOP_MODEL);
      rebuiltShop = gltf.scene;
      console.info("[garden-prototype] rebuilt research shop GLB loaded (A/B review)");
    } catch (error) {
      console.warn("[garden-prototype] rebuilt research shop GLB unavailable", error);
    }
  }
  let garden: THREE.Object3D | null = null;
  if (gardenTest) {
    try {
      const gltf = await new GLTFLoader().loadAsync("/experimental/garden_edging_ring.glb");
      garden = gltf.scene;
      console.info("[garden-prototype] garden edging ring GLB loaded (placement test)");
    } catch (error) {
      console.warn("[garden-prototype] garden edging ring GLB unavailable", error);
    }
  }
  let bed: THREE.Object3D | null = null;
  if (gardenTest) {
    try {
      const gltf = await new GLTFLoader().loadAsync("/experimental/garden_bed_planting.glb");
      bed = gltf.scene;
      console.info("[garden-prototype] garden bed planting GLB loaded");
    } catch (error) {
      console.warn("[garden-prototype] garden bed planting GLB unavailable", error);
    }
  }
  let statue: THREE.Object3D | null = null;
  if (gardenTest) {
    try {
      const gltf = await new GLTFLoader().loadAsync("/experimental/courier_statue.glb");
      statue = gltf.scene;
      console.info("[garden-prototype] courier statue GLB loaded");
    } catch (error) {
      console.warn("[garden-prototype] courier statue GLB unavailable", error);
    }
  }
  const stage = buildGardenStage(mailbox, postOffice, authoredShops, {
    // The A/B is judged on the buildings: the map-derived canopy crowds both
    // frontages and hides the thing under review, so this mode stands clear.
    tree: rebuildCompare ? null : villageTree,
    bench,
    lantern,
  }, { parcelStack, postBox });
  stage.setLabelsVisible(showLabels);
  scene.add(stage.group);
  if (rebuildCompare && rebuiltShop !== null) {
    // Same recipe, same placement rule, same light: the shipped GLB stands on
    // its verified footprint and the rebuilt export stands a few tiles east of
    // it, tagged so a capture cannot be misread. No map or shipment change.
    const shipped = CLOVER_CONTEXT_BUILDINGS.find((b) => b.id === "research-shop");
    if (shipped !== undefined) {
      const spot = buildingPlacement(shipped);
      const twin = rebuiltShop;
      twin.position.set(spot.x + REBUILT_SHOP_OFFSET, 0, spot.z);
      twin.rotation.y = spot.yaw;
      twin.scale.setScalar(spot.scale);
      twin.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });
      scene.add(twin);
      const bounds = new THREE.Box3().setFromObject(twin);
      const label = labelSprite("REBUILT — ULTIMA3D 18df2bf", 0.5);
      label.position.set(spot.x + REBUILT_SHOP_OFFSET, bounds.max.y + 0.55, spot.z);
      label.visible = showLabels;
      scene.add(label);
    }
  }
  if (tree !== null) {
    // Radially composed, so no facing turn: stands on the meadow east of the
    // Post Office, clear of the dressed beds.
    tree.position.set(44, 0, 20.5);
    tree.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    scene.add(tree);
  }
  if (garden !== null) {
    // Radially composed, so no facing turn: the ring is axially symmetric. The
    // GLB's outer face lands on r 3.0 from its own origin.
    garden.position.set(GARDEN_CENTRE.x, 0, GARDEN_CENTRE.z);
    garden.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    scene.add(garden);
  }
  if (bed !== null) {
    // Radially composed, like the ring: its soil edge (r 2.64) sits just inside
    // the kerb's inner face, so the planting fills the bed without poking out.
    bed.position.set(GARDEN_CENTRE.x, 0, GARDEN_CENTRE.z);
    bed.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    scene.add(bed);
  }
  if (statue !== null) {
    // The statue is authored to face the spawn side of the square (the builder
    // turns the figure 180° after the first pass faced away), so no rotation is
    // applied here. It stands at the bed centre, in the hole the planting
    // reserves for its plinth.
    statue.position.set(GARDEN_CENTRE.x, 0, GARDEN_CENTRE.z);
    statue.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    scene.add(statue);
  }
  if (gardenTest && bench !== null) {
    // One bench GLB, two mirrored placements. The model is authored facing +Y,
    // so each placement's yaw turns the seat toward the statue.
    bench.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    for (const spot of GARDEN_BENCHES) {
      const model = bench.clone(true);
      model.position.set(spot.x, 0, spot.z);
      model.rotation.y = spot.yaw;
      scene.add(model);
    }
  }
  if (gardenTest && lantern !== null) {
    // Axially symmetric, so the porch pair and the plaza pair share one GLB
    // with no facing turn.
    lantern.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    for (const spot of GARDEN_LANTERNS) {
      const model = lantern.clone(true);
      model.position.set(spot.x, 0, spot.z);
      scene.add(model);
    }
  }
  const focus =
    focusParam.length === 2 && focusParam.every((n) => Number.isFinite(n))
      ? { x: focusParam[0] as number, z: focusParam[1] as number }
      : rebuildCompare && REBUILD_FOCUS !== null
        ? REBUILD_FOCUS
        : garden !== null
          ? GARDEN_CENTRE
          : stage.focus;
  if (wideView) {
    // Fixed review camera: high enough to read the Post Office, the square,
    // all three context frontages and the road beyond the south gate.
    camera.fov = 54;
    camera.updateProjectionMatrix();
    camera.position.set(38, 44, 88);
    camera.lookAt(38, 0, 45);
    camera.updateMatrixWorld();
  } else {
    placeCamera(camera, CAMERA_3D, focus);
  }

  // Review-only widened framing: move back along the camera's own axis.
  if (!wideView && pull !== 1) {
    camera.position.set(
      focus.x + (camera.position.x - focus.x) * pull,
      camera.position.y * pull,
      focus.z + (camera.position.z - focus.z) * pull,
    );
    camera.lookAt(focus.x, 0, focus.z);
    camera.updateMatrixWorld();
  }

  if (annotate) drawOwnershipAnnotations(camera);

  (window as { __plazaReady?: boolean }).__plazaReady = true;
  (window as { __plazaDebug?: unknown }).__plazaDebug = { scene, camera, renderer, pull };
  renderer.setAnimationLoop(() => {
    renderer.render(scene, camera);
  });
}

/**
 * Review overlay: marks what the building GLB owns and what this prototype's
 * dressing layer owns. Anchors project through the live camera, so the callouts
 * stay on their subjects in any framing.
 */
function drawOwnershipAnnotations(cam: THREE.PerspectiveCamera): void {
  if (host === null) return;
  const layer = document.createElement("div");
  layer.style.position = "absolute";
  layer.style.inset = "0";
  layer.style.pointerEvents = "none";
  layer.style.fontFamily = "Georgia, serif";
  host.style.position = "relative";
  host.appendChild(layer);

  const notes: Array<{ text: string; at: [number, number, number]; owner: "glb" | "dress"; dx: number; dy: number }> = [
    { text: "GLB — architecture, roof, sign, arch, banners, window boxes", at: [37.5, 3.6, 22.6], owner: "glb", dx: -320, dy: -34 },
    { text: "GLB — plinth, porch and steps", at: [36.2, 1.1, 22.9], owner: "glb", dx: -250, dy: 26 },
    { text: "dressing — flagstone approach", at: [37.5, 0.06, 24.9], owner: "dress", dx: 30, dy: 66 },
    { text: "dressing — crescent beds, edging, blooms", at: [35.3, 0.5, 24.9], owner: "dress", dx: -250, dy: 44 },
    { text: "GLB — bench and lantern, instanced", at: [40.2, 0.6, 30.4], owner: "glb", dx: 24, dy: 18 },
    { text: "dressing — planters, props, approach", at: [39.2, 0.5, 23.1], owner: "dress", dx: 40, dy: -30 },
  ];

  const colors = { glb: "#8fd0ff", dress: "#ffcf7a" };
  for (const note of notes) {
    const projected = new THREE.Vector3(note.at[0], note.at[1], note.at[2]).project(cam);
    const x = ((projected.x + 1) / 2) * GAME_WIDTH;
    const y = ((1 - projected.y) / 2) * GAME_HEIGHT;

    const dot = document.createElement("div");
    dot.style.position = "absolute";
    dot.style.left = `${x - 4}px`;
    dot.style.top = `${y - 4}px`;
    dot.style.width = "8px";
    dot.style.height = "8px";
    dot.style.borderRadius = "50%";
    dot.style.background = colors[note.owner];
    dot.style.boxShadow = "0 0 6px rgba(0,0,0,0.6)";
    layer.appendChild(dot);

    const border = note.owner === "glb" ? "rgba(143,208,255,0.75)" : "rgba(255,207,122,0.8)";
    const label = document.createElement("div");
    label.textContent = note.text;
    label.style.position = "absolute";
    label.style.left = `${x + note.dx}px`;
    label.style.top = `${y + note.dy}px`;
    label.style.maxWidth = "230px";
    label.style.padding = "5px 8px";
    label.style.font = "600 11px/1.35 Georgia, serif";
    label.style.color = "#f7f1e2";
    label.style.background = "rgba(18, 24, 18, 0.86)";
    label.style.border = `1px solid ${border}`;
    label.style.borderRadius = "6px";
    layer.appendChild(label);
  }
}

void boot();

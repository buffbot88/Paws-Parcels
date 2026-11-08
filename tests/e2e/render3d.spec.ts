/**
 * The 3D world renderer.
 *
 * Phaser still owns the game — input, entities, network, HUD — and the WebGL
 * canvas owns the frame. This spec proves the handover from a real browser:
 * the world canvas exists and fills the window, the sprite camera never paints,
 * and the frame is a varied scene rather than a blank buffer. The 3D world is
 * the only renderer; `?renderer=2d` is a retired value that opens 3D too.
 * Whether the frame *looks* right is a human review
 * task: the captures
 * it writes are the frames to look at.
 */
import { expect, test } from "@playwright/test";
import { SEL, bootToOverworld, focusCanvas, screenshot } from "./support/harness";

interface RenderState {
  world3dAttached: boolean;
  mainCameraVisible: boolean | null;
  world3dCanvas: { width: number; height: number } | null;
  world3dBox: { x: number; y: number; width: number; height: number } | null;
  spriteBox: { x: number; y: number; width: number; height: number } | null;
  containerBox: { x: number; y: number; width: number; height: number } | null;
  hudLayerZ: number;
  worldCanvasZ: number;
  imageObjects: number;
}

/** Read the renderer handover state straight from the live page. */
async function readRenderState(page: import("@playwright/test").Page): Promise<RenderState> {
  return page.evaluate(() => {
    const win = window as unknown as {
      game?: { scene?: { getScene?: (key: string) => unknown } };
    };
    const scene = win.game?.scene?.getScene?.("overworld") as
      | {
          cameras?: { main?: { visible?: boolean } };
          world3d?: unknown;
          children?: { list: readonly { type?: string }[] };
        }
      | null
      | undefined;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-renderer="world3d"]');
    const sprite = document.querySelector<HTMLCanvasElement>(
      "#game-container > canvas:not([data-renderer])",
    );
    const hudLayer = document.getElementById("hud-layer");
    const box = (node: Element | null): RenderState["world3dBox"] => {
      if (node === null) return null;
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    return {
      world3dAttached: scene?.world3d !== null && scene?.world3d !== undefined,
      mainCameraVisible: scene?.cameras?.main?.visible ?? null,
      world3dCanvas:
        canvas === null ? null : { width: canvas.width, height: canvas.height },
      world3dBox: box(canvas),
      spriteBox: box(sprite),
      containerBox: box(document.getElementById("game-container")),
      hudLayerZ: hudLayer === null ? 0 : Number(getComputedStyle(hudLayer).zIndex),
      worldCanvasZ: canvas === null ? 0 : Number(getComputedStyle(canvas).zIndex),
      // The retired sprite world was built from Image objects (ground tiles,
      // set pieces). Entity art is drawn by Sprite/Container classes, so a
      // count above zero means a 2D world object still exists.
      imageObjects:
        scene?.children?.list.filter((child) => child.type === "Image").length ?? -1,
    };
  });
}

/**
 * Read the approved Clover Village GLB group from the live scene.
 *
 * `world3d.scene` is private in TypeScript but is the live three.js scene at
 * runtime; this proves the authored models were loaded and attached, not just
 * that the billboard layer rendered.
 */
async function readGlbVillage(page: import("@playwright/test").Page): Promise<{
  children: number;
  meshes: number;
} | null> {
  return page.evaluate(() => {
    const win = window as unknown as {
      game?: { scene?: { getScene?: (key: string) => unknown } };
    };
    const scene = win.game?.scene?.getScene?.("overworld") as
      | { world3d?: { scene?: { getObjectByName?: (name: string) => unknown } } }
      | null
      | undefined;
    const group = scene?.world3d?.scene?.getObjectByName?.("clover-village-glb") as
      | { children: readonly unknown[]; traverse?: (fn: (child: { isMesh?: boolean }) => void) => void }
      | null
      | undefined;
    if (group === null || group === undefined) return null;
    let meshes = 0;
    group.traverse?.((child) => {
      if (child.isMesh === true) meshes += 1;
    });
    return { children: group.children.length, meshes };
  });
}

/**
 * Sample the world canvas on a fixed grid and count distinct colours.
 *
 * A blank or single-texture-filled buffer collapses to a handful of values; a
 * drawn scene does not. The threshold is deliberately far below any real frame
 * so it flags "nothing was drawn", never "drawn differently".
 */
async function distinctCanvasColours(page: import("@playwright/test").Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-renderer="world3d"]');
    if (canvas === null) return 0;
    const columns = 80;
    const rows = 45;
    const sample = document.createElement("canvas");
    sample.width = columns;
    sample.height = rows;
    const context = sample.getContext("2d");
    if (context === null) return 0;
    context.drawImage(canvas, 0, 0, columns, rows);
    const data = context.getImageData(0, 0, columns, rows).data;
    const seen = new Set<string>();
    for (let i = 0; i < data.length; i += 4) {
      seen.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    }
    return seen.size;
  });
}

test.describe("3D world renderer", () => {
  test("the shipped default draws the world in WebGL and the HUD stays on top", async ({
    page,
  }) => {
    const collector = await bootToOverworld(page);
    await focusCanvas(page);
    await page.waitForTimeout(1_000);

    await expect
      .poll(async () => (await readRenderState(page)).world3dAttached, { timeout: 30_000 })
      .toBe(true);
    await expect.poll(() => readGlbVillage(page), { timeout: 30_000 }).not.toBeNull();
    const glb = await readGlbVillage(page);
    expect(glb!.meshes).toBeGreaterThan(0);

    const state = await readRenderState(page);
    expect(state.world3dAttached).toBe(true);
    // The sprite camera never paints: it must not draw over the world canvas.
    expect(state.mainCameraVisible).toBe(false);
    expect(state.world3dCanvas).not.toBeNull();
    expect(state.world3dCanvas!.width).toBeGreaterThan(100);

    // The world canvas fills the window exactly, as the sprite canvas does.
    expect(state.containerBox).not.toBeNull();
    for (const surface of [state.world3dBox, state.spriteBox]) {
      expect(surface).not.toBeNull();
      expect(Math.abs(surface!.x - state.containerBox!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(surface!.y - state.containerBox!.y)).toBeLessThanOrEqual(1);
      expect(surface!.width).toBeGreaterThan(state.containerBox!.width * 0.98);
      expect(surface!.height).toBeGreaterThan(state.containerBox!.height * 0.98);
    }

    // HUD above the world: the canvas sits under #hud-layer, or a HUD card
    // would be painted over by the world.
    expect(state.worldCanvasZ).toBeLessThan(state.hudLayerZ);

    const colours = await distinctCanvasColours(page);
    expect(colours, `the world canvas drew only ${colours} distinct colours`).toBeGreaterThan(64);

    // The cast keeps its names in 3D: the tags are canvas textures built from the
    // entities' own text objects, so the village is inhabited by named figures
    // rather than anonymous art. Counted in the live scene graph, not asserted
    // from a screenshot — a tag can be drawn and still be invisible to a reader.
    const cast = await page.evaluate(() => {
      interface TexMesh {
        visible?: boolean;
        position?: { x?: number; y?: number; z?: number };
        scale?: { x?: number; y?: number };
        material?: { map?: { image?: unknown } | null; opacity?: number };
      }
      const win = window as unknown as {
        game?: { scene?: { getScene?: (key: string) => unknown } };
      };
      const scene = win.game?.scene?.getScene?.("overworld") as
        | {
            children?: { list: readonly { nameTag?: { text?: string } }[] };
            world3d?: unknown;
          }
        | null
        | undefined;
      const world = scene?.world3d as
        | { characters?: { root?: { children: readonly TexMesh[] } } }
        | undefined;
      const root = world?.characters?.root;
      if (root === undefined) return null;
      const isCanvasTexture = (map: unknown): boolean =>
        typeof map === "object" && map !== null && "isCanvasTexture" in map;
      const inkOf = (source: unknown): number => {
        if (!(source instanceof HTMLCanvasElement)) return -1;
        const probe = document.createElement("canvas");
        probe.width = source.width;
        probe.height = source.height;
        const context = probe.getContext("2d");
        if (context === null) return -1;
        context.drawImage(source, 0, 0);
        const data = context.getImageData(0, 0, probe.width, probe.height).data;
        let ink = 0;
        for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) > 8) ink += 1;
        return ink;
      };
      const tags = root.children.filter((child) => isCanvasTexture(child.material?.map));
      return {
        tagMeshes: tags.length,
        visibleTags: tags.filter((child) => child.visible === true).length,
        tagSizes: tags.map((child) => [child.scale?.x ?? 0, child.scale?.y ?? 0]),
        tagWidths: tags.map((child) => inkOf(child.material?.map?.image)),
        tagY: tags.map((child) => child.position?.y ?? 0),
        sceneChildren: scene?.children?.list.length ?? 0,
      };
    });
    console.log("CAST", JSON.stringify(cast));
    expect(cast).not.toBeNull();
    expect(cast!.sceneChildren).toBeGreaterThan(0);
    expect(cast!.tagMeshes, "no name tags reached the 3D frame").toBeGreaterThan(0);
    // Every tag found is shown — the ones that are not are shadows, which are
    // their own meshes and are checked by the world-canvas assertion above.
    expect(cast!.visibleTags).toBe(cast!.tagMeshes);
    // A tag whose canvas holds no pixels is invisible no matter how it is placed.
    for (const ink of cast!.tagWidths) expect(ink).toBeGreaterThan(0);

    // The player's own courier carries no name plate (it only hid the face):
    // nothing textured floats above the courier's own tile.
    const self = await page.evaluate(() => {
      interface TexMesh {
        position?: { x?: number; y?: number; z?: number };
        scale?: { x?: number; y?: number };
        material?: { map?: { image?: HTMLCanvasElement } | null };
      }
      const win = window as unknown as {
        game?: { scene?: { getScene?: (key: string) => unknown } };
      };
      const scene = win.game?.scene?.getScene?.("overworld") as
        | {
            player?: { x: number; y: number };
            world3d?: unknown;
          }
        | null
        | undefined;
      const world = scene?.world3d as
        | { characters?: { root?: { children: readonly TexMesh[] } } }
        | undefined;
      const root = world?.characters?.root;
      const player = scene?.player;
      if (root === undefined || player === undefined) return null;
      const tilePx = 48;
      const px = player.x / tilePx;
      const pz = player.y / tilePx;
      const near = root.children.find((child) => {
        const image = child.material?.map?.image;
        if (!(image instanceof HTMLCanvasElement)) return false;
        const x = child.position?.x ?? -999;
        const z = child.position?.z ?? -999;
        // Same tile, and off the ground: a tag floats above the figure where its
        // shadow lies flat on the floor, which is what tells the two apart.
        return (
          Math.abs(x - px) < 0.25 && Math.abs(z - pz) < 0.25 && (child.position?.y ?? 0) > 0.5
        );
      });
      return near === undefined ? null : { x: near.position?.x ?? 0, y: near.position?.y ?? 0 };
    });
    expect(self, "the courier's own name plate is hidden").toBeNull();

    await screenshot(page, "render-3d.png");
    collector.expectClean();
  });

  test("the sprite world never paints while the 3D world loads", async ({ page }) => {
    // Hold the hero models at the network so the loading frame is observable.
    // Without that, a fast local load can attach before the probe runs.
    await page.route("**/*.glb", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 8_000));
      await route.continue();
    });
    const collector = await bootToOverworld(page);

    await expect(page.locator("#world-loading")).toBeVisible({ timeout: 15_000 });
    const loading = await readRenderState(page);
    expect(loading.world3dAttached).toBe(false);
    // The sprite camera is hidden before create() builds anything, so there is
    // no 2D frame under the veil — only the Phaser canvas waiting for 3D.
    expect(loading.mainCameraVisible).toBe(false);
    expect(loading.imageObjects).toBe(0);
    expect(loading.spriteBox).not.toBeNull();
    await screenshot(page, "world-loading.png");

    await expect
      .poll(async () => (await readRenderState(page)).world3dAttached, { timeout: 40_000 })
      .toBe(true);
    await expect(page.locator("#world-loading")).toHaveCount(0);
    collector.expectClean();
  });

  test("?renderer=2d opens the shipped 3D world, not a sprite fallback", async ({ page }) => {
    const collector = await bootToOverworld(page, { query: "renderer=2d" });
    await expect
      .poll(async () => (await readRenderState(page)).world3dAttached, { timeout: 30_000 })
      .toBe(true);

    const state = await readRenderState(page);
    expect(state.mainCameraVisible).toBe(false);
    expect(state.imageObjects).toBe(0);
    expect(await page.locator(SEL.world3dCanvas).count()).toBe(1);
    collector.expectClean();
  });
});

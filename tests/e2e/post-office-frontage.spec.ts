/**
 * Post Office frontage — the real keyboard walk.
 *
 * This is the check the collision BFS cannot make: a corridor existing in the
 * data is not a corridor a player can walk. These tests drive real held keys
 * through the server-authoritative input path, one pass west of the garden and
 * one east of it, and capture the framing at spawn, on each approach, and beside
 * Pip.
 *
 * Fails if either lane needs a detour off the route the map authorises, if the
 * interaction badge does not appear at Pip, or if the Post Office door is out of
 * frame from the frontage. The waypoints come from `propBlockedTiles` (the same
 * footprints the client renders), so a prop that creeps back onto an approach
 * fails here as well as in `tests/data/prop-collision.test.ts`.
 *
 * Screenshots: artifacts/playthrough/post-office/*.png
 */
import { test, expect, type Page } from "@playwright/test";
import {
  SEL,
  bootToOverworld,
  focusCanvas,
  holdKey,
  readGameProbe,
  readInteractionPrompt,
  releaseKey,
  screenshotTo,
  type GameProbe,
} from "./support/harness";

/** Pip's home tile, pinned to `src/data/npcs.json`. */
const PIP = { x: 37, y: 24 } as const;
/** The Post Office door, in world units (tile centre). */
const DOOR = { x: 37.5, z: 23.5 } as const;

/**
 * West side: the courier's own lane past the bed, up x33 from the spawn row to
 * the apron, then east to Pip.
 *
 * x33 rather than x34 because the authored south-west bench stands on the free
 * pocket at (35,30) and its west end reaches x34.2; one column in from the
 * bench keeps the courier on paving instead of walking through furniture. The
 * lane is three tiles wide (x32-34), and both ends are pinned by
 * `tests/data/prop-collision.test.ts`.
 */
const WEST_ROUTE = [
  [37, 31], [36, 31], [35, 31], [34, 31], [33, 31], [33, 30], [33, 29],
  [33, 28], [33, 27], [33, 26], [33, 25], [33, 24], [34, 24], [35, 24],
  [36, 24],
] as const;
/** The rest of the circuit, after Pip: up to the door row, east, down the far lane. */
const CIRCUIT_ROUTE = [
  [36, 23], [37, 23], [38, 23], [39, 23], [40, 23], [41, 23], [41, 24],
  [41, 25], [41, 26], [41, 27], [41, 28], [41, 29], [41, 30], [41, 31],
  [40, 31], [39, 31], [38, 31], [37, 31],
] as const;
/** East of the bed: out to the east apron wing (x41), then west along row 24. */
const EAST_ROUTE = [
  [37, 31], [38, 31], [39, 31], [40, 31], [41, 31], [41, 30], [41, 29],
  [41, 28], [41, 27], [41, 26], [41, 25], [41, 24], [40, 24], [39, 24], [38, 24],
] as const;

interface Tile {
  x: number;
  y: number;
}

/**
 * Walk to a tile with real held keys, one axis at a time.
 *
 * Diagonals are refused by the server, so the walk never asks for one. Each
 * step holds the largest remaining axis and stops on the tile boundary; an
 * overshoot is corrected by the next step choosing the opposite key, which is
 * also what catches a route that has stopped being walkable — the guard runs
 * out and the test fails on the tile it could not reach rather than silently
 * teleporting or clipping through a prop.
 */
async function walkTo(page: Page, target: Tile): Promise<GameProbe> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const probe = await readGameProbe(page);
    const player = probe.player;
    if (player === null) throw new Error("courier left the scene mid-walk");
    const dx = target.x - player.tileX;
    const dy = target.y - player.tileY;
    if (dx === 0 && dy === 0) return probe;

    const vertical = Math.abs(dy) >= Math.abs(dx);
    const key = vertical ? (dy < 0 ? "w" : "s") : dx < 0 ? "a" : "d";
    const axis = vertical ? "tileY" : "tileX";
    const goal = vertical ? target.y : target.x;
    const span = vertical ? Math.abs(dy) : Math.abs(dx);

    // Hold the key and watch the tile index. Polling while held is faster and
    // gentler on the intent throttle than fixed bursts, and it stops on the
    // boundary instead of half a tile past it — the earlier burst version spent
    // most of a test's budget waiting out timers.
    await holdKey(page, key);
    const deadline = Date.now() + 1_500 + 900 * span;
    let reached = false;
    while (Date.now() < deadline) {
      const now = (await readGameProbe(page)).player;
      if (now !== null && now[axis] === goal) {
        reached = true;
        break;
      }
    }
    await releaseKey(page, key);
    await page.waitForTimeout(60);
    if (!reached) {
      const stuck = await readGameProbe(page);
      throw new Error(
        `could not walk to ${target.x},${target.y}; stalled at ${JSON.stringify(stuck.player)}`,
      );
    }
  }
  const stuck = await readGameProbe(page);
  throw new Error(
    `did not settle on ${target.x},${target.y}; at ${JSON.stringify(stuck.player)}`,
  );
}

/**
 * Centre the courier in the tile they are standing on.
 *
 * The west lane is one tile wide and the garden's flower footprints begin in the
 * next column: a courier who stops 14 px off-centre catches that corner on the
 * next turn and stalls, which is a real collision and not a wall. Steering back
 * to the middle before turning is what a player does, and it keeps the walk from
 * depending on where inside a tile the previous leg happened to stop.
 */
async function centreInTile(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const player = (await readGameProbe(page)).player;
    if (player === null) return;
    const centreX = Math.floor(player.x / 48) * 48 + 24;
    const centreY = Math.floor(player.y / 48) * 48 + 24;
    const dx = centreX - player.x;
    const dy = centreY - player.y;
    if (Math.abs(dx) <= 4 && Math.abs(dy) <= 4) return;

    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const key = horizontal ? (dx > 0 ? "d" : "a") : dy > 0 ? "s" : "w";
    await holdKey(page, key);
    const deadline = Date.now() + 400;
    while (Date.now() < deadline) {
      const now = (await readGameProbe(page)).player;
      if (now === null) break;
      const remaining = horizontal
        ? Math.abs(Math.floor(now.x / 48) * 48 + 24 - now.x)
        : Math.abs(Math.floor(now.y / 48) * 48 + 24 - now.y);
      if (remaining <= 4) break;
    }
    await releaseKey(page, key);
    await page.waitForTimeout(40);
  }
}

/**
 * Step until Pip is inside interaction range.
 *
 * The last key-release carries the courier a little past the tile it stopped on
 * (the server drains the intent it already accepted), so the walk settles into
 * the badge's real range rather than demanding a pixel-perfect tile — that
 * range is what the player experiences, and it is what has to hold.
 */
async function settleNearPip(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const player = (await readGameProbe(page)).player;
    if (player === null) return;
    const dx = PIP.x - player.tileX;
    const dy = PIP.y - player.tileY;
    if (Math.hypot(dx, dy) <= 1.2) return;
    const key = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? "d" : "a") : dy > 0 ? "s" : "w";
    await holdKey(page, key);
    await page.waitForTimeout(220);
    await releaseKey(page, key);
    await page.waitForTimeout(120);
  }
}

/**
 * Walk a route in order, capturing a screenshot at any waypoint that names one.
 * Order matters: each step is a legal move from the previous tile, so a route
 * can never cut across the bed even if a waypoint is mistyped.
 */
async function walkRoute(
  page: Page,
  route: readonly (readonly [number, number])[],
  shots: Readonly<Record<number, string>> = {},
): Promise<void> {
  for (let i = 0; i < route.length; i += 1) {
    const [x, y] = route[i]!;
    await walkTo(page, { x, y });
    // Progress logging: a failure names the last waypoint actually reached.
    console.log(`[walk] reached ${x},${y}`);
    await centreInTile(page);
    const shot = shots[i];
    if (shot !== undefined) {
      await page.waitForTimeout(600);
      await screenshotTo(page, "playthrough/post-office", shot);
    }
  }
}

/**
 * The live frame, measured through the 3D renderer's own matrices: where the
 * courier sits vertically, and whether the Post Office door is on screen.
 */
async function readFraming(page: Page): Promise<{
  courierBelowCentre: number;
  doorOnScreen: boolean;
  doorBelowCentre: number;
} | null> {
  return page.evaluate((door) => {
    const scene = (
      window as unknown as {
        game: {
          scene: {
            getScene: (key: string) => {
              player?: { x: number; y: number };
              world3d?: {
                camera: {
                  projectionMatrix: { elements: number[] };
                  matrixWorldInverse: { elements: number[] };
                };
              } | null;
            } | null;
          };
        };
      }
    ).game.scene.getScene("overworld");
    const camera = scene?.world3d?.camera ?? null;
    const player = scene?.player;
    if (camera == null || player == null) return null;

    // Column-major 4x4 multiply, the order three composes as P * V * p.
    const apply = (matrix: number[], point: number[]): number[] => {
      const out = [0, 0, 0, 0];
      for (let row = 0; row < 4; row += 1) {
        out[row] =
          matrix[row]! * point[0]! +
          matrix[4 + row]! * point[1]! +
          matrix[8 + row]! * point[2]! +
          matrix[12 + row]! * point[3]!;
      }
      return out;
    };
    const project = (x: number, z: number) => {
      const clip = apply(
        camera.projectionMatrix.elements,
        apply(camera.matrixWorldInverse.elements, [x, 0, z, 1]),
      );
      const w = clip[3]!;
      const ndcX = w === 0 ? 99 : clip[0]! / w;
      const ndcY = w === 0 ? 99 : clip[1]! / w;
      return {
        onScreen: Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1,
        below: (1 - ndcY) / 2 - 0.5,
      };
    };

    // The courier's feet in the renderer's world units (1 tile = 1).
    const courier = project(player.x / 48, player.y / 48);
    const doorPoint = project(door.x, door.z);
    return {
      courierBelowCentre: courier.below,
      doorOnScreen: doorPoint.onScreen,
      doorBelowCentre: doorPoint.below,
    };
  }, DOOR);
}

/**
 * Press E with a real duration.
 *
 * A zero-length down/up can land between frames and never reach the scene's
 * edge-triggered interact queue, which is what made an earlier attempt at this
 * conversation look like a broken dialogue panel.
 */
async function pressInteract(page: Page): Promise<void> {
  await page.keyboard.down("e");
  await page.waitForTimeout(140);
  await page.keyboard.up("e");
}

/**
 * Read Pip's opening conversation and close it.
 *
 * The intro is the villager's first dialogue set; the panel shows one line at a
 * time, ends on a menued beat, and is closed with its own button when the last
 * line is reached. `shot` names the capture, because both approaches prove E
 * reaches Pip.
 */
async function runPipConversation(
  page: Page,
  shot = "east-02b-pip-conversation.png",
): Promise<void> {
  const panel = page.locator(SEL.dialoguePanel);
  await pressInteract(page);
  await expect(panel, "Pip's dialogue panel opens on E").toBeVisible({ timeout: 10_000 });
  const speaker = (await panel.locator(".dialogue-speaker").textContent()) ?? "";
  expect(speaker.trim()).toBe("Pip");
  const firstLine = (await panel.locator(".dialogue-text").textContent()) ?? "";
  expect(firstLine.trim().length, "Pip says something").toBeGreaterThan(0);
  await screenshotTo(page, "playthrough/post-office", shot);

  // Advance with the same key that opened it; fall back to the panel's own
  // click/close affordances when the last line settles on the menu.
  for (let i = 0; i < 8; i += 1) {
    if (await panel.evaluate((el) => el.classList.contains("hidden"))) return;
    await pressInteract(page);
    await page.waitForTimeout(260);
  }
  if (!(await panel.evaluate((el) => el.classList.contains("hidden")))) {
    await panel.click({ position: { x: 30, y: 30 } }).catch(() => undefined);
    await page.waitForTimeout(260);
  }
  if (!(await panel.evaluate((el) => el.classList.contains("hidden")))) {
    await page.locator(".dialogue-close").click().catch(() => undefined);
  }
  await expect(panel, "Pip's conversation closes").toBeHidden({ timeout: 10_000 });
}

/** The interaction badge at Pip, with the walk's own tolerance for a near miss. */
async function expectPipInReach(page: Page): Promise<void> {
  let badge = await readInteractionPrompt(page);
  for (let attempt = 0; attempt < 3 && badge?.visible !== true; attempt += 1) {
    const probe = await readGameProbe(page);
    const key = (probe.player?.y ?? 0) > PIP.y ? "w" : "s";
    await holdKey(page, key);
    await page.waitForTimeout(260);
    await releaseKey(page, key);
    await page.waitForTimeout(200);
    badge = await readInteractionPrompt(page);
  }
  expect(badge?.visible, "interaction badge over Pip").toBe(true);
  expect(badge?.label).toBe("E");
}

test.describe("Post Office frontage (real keyboard walk)", () => {
  test("walks the west side of the garden from spawn to Pip", async ({ page }) => {
    test.setTimeout(300_000);
    const collector = await bootToOverworld(page);
    await focusCanvas(page);
    // The 3D handover paints a loading veil over the world. Without this wait
    // the "spawn" capture is a screenshot of that veil, not the village.
    await page.locator(SEL.world3dCanvas).waitFor({ state: "visible" });
    await page.waitForTimeout(1_200);
    await screenshotTo(page, "playthrough/post-office", "west-00-spawn.png");

    // Waypoint 4 is the west lane's mouth on the spawn row; waypoint 9 is the
    // bed's west flank, level with the planter ring — the approach frame.
    await walkRoute(page, WEST_ROUTE, {
      4: "west-01-square-entry.png",
      9: "west-02-approach.png",
    });
    await page.waitForTimeout(700);
    await settleNearPip(page);
    const arrived = await readGameProbe(page);
    // Beside Pip on the apron: the range the badge needs, not a fixed tile.
    expect(
      Math.hypot((arrived.player?.tileX ?? 0) - PIP.x, (arrived.player?.tileY ?? 0) - PIP.y),
    ).toBeLessThanOrEqual(1.25);
    await screenshotTo(page, "playthrough/post-office", "west-03-at-pip.png");

    const framing = await readFraming(page);
    expect(framing, "3D renderer framing").not.toBeNull();
    // The new bias: the courier sits ~18% of the viewport below centre.
    expect(framing!.courierBelowCentre).toBeGreaterThan(0.14);
    expect(framing!.courierBelowCentre).toBeLessThan(0.24);
    // The destination has to be in the same frame as the courier and Pip.
    expect(framing!.doorOnScreen, "Post Office door in frame at the frontage").toBe(true);

    // The badge and who answers it are both part of the contract. The station
    // used to stand on (36,24) — this lane's last tile — and took E from Pip at
    // zero distance; from its frontage marker at (35,23) it is 1.41 tiles away
    // while Pip is 1.0, so Pip answers from either side.
    await expectPipInReach(page);
    await runPipConversation(page, "west-03b-pip-conversation.png");

    // The other half of "either side": from Pip the circuit closes up the door
    // row, east along the frontage and back down the east lane to the spawn,
    // without retracing the west lane. Both approaches therefore meet the same
    // frontage, which is what a player circulating the square actually does.
    await walkRoute(page, CIRCUIT_ROUTE);
    expect(await readGameProbe(page).then((p) => p.player), "back on the spawn tile").toMatchObject({
      tileX: 37,
      tileY: 31,
    });
    await screenshotTo(page, "playthrough/post-office", "west-04-circuit-closed.png");

    // The square's south-edge benches are the ring's model now. Column x34 is
    // open from the spawn row down to the row-34 apron (row 33 is pinched at
    // x31-32 by the west bench's own footprint), and standing there puts the
    // west bench clear of the HUD panel instead of behind it.
    await walkRoute(page, [[34, 31], [34, 32], [34, 33], [34, 34]] as const);
    await page.waitForTimeout(600);
    await screenshotTo(page, "playthrough/post-office", "west-04b-south-benches.png");
    await walkRoute(page, [[34, 33], [34, 32], [34, 31]] as const);

    // The plaza's outer ends used to be invisible lamp collision: the spawn row
    // stopped at x32 and the apron row never reached the west lawn. Both now run
    // through on paving, so a ghost wall of that shape fails here.
    // walkRoute centres on every tile first: column x28 is one tile from the
    // banner's footprint at x29, and a courier left at the tile's east edge after
    // the row-31 walk catches it on the turn north.
    await walkRoute(page, [[29, 31], [28, 31], [28, 24], [29, 24]] as const);
    await screenshotTo(page, "playthrough/post-office", "west-05-west-lawn.png");

    collector.expectClean();
  });

  test("walks the east side of the garden from spawn to Pip", async ({ page }) => {
    test.setTimeout(300_000);
    const collector = await bootToOverworld(page);
    await focusCanvas(page);
    // The 3D handover paints a loading veil over the world. Without this wait
    // the "spawn" capture is a screenshot of that veil, not the village.
    await page.locator(SEL.world3dCanvas).waitFor({ state: "visible" });
    await page.waitForTimeout(1_200);

    // Waypoint 8 is the east side, level with the porch.
    await walkRoute(page, EAST_ROUTE.slice(0, 9), { 8: "east-01-approach.png" });
    expect((await readFraming(page))?.doorOnScreen, "door in frame on the east approach").toBe(
      true,
    );

    await walkRoute(page, EAST_ROUTE.slice(9));
    await page.waitForTimeout(700);
    await settleNearPip(page);
    const arrived = await readGameProbe(page);
    // Beside Pip on the apron: the range the badge needs, not a fixed tile.
    expect(
      Math.hypot((arrived.player?.tileX ?? 0) - PIP.x, (arrived.player?.tileY ?? 0) - PIP.y),
    ).toBeLessThanOrEqual(1.25);
    await screenshotTo(page, "playthrough/post-office", "east-02-at-pip.png");
    await expectPipInReach(page);
    // Item three: the indicator is up, and the introductory conversation runs.
    await runPipConversation(page);

    // Item one, collision half: the bed is solid to its ring. Walk west into
    // the planting from the free lane at x41; the courier may step one tile to
    // x40 and must stop there, never reaching the blocked interior at x39.
    await walkTo(page, { x: 41, y: 24 });
    await walkTo(page, { x: 41, y: 27 });
    await holdKey(page, "a");
    await page.waitForTimeout(1_400);
    await releaseKey(page, "a");
    await page.waitForTimeout(250);
    const pushed = await readGameProbe(page);
    expect(pushed.player?.tileY, "stays level with the bed").toBe(27);
    expect(pushed.player?.tileX, "stops at the ring instead of entering it").toBe(40);

    // "Elsewhere in the village": back down the east lane and south across the
    // plaza's mouth, where the framing must still hold (courier below centre).
    // Row 34 rather than row 31: the plaza's east wing is pinched at x39-40 by
    // benches, so the only free crossing back to the centre is the row below.
    for (const [x, y] of [[41, 27], [41, 31], [41, 34], [37, 34], [37, 33]] as const) {
      await centreInTile(page);
      await walkTo(page, { x, y });
    }
    await page.waitForTimeout(600);
    await screenshotTo(page, "playthrough/post-office", "east-03-plaza-south.png");
    const south = await readFraming(page);
    expect(south!.courierBelowCentre).toBeGreaterThan(0.14);
    expect(south!.courierBelowCentre).toBeLessThan(0.24);

    collector.expectClean();
  });
});

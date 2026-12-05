/**
 * Interaction spec — E near a known NPC (Pip at tile (37,24), per knowledge.md).
 *
 * Verifies (spec):
 *   - the interaction badge is a small keycap over the focused target's head,
 *     not a card over the courier;
 *   - `E` opens the dialogue panel;
 *   - the panel advances/closes;
 *   - no console errors during interaction.
 * Screenshots: artifacts/playwright/interaction-badge.png, dialogue.png
 */
import { test, expect } from "@playwright/test";
import {
  TILE_SIZE,
  bootToOverworld,
  focusCanvas,
  holdKey,
  observeWebSocket,
  readGameProbe,
  readInteractionPrompt,
  releaseKey,
  screenshot,
  walkWestOfGarden,
  type GameProbe,
} from "./support/harness";

/** Pip's home tile in Clover Village (knowledge.md). */
const PIP_TILE = { x: 37, y: 24 };
/** Stay inside InteractionSystem.RANGE (1.2 tiles), allowing for movement. */
const INTERACT_RANGE_TILES = 1.1;

function withinRange(probe: GameProbe): boolean {
  if (probe.player === null) return false;
  const dx = probe.player.x / TILE_SIZE - (PIP_TILE.x + 0.5);
  const dy = probe.player.y / TILE_SIZE - (PIP_TILE.y + 0.5);
  return Math.hypot(dx, dy) <= INTERACT_RANGE_TILES;
}

test.describe("interaction (E, NPC dialogue)", () => {
  test("walking to Pip shows dialogue on E and the panel advances", async ({ page }) => {
    const collector = await bootToOverworld(page);
    const socket = observeWebSocket(page, collector.frames);
    const initial = await readGameProbe(page);
    await expect.poll(() => {
      const positions = socket.messages("inbound")
        .filter((message) => message.type === "player_snapshot" || message.type === "zone_state")
        .flatMap((message) => Array.isArray(message.players) ? message.players : [])
        .filter((player: { characterId?: number }) => player.characterId === initial.authCharacterId);
      return positions[positions.length - 1]?.pos ?? null;
    }, { message: "visual and server positions agree before walking", timeout: 10_000 })
      .toEqual({ x: initial.player?.tileX, y: initial.player?.tileY });
    await focusCanvas(page);

    // The garden is solid: take its west path, then approach Pip from the side.
    await walkWestOfGarden(page);
    let probe = await readGameProbe(page);
    // Stop south of the counter; server-authoritative movement may advance a full tile.
    const approachY = (PIP_TILE.y + 1.1) * TILE_SIZE;
    for (let burst = 0; (probe.player?.y ?? Infinity) > approachY && burst < 30; burst += 1) {
      await holdKey(page, "w");
      await page.waitForTimeout(200);
      await releaseKey(page, "w");
      await page.waitForTimeout(150);
      probe = await readGameProbe(page);
    }
    expect(probe.player?.y, `could not reach Pip's row: ${JSON.stringify(probe.player)}`).toBeLessThanOrEqual(approachY);
    // Continue close to Pip so a nearby counter cannot win the focus check.
    for (let burst = 0; (probe.player?.x ?? -Infinity) < (PIP_TILE.x + 0.15) * TILE_SIZE && burst < 20; burst += 1) {
      await holdKey(page, "d");
      await page.waitForTimeout(150);
      await releaseKey(page, "d");
      await page.waitForTimeout(150);
      probe = await readGameProbe(page);
    }
    expect(withinRange(probe), `courier not in range: ${JSON.stringify(probe.player)}`).toBe(true);

    // The affordance: a keycap over the target's head. The card this replaced
    // was 230x34 and followed the *courier* (player.y - 36), so it covered the
    // NPC and read as a banner in the middle of the plaza.
    const pipWorldX = PIP_TILE.x * TILE_SIZE + TILE_SIZE / 2;
    const pipWorldY = PIP_TILE.y * TILE_SIZE + TILE_SIZE / 2;
    // If the approach stopped just outside range, step toward Pip before requiring the badge.
    let badge = await readInteractionPrompt(page);
    for (let attempt = 0; attempt < 3 && badge?.visible !== true; attempt += 1) {
      const now = await readGameProbe(page);
      const towardPip = (now.player?.y ?? 0) > pipWorldY ? "w" : "s";
      await holdKey(page, towardPip);
      await page.waitForTimeout(250);
      await releaseKey(page, towardPip);
      await page.waitForTimeout(250);
      badge = await readInteractionPrompt(page);
    }
    expect(badge?.visible, "interaction badge over the focused target").toBe(true);
    expect(badge).not.toBeNull();
    expect(badge!.label).toBe("E");
    expect(badge!.widthPx, "badge width").toBeLessThanOrEqual(30);
    expect(badge!.heightPx, "badge height").toBeLessThanOrEqual(26);
    // Anchored to the target on the column the courier walked up, and clear of
    // the villager's head and name tag (badge bottom above pipWorldY - 30).
    expect(Math.abs(badge!.x - pipWorldX)).toBeLessThanOrEqual(2);
    expect(badge!.y + badge!.heightPx / 2).toBeLessThanOrEqual(pipWorldY - 30);
    // The still for visual review: the badge and the villager it annotates.
    await screenshot(page, "interaction-badge.png");

    // The counter shares Pip's x-coordinate, so the badge geometry alone cannot identify the target.
    await expect.poll(async () => (await readInteractionPrompt(page))?.targetId, {
      message: "Pip is the focused interaction target", timeout: 5_000,
    }).toBe("npc-pip");
    // Press E and expect the dialogue panel to open with canned content.
    await page.keyboard.press("e");
    const panel = page.locator(".dialogue-panel");
    await expect(panel).toBeVisible({ timeout: 10_000 });
    await expect(panel.locator(".dialogue-speaker")).toHaveText("Pip");
    await expect(panel.locator(".dialogue-text")).not.toBeEmpty();
    await expect.poll(() => socket.messages("outbound").some((message) =>
      message.type === "interact" && message.targetId === "npc-pip"), { message: "Pip interaction reaches the server" }).toBe(true);
    await expect.poll(() => {
      const messages = socket.messages("inbound");
      if (messages.some((message) => message.type === "npc_interaction" && message.npcId === "npc-pip")) return "accepted";
      const error = messages.slice().reverse().find((message) => message.type === "error" && message.requestType === "interact");
      if (error) {
        const ownPositions = messages.filter((message) => message.type === "player_snapshot" || message.type === "zone_state")
          .flatMap((message) => Array.isArray(message.players) ? message.players : [])
          .filter((player: { characterId?: number }) => player.characterId === probe.authCharacterId)
          .map((player: { pos?: unknown }) => player.pos);
        const moveErrors = messages.filter((message) => message.type === "error" && message.requestType === "move_intent");
        const moves = socket.messages("outbound").filter((message) => message.type === "move_intent");
        const directions = moves.reduce<Record<string, number>>((counts, move) => {
          const direction = `${String(move.dx)},${String(move.dy)}`;
          counts[direction] = (counts[direction] ?? 0) + 1;
          return counts;
        }, {});
        return JSON.stringify({ code: error.code, serverStart: ownPositions[0], serverEnd: ownPositions[ownPositions.length - 1], visualPlayer: probe.player, directions, moveErrors: moveErrors.map((move) => move.code) });
      }
      return "no NPC response";
    }, { message: "server accepts Pip interaction" }).toBe("accepted");

    await screenshot(page, "dialogue.png");

    // The final line presents a menu; leave through the explicit Exit action.
    const exit = panel.getByRole("button", { name: "Exit", exact: true });
    for (let i = 0; i < 10 && !(await exit.isVisible()); i++) {
      await page.keyboard.press("e");
      await page.waitForTimeout(250);
    }
    await expect(panel.locator(".dialogue-speaker")).toHaveText("Pip");
    await expect(panel.getByRole("button", { name: "Quest", exact: true })).toBeVisible();
    await expect(exit).toBeVisible();
    await exit.click();
    await expect(panel).toBeHidden({ timeout: 10_000 });

    // The interaction must not have teleported the courier away from Pip.
    const after = await readGameProbe(page);
    expect(after.player).not.toBeNull();
    const drift = Math.hypot(after.player!.tileX - PIP_TILE.x, after.player!.tileY - PIP_TILE.y);
    expect(drift).toBeLessThanOrEqual(4);

    collector.expectClean();
  });
});

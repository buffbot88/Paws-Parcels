/**
 * Loading surfaces: a Phaser bar driven by the scene loader, and the DOM veil
 * that covers the window while the 3D world stands up.
 */
import Phaser from "phaser";

/** The DOM veil over the game window while the 3D world loads. */
const WORLD_VEIL_ID = "world-loading";
export function showLoadProgress(scene: Phaser.Scene, label: string): void {
  const { width, height } = scene.scale;
  const barWidth = 240;
  const track = scene.add.rectangle(width / 2, height / 2, barWidth, 10, 0xffffff, 0.35).setOrigin(0.5).setScrollFactor(0);
  const fill = scene.add
    .rectangle(width / 2 - barWidth / 2, height / 2, 0, 10, 0x4f7a3f, 1)
    .setOrigin(0, 0.5)
    .setScrollFactor(0);
  const text = scene.add
    .text(width / 2, height / 2 - 24, `${label} 0%`, { fontFamily: "Georgia, serif", fontSize: "18px", color: "#3a5a3a" })
    .setOrigin(0.5)
    .setScrollFactor(0);
  scene.load.on(Phaser.Loader.Events.PROGRESS, (value: number) => {
    fill.width = barWidth * value;
    text.setText(`${label} ${Math.round(value * 100)}%`);
  });
  scene.load.once(Phaser.Loader.Events.COMPLETE, () => {
    scene.load.off(Phaser.Loader.Events.PROGRESS);
    track.destroy();
    fill.destroy();
    text.destroy();
  });
}

/**
 * Cover the game window while the WebGL world is built.
 *
 * The sprite camera is hidden from the first frame, so without this the window
 * would be empty until the GLBs and the 3D modules finish loading. The veil
 * sits above the HUD, takes no pointer input, and is removed once the world has
 * attached. Showing it again replaces any previous veil, so a zone restart
 * never stacks two.
 */
export function showWorldLoadVeil(zoneName: string): void {
  const host = document.getElementById("game-container");
  if (host === null) return;
  document.getElementById(WORLD_VEIL_ID)?.remove();

  const veil = document.createElement("div");
  veil.id = WORLD_VEIL_ID;
  veil.className = "world-loading";
  veil.setAttribute("role", "status");
  veil.setAttribute("aria-live", "polite");

  const title = document.createElement("p");
  title.className = "world-loading__title";
  title.textContent = zoneName;

  const detail = document.createElement("p");
  detail.className = "world-loading__detail";
  detail.textContent = "Unfolding the world\u2026";

  const bar = document.createElement("span");
  bar.className = "world-loading__bar";
  bar.setAttribute("aria-hidden", "true");

  veil.append(title, detail, bar);
  host.appendChild(veil);
}

/** Fade the veil out once the 3D world has drawn; safe to call when absent. */
export function dismissWorldLoadVeil(): void {
  const veil = document.getElementById(WORLD_VEIL_ID);
  if (veil === null) return;
  veil.classList.add("world-loading--leaving");
  // Remove on a timer rather than transitionend: reduced-motion preferences can
  // skip the transition, and a stranded veil would cover a working game.
  window.setTimeout(() => veil.remove(), 360);
}

/**
 * Keep the veil and say what went wrong.
 *
 * There is no sprite-world fallback any more, so a failed 3D start must not
 * leave a silent empty window: the player gets a readable reason and a reload.
 */
export function failWorldLoadVeil(message: string): void {
  const veil = document.getElementById(WORLD_VEIL_ID);
  if (veil === null) return;
  veil.classList.remove("world-loading--leaving");
  veil.classList.add("world-loading--error");

  const title = veil.querySelector(".world-loading__title");
  if (title !== null) title.textContent = "The world could not open";
  const detail = veil.querySelector(".world-loading__detail");
  if (detail !== null) detail.textContent = message;
  veil.querySelector(".world-loading__bar")?.remove();

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "world-loading__retry";
  retry.textContent = "Try again";
  retry.addEventListener("click", () => window.location.reload());
  veil.appendChild(retry);
}

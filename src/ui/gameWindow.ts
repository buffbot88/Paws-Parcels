import { GAME_HEIGHT, GAME_WIDTH } from "../game/GameConfig.ts";

/**
 * Size #game-container to the device viewport width at 16:9
 * (Phaser's Scale.FIT then renders the fixed 960x540 world into it). Called at
 * boot and again on resize / orientation / visual-viewport changes so the game
 * window auto-scales to whatever device is viewing it.
 */
export function fitGameWindow(): void {
  const container = document.getElementById("game-container");
  if (container === null) return;

  const viewport = window.visualViewport;
  const viewportWidth = Math.max(1, viewport?.width ?? document.documentElement.clientWidth ?? window.innerWidth);
  const viewportHeight = Math.max(1, (viewport?.height ?? document.documentElement.clientHeight ?? window.innerHeight) -
    (document.getElementById("top-navbar")?.offsetHeight ?? 0));
  const orientation = viewportWidth >= viewportHeight ? "landscape" : "portrait";
  const width = Math.floor(viewportWidth);
  const height = Math.floor((width * GAME_HEIGHT) / GAME_WIDTH);

  container.dataset.orientation = orientation;
  container.style.setProperty("--game-scale", String(width / GAME_WIDTH));
  container.style.width = `${Math.max(1, width)}px`;
  container.style.height = `${Math.max(1, height)}px`;
}

/** Attach the resize listeners; also runs once immediately (pre-boot). */
export function initGameWindowScale(): void {
  fitGameWindow();
  window.addEventListener("resize", fitGameWindow);
  window.addEventListener("orientationchange", fitGameWindow);
  // Mobile URL-bar show/hide changes the visible height without a window
  // resize in some browsers — track the visual viewport too. Ignore events
  // while the user is pinch-zoomed, or the canvas would shrink mid-gesture.
  window.visualViewport?.addEventListener("resize", () => {
    if ((window.visualViewport?.scale ?? 1) !== 1) return;
    fitGameWindow();
  });
}

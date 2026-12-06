import { fitGameWindow } from "../gameWindow.ts";

/** Viewport-aware host for persistent HUD controls and notices. */
export function hudLayer(): HTMLElement | null {
  let layer = document.getElementById("hud-viewport-layer");
  if (layer !== null) return layer;
  if (document.body === null) return null;
  layer = document.createElement("div");
  layer.id = "hud-viewport-layer";
  document.body.appendChild(layer);
  fitGameWindow();
  return layer;
}

/** Canvas-relative host for indicators whose coordinates belong to the world. */
export function worldHudLayer(): HTMLElement | null {
  return (
    document.getElementById("hud-layer") ??
    document.getElementById("game-container")
  );
}

/**
 * A bottom-anchored HUD column: panels that stack above one another.
 *
 * Panels here are absolutely positioned one by one, which made "above the
 * chat" a hand-measured offset — correct only until a panel's height changed
 * (a message log that grows, a media query that hides one). Inside a column
 * the relationship is layout, so the quest tracker keeps sitting above the
 * village chat for any height either of them ends up with.
 *
 * The column itself is a layout box rather than a surface: it spans more of
 * the viewport than the panels it holds, so it must not take pointer events.
 */
export function hudColumn(name: "bottom-left"): HTMLElement | null {
  const layer = hudLayer();
  if (layer === null) return null;
  const id = `hud-column-${name}`;
  const existing = document.getElementById(id);
  if (existing !== null) return existing;
  const column = document.createElement("div");
  column.id = id;
  column.className = `hud-column hud-column--${name}`;
  layer.appendChild(column);
  return column;
}

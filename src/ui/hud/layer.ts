/** Viewport-aware host for persistent HUD controls and notices. */
export function hudLayer(): HTMLElement | null {
  let layer = document.getElementById("hud-viewport-layer");
  if (layer !== null) return layer;
  const body = document.body;
  // Lightweight DOM fakes used by unit tests do not have an HTML body; retain
  // the old in-world fallback there without pulling the game engine into UI code.
  if (body == null || body.nodeType !== 1 || typeof body.appendChild !== "function") {
    return document.getElementById("hud-layer") ?? document.getElementById("game-container");
  }
  layer = document.createElement("div");
  layer.id = "hud-viewport-layer";
  body.appendChild(layer);
  syncHudViewportLayer();
  return layer;
}

/** Align the persistent HUD host to the world, or to portrait space below the top bar. */
export function syncHudViewportLayer(): void {
  const layer = document.getElementById("hud-viewport-layer");
  const container = document.getElementById("game-container");
  if (layer === null || container === null || typeof window === "undefined") return;
  const viewport = window.visualViewport;
  const viewportWidth = Math.max(1, viewport?.width ?? window.innerWidth);
  const viewportHeight = Math.max(1, viewport?.height ?? window.innerHeight);
  const viewportTop = document.getElementById("top-navbar")?.getBoundingClientRect().bottom ?? 0;
  const orientation = viewportWidth >= viewportHeight ? "landscape" : "portrait";
  const portraitLayout = orientation === "portrait" && viewportWidth <= 560;
  const world = container.getBoundingClientRect();
  layer.dataset.layout = portraitLayout ? "portrait" : "game";
  layer.style.setProperty("--game-scale", container.style.getPropertyValue("--game-scale") || "1");
  if (portraitLayout) {
    layer.style.left = "0px";
    layer.style.top = `${viewportTop}px`;
    layer.style.width = `${viewportWidth}px`;
    layer.style.height = `${Math.max(1, viewportHeight - viewportTop)}px`;
    layer.style.setProperty("--hud-world-bottom", `${Math.max(0, world.bottom - viewportTop)}px`);
    return;
  }
  layer.style.left = `${world.left}px`;
  layer.style.top = `${world.top}px`;
  layer.style.width = `${world.width}px`;
  layer.style.height = `${world.height}px`;
  layer.style.setProperty("--hud-world-bottom", `${world.height}px`);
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

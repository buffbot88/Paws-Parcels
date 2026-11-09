/**
 * Which world renderer a session runs.
 *
 * The 3D billboard world is the only shipped renderer. `?renderer=3d-glb` is
 * the Ultima3D experiment: billboards plus the GLB mailbox swap in `zone3d.ts`.
 * The retired `?renderer=2d` value is ignored, so an old bookmark opens the
 * shipped 3D world instead of a sprite fallback. Nothing else reads this value.
 */
export type RendererMode = "3d" | "3d-glb";

/** Read the renderer a session asked for, defaulting to the 3D world. */
export function readRendererMode(search?: string): RendererMode {
  const query = search ?? (typeof window === "undefined" ? "" : window.location.search);
  const requested = new URLSearchParams(query).get("renderer");
  if (requested === "3d-glb") return "3d-glb";
  return "3d";
}

/**
 * Which cast a session draws.
 *
 * `models` is the shipped look: players and villagers are rounded 3D animal
 * figures (`render3d/animalFigure.ts`). `billboards` is the escape hatch that
 * restores the 2D cutout cast, kept for comparison and for a machine that
 * cannot build the figures, never as the default.
 */
export type CastMode = "models" | "billboards";

/** Read the cast a session asked for, defaulting to the 3D figures. */
export function readCastMode(search?: string): CastMode {
  const query = search ?? (typeof window === "undefined" ? "" : window.location.search);
  return new URLSearchParams(query).get("cast") === "billboards" ? "billboards" : "models";
}

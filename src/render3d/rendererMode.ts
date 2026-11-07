/**
 * Which world renderer a session runs.
 *
 * The 3D billboard world is the shipped default. `?renderer=2d` opts into the
 * sprite world for comparison or a WebGL fallback. `?renderer=3d-glb` is the
 * Ultima3D experiment: billboards plus the GLB mailbox swap in `zone3d.ts`.
 * Nothing else reads this value.
 */
export type RendererMode = "3d" | "2d" | "3d-glb";

/** Read the renderer a session asked for, defaulting to the 3D world. */
export function readRendererMode(search?: string): RendererMode {
  const query = search ?? (typeof window === "undefined" ? "" : window.location.search);
  const requested = new URLSearchParams(query).get("renderer");
  if (requested === "2d") return "2d";
  if (requested === "3d-glb") return "3d-glb";
  return "3d";
}

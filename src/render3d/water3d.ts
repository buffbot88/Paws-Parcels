/**
 * Ponds and streams, as a gently animated water surface.
 *
 * The tile map's `~` tiles are solid; this is what the courier sees instead of a
 * flat blue square. Two merged layers cover every water tile:
 *
 *   - a base surface with slow, soft wave bands;
 *   - a sparse highlight layer scrolling the other way, which is what reads as
 *     movement at the game camera without a shader or a per-frame geometry edit.
 *
 * The pattern is continuous across tiles (UVs are laid out in world space), so a
 * pond reads as one body of water rather than a grid. Animation is a texture
 * offset, so the cost is two uniform updates per frame for the whole zone.
 */
import * as THREE from "three";
import { buildQuadGeometry, FLAT_PITCH, type QuadSpec } from "./geometry3d.ts";
import type { TilePoint } from "../game/solidTiles.ts";

/** The visible surface, just above the ground plane so it never z-fights. */
export const WATER_LEVEL_TILES = 0.02;

/** World tiles one repeat of the wave pattern spans. */
const PATTERN_TILES = 4;

/** Canvas resolution of one wave pattern; small, it only carries soft bands. */
const PATTERN_PX = 128;

/** Painted bands per pattern. */
const BAND_COUNT = 6;

/** Base water colour: a cool pond green-blue that sits inside the village palette. */
const WATER_BASE = "#5f9aa2";
const WATER_BAND = "rgba(72, 132, 142, 0.75)";
const WATER_GLINT = "rgba(198, 236, 232, 0.55)";

/** Draw one tileable wave pattern. `glintsOnly` leaves the base transparent. */
function paintWater(glintsOnly: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = PATTERN_PX;
  canvas.height = PATTERN_PX;
  const context = canvas.getContext("2d");
  if (context === null) return canvas;

  if (!glintsOnly) {
    context.fillStyle = WATER_BASE;
    context.fillRect(0, 0, PATTERN_PX, PATTERN_PX);
  }

  // Bands are whole sine periods across the canvas, so the pattern tiles.
  for (let band = 0; band < BAND_COUNT; band += 1) {
    const baseY = ((band + 0.5) * PATTERN_PX) / BAND_COUNT;
    const amplitude = glintsOnly ? 2.5 : 4;
    const phase = band * 1.3;
    context.beginPath();
    for (let px = 0; px <= PATTERN_PX; px += 4) {
      const y = baseY + Math.sin((px / PATTERN_PX) * Math.PI * 2 + phase) * amplitude;
      if (px === 0) context.moveTo(px, y);
      else context.lineTo(px, y);
    }
    context.strokeStyle = glintsOnly ? WATER_GLINT : WATER_BAND;
    context.lineWidth = glintsOnly ? 2.5 : 2;
    context.lineCap = "round";
    context.stroke();
  }

  return canvas;
}

function patternTexture(glintsOnly: boolean): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(paintWater(glintsOnly));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/** A built water surface: add the group, tick it, free it. */
export interface WaterSurface {
  readonly group: THREE.Group;
  update(dtSeconds: number): void;
  dispose(): void;
}

/** Build the surface for a zone's water tiles, or null when there is none. */
export function buildWaterSurface(tiles: readonly TilePoint[]): WaterSurface | null {
  if (tiles.length === 0) return null;

  const span = 1 / PATTERN_TILES;
  const quads: QuadSpec[] = tiles.map((tile) => {
    // World-space UVs: neighbouring tiles continue the same wave instead of
    // repeating it once per tile, so a pond never looks tiled.
    const u0 = (tile.x % PATTERN_TILES) / PATTERN_TILES;
    const v0 = (tile.y % PATTERN_TILES) / PATTERN_TILES;
    return {
      x: tile.x + 0.5,
      y: WATER_LEVEL_TILES,
      z: tile.y + 0.5,
      width: 1,
      height: 1,
      pitch: FLAT_PITCH,
      uv: { u0, v0, u1: u0 + span, v1: v0 + span },
    };
  });

  const geometry = buildQuadGeometry(quads);
  const baseTexture = patternTexture(false);
  const glintTexture = patternTexture(true);
  const baseMaterial = new THREE.MeshBasicMaterial({ map: baseTexture, toneMapped: false });
  const glintMaterial = new THREE.MeshBasicMaterial({
    map: glintTexture,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.AdditiveBlending,
  });

  const group = new THREE.Group();
  group.name = "water-surface";
  const surface = new THREE.Mesh(geometry, baseMaterial);
  const glints = new THREE.Mesh(geometry, glintMaterial);
  glints.renderOrder = 2;
  group.add(surface, glints);

  let time = 0;
  return {
    group,
    update(dtSeconds: number): void {
      time += Math.max(0, dtSeconds);
      // Two slow drifts in different directions: no single obvious loop, and no
      // per-frame geometry work.
      baseTexture.offset.set((time * 0.012) % 1, (time * 0.007) % 1);
      glintTexture.offset.set((time * -0.02) % 1, (time * 0.013) % 1);
      glintMaterial.opacity = 0.38 + 0.07 * Math.sin(time * 0.6);
    },
    dispose(): void {
      geometry.dispose();
      baseMaterial.dispose();
      glintMaterial.dispose();
      baseTexture.dispose();
      glintTexture.dispose();
      group.clear();
    },
  };
}

/**
 * Prototype-only canvas textures for the Post Office plaza diorama.
 *
 * These are STAGE dressing for the visual-quality prototype (dev-only page):
 * they let us judge the lighting rig, camera and ground plane against the
 * concept images while the Ultima3D worker is down. They are not shipped art
 * and nothing in the game imports them.
 */
import * as THREE from "three";

/** Deterministic RNG so every capture paints the same stones. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasTexture(size: number, paint: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("prototype textures need a 2D canvas context");
  paint(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

/**
 * Hand-laid cobbles: offset courses of rounded stones with per-stone
 * hue/value jitter, dark joints, a sun-struck top edge per stone, grit
 * speckle and moss settling into a few joints. Reads as masonry, not tiles.
 */
export function makeCobbleTexture(): THREE.CanvasTexture {
  const S = 512;
  return canvasTexture(S, (ctx) => {
    const rand = mulberry32(1379);
    ctx.fillStyle = "#4a443a";
    ctx.fillRect(0, 0, S, S);
    const rows = 9;
    const rh = S / rows;
    for (let r = 0; r < rows; r += 1) {
      const offset = r % 2 === 0 ? 0 : 0.5;
      const cols = 8;
      const cw = S / cols;
      for (let c = -1; c <= cols; c += 1) {
        const wobble = () => (rand() - 0.5) * cw * 0.14;
        const x = (c + offset) * cw + wobble();
        const y = r * rh + (rand() - 0.5) * rh * 0.1;
        const w = cw * (0.86 + rand() * 0.08);
        const h = rh * (0.82 + rand() * 0.1);
        const hue = 36 + rand() * 14 - 7;
        const sat = 8 + rand() * 10;
        const lit = 52 + rand() * 14;
        const radius = Math.min(w, h) * 0.32;
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, radius);
        ctx.fillStyle = `hsl(${hue} ${sat}% ${lit}%)`;
        ctx.fill();
        // Sun-struck top edge, shaded foot: one light direction per stone.
        ctx.beginPath();
        ctx.roundRect(x + 2, y + 2, w - 4, h * 0.42, [radius, radius, 0, 0]);
        ctx.fillStyle = `hsla(${hue} ${sat + 6}% ${Math.min(lit + 14, 82)}% / 0.55)`;
        ctx.fill();
        ctx.beginPath();
        ctx.roundRect(x + 2, y + h * 0.6, w - 4, h * 0.4 - 2, [0, 0, radius, radius]);
        ctx.fillStyle = "hsla(30 12% 22% / 0.45)";
        ctx.fill();
        // Moss settling into some joints.
        if (rand() < 0.3) {
          ctx.beginPath();
          ctx.ellipse(x + rand() * w, y + h - 2, 4 + rand() * 7, 2.5, 0, 0, Math.PI * 2);
          ctx.fillStyle = `hsla(${95 + rand() * 20} 32% ${30 + rand() * 10}% / 0.8)`;
          ctx.fill();
        }
      }
    }
    // Grit speckle over everything.
    for (let i = 0; i < 2600; i += 1) {
      const g = 30 + rand() * 55;
      ctx.fillStyle = `hsla(40 10% ${g}% / ${0.12 + rand() * 0.2})`;
      ctx.fillRect(rand() * S, rand() * S, 1.4, 1.4);
    }
  });
}

/** Meadow grass: layered value blotches, blade speckle, clover clusters. */
export function makeGrassTexture(): THREE.CanvasTexture {
  const S = 512;
  return canvasTexture(S, (ctx) => {
    const rand = mulberry32(4242);
    ctx.fillStyle = "#5d8a48";
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 90; i += 1) {
      const r = 12 + rand() * 46;
      const g = 88 + rand() * 40 - 20;
      ctx.beginPath();
      ctx.ellipse(rand() * S, rand() * S, r, r * (0.5 + rand() * 0.7), rand() * Math.PI, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${92 + rand() * 26} 34% ${g / 2.55}% / 0.28)`;
      ctx.fill();
    }
    for (let i = 0; i < 5200; i += 1) {
      const shade = 30 + rand() * 45;
      ctx.fillStyle = `hsla(${95 + rand() * 30} 38% ${shade}% / 0.5)`;
      const x = rand() * S;
      const y = rand() * S;
      ctx.fillRect(x, y, 1.3, 2.6 + rand() * 2);
    }
    // Clover clusters: tiny three-dot rosettes.
    for (let i = 0; i < 46; i += 1) {
      const x = rand() * S;
      const y = rand() * S;
      ctx.fillStyle = `hsla(110 40% ${34 + rand() * 12}% / 0.85)`;
      for (let p = 0; p < 3; p += 1) {
        const a = (p / 3) * Math.PI * 2 + rand();
        ctx.beginPath();
        ctx.arc(x + Math.cos(a) * 2.2, y + Math.sin(a) * 2.2, 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });
}

/** Packed dirt path: warm base, pebbles, wheel-worn centre sheen. */
export function makeDirtTexture(): THREE.CanvasTexture {
  const S = 512;
  return canvasTexture(S, (ctx) => {
    const rand = mulberry32(9001);
    ctx.fillStyle = "#a87f52";
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 110; i += 1) {
      const r = 8 + rand() * 34;
      ctx.beginPath();
      ctx.ellipse(rand() * S, rand() * S, r, r * 0.6, rand() * Math.PI, 0, Math.PI * 2);
      ctx.fillStyle = rand() < 0.5 ? "hsla(32 38% 38% / 0.3)" : "hsla(34 44% 55% / 0.3)";
      ctx.fill();
    }
    for (let i = 0; i < 700; i += 1) {
      const p = 40 + rand() * 30;
      ctx.fillStyle = `hsla(35 20% ${p}% / 0.7)`;
      ctx.beginPath();
      ctx.arc(rand() * S, rand() * S, 0.8 + rand() * 2, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 1500; i += 1) {
      const g = 25 + rand() * 50;
      ctx.fillStyle = `hsla(32 30% ${g}% / 0.25)`;
      ctx.fillRect(rand() * S, rand() * S, 1.5, 1.5);
    }
  });
}

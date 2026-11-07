export interface Phase1Point {
  x: number;
  y: number;
}

export interface Phase1Building extends Phase1Point {
  name: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  door: Phase1Point;
}

export interface Phase1Map {
  id: string;
  name: string;
  width: number;
  height: number;
  rows: string[];
  spawn: Phase1Point;
  transitions: {
    id: string;
    label: string;
    x: number;
    y: number;
    toZone: string;
    spawn: Phase1Point;
  }[];
  interactables: {
    id: string;
    kind: "counter" | "quest-board" | "mailbox" | "shop" | "sign";
    label: string;
    x: number;
    y: number;
    lines: string[];
  }[];
}

export interface Phase1Meta {
  seed: number;
  tileCounts: Record<string, number>;
  buildings: Phase1Building[];
  npcHomes: Record<string, Phase1Point & { code: string }>;
  bridges: { crossingNorth: Phase1Point[]; crossingWest: Phase1Point[] };
  waterRoute: (Phase1Point & { r: number })[];
  courtyard: { x0: number; y0: number; x1: number; y1: number };
  stalls: Phase1Point[];
  courtyardGaps: Phase1Point[];
  districts: { name: string; anchor: Phase1Point }[];
  waterfallCliffAnchor: Phase1Point;
  futureHooks: string[];
}

export const PHASE1_W: number;
export const PHASE1_H: number;
export const PHASE1_SPAWN: Phase1Point;
export const PHASE1_BUILDINGS: Phase1Building[];
export const PHASE1_NPC_HOMES: Record<string, Phase1Point & { code: string }>;
export const PHASE1_GARDEN: { x0: number; y0: number; x1: number; y1: number };
export const PHASE1_COURTYARD: { x0: number; y0: number; x1: number; y1: number };
export const PHASE1_STALLS: Phase1Point[];
export const PHASE1_COURTYARD_GAPS: Phase1Point[];
export const PHASE1_STREAM_BLOBS: (Phase1Point & { r: number })[];

export function phase1Interactables(): Phase1Map["interactables"];
export function buildPhase1Layout(): { map: Phase1Map; meta: Phase1Meta };

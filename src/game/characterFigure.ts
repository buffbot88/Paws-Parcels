/**
 * The reference character style, as data.
 *
 * Paws & Parcels' world rule: playable couriers are animal heroes, every
 * villager is a pet animal, and both must read as one world. The 2D courier
 * packs were drawn per class, so a bear, a cat and a fox each had a body; this
 * module declares those same three bodies as proportions, a palette and a piece
 * of class gear, so the 3D builder (`render3d/animalFigure.ts`) can stand a
 * rounded storybook figure in their place.
 *
 * Bodies are reused exactly as the art reuses them (`appearance.ts`): every
 * other species is a recolour of one of the three, so the hedgehog postmaster is
 * the bear body painted in Pip's own colours. One silhouette vocabulary, no
 * species-per-model pipeline.
 *
 * What is deliberately *not* here: signature NPC props and monster shapes. The
 * villagers' props are P1 work, and monsters keep their distinct placeholder
 * cutouts until their own models exist — a monster must never read as a villager.
 *
 * Pure — no Phaser, no three — so proportions, palettes and gear are testable
 * without a browser.
 */
import type { AvatarBody, AvatarColors } from "./appearance.ts";
import type { ClassKey } from "./classStats.ts";
import { ENTITY_BANDS } from "./entitySizing.ts";

/** The two casts the world rule separates: heroes, and the villagers they meet. */
export type FigureRole = "courier" | "villager";

/** Every colour a figure paints, named by the part it paints. */
export interface FigurePalette {
  /** Main coat. */
  readonly fur: string;
  /** Belly, muzzle, inner ears: the light second coat. */
  readonly markings: string;
  readonly eyes: string;
  /** Clothing: the courier suit or the villager's outfit. */
  readonly outfit: string;
  /** Straps, gear, apron trim: the saturated third colour. */
  readonly trim: string;
}

export type FigureEars = "round" | "pointed" | "tufted";
export type FigureTail = "nub" | "long" | "bushy";

/** What a figure carries. Courier gear is per class; villagers carry none yet. */
export interface FigureGear {
  readonly pauldrons: boolean;
  readonly staff: boolean;
  readonly bow: boolean;
  readonly quiver: boolean;
  readonly satchel: boolean;
}

/** Everything the 3D builder needs, with no decision left to the builder. */
export interface FigureSpec {
  readonly body: AvatarBody;
  readonly role: FigureRole;
  readonly palette: FigurePalette;
  readonly gear: FigureGear;
  /** Rendered height in tiles, feet to ear tips. */
  readonly heightTiles: number;
  /** Head diameter as a share of the rendered height. */
  readonly headShare: number;
  /** Body width as a share of the rendered height. */
  readonly girth: number;
  readonly ears: FigureEars;
  readonly tail: FigureTail;
  /** Muzzle length as a share of the head diameter: a bear's is short, a fox's long. */
  readonly muzzleShare: number;
}

/** One body's shape and the colours it falls back to. */
interface BodyStyle {
  readonly ears: FigureEars;
  readonly tail: FigureTail;
  readonly headShare: number;
  readonly girth: number;
  readonly muzzleShare: number;
  readonly palette: FigurePalette;
}

/**
 * The three bodies.
 *
 * Proportions are chibi by construction — the head is ~40% of the figure — so
 * the class is readable from silhouette alone at the game camera: the bear is
 * wide and round, the cat narrow and upright, the fox light with a long muzzle.
 */
const BODY_STYLE: Readonly<Record<AvatarBody, BodyStyle>> = {
  bear: {
    ears: "round",
    tail: "nub",
    headShare: 0.42,
    girth: 0.52,
    muzzleShare: 0.3,
    palette: { fur: "#a9744a", markings: "#f0e2cc", eyes: "#33261c", outfit: "#3f4d63", trim: "#d9b44a" },
  },
  cat: {
    ears: "pointed",
    tail: "long",
    headShare: 0.44,
    girth: 0.42,
    muzzleShare: 0.2,
    palette: { fur: "#8f8fa4", markings: "#f4ece2", eyes: "#4a7a62", outfit: "#4a3a6a", trim: "#e0b050" },
  },
  fox: {
    ears: "tufted",
    tail: "bushy",
    headShare: 0.4,
    girth: 0.44,
    muzzleShare: 0.4,
    palette: { fur: "#c25a2a", markings: "#f7efe4", eyes: "#3a2a1c", outfit: "#3d4a34", trim: "#d9a441" },
  },
};

/**
 * Rendered heights, taken from the shared entity convention rather than
 * invented here: a courier stays inside the courier band and a villager stays
 * one head taller. `entitySizing.ts` is the authority on the bands.
 */
const ROLE_HEIGHT: Readonly<Record<FigureRole, number>> = {
  courier: (ENTITY_BANDS.courier.min + ENTITY_BANDS.courier.max) / 2,
  villager: (ENTITY_BANDS.villager.min + ENTITY_BANDS.villager.max) / 2,
};

const NO_GEAR: FigureGear = {
  pauldrons: false,
  staff: false,
  bow: false,
  quiver: false,
  satchel: false,
};

/** Class identity, carried by one readable prop each. */
const CLASS_GEAR: Readonly<Record<ClassKey, FigureGear>> = {
  "bear-warrior": { ...NO_GEAR, pauldrons: true, satchel: true },
  "cat-mage": { ...NO_GEAR, staff: true, satchel: true },
  "fox-archer": { ...NO_GEAR, bow: true, quiver: true },
};

/** What a caller knows about the thing being drawn. */
export interface FigureRequest {
  readonly body: AvatarBody;
  /** The look's painted colours; unset parts fall back to the body's own. */
  readonly colors?: AvatarColors | null;
  readonly role: FigureRole;
  /** Classes carry gear; villagers pass null. */
  readonly classKey?: ClassKey | null;
}

/** Resolve one figure. Same input, same spec — the builder holds no defaults. */
export function figureSpecFor(request: FigureRequest): FigureSpec {
  const style = BODY_STYLE[request.body];
  const colors = request.colors ?? {};
  return {
    body: request.body,
    role: request.role,
    palette: {
      fur: colors.fur ?? style.palette.fur,
      markings: colors.fur2 ?? style.palette.markings,
      eyes: colors.eyes ?? style.palette.eyes,
      outfit: colors.outfit ?? style.palette.outfit,
      trim: colors.accent ?? style.palette.trim,
    },
    gear:
      request.role === "courier" && request.classKey != null
        ? CLASS_GEAR[request.classKey]
        : NO_GEAR,
    heightTiles: ROLE_HEIGHT[request.role],
    headShare: style.headShare,
    girth: style.girth,
    ears: style.ears,
    tail: style.tail,
    muzzleShare: style.muzzleShare,
  };
}

/** Every facing word the entity classes use, in the figure's own vocabulary. */
export type FigureFacing =
  | "south"
  | "north"
  | "east"
  | "west"
  | "down"
  | "up"
  | "left"
  | "right";

/**
 * A figure's rotation for a facing.
 *
 * The model is built facing +Z, toward the camera — that is south. East is a
 * quarter turn one way, west the other, north is half a turn. The local courier
 * says down/up/left/right and a remote one says south/north/west/east, so both
 * vocabularies map here and the two can never disagree about which way a
 * courier is walking.
 */
export function figureFacingRadians(facing: FigureFacing): number {
  switch (facing) {
    case "up":
    case "north":
      return Math.PI;
    case "left":
    case "west":
      return -Math.PI / 2;
    case "right":
    case "east":
      return Math.PI / 2;
    default:
      return 0;
  }
}

/**
 * Identity of everything that changes the built geometry.
 *
 * The renderer rebuilds a figure only when this changes, so a walk cycle or a
 * name tag never costs a re-model, and a Salon colour change does.
 */
export function figureKey(spec: FigureSpec): string {
  const gear = spec.gear;
  return [
    spec.body,
    spec.role,
    spec.ears,
    spec.tail,
    spec.heightTiles,
    spec.headShare,
    spec.girth,
    spec.muzzleShare,
    spec.palette.fur,
    spec.palette.markings,
    spec.palette.eyes,
    spec.palette.outfit,
    spec.palette.trim,
    gear.pauldrons ? "pauldrons" : "",
    gear.staff ? "staff" : "",
    gear.bow ? "bow" : "",
    gear.quiver ? "quiver" : "",
    gear.satchel ? "satchel" : "",
  ].join("|");
}

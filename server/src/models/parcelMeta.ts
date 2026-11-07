/**
 * Parcel wear values that do not touch the database (design/equipment.md §4).
 *
 * Split out of `ParcelCondition.ts` so `Equipment.ts` can shape inventory
 * snapshots without importing the storage layer (which imports Equipment).
 */
export type ParcelCondition = "normal" | "fragile" | "urgent";
export type ParcelQuality = "pristine" | "good" | "worn" | "damaged";

export const PARCEL_INTEGRITY_START = 100;

/** Integrity a parcel loses per accepted tile, before gear effects. */
export const PARCEL_WEAR_PER_TILE: Record<ParcelCondition, number> = {
  normal: 0.25,
  urgent: 0.35,
  fragile: 0.75,
};

export interface ParcelMeta {
  questId: string;
  condition: ParcelCondition;
  integrity: number;
  travelled: number;
}

export interface ParcelSnapshot {
  condition: ParcelCondition;
  integrity: number;
  quality: ParcelQuality;
  travelled: number;
}

export interface ParcelDeliveryReport extends ParcelSnapshot {
  multiplier: number;
}

/** Read a locked quest parcel's wear state; null for any other inventory item. */
export function parseParcelMeta(raw: unknown): ParcelMeta | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (parsed === null || typeof parsed !== "object" || parsed.locked !== true || typeof parsed.questId !== "string") {
      return null;
    }
    const condition: ParcelCondition = parsed.condition === "fragile" || parsed.condition === "urgent" ? parsed.condition : "normal";
    const integrity = typeof parsed.integrity === "number" && Number.isFinite(parsed.integrity)
      ? Math.round(Math.min(100, Math.max(0, parsed.integrity)) * 10000) / 10000
      : PARCEL_INTEGRITY_START;
    const travelled = typeof parsed.travelled === "number" && Number.isFinite(parsed.travelled) ? Math.max(0, parsed.travelled) : 0;
    return { questId: parsed.questId, condition, integrity, travelled };
  } catch {
    return null;
  }
}

export function parcelSnapshot(meta: ParcelMeta): ParcelSnapshot {
  const integrity = Math.round(meta.integrity * 10) / 10;
  return {
    condition: meta.condition,
    integrity,
    quality: parcelQuality(integrity),
    travelled: Math.round(meta.travelled),
  };
}

/** Condition band a courier and the reward math both read from. */
export function parcelQuality(integrity: number): ParcelQuality {
  if (integrity >= 90) return "pristine";
  if (integrity >= 70) return "good";
  if (integrity >= 40) return "worn";
  return "damaged";
}

/** Reward scaling by quality: a damaged parcel still pays, just far less. */
export function parcelRewardMultiplier(quality: ParcelQuality): number {
  return quality === "pristine" ? 1 : quality === "good" ? 0.9 : quality === "worn" ? 0.7 : 0.5;
}

/** The delivery report for the parcel being consumed, or a fresh one when none is bound. */
export function parcelDeliveryReport(meta: ParcelMeta | null, fallback: ParcelCondition): ParcelDeliveryReport {
  const snapshot = parcelSnapshot(meta ?? { questId: "", condition: fallback, integrity: PARCEL_INTEGRITY_START, travelled: 0 });
  return { ...snapshot, multiplier: parcelRewardMultiplier(snapshot.quality) };
}

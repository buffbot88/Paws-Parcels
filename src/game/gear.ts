/**
 * Gear-level rules shared by the server (derived stats, upgrade validation)
 * and the client (display). The level itself lives per item instance in
 * `inventory_items.stack_meta` as `{ "gearLevel": n }`, so upgrades survive
 * moving, equipping and re-equipping the item.
 */

export const MAX_GEAR_LEVEL = 3;
/** Each level above 1 adds 10% of the item's base stat. */
export const GEAR_BONUS_PER_LEVEL = 0.1;

/** Parse `{ gearLevel: n }` from a stack_meta value; missing/invalid means level 1. */
export function gearLevelOf(meta: unknown): number {
  if (typeof meta !== "string") return 1;
  try {
    const parsed = JSON.parse(meta) as { gearLevel?: unknown };
    const level = Number(parsed.gearLevel ?? 1);
    if (!Number.isFinite(level)) return 1;
    return Math.min(MAX_GEAR_LEVEL, Math.max(1, Math.floor(level)));
  } catch {
    return 1;
  }
}

/** Multiplier applied to an item's base stats at a gear level. */
export function gearStatMultiplier(level: number): number {
  const clamped = Math.min(MAX_GEAR_LEVEL, Math.max(1, Math.floor(level)));
  return 1 + GEAR_BONUS_PER_LEVEL * (clamped - 1);
}

/** Scale base item stats by the gear level, rounded to one decimal. */
export function scaleGearStats(
  stats: Record<string, number>,
  level: number,
): Record<string, number> {
  const multiplier = gearStatMultiplier(level);
  if (multiplier === 1) return { ...stats };
  return Object.fromEntries(
    Object.entries(stats).map(([key, value]) => [key, Math.round(value * multiplier * 10) / 10]),
  );
}

/** Merge a new gear level into existing stack metadata without losing other keys. */
export function withGearLevel(meta: unknown, level: number): string {
  let parsed: Record<string, unknown> = {};
  if (typeof meta === "string") {
    try {
      const value = JSON.parse(meta) as unknown;
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
  }
  return JSON.stringify({ ...parsed, gearLevel: level });
}

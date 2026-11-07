/**
 * Authoritative parcel wear (design/equipment.md §4).
 *
 * Integrity falls with distance the server actually accepted: `move_intent` is
 * validated in `ws/movement.ts` first, so one accepted step is one worn tile.
 * Navigation gear shortens the charged route; fragile protection cushions
 * fragile parcels only. Values are persisted in the parcel's `stack_meta` so a
 * restart mid-route cannot hand the courier a fresh parcel.
 */
import { getDb } from "../db/connection.ts";
import { getInventoryState, type EquipmentStats } from "./Equipment.ts";
import {
  PARCEL_WEAR_PER_TILE,
  parseParcelMeta,
  type ParcelCondition,
  type ParcelMeta,
} from "./parcelMeta.ts";

export * from "./parcelMeta.ts";

type SqlRow = Record<string, unknown>;

/** Wear is flushed to SQLite at most once a second, or every 12 worn tiles. */
const FLUSH_INTERVAL_MS = 1_000;
const FLUSH_TILES = 12;

/** Wear for one tile: navigation shortens the route, fragile gear cushions the parcel. */
export function parcelWearPerTile(
  condition: ParcelCondition,
  stats: Pick<EquipmentStats, "navigationBonus" | "fragileProtection">,
): number {
  let wear = PARCEL_WEAR_PER_TILE[condition];
  if (condition === "fragile") wear /= 1 + Math.max(0, stats.fragileProtection);
  wear /= 1 + Math.max(0, stats.navigationBonus);
  return wear;
}

/**
 * Apply `tiles` of wear, clamped to 0..100.
 *
 * Four decimals, not two: wear is flushed in batches, and rounding each batch
 * to two places drifts the total by a hundredth over a long route.
 */
export function degradeParcelIntegrity(
  integrity: number,
  condition: ParcelCondition,
  tiles: number,
  stats: Pick<EquipmentStats, "navigationBonus" | "fragileProtection">,
): number {
  const next = integrity - parcelWearPerTile(condition, stats) * Math.max(0, tiles);
  return Math.round(Math.min(100, Math.max(0, next)) * 10000) / 10000;
}

/** Every quest-bound parcel the character holds, keyed by quest id. */
export function parcelMetaByQuest(characterId: number): Map<string, ParcelMeta> {
  const rows = getDb().prepare("SELECT stack_meta FROM inventory_items WHERE character_id = ?").all(characterId) as SqlRow[];
  const byQuest = new Map<string, ParcelMeta>();
  for (const row of rows) {
    const meta = parseParcelMeta(row.stack_meta);
    if (meta !== null) byQuest.set(meta.questId, meta);
  }
  return byQuest;
}

/**
 * Wear accumulated between SQLite flushes. Kept in process memory because a
 * move can arrive several times a second; `settleParcelTravel` forces the write
 * before any decision (delivery, defeat, expiry) reads integrity.
 */
const pendingTravel = new Map<number, { tiles: number; lastFlushAt: number }>();
const carryingCache = new Map<number, boolean>();

/** Called when a quest parcel is created, so walking writes wear without a probe. */
export function markParcelCarried(characterId: number): void {
  carryingCache.set(characterId, true);
}

/** Record server-accepted travel against whatever parcel the character carries. */
export function recordParcelTravel(characterId: number, tiles = 1): void {
  if (tiles <= 0 || !isCarrying(characterId)) return;
  const state = pendingTravel.get(characterId) ?? { tiles: 0, lastFlushAt: 0 };
  state.tiles += tiles;
  pendingTravel.set(characterId, state);
  const now = Date.now();
  if (state.tiles >= FLUSH_TILES || now - state.lastFlushAt >= FLUSH_INTERVAL_MS) {
    flushParcelTravel(characterId);
  }
}

/** Fold every pending tile into SQLite now. */
export function settleParcelTravel(characterId: number): void {
  flushParcelTravel(characterId);
}

/** Drop pending wear and the carrying flag after a parcel is removed. */
export function clearParcelTravel(characterId: number): void {
  pendingTravel.delete(characterId);
  carryingCache.set(characterId, false);
}

function flushParcelTravel(characterId: number): void {
  const state = pendingTravel.get(characterId);
  if (state === undefined || state.tiles <= 0) return;
  const tiles = state.tiles;
  state.tiles = 0;
  state.lastFlushAt = Date.now();
  const db = getDb();
  const rows = db.prepare("SELECT id, stack_meta FROM inventory_items WHERE character_id = ?").all(characterId) as SqlRow[];
  if (rows.length === 0) return;
  const stats = getInventoryState(characterId).stats;
  for (const row of rows) {
    const meta = parseParcelMeta(row.stack_meta);
    if (meta === null) continue;
    const integrity = degradeParcelIntegrity(meta.integrity, meta.condition, tiles, stats);
    const next = {
      ...(JSON.parse(String(row.stack_meta)) as Record<string, unknown>),
      integrity,
      travelled: meta.travelled + tiles,
    };
    db.prepare("UPDATE inventory_items SET stack_meta = ? WHERE id = ?").run(JSON.stringify(next), Number(row.id));
  }
}

/** True when the character holds a parcel; probed once, then cached per process. */
function isCarrying(characterId: number): boolean {
  const cached = carryingCache.get(characterId);
  if (cached !== undefined) return cached;
  const row = getDb().prepare(
    "SELECT 1 AS hit FROM inventory_items WHERE character_id = ? AND stack_meta LIKE '%\"locked\":true%' LIMIT 1",
  ).get(characterId) as SqlRow | undefined;
  const carrying = row !== undefined;
  carryingCache.set(characterId, carrying);
  return carrying;
}

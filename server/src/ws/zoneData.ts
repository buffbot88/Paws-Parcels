import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TILES } from "../../../src/game/Tiles.ts";
import { propBlockedTiles } from "../../../src/game/propCollision.ts";
import { parseInstanceId } from "./instanceId.ts";
import zonesJson from "../../../src/data/zones.json" with { type: "json" };

/** zones.json is the single authored source for zone capacity. */
const ZONE_CAPACITY = new Map(
  zonesJson.zones.map((zone) => [zone.key, zone.maxPlayers]),
);

/** Zone kind, so a dungeon blueprint can never be joined without a run. */
const ZONE_KIND = new Map(zonesJson.zones.map((zone) => [zone.key, zone.kind]));

/**
 * Server-side zone geometry for movement validation. Reads the same custom
 * map JSON the client uses (src/data/maps/<zone>.json) so collision rules
 * match the rendered world. Zone ids are `zone-<mapId>` (e.g.
 * `zone-clover-village` → `clover-village.json`).
 */

/**
 * Tile codes that block movement — derived from the SAME catalog the client
 * renders and collides with (src/game/Tiles.ts), so a new colliding tile in a
 * city map can never silently desync server validation from client rendering.
 */
const COLLIDING_CODES = new Set(
  TILES.filter((t) => t.collides).map((t) => t.code),
);

export interface ZoneData {
  zoneId: string;
  width: number;
  height: number;
  /** The map's default spawn tile (defeat respawn + stale-position rescue). */
  spawn: { x: number; y: number };
  /** True when the tile at (x, y) is in bounds and walkable. */
  isWalkable: (x: number, y: number) => boolean;
  /** Outdoor monster spawn points (design/monsters.md §1); empty in safe zones. */
  monsterSpawns: { id: string; key: string; x: number; y: number }[];
  /** Zone capacity (zones.json maxPlayers) — enforced in handleJoinZone. */
  maxPlayers: number;
  /** Map-authored zone transitions — the only legal cross-zone joins; `spawn` is the arrival tile in `toZone`. */
  transitions: ZoneTransition[];
}

export interface ZoneTransition {
  x: number;
  y: number;
  toZone: string;
  spawn?: { x: number; y: number };
}

interface MapFile {
  width: number;
  height: number;
  rows: string[];
  spawn?: { x: number; y: number };
  monsterSpawns?: { id: string; key: string; x: number; y: number }[];
  transitions?: ZoneTransition[];
}

// Resolve relative to this module, never process.cwd() — the server must find
// the maps no matter where it is launched from.
const MAPS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../src/data/maps",
);

const zoneCache = new Map<string, ZoneData | null>();

/** A dungeon instance is solo-sized in Phase 6 (one run = one courier). */
export const INSTANCE_MAX_PLAYERS = 1;

/** Load (cached) zone geometry for a zones.json zone id or a run instance id, or null when unknown. */
export function loadZoneData(zoneId: string): ZoneData | null {
  const parsed = parseInstanceId(zoneId);
  if (parsed === null) return null;
  // Client-supplied ids never reach the filesystem unless zones.json authors them.
  if (!ZONE_CAPACITY.has(parsed.templateId)) return null;
  const template = loadTemplateData(parsed.templateId);
  if (template === null) return null;
  if (parsed.runId === null) {
    // A dungeon template is a run's blueprint: joinable only through its own
    // instance id, so a direct `join_zone` is refused as a full zone.
    return ZONE_KIND.get(parsed.templateId) === "dungeon" ? { ...template, maxPlayers: 0 } : template;
  }
  // An instance reuses the template's geometry, spawn and transitions, but is
  // its own presence/monster key and never the shared world's player cap.
  return { ...template, zoneId, maxPlayers: INSTANCE_MAX_PLAYERS };
}

function loadTemplateData(templateId: string): ZoneData | null {
  if (!zoneCache.has(templateId)) zoneCache.set(templateId, readZoneData(templateId));
  return zoneCache.get(templateId) ?? null;
}

function readZoneData(zoneId: string): ZoneData | null {
  const file = resolve(MAPS_DIR, `${zoneId.replace(/^zone-/, "")}.json`);
  let map: MapFile;
  try {
    map = JSON.parse(readFileSync(file, "utf8")) as MapFile;
  } catch {
    return null;
  }
  if (
    typeof map.width !== "number" ||
    typeof map.height !== "number" ||
    !Array.isArray(map.rows) ||
    map.rows.length !== map.height
  ) {
    return null;
  }
  return {
    zoneId,
    width: map.width,
    height: map.height,
    spawn: map.spawn ?? { x: 0, y: 0 },
    isWalkable: (x, y) => isWalkableTile(map, x, y) && !propBlockedTiles(zoneId).has(`${x},${y}`),
    monsterSpawns: normalizeSpawns(map.monsterSpawns),
    maxPlayers: ZONE_CAPACITY.get(zoneId) ?? 32,
    transitions: normalizeTransitions(map.transitions),
  };
}

/** Keep only well-formed transition entries (x, y + a non-empty toZone, optional integer spawn). */
function normalizeTransitions(raw: MapFile["transitions"]): ZoneTransition[] {
  if (!Array.isArray(raw)) return [];
  const out: ZoneTransition[] = [];
  for (const t of raw) {
    if (
      Number.isInteger(t.x) &&
      Number.isInteger(t.y) &&
      typeof t.toZone === "string" &&
      t.toZone !== ""
    ) {
      const spawn = t.spawn !== undefined && Number.isInteger(t.spawn.x) && Number.isInteger(t.spawn.y)
        ? { x: t.spawn.x, y: t.spawn.y }
        : undefined;
      out.push({ x: t.x, y: t.y, toZone: t.toZone, ...(spawn === undefined ? {} : { spawn }) });
    }
  }
  return out;
}

/** Keep only well-formed spawn entries (id + key + in-bounds coords). */
function normalizeSpawns(
  raw: MapFile["monsterSpawns"],
): { id: string; key: string; x: number; y: number }[] {
  if (!Array.isArray(raw)) return [];
  const out: { id: string; key: string; x: number; y: number }[] = [];
  for (const s of raw) {
    if (
      typeof s.id === "string" &&
      typeof s.key === "string" &&
      Number.isInteger(s.x) &&
      Number.isInteger(s.y)
    ) {
      out.push({ id: s.id, key: s.key, x: s.x, y: s.y });
    }
  }
  return out;
}

function isWalkableTile(map: MapFile, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
  const row = map.rows[y];
  if (row === undefined || x >= row.length) return false;
  const code = row[x];
  return code !== undefined && !COLLIDING_CODES.has(code);
}

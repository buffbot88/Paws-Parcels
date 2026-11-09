import { ZoneKeys } from "./GameConstants.ts";
import cloverVillage from "../data/maps/clover-village.json" with { type: "json" };
import happyValley from "../data/maps/happy-valley.json" with { type: "json" };
import denOfTheGreatBoar from "../data/maps/den-of-the-great-boar.json" with { type: "json" };

/** A tile-coordinate point on a map. */
export interface MapPoint {
  x: number;
  y: number;
}

/** A walkable tile that changes zones when the player steps on it. */
export interface ZoneTransition {
  id: string;
  label: string;
  x: number;
  y: number;
  toZone: string;
  /** Where the player appears on the destination zone. */
  spawn: MapPoint;
}

/**
 * The kind of a map object the player can interact with (Phase 3). NPCs are
 * separate — they live in npcs.json keyed by homeZone/homeTile.
 */
export type InteractableKind =
  | "counter"
  | "quest-board"
  | "mailbox"
  | "shop"
  | "sign"
  /** A dungeon entrance: interacting asks the server to open a private run. */
  | "dungeon"
  /** The village crafting station: interacting opens the recipe panel. */
  | "crafting-station";

/** A static, interactable map object (design/world-map.md `object-*` entries). */
export interface MapInteractable {
  id: string;
  kind: InteractableKind;
  label: string;
  x: number;
  y: number;
  /** Flavor lines shown in the dialogue panel until a real system lands (Phases 5-7). */
  lines: string[];
}

/** A monster spawn point on a map (design/monsters.md §1). */
export interface MonsterSpawn {
  id: string;
  /** Monster definition key (e.g. monster-wild-boar). */
  key: string;
  x: number;
  y: number;
}

/** Custom-JSON map format (design/decisions.md): ASCII `rows` + spawn/transitions. */
export interface MapData {
  id: string;
  name: string;
  width: number;
  height: number;
  rows: string[];
  spawn: MapPoint;
  transitions: ZoneTransition[];
  interactables: MapInteractable[];
  /** Outdoor zones only — monster spawn points (design/monsters.md). */
  monsterSpawns?: MonsterSpawn[];
}

/** Expected dimensions from design/world-map.md (enforced by the map validator). */
export const MAP_DIMENSIONS: Readonly<Record<string, { width: number; height: number }>> = {
  [ZoneKeys.CloverVillage]: { width: 75, height: 75 },
  [ZoneKeys.HappyValley]: { width: 40, height: 26 },
  [ZoneKeys.DenOfTheGreatBoar]: { width: 24, height: 18 },
};

/** Maps currently playable in the live game. */
export const MAPS: Readonly<Record<string, MapData>> = {
  [ZoneKeys.CloverVillage]: cloverVillage as MapData,
  [ZoneKeys.HappyValley]: happyValley as MapData,
  [ZoneKeys.DenOfTheGreatBoar]: denOfTheGreatBoar as MapData,
};

/**
 * Zones playable in this release (first-launch scope). Clover Village only:
 * Happy Valley and the Den stay authored in `MAPS` (server content, map
 * validators and art-parity tests still cover them) but are deliberately
 * unreachable from the client until a later release decision reopens them.
 */
export const LAUNCH_ZONE_IDS: readonly string[] = [ZoneKeys.CloverVillage];

/** Maps the client may actually build and walk. */
export const PLAYABLE_MAPS: Readonly<Record<string, MapData>> = {
  [ZoneKeys.CloverVillage]: cloverVillage as MapData,
};

/** Instance ids are `<template>#run-<id>`; rendering always uses the template. */
export function templateZoneId(zoneId: string): string {
  const at = zoneId.indexOf("#run-");
  return at === -1 ? zoneId : zoneId.slice(0, at);
}

/** Map data for a zone key or one of its run instances. */
export function zoneMapFor(zoneId: string): MapData | undefined {
  return PLAYABLE_MAPS[templateZoneId(zoneId)];
}

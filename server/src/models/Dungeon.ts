/**
 * Dungeon run lifecycle (design/phase6-plan.md §3.2, design/dungeons.md §2).
 *
 * `dungeon_runs` has existed since migration 001, unused until now. A run owns
 * *access* to one instance zone id (`<template>#run-<id>`); presence and monster
 * state stay in memory keyed by that id, so a restart loses encounters but never
 * permanently blocks a courier: `abandonRun` closes a stale run and the next
 * `createRun` starts fresh.
 */
import zonesJson from "../../../src/data/zones.json" with { type: "json" };
import { getDb } from "../db/connection.ts";
import { isZoneOpenAtLaunch } from "../ws/launchBoundary.ts";
import { formatInstanceId } from "../ws/instanceId.ts";
import { checkDungeonGate, dungeonTemplateForEntrance } from "./DungeonEntrance.ts";
import { getCharacterProfile } from "./Character.ts";

type SqlRow = Record<string, unknown>;

export type DungeonRunState = "created" | "active" | "completed" | "failed" | "destroyed";

export interface DungeonRun {
  id: number;
  templateKey: string;
  ownerCharacterId: number;
  partyId: number | null;
  state: DungeonRunState;
  runMeta: Record<string, unknown>;
  enteredAt: string | null;
  completedAt: string | null;
}

export type DungeonFailureReason =
  | "DUNGEON_UNKNOWN"
  | "DUNGEON_ALREADY_ACTIVE"
  | "DUNGEON_NOT_FOUND"
  | "DUNGEON_NOT_OWNER"
  | "DUNGEON_NOT_RUNNING";

export type DungeonResult =
  | { ok: true; run: DungeonRun; instanceZoneId: string }
  | { ok: false; reason: DungeonFailureReason; run?: DungeonRun };

const RUN_SELECT = `SELECT r.id, z.\`key\` AS template_key, r.owner_character_id, r.party_id,
    r.state, r.run_meta, r.entered_at, r.completed_at
  FROM dungeon_runs r JOIN zones z ON z.id = r.zone_id`;

/** The instance zone id a run is addressed by. */
export function instanceZoneIdOf(run: DungeonRun): string {
  return formatInstanceId(run.templateKey, run.id);
}

/** Start a run for a dungeon template; one unfinished run per character. */
export function createRun(characterId: number, templateKey: string): DungeonResult {
  // Template validity comes from authored content, not the DB cache: an unknown
  // key or a non-dungeon zone can never be instanced.
  const template = zonesJson.zones.find(
    (zone) => zone.key === templateKey && zone.kind === "dungeon",
  );
  if (template === undefined) return { ok: false, reason: "DUNGEON_UNKNOWN" };
  const zoneRow = getDb()
    .prepare("SELECT id FROM zones WHERE `key` = ? LIMIT 1")
    .get(templateKey) as SqlRow | undefined;
  if (zoneRow === undefined) return { ok: false, reason: "DUNGEON_UNKNOWN" };

  const existing = activeRunForCharacter(characterId);
  if (existing !== null) return { ok: false, reason: "DUNGEON_ALREADY_ACTIVE", run: existing };

  const inserted = getDb()
    .prepare(
      "INSERT INTO dungeon_runs (zone_id, owner_character_id, state, run_meta, created_at) VALUES (?, ?, 'created', ?, ?)",
    )
    .run(
      Number(zoneRow.id),
      characterId,
      JSON.stringify({ encountersCleared: [], bossDefeated: false }),
      new Date().toISOString(),
    );
  const run = getRun(Number(inserted.lastInsertRowid));
  if (run === null) return { ok: false, reason: "DUNGEON_NOT_FOUND" };
  return { ok: true, run, instanceZoneId: instanceZoneIdOf(run) };
}

/** created → active. Already-active runs are idempotent (reconnect). */
export function enterRun(characterId: number, runId: number): DungeonResult {
  const run = getRun(runId);
  if (run === null) return { ok: false, reason: "DUNGEON_NOT_FOUND" };
  if (run.ownerCharacterId !== characterId) return { ok: false, reason: "DUNGEON_NOT_OWNER", run };
  if (run.state === "completed" || run.state === "failed" || run.state === "destroyed") {
    return { ok: false, reason: "DUNGEON_NOT_RUNNING", run };
  }
  if (run.state === "created") {
    getDb()
      .prepare("UPDATE dungeon_runs SET state = 'active', entered_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(runId);
  }
  const entered = getRun(runId) ?? run;
  return { ok: true, run: entered, instanceZoneId: instanceZoneIdOf(entered) };
}

/** active/created → completed. Repeating a completion is a no-op, never a second reward. */
export function completeRun(runId: number, runMeta?: Record<string, unknown>): DungeonResult {
  const run = getRun(runId);
  if (run === null) return { ok: false, reason: "DUNGEON_NOT_FOUND" };
  if (run.state === "completed") return { ok: true, run, instanceZoneId: instanceZoneIdOf(run) };
  if (run.state === "failed" || run.state === "destroyed") {
    return { ok: false, reason: "DUNGEON_NOT_RUNNING", run };
  }
  getDb()
    .prepare("UPDATE dungeon_runs SET state = 'completed', completed_at = CURRENT_TIMESTAMP, run_meta = ? WHERE id = ?")
    .run(JSON.stringify({ ...run.runMeta, ...runMeta }), runId);
  const done = getRun(runId) ?? run;
  return { ok: true, run: done, instanceZoneId: instanceZoneIdOf(done) };
}

/** created/active → failed (abandoned or wiped). Terminal states stay terminal. */
export function failRun(runId: number): DungeonResult {
  const run = getRun(runId);
  if (run === null) return { ok: false, reason: "DUNGEON_NOT_FOUND" };
  if (run.state === "failed" || run.state === "destroyed") {
    return { ok: true, run, instanceZoneId: instanceZoneIdOf(run) };
  }
  if (run.state === "completed") return { ok: false, reason: "DUNGEON_NOT_RUNNING", run };
  getDb().prepare("UPDATE dungeon_runs SET state = 'failed' WHERE id = ?").run(runId);
  const failed = getRun(runId) ?? run;
  return { ok: true, run: failed, instanceZoneId: instanceZoneIdOf(failed) };
}

/** Release an instance after the idle window; allowed from any state. */
export function destroyRun(runId: number): DungeonResult {
  const run = getRun(runId);
  if (run === null) return { ok: false, reason: "DUNGEON_NOT_FOUND" };
  getDb().prepare("UPDATE dungeon_runs SET state = 'destroyed' WHERE id = ?").run(runId);
  const destroyed = getRun(runId) ?? run;
  return { ok: true, run: destroyed, instanceZoneId: instanceZoneIdOf(destroyed) };
}

/** How long a created run may wait for join_zone before it is failed. */
export const UNJOINED_RUN_MAX_AGE_MS = 60_000;

/**
 * Fail created runs that nobody joined in time.
 * Active runs are left alone; the idle sweeper owns those.
 */
export function failUnjoinedRuns(nowMs = Date.now(), maxAgeMs = UNJOINED_RUN_MAX_AGE_MS): number {
  const cutoff = new Date(nowMs - maxAgeMs).toISOString();
  const rows = getDb()
    .prepare("SELECT id FROM dungeon_runs WHERE state = 'created' AND created_at < ?")
    .all(cutoff) as SqlRow[];
  let failed = 0;
  for (const row of rows) {
    const result = failRun(Number(row.id));
    if (result.ok && result.run.state === "failed") failed += 1;
  }
  return failed;
}

/**
 * Fail every created or active run.
 * Call this at process start: encounter state is memory-only, so a leftover
 * row would block the courier after a crash.
 */
export function failRunsWithoutLivePresence(): number {
  const rows = getDb()
    .prepare("SELECT id FROM dungeon_runs WHERE state IN ('created', 'active')")
    .all() as SqlRow[];
  let failed = 0;
  for (const row of rows) {
    const result = failRun(Number(row.id));
    if (result.ok && result.run.state === "failed") failed += 1;
  }
  return failed;
}

export interface DungeonEntryStart {
  ok: boolean;
  reason?: string;
  runId?: number;
  instanceZoneId?: string;
  templateKey?: string;
}

/**
 * Open a dungeon entrance without marking the run active.
 * The run stays `created` until join_zone claims it. Closed launch zones
 * never insert a row.
 */
export async function beginDungeonEntry(characterId: number, entranceId: string): Promise<DungeonEntryStart> {
  const templateKey = dungeonTemplateForEntrance(entranceId);
  if (templateKey === null) return { ok: false, reason: "DUNGEON_ENTRANCE_UNKNOWN" };
  if (!isZoneOpenAtLaunch(templateKey)) return { ok: false, reason: "ZONE_CLOSED" };
  const profile = await getCharacterProfile(characterId);
  if (profile === null) return { ok: false, reason: "CHARACTER_NOT_FOUND" };
  const gate = checkDungeonGate(Number(profile.character.level), String(profile.character.courierRank));
  if (gate !== null) return { ok: false, reason: gate };
  let run = activeRunForCharacter(characterId);
  if (run === null) {
    const created = createRun(characterId, templateKey);
    if (!created.ok) return { ok: false, reason: created.reason };
    run = created.run;
  }
  return {
    ok: true,
    runId: run.id,
    instanceZoneId: instanceZoneIdOf(run),
    templateKey: run.templateKey,
  };
}

/** Abandon whatever run the character still owns; null when there is none. */
export function abandonRun(characterId: number): DungeonRun | null {
  const run = activeRunForCharacter(characterId);
  if (run === null) return null;
  const result = failRun(run.id);
  return result.ok ? result.run : null;
}

export function getRun(runId: number): DungeonRun | null {
  const row = getDb().prepare(`${RUN_SELECT} WHERE r.id = ? LIMIT 1`).get(runId) as SqlRow | undefined;
  return row === undefined ? null : rowToRun(row);
}

/** The character's unfinished run (created or active), newest first. */
export function activeRunForCharacter(characterId: number): DungeonRun | null {
  const row = getDb()
    .prepare(`${RUN_SELECT} WHERE r.owner_character_id = ? AND r.state IN ('created', 'active') ORDER BY r.id DESC LIMIT 1`)
    .get(characterId) as SqlRow | undefined;
  return row === undefined ? null : rowToRun(row);
}

function rowToRun(row: SqlRow): DungeonRun {
  return {
    id: Number(row.id),
    templateKey: String(row.template_key ?? ""),
    ownerCharacterId: Number(row.owner_character_id),
    partyId: row.party_id === null || row.party_id === undefined ? null : Number(row.party_id),
    state: String(row.state ?? "created") as DungeonRunState,
    runMeta: parseMeta(row.run_meta),
    enteredAt: row.entered_at === null || row.entered_at === undefined ? null : String(row.entered_at),
    completedAt: row.completed_at === null || row.completed_at === undefined ? null : String(row.completed_at),
  };
}

function parseMeta(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

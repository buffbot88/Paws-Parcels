import { getDb } from "../db/connection.ts";

/** A row object as returned by node:sqlite (null | number | bigint | string). */
type SqlRow = Record<string, unknown>;

/** A loot-table entry (parsed from the monster_definitions JSON column). */
export interface MonsterLootEntry {
  key: string;
  chance: number;
  quantity: number;
}

/**
 * One authored monster ability (design/phase6-plan.md §3.6). Durations and
 * cooldowns are parsed from the content's seconds into milliseconds here, so
 * nothing downstream has to remember which unit it was handed.
 */
export interface MonsterAbility {
  kind: "aoe" | "root";
  name: string;
  /** Max Chebyshev tiles from the monster to the primary target. */
  range: number;
  /** Extra tiles hit around the primary target (aoe only; 0 = single target). */
  radius: number;
  /** Damage as a multiple of the monster's attack (aoe only). */
  damageMultiplier: number;
  /** Root duration (root only). */
  durationMs: number;
  /** Per-ability cooldown, independent of the basic-attack cooldown. */
  cooldownMs: number;
}

/** Monster template from the JSON-synchronized `monster_definitions` lookup table. */
export interface MonsterDefinitionRow {
  id: number;
  key: string;
  display_name: string;
  zone_id: number;
  family_id: string | null;
  level_min: number;
  level_max: number;
  max_hp: number;
  attack: number;
  defense: number;
  speed: number;
  aggro_behavior: string;
  attack_behavior: string;
  abilities: MonsterAbility[];
  loot_table: MonsterLootEntry[];
  respawn_seconds: number;
  experience_reward: number;
}

/**
 * Load every monster definition that spawns in the given zone key
 * (e.g. `zone-happy-valley`). Returns [] for safe/unknown zones.
 */
export async function getMonsterDefinitionsByZone(
  zoneKey: string,
): Promise<MonsterDefinitionRow[]> {
  const rows = getDb()
    .prepare(
      `SELECT m.id, m.\`key\`, m.display_name, m.zone_id, m.family_id,
              m.level_min, m.level_max, m.max_hp, m.attack, m.defense,
              m.speed, m.aggro_behavior, m.attack_behavior, m.abilities,
              m.loot_table, m.respawn_seconds, m.experience_reward
         FROM monster_definitions m
         JOIN zones z ON z.id = m.zone_id
        WHERE z.\`key\` = ?
        ORDER BY m.id ASC`,
    )
    .all(zoneKey) as SqlRow[];
  return rows.map(rowToMonster);
}

function rowToMonster(row: SqlRow): MonsterDefinitionRow {
  return {
    id: Number(row.id),
    key: String(row.key ?? ""),
    display_name: String(row.display_name ?? ""),
    zone_id: Number(row.zone_id ?? 0),
    family_id: row.family_id === null ? null : String(row.family_id),
    level_min: Number(row.level_min ?? 1),
    level_max: Number(row.level_max ?? 1),
    max_hp: Number(row.max_hp ?? 50),
    attack: Number(row.attack ?? 5),
    defense: Number(row.defense ?? 3),
    speed: Number(row.speed ?? 100),
    aggro_behavior: String(row.aggro_behavior ?? "passive"),
    attack_behavior: String(row.attack_behavior ?? "melee"),
    abilities: parseAbilities(row.abilities),
    loot_table: parseLootTable(row.loot_table),
    respawn_seconds: Number(row.respawn_seconds ?? 30),
    experience_reward: Number(row.experience_reward ?? 10),
  };
}

/** abilities is a JSON array authored in seconds; tolerate junk and old rows. */
function parseAbilities(raw: unknown): MonsterAbility[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
      .map((e) => ({
        kind: (e.kind === "root" ? "root" : "aoe") as "aoe" | "root",
        name: typeof e.name === "string" && e.name !== "" ? e.name : String(e.kind ?? "ability"),
        range: Math.max(1, Math.floor(Number(e.range ?? 1))),
        radius: Math.max(0, Math.floor(Number(e.radius ?? 0))),
        damageMultiplier: Math.max(1, Number(e.damageMultiplier ?? 1)),
        durationMs: Math.max(0, Math.round(Number(e.durationSeconds ?? 0) * 1000)),
        cooldownMs: Math.max(0, Math.round(Number(e.cooldownSeconds ?? 0) * 1000)),
      }))
      .filter((e) => e.kind === "aoe" || e.durationMs > 0);
  } catch {
    return [];
  }
}

/** loot_table is a JSON array of { key, chance, quantity } — tolerate junk. */
function parseLootTable(raw: unknown): MonsterLootEntry[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
      .map((e) => ({
        key: String(e.key ?? ""),
        chance: Number(e.chance ?? 0),
        quantity: Number(e.quantity ?? 1),
      }))
      .filter((e) => e.key !== "" && Number.isFinite(e.chance));
  } catch {
    return [];
  }
}

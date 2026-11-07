/**
 * Dungeon entry gate (design/phase6-plan.md §4, design/dungeons.md §3).
 *
 * An entrance is a map interactable in the shared world; the server owns the
 * object → template mapping so a client can never name a template directly.
 * The gate is deliberately small: level 3 and any rank above Trainee (Courier
 * and upward), checked here so both the model and the tests share one rule.
 */
import zonesJson from "../../../src/data/zones.json" with { type: "json" };

/** Authored village entrance objects and the dungeon each opens. */
export const DUNGEON_ENTRANCES: Readonly<Record<string, string>> = {
  "object-dungeon-den": "zone-den-of-the-great-boar",
};

export const DUNGEON_MIN_LEVEL = 3;
export const DUNGEON_REQUIRED_RANK = "Courier";

export type DungeonGateFailure = "DUNGEON_LEVEL_REQUIRED" | "DUNGEON_RANK_REQUIRED";

/**
 * Trainee is the only rank below Courier, so "not Trainee" is the whole gate —
 * it keeps working if later phases add ranks above Courier.
 */
export function meetsDungeonRank(rank: string): boolean {
  return rank !== "" && rank !== "Trainee";
}

/** The gate failure, or null when the courier may enter. */
export function checkDungeonGate(level: number, rank: string): DungeonGateFailure | null {
  if (level < DUNGEON_MIN_LEVEL) return "DUNGEON_LEVEL_REQUIRED";
  if (!meetsDungeonRank(rank)) return "DUNGEON_RANK_REQUIRED";
  return null;
}

/** The dungeon template an entrance opens, or null when the object is not an entrance. */
export function dungeonTemplateForEntrance(entranceId: string): string | null {
  const templateKey = DUNGEON_ENTRANCES[entranceId] ?? null;
  if (templateKey === null) return null;
  // Content is the authority for which zones can be instanced.
  return zonesJson.zones.some((zone) => zone.key === templateKey && zone.kind === "dungeon")
    ? templateKey
    : null;
}

import { describe, expect, it } from "vitest";
import classesJson from "../../src/data/classes.json";
import monstersJson from "../../src/data/monsters.json";
import { classCombatProfile, computeDamage } from "../../server/src/ws/combat.ts";

/**
 * Great Boar fairness envelope (live pass 2026-11-07).
 *
 * The Den gate admits level 3 with no gear requirement, and level-ups do not
 * raise combat stats, so the encounter is tuned against base class stats.
 * Before this pass the boss had 220 HP / 13 attack / 7 defense and a 3 s root:
 * a level-3 bear dealt 3 damage per 3 s (220 s to kill) while taking ~4.5 DPS
 * (dead in ~27 s), and was measured dying twice in 90 s without reaching half
 * the boss's HP. These assertions keep the numbers inside a winnable band.
 */

const BOSS = (monstersJson.monsters as unknown as Array<Record<string, unknown>>).find(
  (monster) => monster.key === "monster-great-boar",
)!;
const CLASSES = classesJson.classes as unknown as Array<{
  key: string;
  baseStats: { hp: number; attack: number; defense: number };
}>;

interface Ability {
  kind: string;
  name: string;
  range?: number;
  damageMultiplier?: number;
  durationSeconds?: number;
  cooldownSeconds: number;
}

const ABILITIES = BOSS.abilities as unknown as Ability[];
const SLAM = ABILITIES.find((ability) => ability.name === "Tusk Slam")!;
const STOMP = ABILITIES.find((ability) => ability.name === "Charge Stomp")!;
const BOSS_HP = Number(BOSS.maxHp);
const BOSS_ATTACK = Number(BOSS.attack);
const BOSS_DEFENSE = Number(BOSS.defense);

const noCrit = () => 1;

/** Damage per second a base-stat class deals with only basic attacks. */
function playerDps(cls: (typeof CLASSES)[number]): number {
  const profile = classCombatProfile(cls.key);
  const hit = computeDamage(
    { attack: cls.baseStats.attack, critChance: 0, critMultiplier: 1 },
    { defense: BOSS_DEFENSE },
    noCrit,
  ).damage;
  return hit / (profile.cooldownMs / 1000);
}

/** Damage per second a class absorbs if it never moves, worst-case. */
function incomingDps(cls: (typeof CLASSES)[number]): number {
  const basic = computeDamage(
    { attack: BOSS_ATTACK, critChance: 0, critMultiplier: 1 },
    { defense: cls.baseStats.defense },
    noCrit,
  ).damage;
  const slam = computeDamage(
    { attack: Math.round(BOSS_ATTACK * (SLAM.damageMultiplier ?? 1)), critChance: 0, critMultiplier: 1 },
    { defense: cls.baseStats.defense },
    noCrit,
  ).damage;
  return basic / 2 + slam / SLAM.cooldownSeconds;
}

describe("Great Boar — level-3 fairness envelope", () => {
  it("is killable in under two minutes by every base-stat class", () => {
    for (const cls of CLASSES) {
      const timeToKill = BOSS_HP / playerDps(cls);
      expect(timeToKill, `${cls.key} time to kill`).toBeLessThan(120);
    }
  });

  it("gives a ranged courier time to react and a melee courier time to work", () => {
    for (const cls of CLASSES) {
      const survive = cls.baseStats.hp / incomingDps(cls);
      // Ranged classes are meant to kite (range 4-5 vs the boss's 1-3); the
      // floor only rejects an instant deletion. A tank that stands in melee
      // must last long enough to matter.
      const floor = cls.key === "bear-warrior" ? 40 : 12;
      expect(survive, `${cls.key} worst-case survival`).toBeGreaterThan(floor);
    }
  });

  it("makes the bear race close enough that movement decides it", () => {
    const bear = CLASSES.find((cls) => cls.key === "bear-warrior")!;
    const race = BOSS_HP / playerDps(bear) - bear.baseStats.hp / incomingDps(bear);
    // Standing still is roughly a coin flip: a free win would be trivial, and a
    // deeply negative number would make kiting pointless.
    expect(race).toBeLessThan(10);
    expect(race).toBeGreaterThan(-60);
  });

  it("keeps Tusk Slam and Charge Stomp readable and staggered", () => {
    expect(SLAM.cooldownSeconds).toBeGreaterThanOrEqual(7);
    expect(STOMP.cooldownSeconds).toBeGreaterThan(SLAM.cooldownSeconds);
    expect(STOMP.durationSeconds).toBeLessThanOrEqual(2);
    // Root uptime at most a quarter of the fight, never a permanent lock.
    const uptime = (STOMP.durationSeconds ?? 0) / STOMP.cooldownSeconds;
    expect(uptime).toBeLessThanOrEqual(0.25);
    // Stomp reaches past melee so it can punish a retreat, but not a max-range
    // archer — it is a gap check, not a guaranteed hit.
    expect(Number(STOMP.range)).toBeLessThan(5);
  });
});

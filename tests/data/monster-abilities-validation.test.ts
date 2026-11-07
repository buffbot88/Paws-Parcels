import { describe, expect, it } from "vitest";
import classesJson from "../../src/data/classes.json";
import skillsJson from "../../src/data/skills.json";
import zonesJson from "../../src/data/zones.json";
import monstersJson from "../../src/data/monsters.json";
import itemsJson from "../../src/data/items.json";
import {
  validateMonsterAbilities,
  validateStaticContent,
} from "../../src/systems/ContentValidator.ts";
import type { StaticContentData } from "../../src/types/ContentData.ts";

const ITEM_IDS = new Set(itemsJson.items.map((item) => item.id));

const SHIPPED: StaticContentData = {
  classes: classesJson.classes as StaticContentData["classes"],
  skills: skillsJson.skills as StaticContentData["skills"],
  zones: zonesJson.zones as StaticContentData["zones"],
  monsters: monstersJson.monsters as unknown as StaticContentData["monsters"],
};

describe("monster abilities — shipped content", () => {
  it("validates the Den boss's two abilities", () => {
    const result = validateStaticContent(SHIPPED, ITEM_IDS);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("validates every ability in monsters.json directly", () => {
    const errors = (monstersJson.monsters as Array<{ key: string; abilities?: unknown }>).flatMap(
      (monster) => validateMonsterAbilities(monster.key, monster.abilities),
    );
    expect(errors).toEqual([]);
  });

  it("leaves the five original monsters ability-free", () => {
    const authored = (monstersJson.monsters as Array<{ key: string; abilities?: unknown[] }>).filter(
      (monster) => (monster.abilities ?? []).length > 0,
    );
    expect(authored.map((monster) => monster.key)).toEqual(["monster-great-boar"]);
  });
});

describe("monster abilities — rule coverage", () => {
  it("rejects an unknown kind", () => {
    const errors = validateMonsterAbilities("monster-test", [{ kind: "stun", name: "Daze", range: 1, cooldownSeconds: 5 }]);
    expect(errors.some((error) => error.includes('unknown kind "stun"'))).toBe(true);
  });

  it("requires an aoe radius and damage multiplier", () => {
    const errors = validateMonsterAbilities("monster-test", [
      { kind: "aoe", name: "Slam", range: 1, cooldownSeconds: 6 },
    ]);
    expect(errors.some((error) => error.includes("integer radius"))).toBe(true);
    expect(errors.some((error) => error.includes("damageMultiplier"))).toBe(true);
  });

  it("requires a root duration", () => {
    const errors = validateMonsterAbilities("monster-test", [
      { kind: "root", name: "Stomp", range: 2, cooldownSeconds: 9 },
    ]);
    expect(errors.some((error) => error.includes("durationSeconds"))).toBe(true);
  });

  it("rejects duplicate names and out-of-range values", () => {
    const errors = validateMonsterAbilities("monster-test", [
      { kind: "aoe", name: "Slam", range: 9, radius: 4, damageMultiplier: 12, cooldownSeconds: 0 },
      { kind: "aoe", name: "Slam", range: 1, radius: 1, damageMultiplier: 1.5, cooldownSeconds: 6 },
    ]);
    expect(errors.some((error) => error.includes("declared twice"))).toBe(true);
    expect(errors.some((error) => error.includes("integer range"))).toBe(true);
    expect(errors.some((error) => error.includes("integer radius"))).toBe(true);
    expect(errors.some((error) => error.includes("damageMultiplier"))).toBe(true);
    expect(errors.some((error) => error.includes("cooldownSeconds"))).toBe(true);
  });

  it("treats absent abilities as valid (the original monsters)", () => {
    expect(validateMonsterAbilities("monster-wild-boar", undefined)).toEqual([]);
  });
});

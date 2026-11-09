/**
 * The character style standard.
 *
 * These tests pin the world rule and the reference decisions a visual review
 * would otherwise only catch by eye: which body each class is drawn from, that a
 * class is readable from its one prop, that villagers reuse the same bodies in
 * their own colours with no class gear, and that both casts stay inside the
 * shared entity sizing bands.
 */
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { buildAnimalFigure } from "../../src/render3d/animalFigure.ts";
import { SPECIES } from "../../src/game/appearance.ts";
import {
  figureFacingRadians,
  figureKey,
  figureSpecFor,
  type FigureSpec,
} from "../../src/game/characterFigure.ts";
import { ENTITY_BANDS } from "../../src/game/entitySizing.ts";
import { readCastMode } from "../../src/render3d/rendererMode.ts";
import type { ClassKey } from "../../src/game/classStats.ts";
import type { AvatarBody } from "../../src/game/appearance.ts";

const CLASS_BODIES: readonly { key: ClassKey; body: AvatarBody }[] = [
  { key: "bear-warrior", body: "bear" },
  { key: "cat-mage", body: "cat" },
  { key: "fox-archer", body: "fox" },
];

function courier(key: ClassKey, body: AvatarBody): FigureSpec {
  return figureSpecFor({ body, role: "courier", classKey: key, colors: {} });
}

describe("character figures", () => {
  it("keeps every courier inside the courier band and villagers one head taller", () => {
    for (const { key, body } of CLASS_BODIES) {
      const spec = courier(key, body);
      expect(spec.heightTiles).toBeGreaterThanOrEqual(ENTITY_BANDS.courier.min);
      expect(spec.heightTiles).toBeLessThanOrEqual(ENTITY_BANDS.courier.max);
    }
    const villager = figureSpecFor({ body: "bear", role: "villager", classKey: null });
    expect(villager.heightTiles).toBeGreaterThanOrEqual(ENTITY_BANDS.villager.min);
    expect(villager.heightTiles).toBeLessThanOrEqual(ENTITY_BANDS.villager.max);
    expect(villager.heightTiles).toBeGreaterThan(courier("bear-warrior", "bear").heightTiles);
  });

  it("gives each class one readable prop and no other class's gear", () => {
    const bear = courier("bear-warrior", "bear");
    expect(bear.gear.pauldrons).toBe(true);
    expect(bear.gear.satchel).toBe(true);
    expect(bear.gear.staff).toBe(false);
    expect(bear.gear.bow).toBe(false);

    const cat = courier("cat-mage", "cat");
    expect(cat.gear.staff).toBe(true);
    expect(cat.gear.bow).toBe(false);
    expect(cat.gear.pauldrons).toBe(false);

    const fox = courier("fox-archer", "fox");
    expect(fox.gear.bow).toBe(true);
    expect(fox.gear.quiver).toBe(true);
    expect(fox.gear.staff).toBe(false);
  });

  it("paints a villager in their own colours, filling only the parts they left out", () => {
    const pip = figureSpecFor({
      body: "bear",
      role: "villager",
      classKey: null,
      colors: { fur: "#7a5236", outfit: "#2f4f7a", accent: "#d9b44a" },
    });
    expect(pip.palette.fur).toBe("#7a5236");
    expect(pip.palette.outfit).toBe("#2f4f7a");
    expect(pip.palette.trim).toBe("#d9b44a");
    // Markings and eyes were unspecified, so the body's own tones stand in.
    expect(pip.palette.markings).toMatch(/^#[0-9a-f]{6}$/);
    expect(pip.palette.eyes).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("never dresses a villager in class gear", () => {
    const villager = figureSpecFor({
      body: "bear",
      role: "villager",
      // A caller passing a class must not turn a neighbour into a soldier.
      classKey: "bear-warrior",
      colors: {},
    });
    expect(villager.gear).toEqual({
      pauldrons: false,
      staff: false,
      bow: false,
      quiver: false,
      satchel: false,
    });
  });

  it("keys a figure on everything that changes its geometry", () => {
    const bear = courier("bear-warrior", "bear");
    expect(figureKey(bear)).toBe(figureKey(courier("bear-warrior", "bear")));
    const repainted = figureSpecFor({
      body: "bear",
      role: "courier",
      classKey: "bear-warrior",
      colors: { fur: "#202020" },
    });
    expect(figureKey(repainted)).not.toBe(figureKey(bear));
    // Body shape is per species body, so the shared vocabulary stays small.
    expect(bear.ears).toBe("round");
    expect(courier("cat-mage", "cat").ears).toBe("pointed");
    expect(courier("fox-archer", "fox").tail).toBe("bushy");
  });

  it("resolves every shipped species through its body", () => {
    for (const species of SPECIES) {
      const spec = figureSpecFor({
        body: species.body,
        role: "villager",
        classKey: null,
        colors: species.colors,
      });
      expect(spec.body).toBe(species.body);
      expect(figureKey(spec).length).toBeGreaterThan(0);
    }
    // The playable animals are all repainted bodies, never a fourth model.
    expect(new Set(SPECIES.map((species) => species.body))).toEqual(new Set(["bear", "cat", "fox"]));
  });

  it("turns every courier to the way it walks, local or remote", () => {
    // The local courier says down/up/left/right, a remote one south/north/west/east.
    expect(figureFacingRadians("south")).toBe(0);
    expect(figureFacingRadians("down")).toBe(0);
    expect(figureFacingRadians("north")).toBeCloseTo(Math.PI);
    expect(figureFacingRadians("up")).toBeCloseTo(Math.PI);
    expect(figureFacingRadians("east")).toBeCloseTo(Math.PI / 2);
    expect(figureFacingRadians("right")).toBeCloseTo(Math.PI / 2);
    expect(figureFacingRadians("west")).toBeCloseTo(-Math.PI / 2);
    expect(figureFacingRadians("left")).toBeCloseTo(-Math.PI / 2);
    // A remote courier walking away and the local one walking away agree.
    expect(figureFacingRadians("north")).toBe(figureFacingRadians("up"));
    expect(figureFacingRadians("east")).toBe(figureFacingRadians("right"));
  });

  it("ships the models by default and keeps billboards as an explicit escape hatch", () => {
    expect(readCastMode("")).toBe("models");
    expect(readCastMode("?cast=models")).toBe("models");
    expect(readCastMode("?cast=billboards")).toBe("billboards");
  });
});

/**
 * The geometry itself: a figure that floats, sinks or is the wrong size would
 * otherwise only show up in a browser. Measured in world units, which are tiles.
 */
describe("built figures", () => {
  it("stands its feet on the ground at the declared height", () => {
    for (const { key, body } of CLASS_BODIES) {
      const spec = courier(key, body);
      const figure = buildAnimalFigure(spec);
      const box = new THREE.Box3().setFromObject(figure.group);
      try {
        // Feet sit on the tile: a small sink from the rounded paw is fine, a
        // floating or buried figure is not.
        expect(Math.abs(box.min.y)).toBeLessThan(0.06);
        const height = box.max.y - box.min.y;
        expect(height).toBeGreaterThan(spec.heightTiles * 0.85);
        expect(height).toBeLessThan(spec.heightTiles * 1.3);
        // Gear may stick out, but nothing should be twice as wide as it is tall.
        expect(box.max.x - box.min.x).toBeLessThan(spec.heightTiles * 1.6);
      } finally {
        figure.dispose();
      }
    }
  });

  it("animates and fades without a browser", () => {
    const figure = buildAnimalFigure(figureSpecFor({ body: "cat", role: "courier", classKey: "cat-mage" }));
    try {
      figure.update(1 / 60, true, Math.PI / 2);
      expect(figure.group.rotation.y).toBeCloseTo(Math.PI / 2);
      figure.update(1 / 60, false, 0);
      expect(figure.group.rotation.y).toBeCloseTo(0);
      figure.setOpacity(0.5);
      figure.setOpacity(1);
    } finally {
      figure.dispose();
    }
  });
});

import { describe, expect, it } from "vitest";
import { CLOVER_MAP } from "../../src/prototype/villageContext.ts";
import { buildVillageDressing } from "../../src/prototype/villageDressing.ts";

const plan = buildVillageDressing();

function codeAt(x: number, y: number): string | null {
  if (x < 0 || y < 0 || x >= CLOVER_MAP.width || y >= CLOVER_MAP.height) return null;
  return CLOVER_MAP.rows[y]?.[x] ?? null;
}

function isGrass(x: number, y: number): boolean {
  const code = codeAt(x, y);
  return code === "G" || code === "B" || code === "X";
}

describe("Clover Village map-derived dressing", () => {
  it("is deterministic", () => {
    expect(buildVillageDressing()).toEqual(plan);
  });

  it("instances the map's own forest plan, never on paving or buildings", () => {
    expect(plan.trees.length).toBeGreaterThan(300);
    for (const tree of plan.trees) {
      const x = Math.floor(tree.x);
      const y = Math.floor(tree.z);
      expect(x, `${tree.x},${tree.z}`).toBeGreaterThanOrEqual(0);
      expect(y, `${tree.x},${tree.z}`).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(CLOVER_MAP.width);
      expect(y).toBeLessThan(CLOVER_MAP.height);
      const code = codeAt(x, y);
      expect(code === "G" || code === "B" || code === "X" || code === "T", `${tree.x},${tree.z}`).toBe(
        true,
      );
      expect(tree.scale).toBeGreaterThan(0.5);
      expect(tree.scale).toBeLessThan(0.9);
      expect(Number.isFinite(tree.yaw)).toBe(true);
    }
  });

  it("hedges every non-front building face and stays on grass", () => {
    expect(plan.hedges.length).toBeGreaterThan(30);
    for (const hedge of plan.hedges) {
      const x = Math.floor(hedge.x);
      const y = Math.floor(hedge.z);
      expect(isGrass(x, y), `${hedge.x},${hedge.z}`).toBe(true);
      expect([0, Math.PI / 2], `${hedge.x},${hedge.z}`).toContain(hedge.yaw);
      expect(hedge.scaleZ).toBeLessThan(hedge.scaleX);
    }
  });

  it("places roadside lamps and benches on verges beside real paths", () => {
    expect(plan.lamps.length).toBeGreaterThanOrEqual(6);
    expect(plan.benches.length).toBeGreaterThanOrEqual(1);
    for (const spot of [...plan.lamps, ...plan.benches]) {
      const x = Math.floor(spot.x);
      const y = Math.floor(spot.z);
      expect(isGrass(x, y), `${spot.x},${spot.z}`).toBe(true);
      expect(codeAt(spot.pathX, spot.pathY), `${spot.pathX},${spot.pathY}`).toBe("P");
      expect(Math.abs(x - spot.pathX) + Math.abs(y - spot.pathY), `${spot.x},${spot.z}`).toBe(1);
      expect(Math.hypot(spot.x - 37.5, spot.z - 28.5)).toBeGreaterThan(10);
    }
    for (const bench of plan.benches) {
      const dx = bench.pathX + 0.5 - bench.x;
      const dz = bench.pathY + 0.5 - bench.z;
      const length = Math.hypot(dx, dz);
      const frontX = -Math.sin(bench.yaw);
      const frontZ = -Math.cos(bench.yaw);
      expect(frontX * (dx / length) + frontZ * (dz / length)).toBeGreaterThan(0.99);
    }
  });

  it("does not dress the spawn tile", () => {
    for (const spot of [...plan.trees, ...plan.hedges, ...plan.lamps, ...plan.benches]) {
      const x = Math.floor(spot.x);
      const y = Math.floor(spot.z);
      expect(`${x},${y}`, "spawn").not.toBe("37,31");
    }
  });
});

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CloverVillageTextureKeys } from "../../src/game/cloverVillagePlacements.ts";
import {
  CLOVER_GARDEN_BED,
  CLOVER_VILLAGE_GLB_PLACEMENTS,
  isReplacedByCloverGlb,
} from "../../src/game/cloverVillageGlb.ts";

const byId = (id: string) => {
  const placement = CLOVER_VILLAGE_GLB_PLACEMENTS.find((entry) => entry.id === id);
  if (placement === undefined) throw new Error(`missing GLB placement ${id}`);
  return placement;
};

describe("Clover Village GLB placements", () => {
  it("contains every approved hero asset exactly once by id", () => {
    const ids = CLOVER_VILLAGE_GLB_PLACEMENTS.map((placement) => placement.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(CLOVER_VILLAGE_GLB_PLACEMENTS).toHaveLength(14);
    expect(CLOVER_VILLAGE_GLB_PLACEMENTS.filter((p) => p.kind === "building")).toHaveLength(4);
    expect(CLOVER_VILLAGE_GLB_PLACEMENTS.filter((p) => p.kind === "garden")).toHaveLength(3);
    expect(CLOVER_VILLAGE_GLB_PLACEMENTS.filter((p) => p.kind === "furnishing")).toHaveLength(6);
    expect(CLOVER_VILLAGE_GLB_PLACEMENTS.filter((p) => p.kind === "prop")).toHaveLength(1);
  });

  it("points every model at an existing public asset", () => {
    for (const placement of CLOVER_VILLAGE_GLB_PLACEMENTS) {
      const path = resolve(process.cwd(), "public", placement.model.replace(/^\//, ""));
      expect(existsSync(path), `${placement.id}: ${path}`).toBe(true);
      expect(placement.model).toMatch(/^\/experimental\/.+\.glb$/);
    }
  });

  it("stands the buildings on their authored footprints", () => {
    expect(byId("post-office")).toMatchObject({ x: 37.5, z: 18.825, scale: 1, yaw: Math.PI });
    expect(byId("cafe-biscuit")).toMatchObject({ x: 17.5, z: 26.8583, scale: 0.59 });
    expect(byId("research-shop")).toMatchObject({ x: 54, z: 24.6, scale: 1 });
    expect(byId("florist")).toMatchObject({ x: 57.5, z: 37.1, scale: 1 });
  });

  it("keeps the garden, benches and lanterns around the approved centre", () => {
    for (const id of ["garden-edging", "garden-planting", "courier-statue"]) {
      expect(byId(id)).toMatchObject({ x: CLOVER_GARDEN_BED.x, z: CLOVER_GARDEN_BED.z });
    }
    // The statue is authored facing the play camera; the parcel is its front.
    expect(byId("courier-statue").yaw).toBe(0);
    const benches = CLOVER_VILLAGE_GLB_PLACEMENTS.filter((p) => p.id.startsWith("bench-"));
    expect(benches).toHaveLength(2);
    for (const bench of benches) {
      expect(Math.hypot(bench.x - 37.5, bench.z - 27.7)).toBeCloseTo(3.85, 5);
    }
    const lanterns = CLOVER_VILLAGE_GLB_PLACEMENTS.filter((p) => p.id.startsWith("lantern-"));
    expect(lanterns).toHaveLength(4);
  });

  it("removes the cutouts the loaded models supersede, but leaves the station", () => {
    expect(
      isReplacedByCloverGlb({
        texture: CloverVillageTextureKeys.postOffice,
        tileX: 37.5,
        baseTileY: 23,
      }),
    ).toBe(true);
    expect(
      isReplacedByCloverGlb({
        texture: CloverVillageTextureKeys.flowerFront,
        tileX: 37,
        baseTileY: 26.4,
      }),
    ).toBe(true);
    expect(
      isReplacedByCloverGlb({
        texture: CloverVillageTextureKeys.mailbox,
        tileX: 33.4,
        baseTileY: 31,
      }),
    ).toBe(true);
    // Both authored square benches are replaced by the two GLB benches.
    for (const [tileX, baseTileY] of [
      [34.6, 27.9],
      [40.2, 33.4],
    ] as const) {
      expect(
        isReplacedByCloverGlb({
          texture: CloverVillageTextureKeys.bench,
          tileX,
          baseTileY,
        }),
      ).toBe(true);
    }
    // The same texture at the crafting station is gameplay art and stays.
    expect(
      isReplacedByCloverGlb({
        texture: CloverVillageTextureKeys.bench,
        tileX: 35.4,
        baseTileY: 24.9,
      }),
    ).toBe(false);
    // A route lamp far from the square keeps its cutout.
    expect(
      isReplacedByCloverGlb({
        texture: CloverVillageTextureKeys.lampPost,
        tileX: 35.6,
        baseTileY: 40,
      }),
    ).toBe(false);
    // Parcels are not in the GLB and stay as frontage dressing.
    expect(
      isReplacedByCloverGlb({
        texture: CloverVillageTextureKeys.parcels,
        tileX: 39.3,
        baseTileY: 23,
      }),
    ).toBe(false);
  });
});

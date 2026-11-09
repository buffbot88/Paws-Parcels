import { describe, expect, it } from "vitest";
import { LAUNCH_ZONE_IDS, MAPS, PLAYABLE_MAPS, zoneMapFor } from "../../src/game/Maps.ts";
import { ZoneKeys } from "../../src/game/GameConstants.ts";

/**
 * First-launch scope is Clover Village only. Happy Valley and the Den stay
 * authored in map data (server content, validators and art-parity suites still
 * cover them) but the client must never build or enter them.
 */
describe("first-launch zone scope", () => {
  it("exposes Clover Village as the only playable zone", () => {
    expect(LAUNCH_ZONE_IDS).toEqual([ZoneKeys.CloverVillage]);
    expect(Object.keys(PLAYABLE_MAPS)).toEqual([ZoneKeys.CloverVillage]);
  });

  it("keeps the authored non-launch zones in map data", () => {
    expect(MAPS[ZoneKeys.HappyValley]).toBeDefined();
    expect(MAPS[ZoneKeys.DenOfTheGreatBoar]).toBeDefined();
  });

  it("never resolves a non-launch zone to a playable map", () => {
    expect(zoneMapFor(ZoneKeys.HappyValley)).toBeUndefined();
    expect(zoneMapFor(ZoneKeys.DenOfTheGreatBoar)).toBeUndefined();
    // Run instances resolve through their template, so Clover still works.
    expect(zoneMapFor(`${ZoneKeys.CloverVillage}#run-3`)).toBeDefined();
  });

  it("leaves every road out of Clover Village closed", () => {
    const outbound = MAPS[ZoneKeys.CloverVillage].transitions;
    expect(outbound.length).toBeGreaterThan(0);
    for (const transition of outbound) {
      expect(zoneMapFor(transition.toZone)).toBeUndefined();
    }
  });
});

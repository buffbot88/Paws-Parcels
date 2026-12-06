import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/src/config/index.ts", () => ({
  server: {
    port: 3001,
    host: "0.0.0.0",
    nodeEnv: "testing",
    isDev: true,
    corsAllowedOrigins: [],
    debug: false,
    staticDir: "",
  },
  db: { file: ":memory:" },
  auth: {
    jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x",
    accessTokenTtlSeconds: 900,
    refreshTokenTtlSeconds: 604800,
    sessionRefreshGraceSeconds: 60,
    absoluteSessionTtlSeconds: 604800,
    bcryptRounds: 4,
    devLoginEnabled: false,
  },
  oidc: {
    clientId: "test",
    redirectUri: "http://localhost/callback",
    scopes: "openid",
    discoveryUrl: "https://test/.well-known",
    issuer: "https://test",
    jwksTtlSeconds: 600,
  },
  admin: { roleTiers: {} },
  ai: {
    enabled: false,
    port: 3101,
    modelPath: "",
    mmprojPath: "",
    idleMs: 600000,
    warmupTimeoutMs: 90000,
    requestTimeoutMs: 4000,
    tickDecisionIntervalMs: 5000,
    maxTokensMonster: 40,
    maxTokensNpc: 160,
    npcTalkMinIntervalMs: 6000,
  },
}));

import { closeDb } from "../../server/src/db/connection.ts";
import { runMigrations } from "../../server/src/db/migrate.ts";
import { findOrCreateAccountByAshatId } from "../../server/src/models/Account.ts";
import { createCharacter } from "../../server/src/models/Character.ts";
import { getCharacterClasses } from "../../server/src/models/CharacterClass.ts";
import {
  equipCosmetic,
  getCharacterLoadout,
  getCosmeticsState,
  grantCosmeticEntitlement,
  listAccountEntitlements,
  revokeCosmeticEntitlement,
  syncInventoryCosmeticsToEntitlements,
  unequipCosmetic,
} from "../../server/src/models/CosmeticEntitlements.ts";
import { grantInventoryItems } from "../../server/src/models/Character.ts";
import { syncStaticContent } from "../../server/src/content/staticContent.ts";

afterEach(async () => {
  await closeDb();
  vi.restoreAllMocks();
});

async function seedTwoAccounts(): Promise<{
  accountA: number;
  accountB: number;
  charA1: number;
  charA2: number;
  charB1: number;
}> {
  await runMigrations();
  syncStaticContent();
  const a = await findOrCreateAccountByAshatId({
    ashatUserId: "cosmetic-a",
    username: "cosmetic-a",
    displayName: "Cosmetic A",
    role: "Member",
  });
  const b = await findOrCreateAccountByAshatId({
    ashatUserId: "cosmetic-b",
    username: "cosmetic-b",
    displayName: "Cosmetic B",
    role: "Member",
  });
  const cls = (await getCharacterClasses()).find((row) => row.key === "bear-warrior");
  if (cls === undefined) throw new Error("bear-warrior class missing");
  const a1 = await createCharacter({
    accountId: a.id,
    classId: cls.id,
    name: "Alpha",
    appearance: {},
    cls,
  });
  const a2 = await createCharacter({
    accountId: a.id,
    classId: cls.id,
    name: "Beta",
    appearance: {},
    cls,
  });
  const b1 = await createCharacter({
    accountId: b.id,
    classId: cls.id,
    name: "Other",
    appearance: {},
    cls,
  });
  if (!a1.ok || !a2.ok || !b1.ok) throw new Error("character create failed");
  return {
    accountA: a.id,
    accountB: b.id,
    charA1: a1.character.id,
    charA2: a2.character.id,
    charB1: b1.character.id,
  };
}

describe("account cosmetic entitlements", () => {
  it("shares ownership across characters and keeps loadouts separate", async () => {
    const { accountA, charA1, charA2 } = await seedTwoAccounts();

    const grant = grantCosmeticEntitlement({
      accountId: accountA,
      cosmeticKey: "item-flower-crown",
      source: "admin",
      idempotencyKey: "grant-crown-1",
    });
    expect(grant.ok).toBe(true);

    const equip1 = equipCosmetic(charA1, "item-flower-crown");
    expect(equip1.ok).toBe(true);
    if (equip1.ok) {
      expect(equip1.loadout.slots.headwear).toBe("item-flower-crown");
    }

    const equip2 = equipCosmetic(charA2, "item-flower-crown");
    expect(equip2.ok).toBe(true);

    // Second character can wear it too; first keeps its own selection.
    expect(getCharacterLoadout(charA1).slots.headwear).toBe("item-flower-crown");
    expect(getCharacterLoadout(charA2).slots.headwear).toBe("item-flower-crown");

    const cleared = unequipCosmetic(charA2, "headwear");
    expect(cleared.ok).toBe(true);
    expect(getCharacterLoadout(charA2).slots.headwear).toBeUndefined();
    expect(getCharacterLoadout(charA1).slots.headwear).toBe("item-flower-crown");
  });

  it("rejects another account, unknown keys, paid source, and revoked items", async () => {
    const { accountA, accountB, charB1 } = await seedTwoAccounts();

    expect(
      grantCosmeticEntitlement({
        accountId: accountA,
        cosmeticKey: "item-not-real",
        source: "admin",
      }).ok,
    ).toBe(false);

    expect(
      grantCosmeticEntitlement({
        accountId: accountA,
        cosmeticKey: "item-cozy-scarf",
        source: "hub_purchase",
        hubTxnId: "txn-should-not-land",
      }),
    ).toEqual({ ok: false, reason: "PAID_UNAVAILABLE" });

    grantCosmeticEntitlement({
      accountId: accountA,
      cosmeticKey: "item-cozy-scarf",
      source: "free",
    });

    expect(equipCosmetic(charB1, "item-cozy-scarf")).toEqual({
      ok: false,
      reason: "NOT_OWNED",
    });

    expect(listAccountEntitlements(accountB)).toEqual([]);
    expect(revokeCosmeticEntitlement(accountA, "item-cozy-scarf")).toBe(true);
    expect(listAccountEntitlements(accountA).some((row) => row.cosmeticKey === "item-cozy-scarf")).toBe(
      false,
    );

    // Re-grant after revoke is blocked (soft revoke keeps the unique row).
    expect(
      grantCosmeticEntitlement({
        accountId: accountA,
        cosmeticKey: "item-cozy-scarf",
        source: "admin",
      }),
    ).toEqual({ ok: false, reason: "REVOKED" });
  });

  it("is idempotent on repeat grants and conflicts on reused keys", async () => {
    const { accountA, charA1 } = await seedTwoAccounts();

    const first = grantCosmeticEntitlement({
      accountId: accountA,
      cosmeticKey: "item-courier-cap",
      source: "dev",
      idempotencyKey: "cap-once",
    });
    const second = grantCosmeticEntitlement({
      accountId: accountA,
      cosmeticKey: "item-courier-cap",
      source: "dev",
      idempotencyKey: "cap-once",
    });
    expect(first.ok && first.created).toBe(true);
    expect(second.ok && second.created).toBe(false);

    expect(
      grantCosmeticEntitlement({
        accountId: accountA,
        cosmeticKey: "item-flower-crown",
        source: "dev",
        idempotencyKey: "cap-once",
      }),
    ).toEqual({ ok: false, reason: "IDEMPOTENCY_CONFLICT" });

    const state = getCosmeticsState(charA1);
    expect(state?.entitlements.map((row) => row.cosmeticKey)).toContain("item-courier-cap");
  });

  it("promotes inventory cosmetics into account entitlements for the wardrobe", async () => {
    const { accountA, charA1 } = await seedTwoAccounts();
    await grantInventoryItems(charA1, [{ itemKey: "item-flower-crown", quantity: 1 }], "quest_reward");
    expect(listAccountEntitlements(accountA)).toEqual([]);
    syncInventoryCosmeticsToEntitlements(charA1);
    expect(listAccountEntitlements(accountA).map((row) => row.cosmeticKey)).toContain(
      "item-flower-crown",
    );
    expect(equipCosmetic(charA1, "item-flower-crown").ok).toBe(true);
  });
});

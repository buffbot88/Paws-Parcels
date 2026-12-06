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
  hub: {
    spendEnabled: false,
    spendUrl: "",
    spendKey: "",
    lifecycleWebhookKey: "lifecycle-test-secret-key-32chars!!",
  },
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

import { closeDb, getDb } from "../../server/src/db/connection.ts";
import { runMigrations } from "../../server/src/db/migrate.ts";
import { findOrCreateAccountByAshatId } from "../../server/src/models/Account.ts";
import {
  applyHubBanStatus,
  hardDeleteByAshatUserId,
} from "../../server/src/models/AccountLifecycle.ts";
import { createCharacter } from "../../server/src/models/Character.ts";
import { getCharacterClasses } from "../../server/src/models/CharacterClass.ts";
import { spendHubAcoins } from "../../server/src/hub/spendClient.ts";

afterEach(async () => {
  await closeDb();
  vi.restoreAllMocks();
});

describe("Hub lifecycle hard-delete and ban", () => {
  it("bans then hard-deletes the linked account and cascaded character", async () => {
    await runMigrations();
    const account = await findOrCreateAccountByAshatId({
      ashatUserId: "hub-user-1",
      username: "hubuser1",
      displayName: "Hub User",
      role: "Member",
    });
    const cls = (await getCharacterClasses()).find((row) => row.key === "bear-warrior");
    if (cls === undefined) throw new Error("bear-warrior class missing");
    const created = await createCharacter({
      accountId: account.id,
      classId: cls.id,
      name: "CourierOne",
      appearance: {},
      cls,
    });
    expect(created.ok).toBe(true);

    const banned = applyHubBanStatus("hub-user-1", true);
    expect(banned).toEqual({
      ok: true,
      accountId: account.id,
      status: "banned",
      changed: true,
    });
    const status = getDb()
      .prepare("SELECT status FROM accounts WHERE id = ?")
      .get(account.id) as { status: string };
    expect(status.status).toBe("banned");

    const deleted = hardDeleteByAshatUserId("hub-user-1");
    expect(deleted).toEqual({ ok: true, accountId: account.id, deleted: true });
    expect(
      getDb().prepare("SELECT id FROM accounts WHERE id = ?").get(account.id),
    ).toBeUndefined();
    expect(
      getDb()
        .prepare("SELECT id FROM characters WHERE account_id = ?")
        .all(account.id),
    ).toEqual([]);
  });

  it("returns NOT_FOUND for unknown Hub subjects", async () => {
    await runMigrations();
    expect(applyHubBanStatus("missing", true)).toEqual({
      ok: false,
      reason: "NOT_FOUND",
    });
    expect(hardDeleteByAshatUserId("missing")).toEqual({
      ok: false,
      reason: "NOT_FOUND",
    });
  });
});

describe("Hub spend client", () => {
  it("stays PAID_UNAVAILABLE while spend is disabled", async () => {
    await expect(
      spendHubAcoins({
        ashatUserId: "u1",
        amount: 100,
        idempotencyKey: "k1",
        productId: "cosmetic:item-flower-crown",
      }),
    ).resolves.toEqual({ ok: false, reason: "PAID_UNAVAILABLE" });
  });
});

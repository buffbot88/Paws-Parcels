import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/src/config/index.ts", () => ({
  server: { port: 3001, host: "0.0.0.0", nodeEnv: "testing", isDev: true, corsAllowedOrigins: [], debug: false },
  db: { file: ":memory:" },
  auth: { jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x", accessTokenTtlSeconds: 900, refreshTokenTtlSeconds: 604800, bcryptRounds: 4 },
  oidc: { clientId: "test", redirectUri: "http://localhost/callback", scopes: "openid", discoveryUrl: "https://test/.well-known", issuer: "https://test", jwksTtlSeconds: 600 },
  ai: { enabled: false, port: 3101, modelPath: "", mmprojPath: "", idleMs: 600000, warmupTimeoutMs: 90000, requestTimeoutMs: 4000, monsterDecisionIntervalMs: 5000, maxTokensMonster: 40, maxTokensNpc: 160, npcTalkMinIntervalMs: 6000 },
}));

import { closeDb, getDb } from "../../server/src/db/connection.ts";
import { runMigrations } from "../../server/src/db/migrate.ts";
import { syncStaticContent } from "../../server/src/content/staticContent.ts";
import { findOrCreateAccountByAshatId } from "../../server/src/models/Account.ts";
import { createCharacter, grantInventoryItems, grantStamps } from "../../server/src/models/Character.ts";
import { getCharacterClasses } from "../../server/src/models/CharacterClass.ts";

afterEach(async () => {
  await closeDb();
  vi.restoreAllMocks();
});

async function makeCharacter(): Promise<number> {
  await runMigrations();
  syncStaticContent();
  const account = await findOrCreateAccountByAshatId({
    ashatUserId: "economy-audit",
    username: "economy-audit",
    displayName: "Economy",
    role: "Member",
  });
  const cls = (await getCharacterClasses())[0];
  const created = await createCharacter({
    accountId: account.id,
    name: "Ledger",
    classId: cls.id,
    appearance: {},
    cls,
  });
  if (!created.ok) throw new Error("character creation failed");
  return created.character.id;
}

describe("economy audit", () => {
  it("records a dungeon stamp grant with the balance after", async () => {
    const id = await makeCharacter();
    expect(grantStamps(id, 8, "dungeon_boss:monster-great-boar")).toBe(8);
    const row = getDb()
      .prepare("SELECT event_type, quantity, balance_after, reason FROM audit_economy_events WHERE character_id = ?")
      .get(id) as { event_type: string; quantity: number; balance_after: number; reason: string };
    expect(row).toEqual({
      event_type: "stamp_grant",
      quantity: 8,
      balance_after: 8,
      reason: "dungeon_boss:monster-great-boar",
    });
  });

  it("records each granted stack under the caller's reason", async () => {
    const id = await makeCharacter();
    const granted = await grantInventoryItems(id, [
      { itemKey: "item-boar-hide", quantity: 2 },
      { itemKey: "item-boar-tusk", quantity: 1 },
    ]);
    expect(granted).toEqual([
      { itemKey: "item-boar-hide", quantity: 2 },
      { itemKey: "item-boar-tusk", quantity: 1 },
    ]);
    const rows = getDb()
      .prepare("SELECT event_type, quantity, reason FROM audit_economy_events WHERE character_id = ? ORDER BY id")
      .all(id) as Array<{ event_type: string; quantity: number; reason: string }>;
    expect(rows).toEqual([
      { event_type: "item_grant", quantity: 2, reason: "monster_loot" },
      { event_type: "item_grant", quantity: 1, reason: "monster_loot" },
    ]);
  });

  it("does not leave a stamp balance when the character is unknown", async () => {
    await runMigrations();
    expect(grantStamps(999_999, 5, "dungeon_boss:monster-great-boar")).toBeNull();
  });
});

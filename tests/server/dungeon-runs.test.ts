import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/src/config/index.ts", () => ({
  server: { port: 3001, host: "0.0.0.0", nodeEnv: "testing", isDev: true, corsAllowedOrigins: [], debug: false },
  db: { file: ":memory:" },
  auth: { jwtSecret: "test-jwt-secret-of-sufficient-length-32-chars-x", accessTokenTtlSeconds: 900, refreshTokenTtlSeconds: 604800, bcryptRounds: 4 },
  oidc: { clientId: "test", redirectUri: "http://localhost/callback", scopes: "openid", discoveryUrl: "https://test/.well-known", issuer: "https://test", jwksTtlSeconds: 600 },
  ai: { enabled: false, port: 3101, modelPath: "", mmprojPath: "", idleMs: 600000, warmupTimeoutMs: 90000, requestTimeoutMs: 4000, monsterDecisionIntervalMs: 5000, maxTokensMonster: 40, maxTokensNpc: 160, npcTalkMinIntervalMs: 6000 },
}));

import { runMigrations } from "../../server/src/db/migrate.ts";
import { closeDb, getDb } from "../../server/src/db/connection.ts";
import { syncStaticContent } from "../../server/src/content/staticContent.ts";
import { findOrCreateAccountByAshatId } from "../../server/src/models/Account.ts";
import { createCharacter } from "../../server/src/models/Character.ts";
import { getCharacterClasses } from "../../server/src/models/CharacterClass.ts";
import {
  abandonRun,
  activeRunForCharacter,
  beginDungeonEntry,
  completeRun,
  createRun,
  destroyRun,
  enterRun,
  failRun,
  failRunsWithoutLivePresence,
  failUnjoinedRuns,
  getRun,
} from "../../server/src/models/Dungeon.ts";
import { parseInstanceId } from "../../server/src/ws/instanceId.ts";
import { INSTANCE_MAX_PLAYERS, loadZoneData } from "../../server/src/ws/zoneData.ts";

const DUNGEON = "zone-den-of-the-great-boar";

afterEach(async () => {
  await closeDb();
  vi.restoreAllMocks();
});

async function makeCharacter(name: string): Promise<number> {
  await runMigrations();
  syncStaticContent();
  const account = await findOrCreateAccountByAshatId({ ashatUserId: name, username: name, displayName: name, role: "Member" });
  const cls = (await getCharacterClasses())[0];
  const created = await createCharacter({ accountId: account.id, name, classId: cls.id, appearance: {}, cls });
  if (!created.ok) throw new Error("character creation failed");
  return created.character.id;
}

describe("instance zone ids", () => {
  it("parses a template id and a run instance id", () => {
    expect(parseInstanceId("zone-clover-village")).toEqual({ templateId: "zone-clover-village", runId: null });
    expect(parseInstanceId(`${DUNGEON}#run-17`)).toEqual({ templateId: DUNGEON, runId: 17 });
  });

  it("rejects malformed run suffixes instead of coercing them", () => {
    for (const bad of [`${DUNGEON}#run-`, `${DUNGEON}#run-0`, `${DUNGEON}#run-01`, `${DUNGEON}#run--1`, `${DUNGEON}#run-4x`, `${DUNGEON}#run-4#run-5`, "#run-4", ""]) {
      expect(parseInstanceId(bad), bad).toBeNull();
    }
  });

  it("resolves an instance to its template geometry with a solo cap", () => {
    const template = loadZoneData(DUNGEON);
    const instance = loadZoneData(`${DUNGEON}#run-3`);
    expect(template).not.toBeNull();
    expect(instance).not.toBeNull();
    if (template === null || instance === null) return;
    expect(instance.zoneId).toBe(`${DUNGEON}#run-3`);
    expect({ width: instance.width, height: instance.height, spawn: instance.spawn }).toEqual({
      width: template.width,
      height: template.height,
      spawn: template.spawn,
    });
    expect(instance.maxPlayers).toBe(INSTANCE_MAX_PLAYERS);
    expect(instance.isWalkable(instance.spawn.x, instance.spawn.y)).toBe(true);
  });

  it("keeps the shared dungeon template unjoinable so only runs are entered", () => {
    expect(loadZoneData(DUNGEON)?.maxPlayers).toBe(0);
  });

  it("rejects an instance of an unknown template", () => {
    expect(loadZoneData("zone-nowhere#run-1")).toBeNull();
  });
});

describe("dungeon run lifecycle", () => {
  it("creates a solo run bound to its own instance id", async () => {
    const id = await makeCharacter("dungeon-create");
    const result = createRun(id, DUNGEON);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.run.state).toBe("created");
    expect(result.run.ownerCharacterId).toBe(id);
    expect(result.instanceZoneId).toBe(`${DUNGEON}#run-${result.run.id}`);
    expect(activeRunForCharacter(id)?.id).toBe(result.run.id);
  });

  it("refuses a second run while one is unfinished, and allows a fresh one after abandoning", async () => {
    const id = await makeCharacter("dungeon-duplicate");
    const first = createRun(id, DUNGEON);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = createRun(id, DUNGEON);
    expect(second).toMatchObject({ ok: false, reason: "DUNGEON_ALREADY_ACTIVE" });

    const abandoned = abandonRun(id);
    expect(abandoned?.state).toBe("failed");
    expect(activeRunForCharacter(id)).toBeNull();

    const third = createRun(id, DUNGEON);
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    expect(third.run.id).toBeGreaterThan(first.run.id);
  });

  it("only instances dungeon-kind zones", async () => {
    const id = await makeCharacter("dungeon-not-dungeon");
    expect(createRun(id, "zone-clover-village")).toMatchObject({ ok: false, reason: "DUNGEON_UNKNOWN" });
    expect(createRun(id, "zone-nowhere")).toMatchObject({ ok: false, reason: "DUNGEON_UNKNOWN" });
  });

  it("activates a run, and only for its owner", async () => {
    const owner = await makeCharacter("dungeon-owner");
    const stranger = await makeCharacter("dungeon-stranger");
    const created = createRun(owner, DUNGEON);
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    expect(enterRun(stranger, created.run.id)).toMatchObject({ ok: false, reason: "DUNGEON_NOT_OWNER" });

    const entered = enterRun(owner, created.run.id);
    expect(entered.ok).toBe(true);
    if (!entered.ok) return;
    expect(entered.run.state).toBe("active");
    expect(entered.run.enteredAt).not.toBeNull();
  });

  it("completes once and never reopens or re-completes a failed run", async () => {
    const id = await makeCharacter("dungeon-complete");
    const created = createRun(id, DUNGEON);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    enterRun(id, created.run.id);

    const done = completeRun(created.run.id, { bossDefeated: true });
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.run.state).toBe("completed");
    expect(done.run.completedAt).not.toBeNull();
    expect(done.run.runMeta.bossDefeated).toBe(true);

    const again = completeRun(created.run.id);
    expect(again.ok).toBe(true);
    expect(getRun(created.run.id)?.state).toBe("completed");
    expect(enterRun(id, created.run.id)).toMatchObject({ ok: false, reason: "DUNGEON_NOT_RUNNING" });
    expect(failRun(created.run.id)).toMatchObject({ ok: false, reason: "DUNGEON_NOT_RUNNING" });
  });

  it("fails a run and destroys it for cleanup", async () => {
    const id = await makeCharacter("dungeon-fail");
    const created = createRun(id, DUNGEON);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    enterRun(id, created.run.id);

    expect(failRun(created.run.id).ok).toBe(true);
    expect(getRun(created.run.id)?.state).toBe("failed");
    expect(activeRunForCharacter(id)).toBeNull();

    expect(destroyRun(created.run.id).ok).toBe(true);
    expect(getRun(created.run.id)?.state).toBe("destroyed");
  });

  it("reports a missing run instead of throwing", async () => {
    await makeCharacter("dungeon-missing");
    expect(completeRun(999_999)).toMatchObject({ ok: false, reason: "DUNGEON_NOT_FOUND" });
    expect(enterRun(1, 999_999)).toMatchObject({ ok: false, reason: "DUNGEON_NOT_FOUND" });
  });

  it("does not open a den run while that zone is closed", async () => {
    const id = await makeCharacter("dungeon-closed");
    expect(await beginDungeonEntry(id, "object-dungeon-den")).toMatchObject({ ok: false, reason: "ZONE_CLOSED" });
    expect(activeRunForCharacter(id)).toBeNull();
  });

  it("fails a created run that was never joined, and leaves a fresh one", async () => {
    const id = await makeCharacter("dungeon-unjoined");
    const stale = createRun(id, DUNGEON);
    expect(stale.ok).toBe(true);
    if (!stale.ok) return;
    getDb().prepare("UPDATE dungeon_runs SET created_at = ? WHERE id = ?").run(
      new Date(Date.now() - 120_000).toISOString(),
      stale.run.id,
    );
    expect(failUnjoinedRuns()).toBe(1);
    expect(getRun(stale.run.id)?.state).toBe("failed");

    const fresh = createRun(id, DUNGEON);
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(failUnjoinedRuns()).toBe(0);
    expect(getRun(fresh.run.id)?.state).toBe("created");
  });

  it("fails leftover created and active runs at process start", async () => {
    const id = await makeCharacter("dungeon-boot");
    const created = createRun(id, DUNGEON);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(enterRun(id, created.run.id).ok).toBe(true);
    expect(failRunsWithoutLivePresence()).toBe(1);
    expect(activeRunForCharacter(id)).toBeNull();
    expect(getRun(created.run.id)?.state).toBe("failed");
  });
});

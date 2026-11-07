import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import npcsJson from "../../src/data/npcs.json" with { type: "json" };
import cloverVillageMap from "../../src/data/maps/clover-village.json" with { type: "json" };
import happyValleyMap from "../../src/data/maps/happy-valley.json" with { type: "json" };
// Side-effect: config is validated and loaded at module import — any bad
// server_config.json fails fast before main() runs.
import { server as serverConfig, ai as aiConfig } from "./config/index.ts";
import { ModelInstance } from "./ai/ModelInstance.ts";
import { RemoteModelInstance } from "./ai/RemoteModelInstance.ts";
import { GameBrain } from "./ai/GameBrain.ts";
import { MonsterBrain } from "./ai/MonsterBrain.ts";
import { getDb, closeDb, pingDb } from "./db/connection.ts";
import { runMigrations } from "./db/migrate.ts";
import {
  middleware,
  parseBody,
  jsonResponse,
  errorResponse,
  RequestBodyTooLargeError,
} from "./middleware/index.ts";
import { logger } from "./middleware/logger.ts";
import { createRouter } from "./routes/index.ts";
import { createStaticClientServer } from "./static/client.ts";
import { GameServer } from "./ws/gameServer.ts";
import { loadZoneData } from "./ws/zoneData.ts";
import { getMonsterDefinitionsByZone } from "./models/Monster.ts";
import {
  getCharacterWithClass,
  updateCharacterPosition,
  updateCharacterHp,
  updateCharacterAppearance,
  grantExperience,
  grantInventoryItems,
  grantStamps,
  getCharacterProfile,
} from "./models/Character.ts";
import {
  getQuestState,
  acceptQuest,
  completeDelivery,
  getQuestInventory,
  recordMonsterDefeat,
  resetFragileDeliveriesOnDefeat,
  searchQuest,
  visitDeliveryStop,
} from "./models/Quest.ts";
import { getInventoryState, moveInventoryItem, equipItem, unequipItem } from "./models/Equipment.ts";
import { craftRecipe, getCraftingState, upgradeGear } from "./models/Crafting.ts";
import {
  activeRunForCharacter,
  completeRun,
  createRun,
  destroyRun,
  enterRun,
  failRun,
  getRun,
  instanceZoneIdOf,
} from "./models/Dungeon.ts";
import { checkDungeonGate, dungeonTemplateForEntrance } from "./models/DungeonEntrance.ts";
import { createAdminRuntime } from "./ws/adminRuntime.ts";
import { setAdminRuntime } from "./routes/admin.ts";

async function main(): Promise<void> {

  logger.info("Paws & Parcels server starting", {
    port: serverConfig.port,
    environment: serverConfig.nodeEnv,
  });

  // Open the SQLite database and run migrations (the file is created on
  // first boot and committed with the repo).
  try {
    getDb();
    if (!(await pingDb())) {
      throw new Error("SQLite ping failed");
    }
    logger.info("SQLite database ready");
    await runMigrations();
  } catch (err) {
    logger.error("Failed to open SQLite or run migrations", {
      error: String(err),
    });
    process.exit(1);
  }

  // Phase 4 experimental — AI game engine. The game-owned 450M VL instance
  // is power-managed: spawned on demand, spun down after idleMs idle, and
  // stopped on shutdown. When disabled (or on failure) the game falls back
  // to deterministic monster AI + canned dialogue.
  const modelInstance = aiConfig.enabled
    ? aiConfig.textEndpoint
      ? new RemoteModelInstance(aiConfig.textEndpoint)
      : new ModelInstance({
          port: aiConfig.port,
          modelPath: aiConfig.modelPath,
          mmprojPath: aiConfig.mmprojPath,
          idleMs: aiConfig.idleMs,
          warmupTimeoutMs: aiConfig.warmupTimeoutMs,
        })
    : null;
  const visionInstance =
    modelInstance !== null && aiConfig.visionEndpoint
      ? new RemoteModelInstance(aiConfig.visionEndpoint)
      : null;
  const gameBrain =
    modelInstance === null
      ? null
      : new GameBrain(
          modelInstance,
          { requestTimeoutMs: aiConfig.requestTimeoutMs },
          visionInstance,
        );
  const monsterBrain =
    gameBrain === null
      ? null
      : new MonsterBrain(gameBrain, {
          intervalMs: aiConfig.monsterDecisionIntervalMs,
          maxTokens: aiConfig.maxTokensMonster,
        });
  if (modelInstance !== null) {
    logger.info("AI game engine enabled", {
      textEndpoint: aiConfig.textEndpoint || `local:${aiConfig.port}`,
      visionEndpoint: aiConfig.visionEndpoint || `local:${aiConfig.port}`,
    });
  }

  // Phase 3.5 — single-process hosting: serve the built client (dist/) from
  // this same server so one host runs the whole game. When the dir is missing
  // (dev), the API/WS-only server still boots and requests fall through to 404.
  const staticDir = serverConfig.staticDir;
  const serveClientFile =
    staticDir !== ""
      ? createStaticClientServer(staticDir, {
          "/BrowseAssets": "deploy/asset-catalog",
          "/asset-catalog": "deploy/asset-catalog",
          "/reference/assets": "reference/assets",
        })
      : null;
  if (serveClientFile !== null) {
    if (!existsSync(staticDir)) {
      logger.warn(
        `Static client dir ./${staticDir} not found — API/WS only (run "npm run build" to serve the game).`,
      );
    } else {
      logger.info(`Serving client from ./${staticDir}`);
    }
  }

  // Admin Control Panel: bridge live WS state (online counts, kicks) into the
  // admin API routes. Done after GameServer construction below; declared here
  // so the static-dir probe result can be shared.

  // Phase 2 — WebSocket game server (authoritative presence + movement).
  // Position persistence is best-effort: gameplay continues in memory if the
  // DB write fails (design/architecture.md §9 fail-soft).
  const gameServer = new GameServer({
    loadCharacter: async (characterId) => {
      const row = await getCharacterWithClass(characterId);
      if (row === null) return null;
      return {
        characterId: row.id,
        accountId: row.account_id,
        name: row.name,
        classKey: row.class_key,
        zoneId: row.zone_id,
        pos: { x: row.pos_x, y: row.pos_y },
        hp: row.hp,
        maxHp: row.max_hp,
        attack: row.attack,
        defense: row.defense,
        speed: row.speed,
        critChance: row.crit_chance,
        critMultiplier: row.crit_multiplier,
        appearance: row.appearance,
      };
    },
    getZoneData: loadZoneData,
    getDungeonRun: (characterId) => {
      const run = activeRunForCharacter(characterId);
      return run === null ? null : { runId: run.id, instanceZoneId: instanceZoneIdOf(run) };
    },
    enterDungeon: async (characterId, entranceId) => {
      const templateKey = dungeonTemplateForEntrance(entranceId);
      if (templateKey === null) return { ok: false, reason: "DUNGEON_ENTRANCE_UNKNOWN" };
      const profile = await getCharacterProfile(characterId);
      if (profile === null) return { ok: false, reason: "CHARACTER_NOT_FOUND" };
      const gate = checkDungeonGate(Number(profile.character.level), String(profile.character.courierRank));
      if (gate !== null) return { ok: false, reason: gate };
      // An unfinished run is resumed rather than duplicated: stepping back out
      // and in again keeps the same instance until it is completed or swept.
      let run = activeRunForCharacter(characterId);
      if (run === null) {
        const created = createRun(characterId, templateKey);
        if (!created.ok) return { ok: false, reason: created.reason };
        run = created.run;
      }
      const entered = enterRun(characterId, run.id);
      if (!entered.ok) return { ok: false, reason: entered.reason };
      return {
        ok: true,
        runId: entered.run.id,
        instanceZoneId: entered.instanceZoneId,
        templateKey: entered.run.templateKey,
      };
    },
    finishDungeonRun: async (runId, killerId, defKey) => {
      // Only the Den's boss closes the run; other kills return null so the
      // server never sends a completion for a sentinel.
      if (defKey !== "monster-great-boar") return null;
      const run = getRun(runId);
      if (run === null || run.state === "completed") return null;
      const completed = completeRun(runId, { bossDefeated: true, bossKillerId: killerId });
      if (!completed.ok) return null;
      const stampsGranted = 8;
      const xp = 120;
      const stamps = grantStamps(killerId, stampsGranted) ?? 0;
      const progression = await grantExperience(killerId, xp);
      return { runId, stamps, stampsGranted, xp, progression };
    },
    endDungeonRun: (runId, state) => {
      if (state === "destroyed") destroyRun(runId);
      else failRun(runId);
    },
    getMonsterDefinitions: getMonsterDefinitionsByZone,
    persistPosition: (characterId, zoneId, pos) =>
      updateCharacterPosition(characterId, zoneId, pos.x, pos.y),
    persistHp: (characterId, hp, maxHp) =>
      updateCharacterHp(characterId, hp, maxHp),
    persistAppearance: updateCharacterAppearance,
    grantXp: (characterId, amount) => grantExperience(characterId, amount),
    grantInventory: (characterId, items) => grantInventoryItems(characterId, items),
    getNpcPosition: (npcId, zoneId) => {
      const npc = npcsJson.npcs.find((entry) => entry.id === npcId && entry.homeZone === zoneId);
      return npc === undefined ? null : npc.homeTile;
    },
    getObjectPosition: (objectId, zoneId) => {
      const map = zoneId === "zone-clover-village" ? cloverVillageMap : zoneId === "zone-happy-valley" ? happyValleyMap : null;
      const object = map?.interactables.find((entry) => entry.id === objectId);
      return object === undefined ? null : { x: object.x, y: object.y };
    },
    getQuestState,
    acceptQuest,
    completeDelivery,
    searchQuest,
    visitDeliveryStop,
    recordMonsterDefeat,
    getQuestInventory,
    resetFragileDeliveriesOnDefeat,
    getInventoryState,
    getCraftingState,
    craftRecipe,
    upgradeGear,
    moveInventoryItem,
    equipItem,
    unequipItem,
    monsterBrain,
  });

  const router = createRouter({ npcBrain: gameBrain, onlineCount: () => gameServer.onlineCount() });

  const adminRuntime = createAdminRuntime(gameServer, {
    aiEnabled: modelInstance !== null,
    staticDirPresent: serveClientFile !== null && existsSync(staticDir),
  });
  setAdminRuntime(adminRuntime);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      // Apply CORS and other universal middleware
      await middleware(req, res);
      if (res.writableEnded) return; // OPTIONS preflight

      // Parse body for non-GET requests
      let body: unknown;
      try {
        body = await parseBody(req);
      } catch (err) {
        if (err instanceof RequestBodyTooLargeError) {
          errorResponse(res, 413, "REQUEST_TOO_LARGE", "Request body exceeds the upload limit");
        } else {
          errorResponse(res, 400, "INVALID_JSON", "Request body is not valid JSON");
        }
        return;
      }

      // Store body for route handlers
      (req as IncomingMessage & { body?: unknown }).body = body;

      // Route resolution
      const matched = await router.resolve(req, res);

      if (!matched) {
        // Not an API route — serve the built client (production single-process
        // hosting), otherwise 404.
        if (serveClientFile !== null && serveClientFile(req, res)) {
          return;
        }
        jsonResponse(res, 404, {
          error: "NOT_FOUND",
          message: `Route ${req.method} ${req.url} not found`,
        });
      }
    } catch (err) {
      // A handler bug must produce a 500, never an unhandled rejection that
      // takes the whole game server down.
      logger.error("Unhandled HTTP handler error", { url: req.url, err: String(err) });
      if (!res.headersSent) {
        errorResponse(res, 500, "INTERNAL_ERROR", "Internal server error");
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Attach the WebSocket server to the same HTTP server before listening.
  gameServer.attach(server);

  server.listen(serverConfig.port, serverConfig.host, () => {
    logger.info(`Server listening on http://${serverConfig.host}:${serverConfig.port}`);
    logger.info(`Health check: http://localhost:${serverConfig.port}/api/health`);
    logger.info(`WebSocket: ws://localhost:${serverConfig.port}/ws`);
  });

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}, shutting down gracefully`);
    gameServer.close();
    server.close(async () => {
      if (modelInstance !== null) {
        await modelInstance.stop();
      }
      await closeDb();
      logger.info("Server shut down");
      process.exit(0);
    });
    // Force exit after 10 seconds
    setTimeout(() => {
      logger.error("Forced shutdown after timeout");
      process.exit(1);
    }, 10_000);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Unhandled error during startup:", err);
  process.exit(1);
});
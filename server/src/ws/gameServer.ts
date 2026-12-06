import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { Server } from "node:http";
import { consumeWsToken } from "./tokenStore.ts";
import { ZoneStore, type ZonePlayer } from "./zoneStore.ts";
import { validateMoveIntent, moveIntervalMsForSpeed } from "./movement.ts";
import { recordParcelTravel } from "../models/ParcelCondition.ts";
import { MonsterStore, type MonsterPlayer } from "./monsterStore.ts";
import { classCombatProfile, computeDamage, tileDistance, validateAttack } from "./combat.ts";
import type { MonsterDefinitionRow } from "../models/Monster.ts";
import type { ZoneData } from "./zoneData.ts";
import type { MonsterBrain } from "../ai/MonsterBrain.ts";
import type { ZoneScene } from "../ai/prompts.ts";
import type { QuestMutationResult, QuestProgression, QuestSnapshot, QuestInventoryItem } from "../models/Quest.ts";
import type { EquipmentMutationResult, InventoryState } from "../models/Equipment.ts";
import type {
  EntitlementSnapshot,
  EquipCosmeticResult,
  LoadoutSnapshot,
  UnequipCosmeticResult,
} from "../models/CosmeticEntitlements.ts";

import { logger } from "../middleware/logger.ts";
import { server as serverConfig } from "../config/index.ts";
import { getGameplayRates } from "../models/GameplayRates.ts";
import { GEAR_UPGRADES, recipeById, type CraftResult, type GearUpgradeResult } from "../models/Crafting.ts";
import type { CraftedItem, CraftingState, GearUpgraded } from "../../../src/types/CraftingTypes.ts";
import { normalizeAppearance, type Appearance } from "../../../src/game/appearance.ts";
import { toClassKey } from "../../../src/game/classStats.ts";

/** Cap WS frames — game intents are small JSON; the ws default is 100MiB. */
const WS_MAX_PAYLOAD = 64 * 1024;

/** Per-connection message budget (design/architecture.md §4: cap messages/sec). */
const MSG_WINDOW_MS = 10_000;
const MSG_WINDOW_LIMIT = 60;
/** Consecutive failed authenticate attempts before the socket is closed. */
const MAX_AUTH_FAILURES = 5;
/** Liveness probe cadence — dead peers are terminated, not left half-open. */
const WS_HEARTBEAT_MS = 30_000;

/** Defaults from design/architecture.md §5/§7 (180 px/s over 48px tiles). */
const DEFAULT_TICK_MS = 50; // 20 Hz
const DEFAULT_GRACE_MS = 60_000;
const DEFAULT_TILES_PER_SEC = 180 / 48;
/** How often a moving player's position is flushed to the DB (design/architecture.md §9). */
const DEFAULT_PERSIST_INTERVAL_MS = 10_000;
/** Respawn invulnerability window after defeat (design/combat.md §3). */
const DEFEAT_INVULN_MS = 3000;
/** Chebyshev tiles a courier may be from a transition when switching zones; absorbs move-intent lag. */
const TRANSITION_REACH_TILES = 3;
/** Safe zone players are sent to on defeat (design/combat.md §3). */
const DEFAULT_SAFE_ZONE = "zone-clover-village";
/** Min ms between accepted set_appearance intents per character. */
const APPEARANCE_MIN_INTERVAL_MS = 1000;

/** A character as loaded for a WS session (name/class/position + Phase 3 stats). */
export interface CharacterSession {
  characterId: number;
  accountId: number;
  name: string;
  classKey: string;
  zoneId: string;
  pos: { x: number; y: number };
  hp: number;
  maxHp: number;
  attack: number;
  defense: number;
  speed: number;
  critChance: number;
  critMultiplier: number;
  /** Saved look as stored; normalized against the class when the courier joins a zone. */
  appearance?: unknown;
}

/** Minimal socket abstraction so the server is testable without `ws`. */
export interface SocketLike {
  send(payload: unknown): void;
  close(): void;
}

import { parseInstanceId } from "./instanceId.ts";

/** Empty dungeon instances are released after this long (design/dungeons.md §2). */
const DEFAULT_INSTANCE_IDLE_MS = 5 * 60 * 1000;

/** Result of asking the server to open (or resume) a dungeon behind an entrance. */
export interface DungeonEntryOutcome {
  ok: boolean;
  reason?: string;
  runId?: number;
  instanceZoneId?: string;
  templateKey?: string;
}

/** Completion payload sent to the killer when a dungeon boss falls. */
export interface DungeonCompletionPayload {
  runId: number;
  stamps: number;
  stampsGranted: number;
  xp: number;
  progression: QuestProgression | null;
}

export interface GameServerDeps {
  loadCharacter: (characterId: number) => Promise<CharacterSession | null>;
  getZoneData: (zoneId: string) => ZoneData | null;
  /** Best-effort position persistence (DB); defaults to no-op. */
  persistPosition?: (
    characterId: number,
    zoneId: string,
    pos: { x: number; y: number },
  ) => Promise<void>;
  /** Best-effort HP persistence (DB); defaults to no-op. */
  persistHp?: (characterId: number, hp: number, maxHp: number) => Promise<void>;
  /** Appearance persistence (DB); defaults to no-op. */
  persistAppearance?: (characterId: number, appearance: Appearance) => Promise<void>;
  /** Best-effort XP grant on monster kill (DB); resolves the post-grant progression. */
  grantXp?: (characterId: number, amount: number) => Promise<QuestProgression | null>;
  /** Best-effort inventory grant on monster loot (DB); defaults to no-op. */
  grantInventory?: (
    characterId: number,
    items: { itemKey: string; quantity: number }[],
  ) => Promise<{ itemKey: string; quantity: number }[] | void>;
  /** Monster templates for a zone (DB); defaults to [] so safe zones stay empty. */
  getMonsterDefinitions?: (zoneKey: string) => Promise<MonsterDefinitionRow[]>;
  /** AI game engine: optional world-brain that overrides monster decisions. */
  monsterBrain?: MonsterBrain | null;
  /** Server-side NPC tile lookup used to validate interaction range. */
  getNpcPosition?: (npcId: string, zoneId: string) => { x: number; y: number } | null;
  /** Quest state and mutations; omitted in isolated combat tests. */
  getQuestState?: (characterId: number) => Promise<QuestSnapshot[]>;
  acceptQuest?: (characterId: number, questId: string) => Promise<QuestMutationResult>;
  completeDelivery?: (characterId: number, targetNpcId: string) => Promise<QuestMutationResult>;
  searchQuest?: (characterId: number, objectId: string) => Promise<QuestMutationResult>;
  /** Multi-stop delivery stop visit; null when the NPC is not a pending stop. */
  visitDeliveryStop?: (characterId: number, npcId: string) => Promise<Extract<QuestMutationResult, { ok: true }> | null>;
  /** Kill-count credit for the killer's active quest; null when nothing advanced. */
  recordMonsterDefeat?: (characterId: number, monsterKey: string) => Promise<Extract<QuestMutationResult, { ok: true }> | null>;
  getQuestInventory?: (characterId: number) => QuestInventoryItem[];
  getInventoryState?: (characterId: number) => InventoryState;
  /** Recipe list with owned/required counts; null for an unknown character. */
  getCraftingState?: (characterId: number) => CraftingState | null;
  /** Server-authoritative craft. Station range is checked by the socket layer. */
  craftRecipe?: (characterId: number, recipeId: string) => CraftResult;
  /** Server-authoritative gear upgrade, keyed by the owned item instance. */
  upgradeGear?: (characterId: number, itemInstanceId: number) => GearUpgradeResult;
  moveInventoryItem?: (characterId: number, itemInstanceId: number, targetSlot: number) => EquipmentMutationResult;
  equipItem?: (characterId: number, itemInstanceId: number, requestedSlot?: string) => EquipmentMutationResult;
  unequipItem?: (characterId: number, slot: string) => EquipmentMutationResult;
  getCosmeticsState?: (characterId: number) => {
    entitlements: EntitlementSnapshot[];
    loadout: LoadoutSnapshot;
  } | null;
  equipCosmetic?: (characterId: number, cosmeticKey: string) => EquipCosmeticResult;
  unequipCosmetic?: (characterId: number, slot: string) => UnequipCosmeticResult;
  /** Server-side map-object tile lookup used to validate search interactions. */
  getObjectPosition?: (objectId: string, zoneId: string) => { x: number; y: number } | null;
  /** Reset fragile tutorial parcels when a courier is defeated. */
  resetFragileDeliveriesOnDefeat?: (characterId: number) => string[];
  /** The character's live dungeon run (owner + instance id), or null. */
  getDungeonRun?: (characterId: number) => { runId: number; instanceZoneId: string } | null;
  /** Close out a run whose instance was destroyed after the idle window. */
  endDungeonRun?: (runId: number, state: "destroyed" | "failed") => void;
  /** Idle window before an empty instance is destroyed (tests shrink it). */
  instanceIdleMs?: number;
  /** Gate + run creation for an entrance object (DB); omitted in isolated tests. */
  enterDungeon?: (characterId: number, entranceId: string) => Promise<DungeonEntryOutcome>;
  /** Boss defeat → complete the run and grant rewards; null when not a boss. */
  finishDungeonRun?: (
    runId: number,
    killerId: number,
    defKey: string,
  ) => Promise<DungeonCompletionPayload | null>;
  tickMs?: number;
  graceMs?: number;
  tilesPerSecond?: number;
  /** Override the derived move interval (tests only). */
  minMoveIntervalMs?: number;
  /** Launch gate. Omitted in tests so synthetic zones stay joinable. */
  zoneOpen?: (zoneId: string) => boolean;
  /** Promote a created dungeon run to active when its owner joins. */
  claimDungeonRun?: (characterId: number, runId: number) => boolean;
  /** Fail created runs that were never joined. */
  expireUnjoinedRuns?: () => void;
  /** Min ms between periodic position writes per player (tests only). */
  persistIntervalMs?: number;
}

interface Session {
  socket: SocketLike;
  accountId: number | null;
  characterId: number | null;
  zoneId: string | null;
  /** Zone + tile at the last leave_zone, so the next join is still transition-validated. */
  lastZone: { zoneId: string; pos: { x: number; y: number } } | null;
  authenticated: boolean;
  /** True sliding-window budget: timestamps of frames still inside the window. */
  msgTimes: number[];
  /** Consecutive authenticate failures before the connection is dropped. */
  authFailures: number;
  /** Set when the socket is closed or kicked so an in-flight authenticate cannot finish. */
  closed: boolean;
  /** Account/character claimed while loadCharacter is awaited. */
  pendingAccountId: number | null;
  pendingCharacterId: number | null;
  /** True while authenticate awaits the character row. */
  authInFlight: boolean;
}

/**
 * Server-authoritative WebSocket game server (Phase 2 — Multiplayer Village).
 * Client sends intents; the server validates and broadcasts authoritative
 * state. Message shapes follow design/network-protocol.md.
 */
export class GameServer {
  private wss: WebSocketServer | null = null;
  private zones = new ZoneStore();
  private monsters = new MonsterStore();
  private sessions = new Map<SocketLike, Session>();
  private tickTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private tickRunning = false;
  private graceTimers = new Map<number, NodeJS.Timeout>();
  private tickMs: number;
  private graceMs: number;
  private minMoveIntervalMs: number;
  private persistIntervalMs: number;
  private snapshotSequences = new Map<string, number>();
  /** Instance zone id → run + when it first became empty (idle cleanup). */
  private instanceIdle = new Map<string, { runId: number; emptySince: number }>();
  private instanceIdleMs: number;
  private lastUnjoinedSweepAt = 0;

  constructor(private deps: GameServerDeps) {
    this.tickMs = deps.tickMs ?? DEFAULT_TICK_MS;
    this.graceMs = deps.graceMs ?? DEFAULT_GRACE_MS;
    this.minMoveIntervalMs =
      deps.minMoveIntervalMs ??
      moveIntervalMsForSpeed(deps.tilesPerSecond ?? DEFAULT_TILES_PER_SEC);
    this.persistIntervalMs = deps.persistIntervalMs ?? DEFAULT_PERSIST_INTERVAL_MS;
    this.instanceIdleMs = deps.instanceIdleMs ?? DEFAULT_INSTANCE_IDLE_MS;
  }

  /** Attach to an HTTP server and start the snapshot tick. */
  attach(server: Server): void {
    this.wss = new WebSocketServer({
      server,
      path: "/ws",
      maxPayload: WS_MAX_PAYLOAD,
      // Reject browser upgrades from unlisted origins (CSRF-style hijack);
      // clients without an Origin header (non-browser) still need a ws-token.
      verifyClient: (info, done) => {
        const origin = info.origin ?? "";
        if (origin !== "" && !serverConfig.isDev && !serverConfig.corsAllowedOrigins.includes(origin)) {
          done(false, 403, "Origin not allowed");
          return;
        }
        done(true);
      },
    });
    this.wss.on("connection", (socket: WebSocket) => this.wireSocket(socket));
    this.tickTimer = setInterval(() => this.runTick(), this.tickMs);
    this.tickTimer.unref?.();
    // Liveness probe: ping every client; terminate any that never pong back.
    // A tab that suspends past the grace window otherwise leaves a half-open
    // connection in the zone until the TCP stack notices.
    this.heartbeatTimer = setInterval(
      () => this.heartbeatSweep(this.wss?.clients ?? []),
      WS_HEARTBEAT_MS,
    );
    this.heartbeatTimer.unref?.();
    logger.info("WebSocket game server attached", { path: "/ws" });
  }

  /** Total connected, authenticated players across all zones. */
  onlineCount(): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.authenticated && session.characterId !== null) count += 1;
    }
    return count;
  }

  /** Connected player count per zone id (zones with zero players omitted). */
  zonePlayerCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const zoneId of this.zones.zoneIds()) {
      const connected = this.zones.players(zoneId).filter((p) => p.connected).length;
      if (connected === 0) continue;
      // Instances roll up under their template so ops never see run ids.
      const key = parseInstanceId(zoneId)?.templateId ?? zoneId;
      counts[key] = (counts[key] ?? 0) + connected;
    }
    return counts;
  }

  /** Logout: close every live socket for the account and drop those couriers from their zones. */
  disconnectAccount(accountId: number): number {
    const characterIds = new Set<number>();
    let closed = 0;
    let firstError: unknown;
    for (const [socket, session] of [...this.sessions]) {
      if (session.accountId !== accountId && session.pendingAccountId !== accountId) continue;
      if (session.characterId !== null) characterIds.add(session.characterId);
      if (session.pendingCharacterId !== null) characterIds.add(session.pendingCharacterId);
      // Abort any in-flight authenticate before close so a late load cannot finish.
      session.closed = true;
      session.authenticated = false;
      session.authInFlight = false;
      session.zoneId = null;
      try {
        socket.close();
        session.accountId = null;
        session.characterId = null;
        session.pendingAccountId = null;
        session.pendingCharacterId = null;
        this.sessions.delete(socket);
        closed += 1;
      } catch (err) {
        firstError ??= err;
      }
    }
    for (const characterId of characterIds) {
      for (const zoneId of this.zones.zoneIds()) {
        if (this.zones.get(zoneId, characterId) !== null) this.removeFromZone(zoneId, characterId);
      }
    }
    if (firstError !== undefined) throw firstError;
    return closed;
  }

  /** Admin kick: close every live socket for the character and remove them from their zones. */
  disconnectCharacter(characterId: number): number {
    let closed = 0;
    let firstError: unknown;
    for (const [socket, session] of [...this.sessions]) {
      if (session.characterId !== characterId && session.pendingCharacterId !== characterId) continue;
      session.closed = true;
      session.authenticated = false;
      session.authInFlight = false;
      session.zoneId = null;
      try {
        socket.close();
        session.accountId = null;
        session.characterId = null;
        session.pendingAccountId = null;
        session.pendingCharacterId = null;
        this.sessions.delete(socket);
        closed += 1;
      } catch (err) {
        firstError ??= err;
      }
    }
    // Remove from all zones immediately so snapshots stop including them.
    for (const zoneId of this.zones.zoneIds()) {
      if (this.zones.get(zoneId, characterId) !== null) {
        this.removeFromZone(zoneId, characterId);
      }
    }
    if (firstError !== undefined) throw firstError;
    return closed;
  }

  /** Stop the tick loop and timers (graceful shutdown / tests). */
  close(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const t of this.graceTimers.values()) clearTimeout(t);
    this.graceTimers.clear();
    this.wss?.close();
    this.wss = null;
    this.snapshotSequences.clear();
  }

  private wireSocket(ws: WebSocket): void {
    const socket: SocketLike = {
      send: (payload) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(payload));
        }
      },
      close: () => ws.close(),
    };
    (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
    ws.on("pong", () => {
      (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
    });
    this.registerSocket(socket);
    ws.on("message", (raw: RawData) => {
      void this.onMessage(socket, raw);
    });
    ws.on("close", () => this.onClose(socket));
  }

  /** Public for tests: register a fake socket as a new session. */
  registerSocket(socket: SocketLike): void {
    this.sessions.set(socket, {
      socket,
      accountId: null,
      characterId: null,
      zoneId: null,
      lastZone: null,
      authenticated: false,
      msgTimes: [],
      authFailures: 0,
      closed: false,
      pendingAccountId: null,
      pendingCharacterId: null,
      authInFlight: false,
    });
  }

  /**
   * Public for tests: one liveness sweep — ping every peer and terminate any
   * that failed to pong the previous sweep (half-open connections can't linger).
   */
  heartbeatSweep(clients: Iterable<WebSocket>): void {
    for (const ws of clients) {
      const alive = (ws as WebSocket & { isAlive?: boolean }).isAlive;
      if (alive === false) {
        ws.terminate();
        continue;
      }
      (ws as WebSocket & { isAlive?: boolean }).isAlive = false;
      ws.ping();
    }
  }

  /** Public for tests: run one snapshot tick. */
  runTick(): void {
    // Re-entrancy guard: a tick that outlives its interval (slow DB write,
    // blocking AI call) must not stack a second pass over the same zones.
    if (this.tickRunning) return;
    this.tickRunning = true;
    try {
      this.runTickInternal();
    } catch (err) {
      // Runs inside setInterval: an uncaught throw here would crash the process.
      logger.error("Game tick failed", { error: String(err) });
    } finally {
      this.tickRunning = false;
    }
  }

  private runTickInternal(): void {
    const now = Date.now();
    for (const zoneId of this.zones.zoneIds()) {
      const players = this.zones.snapshot(zoneId);
      if (players.length === 0) continue;
      const sequence = (this.snapshotSequences.get(zoneId) ?? 0) + 1;
      this.snapshotSequences.set(zoneId, sequence);
      this.broadcast(zoneId, {
        type: "player_snapshot",
        zoneId,
        sequence,
        serverTime: now,
        players,
      });
      // Fire-and-forget: ask the world-brain for this zone (never awaited).
      this.requestMonsterDecisions(zoneId, now);
      this.tickMonsters(zoneId, now);
      // Best-effort periodic persistence: a moving player's position is
      // flushed at most once per interval (and immediately on leave/grace).
      for (const player of this.zones.players(zoneId)) {
        if (!player.connected || !player.dirty) continue;
        if (now - player.lastPersistAt < this.persistIntervalMs) continue;
        // Clear only after the write settles AND the player hasn't moved
        // since this flush began — clearing before the resolve could drop a
        // move that landed mid-write; a failed write re-dirties for retry.
        const flushingPos = { ...player.pos };
        player.lastPersistAt = now;
        void this.persist(player.characterId, zoneId, flushingPos).then((ok) => {
          if (!ok) {
            player.dirty = true;
            return;
          }
          if (player.pos.x === flushingPos.x && player.pos.y === flushingPos.y) {
            player.dirty = false;
          }
        });
      }
    }
    this.sweepIdleInstances(now);
    if (now - this.lastUnjoinedSweepAt >= 1000) {
      this.lastUnjoinedSweepAt = now;
      this.deps.expireUnjoinedRuns?.();
    }
  }

  /**
   * Destroy dungeon instances that have had nobody connected for the idle
   * window (design/dungeons.md §2 step 6). Presence is memory-only, so the
   * window is tracked here rather than in `dungeon_runs`.
   */
  private sweepIdleInstances(now: number): void {
    for (const [zoneId, state] of [...this.instanceIdle]) {
      const connected = this.zones.players(zoneId).filter((p) => p.connected).length;
      if (connected > 0) {
        this.instanceIdle.set(zoneId, { runId: state.runId, emptySince: 0 });
        continue;
      }
      if (state.emptySince === 0) {
        this.instanceIdle.set(zoneId, { runId: state.runId, emptySince: now });
        continue;
      }
      if (now - state.emptySince < this.instanceIdleMs) continue;
      for (const player of this.zones.players(zoneId)) this.zones.leave(zoneId, player.characterId);
      this.monsters.removeZone(zoneId);
      this.snapshotSequences.delete(zoneId);
      this.instanceIdle.delete(zoneId);
      this.deps.endDungeonRun?.(state.runId, "destroyed");
      logger.info("Dungeon instance destroyed after idle window", { zoneId, runId: state.runId });
    }
  }

  /** Advance monster AI for a zone and broadcast their state + hits. */
  private tickMonsters(zoneId: string, now: number): void {
    const monsters = this.monsters.monsters(zoneId);
    if (monsters.length === 0) return;
    const zone = this.deps.getZoneData(zoneId);
    if (zone === null) return;
    const events = this.monsters.update(
      zoneId,
      now,
      this.zonePlayers(zoneId),
      zone.isWalkable,
      this.tickMs,
      this.deps.monsterBrain?.decisionsFor(zoneId) ?? null,
    );
    for (const event of events) this.applyMonsterAttack(zoneId, event, now);
    this.broadcast(zoneId, {
      type: "monster_snapshot",
      monsters: monsters.map(monsterSnapshot),
    });
  }

  /** Public for tests: feed a raw message from a socket (awaitable). */
  async onMessage(socket: SocketLike, raw: RawData | string): Promise<void> {
    const session = this.sessions.get(socket);
    if (session === undefined) return;
    // Sliding-window message budget (design/architecture.md §4). Counts every
    // frame — even garbage — so a spamming peer is dropped, not just errored.
    // A fixed window that resets at the boundary could be gamed by bursting
    // just before the reset; keeping the in-window timestamps makes it exact.
    const now = Date.now();
    const times = session.msgTimes;
    while (times.length > 0 && now - times[0] >= MSG_WINDOW_MS) times.shift();
    if (times.length >= MSG_WINDOW_LIMIT) {
      this.sendError(session, "RATE_LIMITED", "Too many messages — connection closed");
      session.closed = true;
      session.socket.close();
      // Detach immediately so a late TCP close cannot yank a replacement courier.
      this.onClose(socket);
      return;
    }
    times.push(now);
    let msg: unknown;
    try {
      msg = JSON.parse(toText(raw)) as unknown;
    } catch {
      this.sendError(session, "INVALID_MESSAGE", "Message body is not valid JSON");
      return;
    }
    if (typeof msg !== "object" || msg === null) {
      this.sendError(session, "INVALID_MESSAGE", "Message must be a JSON object");
      return;
    }
    const { type } = msg as { type?: unknown };
    if (typeof type !== "string") {
      this.sendError(session, "INVALID_MESSAGE", "Message is missing a type");
      return;
    }
    try {
      await this.route(session, type, msg as Record<string, unknown>);
    } catch (err) {
      logger.error("WS message handling failed", { error: String(err) });
      this.sendError(session, "INTERNAL_ERROR", "Internal server error", type);
    }
  }

  /** Public for tests: simulate a socket closing. */
  onClose(socket: SocketLike): void {
    const session = this.sessions.get(socket);
    this.sessions.delete(socket);
    if (session === undefined) return;
    session.closed = true;
    session.pendingAccountId = null;
    session.pendingCharacterId = null;
    session.authInFlight = false;
    this.startGrace(session);
  }

  private async route(
    session: Session,
    type: string,
    msg: Record<string, unknown>,
  ): Promise<void> {
    switch (type) {
      case "authenticate":
        await this.handleAuthenticate(session, msg);
        return;
      case "join_zone":
        await this.handleJoinZone(session, msg);
        return;
      case "move_intent":
        this.handleMoveIntent(session, msg);
        return;
      case "attack":
        this.handleAttack(session, msg);
        return;
      case "interact":
        await this.handleInteract(session, msg);
        return;
      case "enter_dungeon":
        await this.handleEnterDungeon(session, msg);
        return;
      case "accept_quest":
        await this.handleAcceptQuest(session, msg);
        return;
      case "search_quest":
        await this.handleSearchQuest(session, msg);
        return;
      case "move_item":
        this.handleMoveItem(session, msg);
        return;
      case "equip_item":
        await this.handleEquipItem(session, msg);
        return;
      case "unequip_item":
        await this.handleUnequipItem(session, msg);
        return;
      case "request_cosmetics":
        this.handleRequestCosmetics(session);
        return;
      case "equip_cosmetic":
        this.handleEquipCosmetic(session, msg);
        return;
      case "unequip_cosmetic":
        this.handleUnequipCosmetic(session, msg);
        return;
      case "request_inventory":
        this.handleRequestInventory(session);
        return;
      case "craft_state":
        this.handleCraftState(session);
        return;
      case "craft":
        await this.handleCraft(session, msg);
        return;
      case "upgrade_gear":
        await this.handleUpgradeGear(session, msg);
        return;
      case "zone_chat":
        this.handleZoneChat(session, msg);
        return;
      case "set_appearance":
        await this.handleSetAppearance(session, msg);
        return;
      case "leave_zone":
        this.handleLeaveZone(session);
        return;
      default:
        this.sendError(
          session,
          "INVALID_MESSAGE",
          `Unknown message type "${type}"`,
        );
    }
  }

  private async handleAuthenticate(
    session: Session,
    msg: Record<string, unknown>,
  ): Promise<void> {
    if (session.closed) return;
    if (session.authenticated) {
      this.sendError(session, "ALREADY_AUTHENTICATED", "This connection is already authenticated", "authenticate");
      return;
    }
    if (session.authInFlight) {
      this.sendError(session, "AUTH_IN_PROGRESS", "Authentication is already in progress", "authenticate");
      return;
    }
    const token = typeof msg.token === "string" ? msg.token : "";
    if (token === "") {
      this.sendError(session, "INVALID_TOKEN", "authenticate requires a token");
      return;
    }
    const identity = consumeWsToken(token);
    if (identity === null) {
      session.authFailures += 1;
      this.sendError(session, "INVALID_TOKEN", "WS token is invalid, expired, or already used");
      if (session.authFailures >= MAX_AUTH_FAILURES) {
        session.closed = true;
        session.socket.close();
      }
      return;
    }
    session.authInFlight = true;
    session.pendingAccountId = identity.accountId;
    session.pendingCharacterId = identity.characterId;
    try {
      const character = await this.deps.loadCharacter(identity.characterId);
      if (session.closed || !this.sessions.has(session.socket)) return;
      if (character === null || character.accountId !== identity.accountId) {
        session.authFailures += 1;
        session.pendingAccountId = null;
        session.pendingCharacterId = null;
        this.sendError(session, "INVALID_TOKEN", "Character no longer exists for this account");
        if (session.authFailures >= MAX_AUTH_FAILURES) {
          session.closed = true;
          session.socket.close();
        }
        return;
      }
      if (session.authenticated) {
        // A concurrent authenticate won the race while this one awaited the DB.
        this.sendError(session, "ALREADY_AUTHENTICATED", "This connection is already authenticated", "authenticate");
        return;
      }
      session.authFailures = 0;
      session.accountId = character.accountId;
      session.characterId = character.characterId;
      session.zoneId = character.zoneId;
      session.authenticated = true;
      session.pendingAccountId = null;
      session.pendingCharacterId = null;
      // One session per character: a half-open socket that never reached the
      // server's close event (the client reconnected before the heartbeat
      // noticed) would otherwise stay in the map and yank the live player's
      // zone state when its late onClose fires.
      this.expireDuplicateSessions(character.characterId, session);
      session.socket.send({
        type: "authenticated",
        accountId: character.accountId,
        characterId: character.characterId,
        zoneId: character.zoneId,
        hp: character.hp,
        maxHp: character.maxHp,
      });
      logger.info("WS session authenticated", {
        accountId: character.accountId,
        characterId: character.characterId,
      });
    } finally {
      session.authInFlight = false;
      // Keep pending ids when closed so a failed socket.close can still be retried.
      if (!session.authenticated && !session.closed) {
        session.pendingAccountId = null;
        session.pendingCharacterId = null;
      }
    }
  }

  private async handleJoinZone(
    session: Session,
    msg: Record<string, unknown>,
  ): Promise<void> {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId as number;
    const zoneId = typeof msg.zoneId === "string" ? msg.zoneId : "";
    const zone = this.deps.getZoneData(zoneId);
    if (zone === null) {
      this.sendError(session, "ZONE_NOT_FOUND", `Unknown zone "${zoneId}"`, "join_zone");
      return;
    }
    if (this.deps.zoneOpen !== undefined && !this.deps.zoneOpen(zoneId)) {
      this.sendError(session, "ZONE_CLOSED", `Zone "${zoneId}" is closed`, "join_zone");
      return;
    }

    // Dungeon instances are private: a join is legal only for the run's owner,
    // and the id must be exactly the one bound to their live run. Checked here
    // rather than trusting the client, so guessing an instance id gets nowhere.
    const instance = parseInstanceId(zoneId);
    if (instance !== null && instance.runId !== null) {
      const run = this.deps.getDungeonRun?.(characterId) ?? null;
      if (run === null || run.instanceZoneId !== zoneId) {
        this.sendError(session, "DUNGEON_LOCKED", "That dungeon run is not yours", "join_zone");
        return;
      }
      if (this.deps.claimDungeonRun !== undefined && !this.deps.claimDungeonRun(characterId, instance.runId)) {
        this.sendError(session, "DUNGEON_NOT_RUNNING", "That dungeon run is no longer open", "join_zone");
        return;
      }
      this.instanceIdle.set(zoneId, { runId: instance.runId, emptySince: 0 });
    }

    const character = await this.deps.loadCharacter(characterId);
    if (character === null) {
      this.sendError(session, "INVALID_TOKEN", "Character no longer exists");
      return;
    }

    // Where the courier is joining from: the live tracked player (zone switch,
    // grace reconnect, defeat respawn), else the last leave_zone, else the DB.
    const tracked = this.findTracked(characterId);
    const origin = (tracked === null ? null : { zoneId: tracked.zoneId, pos: tracked.player.pos })
      ?? session.lastZone
      ?? { zoneId: character.zoneId, pos: character.pos };

    // Zone transitions are server-validated: switching zones requires standing
    // near a map transition in the origin zone leading to the requested zone.
    // An unknown origin zone (stale saved position) is treated as lenient so a
    // deleted zone can never strand a player.
    let pos: { x: number; y: number };
    if (origin.zoneId !== zoneId) {
      if (instance !== null && instance.runId !== null) {
        // Dungeon entry is authorised by the ownership check above, not by a map
        // transition; every run starts at the template's spawn tile.
        pos = { ...zone.spawn };
      } else if (this.deps.zoneOpen !== undefined && !this.deps.zoneOpen(origin.zoneId)) {
        // A courier saved in a closed zone must still be able to reach town.
        pos = { ...zone.spawn };
      } else {
        const current = this.deps.getZoneData(origin.zoneId);
        const via = current?.transitions.find(
          (t) => t.toZone === zoneId && tileDistance(origin.pos, t) <= TRANSITION_REACH_TILES,
        );
        if (current !== null && via === undefined) {
          this.sendError(
            session,
            "ZONE_UNREACHABLE",
            `Zone "${zoneId}" is not reachable from your position in "${origin.zoneId}"`,
            "join_zone",
          );
          return;
        }
        const arrival = via?.spawn;
        pos = arrival !== undefined && zone.isWalkable(arrival.x, arrival.y)
          ? { ...arrival }
          : { ...zone.spawn };
      }
    } else {
      // A world resize can leave stale saved positions on colliding tiles —
      // snap to the zone spawn instead of trusting the DB blindly.
      pos = zone.isWalkable(origin.pos.x, origin.pos.y)
        ? { x: origin.pos.x, y: origin.pos.y }
        : { ...zone.spawn };
    }

    const existing = this.zones.get(zoneId, characterId);
    // Zone capacity: the synced max_players is now enforced. Grace restores
    // are always allowed — a reconnecting player owns their slot. Checked
    // before leaving the current zone so a full zone never strands the player.
    if (existing === null) {
      const connected = this.zones
        .players(zoneId)
        .filter((p) => p.connected).length;
      if (connected >= zone.maxPlayers) {
        this.sendError(session, "ZONE_FULL", `Zone "${zoneId}" is at capacity`, "join_zone");
        return;
      }
    }

    // Reconnect within the grace window / zone switch: the character may still
    // be tracked in another zone — drop them there (broadcasts player_left).
    this.dropFromAllZones(characterId, zoneId);
    session.lastZone = null;

    await this.seedZoneMonsters(zoneId);
    // Warm the model so the first monster/NPC AI call isn't cold.
    this.deps.monsterBrain?.prewarm();
    if (existing !== null) {
      // Grace restore: reuse the server-authoritative position. The position
      // was already persisted during the disconnect window, so restart the
      // periodic-write clock from scratch.
      existing.connected = true;
      existing.name = character.name;
      existing.classKey = character.classKey;
      existing.dirty = false;
      existing.lastPersistAt = Date.now();
      // A reconnect is a fresh physical state; the root is memory-only.
      existing.rootedUntil = 0;
    } else {
      const now = Date.now();
      const player: ZonePlayer = {
        characterId,
        accountId: session.accountId as number,
        name: character.name,
        classKey: character.classKey,
        // A zone switch carries the live look over, like HP below.
        appearance: tracked?.player.appearance
          ?? normalizeAppearance(character.appearance, toClassKey(character.classKey)),
        pos,
        connected: true,
        lastMoveAt: 0,
        dirty: false,
        lastPersistAt: now,
        // A zone switch carries live HP over; the DB copy may lag the drop above.
        hp: tracked === null ? character.hp : tracked.player.hp,
        maxHp: character.maxHp,
        attack: character.attack,
        defense: character.defense,
        speed: character.speed,
        critChance: character.critChance,
        critMultiplier: character.critMultiplier,
        lastAttackAt: 0,
        invulnUntil: now,
        rootedUntil: 0,
      };
      this.zones.join(zoneId, player);
      this.broadcast(zoneId, {
        type: "player_joined",
        characterId: player.characterId,
        name: player.name,
        classKey: player.classKey,
        appearance: player.appearance,
        pos: { ...player.pos },
      }, characterId);
    }

    session.zoneId = zoneId;
    this.clearGrace(characterId);
    session.socket.send({
      type: "zone_state",
      zoneId,
      players: this.zones.snapshot(zoneId),
      monsters: this.monsters.monsters(zoneId).map(monsterSnapshot),
      npcs: [],
      objects: [],
      quests: this.deps.getQuestState === undefined
        ? []
        : await this.deps.getQuestState(characterId),
      inventory: this.deps.getQuestInventory?.(characterId) ?? [],
      ...(this.deps.getInventoryState === undefined ? {} : { inventoryState: this.deps.getInventoryState(characterId) }),
      ...(this.deps.getCosmeticsState === undefined
        ? {}
        : { cosmetics: this.deps.getCosmeticsState(characterId) }),
    });
  }

  private async handleInteract(session: Session, msg: Record<string, unknown>): Promise<void> {
    if (!this.requireAuth(session)) return;
    const zoneId = session.zoneId;
    const characterId = session.characterId;
    const targetId = typeof msg.targetId === "string" ? msg.targetId : "";
    if (zoneId === null || characterId === null) {
      this.sendError(session, "NOT_IN_ZONE", "join_zone before interact", "interact");
      return;
    }
    const target = this.deps.getNpcPosition?.(targetId, zoneId);
    const player = this.zones.get(zoneId, characterId);
    if (target === null || target === undefined || player === null || tileDistance(player.pos, target) > 2) {
      this.sendError(session, "OUT_OF_RANGE", "NPC is out of interaction range", "interact");
      return;
    }
    const stop = (await this.deps.visitDeliveryStop?.(characterId, targetId)) ?? null;
    if (stop !== null) {
      this.sendQuestMutation(session, stop, "stop_visited");
      return;
    }
    const delivery = this.deps.completeDelivery === undefined
      ? null
      : await this.deps.completeDelivery(characterId, targetId);
    if (delivery !== null && delivery.ok) {
      this.sendQuestMutation(session, delivery, "delivery");
      return;
    }
    const quests = this.deps.getQuestState === undefined ? [] : await this.deps.getQuestState(characterId);
    session.socket.send({ type: "npc_interaction", npcId: targetId, quests });
    if (delivery?.ok === false && delivery.message !== undefined) {
      session.socket.send({ type: "quest_notice", message: delivery.message });
    }
  }

  /**
   * Enter a dungeon from a shared-world entrance. The gate (level/rank), run
   * creation and instance id are resolved server-side; the client only names
   * the object it is standing beside, never a template or run id.
   */
  private async handleEnterDungeon(session: Session, msg: Record<string, unknown>): Promise<void> {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId as number;
    const zoneId = session.zoneId;
    const entranceId = typeof msg.targetId === "string" ? msg.targetId : "";
    if (zoneId === null || entranceId === "") {
      this.sendError(session, "NOT_IN_ZONE", "join_zone before entering a dungeon", "enter_dungeon");
      return;
    }
    const instance = parseInstanceId(zoneId);
    if (instance !== null && instance.runId !== null) {
      this.sendError(session, "DUNGEON_ALREADY_ACTIVE", "You are already inside a dungeon", "enter_dungeon");
      return;
    }
    const player = this.zones.get(zoneId, characterId);
    const entrance = this.deps.getObjectPosition?.(entranceId, zoneId) ?? null;
    if (player === null || entrance === null || tileDistance(player.pos, entrance) > 2) {
      this.sendError(session, "OUT_OF_RANGE", "Stand at the dungeon entrance to enter", "enter_dungeon");
      return;
    }
    if (this.deps.enterDungeon === undefined) {
      this.sendError(session, "DUNGEON_UNKNOWN", "Dungeons are not available", "enter_dungeon");
      return;
    }
    const outcome = await this.deps.enterDungeon(characterId, entranceId);
    if (!outcome.ok || outcome.instanceZoneId === undefined || outcome.templateKey === undefined) {
      this.sendError(session, outcome.reason ?? "DUNGEON_UNKNOWN", "The Den will not open for you yet", "enter_dungeon");
      return;
    }
    // The client joins the instance id next; ownership is re-checked on join_zone.
    session.socket.send({
      type: "dungeon_entered",
      runId: outcome.runId ?? null,
      zoneId: outcome.instanceZoneId,
      templateKey: outcome.templateKey,
    });
  }

  private async handleSearchQuest(session: Session, msg: Record<string, unknown>): Promise<void> {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    const zoneId = session.zoneId;
    const objectId = typeof msg.objectId === "string" ? msg.objectId : "";
    if (characterId === null || zoneId === null || objectId === "" || this.deps.searchQuest === undefined) {
      this.sendError(session, "QUEST_NOT_ACTIVE", "No searchable quest objective is active", "search_quest");
      return;
    }
    const player = this.zones.get(zoneId, characterId);
    const object = this.deps.getObjectPosition?.(objectId, zoneId);
    if (player === null || object === null || object === undefined || tileDistance(player.pos, object) > 2) {
      this.sendError(session, "OUT_OF_RANGE", "Search location is out of range", "search_quest");
      return;
    }
    const result = await this.deps.searchQuest(characterId, objectId);
    if (!result.ok) {
      this.sendError(session, result.reason, "Quest objective cannot be searched", "search_quest");
      return;
    }
    this.sendQuestMutation(session, result, "searched");
  }

  private handleRequestInventory(session: Session): void {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    if (characterId === null || this.deps.getInventoryState === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Inventory service is unavailable", "request_inventory");
      return;
    }
    this.sendInventoryState(session, this.deps.getInventoryState(characterId));
  }

  private handleRequestCosmetics(session: Session): void {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    if (characterId === null || this.deps.getCosmeticsState === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Cosmetics service is unavailable", "request_cosmetics");
      return;
    }
    const state = this.deps.getCosmeticsState(characterId);
    if (state === null) {
      this.sendError(session, "CHARACTER_NOT_FOUND", "Character not found", "request_cosmetics");
      return;
    }
    this.sendCosmeticsState(session, state.entitlements, state.loadout);
  }

  private handleEquipCosmetic(session: Session, msg: Record<string, unknown>): void {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    if (characterId === null || this.deps.equipCosmetic === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Cosmetics service is unavailable", "equip_cosmetic");
      return;
    }
    const cosmeticKey = typeof msg.cosmeticKey === "string" ? msg.cosmeticKey : "";
    const result = this.deps.equipCosmetic(characterId, cosmeticKey);
    if (!result.ok) {
      this.sendError(session, result.reason, "Cosmetic equip rejected", "equip_cosmetic");
      return;
    }
    this.sendCosmeticsState(session, result.entitlements, result.loadout);
  }

  private handleUnequipCosmetic(session: Session, msg: Record<string, unknown>): void {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    if (characterId === null || this.deps.unequipCosmetic === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Cosmetics service is unavailable", "unequip_cosmetic");
      return;
    }
    const slot = typeof msg.slot === "string" ? msg.slot : "";
    const result = this.deps.unequipCosmetic(characterId, slot);
    if (!result.ok) {
      this.sendError(session, result.reason, "Cosmetic unequip rejected", "unequip_cosmetic");
      return;
    }
    this.sendCosmeticsState(session, result.entitlements, result.loadout);
  }

  private sendCosmeticsState(
    session: Session,
    entitlements: EntitlementSnapshot[],
    loadout: LoadoutSnapshot,
  ): void {
    session.socket.send({
      type: "cosmetics_updated",
      entitlements,
      loadout,
    });
  }

  private handleCraftState(session: Session): void {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    if (characterId === null || this.deps.getCraftingState === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Crafting service is unavailable", "craft_state");
      return;
    }
    const state = this.deps.getCraftingState(characterId);
    if (state === null) {
      this.sendError(session, "CHARACTER_NOT_FOUND", "Character no longer exists", "craft_state");
      return;
    }
    session.socket.send({ type: "crafting_state", ...state });
  }

  /**
   * The client sends only a recipe id. The station id comes from the recipe,
   * the tile from the server's map registry, and the distance from the
   * authoritative player position — never from the client.
   */
  private async handleCraft(session: Session, msg: Record<string, unknown>): Promise<void> {
    if (!this.requireAuth(session)) return;
    const zoneId = session.zoneId;
    const characterId = session.characterId;
    if (zoneId === null || characterId === null) {
      this.sendError(session, "NOT_IN_ZONE", "join_zone before craft", "craft");
      return;
    }
    const recipeId = typeof msg.recipeId === "string" ? msg.recipeId : "";
    const recipe = recipeById(recipeId);
    if (recipe === null) {
      this.sendError(session, "RECIPE_UNKNOWN", "That recipe does not exist", "craft");
      return;
    }
    const station = this.deps.getObjectPosition?.(recipe.station, zoneId) ?? null;
    const player = this.zones.get(zoneId, characterId);
    if (station === null || player === null || tileDistance(player.pos, station) > 2) {
      this.sendError(session, "NOT_AT_STATION", "Stand beside the crafting station", "craft");
      return;
    }
    if (this.deps.craftRecipe === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Crafting service is unavailable", "craft");
      return;
    }
    const result = await this.deps.craftRecipe(characterId, recipeId);
    if (!result.ok) {
      // Refresh the panel on rejection too, so a stale Craft button cannot stay
      // disabled after the server refuses (missing material, no slot, …).
      const refreshed = this.deps.getCraftingState?.(characterId) ?? null;
      if (refreshed !== null) session.socket.send({ type: "crafting_state", ...refreshed });
      this.sendError(session, result.reason, "Craft rejected", "craft");
      return;
    }
    this.sendInventoryState(session, result.inventory, result.message);
    const crafted = result.inventory.items.find((item) => item.itemKey === recipe.output.key);
    const ack: CraftedItem = {
      recipeId,
      itemKey: recipe.output.key,
      name: crafted?.name ?? recipe.output.key,
      quantity: recipe.output.quantity,
      stamps: result.inventory.stamps,
    };
    session.socket.send({ type: "crafted", ...ack });
    const state = this.deps.getCraftingState?.(characterId) ?? null;
    if (state !== null) session.socket.send({ type: "crafting_state", ...state });
  }

  /** Upgrade one owned gear instance beside the station. */
  private async handleUpgradeGear(session: Session, msg: Record<string, unknown>): Promise<void> {
    if (!this.requireAuth(session)) return;
    const zoneId = session.zoneId;
    const characterId = session.characterId;
    if (zoneId === null || characterId === null) {
      this.sendError(session, "NOT_IN_ZONE", "join_zone before upgrade", "upgrade_gear");
      return;
    }
    const itemInstanceId = Number(msg.itemInstanceId);
    if (!Number.isInteger(itemInstanceId) || itemInstanceId <= 0) {
      this.sendError(session, "GEAR_NOT_OWNED", "Choose an owned gear item", "upgrade_gear");
      return;
    }
    const rule = GEAR_UPGRADES[0];
    const station = rule === undefined ? null : this.deps.getObjectPosition?.(rule.station, zoneId) ?? null;
    const player = this.zones.get(zoneId, characterId);
    if (station === null || player === null || tileDistance(player.pos, station) > 2) {
      this.sendError(session, "NOT_AT_STATION", "Stand beside the crafting station", "upgrade_gear");
      return;
    }
    if (this.deps.upgradeGear === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Crafting service is unavailable", "upgrade_gear");
      return;
    }
    const result = await this.deps.upgradeGear(characterId, itemInstanceId);
    if (!result.ok) {
      const refreshed = this.deps.getCraftingState?.(characterId) ?? null;
      if (refreshed !== null) session.socket.send({ type: "crafting_state", ...refreshed });
      this.sendError(session, result.reason, "Upgrade rejected", "upgrade_gear");
      return;
    }
    // A level on equipped gear changes live combat stats; refresh the session
    // before the client sees the new inventory.
    await this.refreshSessionStats(session);
    this.sendInventoryState(session, result.inventory, result.message);
    const upgraded = result.inventory.items.find((item) => item.itemInstanceId === itemInstanceId);
    const ack: GearUpgraded = {
      itemInstanceId,
      itemKey: upgraded?.itemKey ?? "",
      name: upgraded?.name ?? "Gear",
      gearLevel: result.gearLevel,
      itemStats: upgraded?.itemStats ?? {},
    };
    session.socket.send({ type: "gear_upgraded", ...ack });
    const state = this.deps.getCraftingState?.(characterId) ?? null;
    if (state !== null) session.socket.send({ type: "crafting_state", ...state });
  }

  private handleMoveItem(session: Session, msg: Record<string, unknown>): void {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    if (characterId === null || this.deps.moveInventoryItem === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Inventory service is unavailable", "move_item");
      return;
    }
    // Untrusted input: coerce nothing — a garbage id must be a clean protocol
    // rejection, not a NaN bound into a prepared statement (INTERNAL_ERROR).
    const itemInstanceId = Number(msg.itemInstanceId);
    if (!Number.isInteger(itemInstanceId) || itemInstanceId < 1) {
      this.sendError(session, "INVALID_SLOT", "itemInstanceId must be a positive integer", "move_item");
      return;
    }
    const result = this.deps.moveInventoryItem(characterId, itemInstanceId, Number(msg.targetSlot));
    if (!result.ok) {
      this.sendError(session, result.reason, "Inventory move rejected", "move_item");
      return;
    }
    this.sendInventoryState(session, result.inventory, result.message);
  }

  private async handleEquipItem(session: Session, msg: Record<string, unknown>): Promise<void> {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    if (characterId === null || this.deps.equipItem === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Equipment service is unavailable", "equip_item");
      return;
    }
    // Same untrusted-input guard as move_item: reject non-integer ids cleanly.
    const itemInstanceId = Number(msg.itemInstanceId);
    if (!Number.isInteger(itemInstanceId) || itemInstanceId < 1) {
      this.sendError(session, "INVALID_SLOT", "itemInstanceId must be a positive integer", "equip_item");
      return;
    }
    const requestedSlot = typeof msg.slot === "string" ? msg.slot : undefined;
    const result = this.deps.equipItem(characterId, itemInstanceId, requestedSlot);
    if (!result.ok) {
      this.sendError(session, result.reason, "Equipment change rejected", "equip_item");
      return;
    }
    await this.refreshSessionStats(session);
    this.sendInventoryState(session, result.inventory, result.message);
  }

  private async handleUnequipItem(session: Session, msg: Record<string, unknown>): Promise<void> {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    if (characterId === null || this.deps.unequipItem === undefined) {
      this.sendError(session, "INTERNAL_ERROR", "Equipment service is unavailable", "unequip_item");
      return;
    }
    const result = this.deps.unequipItem(characterId, typeof msg.slot === "string" ? msg.slot : "");
    if (!result.ok) {
      this.sendError(session, result.reason, "Equipment change rejected", "unequip_item");
      return;
    }
    await this.refreshSessionStats(session);
    this.sendInventoryState(session, result.inventory, result.message);
  }

  private async refreshSessionStats(session: Session): Promise<void> {
    if (session.characterId === null || session.zoneId === null) return;
    const player = this.zones.get(session.zoneId, session.characterId);
    if (player === null || this.deps.loadCharacter === undefined) return;
    const refreshed = await this.deps.loadCharacter(session.characterId);
    if (refreshed === null) return;
    player.attack = refreshed.attack;
    player.defense = refreshed.defense;
    player.speed = refreshed.speed;
    player.critChance = refreshed.critChance;
    player.critMultiplier = refreshed.critMultiplier;
  }

  private sendInventoryState(session: Session, inventory: InventoryState, message?: string): void {
    session.socket.send({
      type: "inventory_updated",
      items: inventory.items,
      equipment: inventory.equipment,
      slotCount: inventory.slotCount,
      stats: inventory.stats,
      stamps: inventory.stamps,
      ...(message === undefined ? {} : { message }),
    });
  }

  private async handleAcceptQuest(session: Session, msg: Record<string, unknown>): Promise<void> {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId;
    const questId = typeof msg.questId === "string" ? msg.questId : "";
    const zoneId = session.zoneId;
    if (characterId === null || zoneId === null || questId === "" || this.deps.acceptQuest === undefined) {
      this.sendError(session, "QUEST_NOT_AVAILABLE", "Quest cannot be accepted", "accept_quest");
      return;
    }
    const offeredQuest = (this.deps.getQuestState === undefined ? [] : await this.deps.getQuestState(characterId))
      .find((quest) => quest.questId === questId);
    const player = this.zones.get(zoneId, characterId);
    const giver = offeredQuest === undefined ? null : this.deps.getNpcPosition?.(offeredQuest.giverId, zoneId);
    if (offeredQuest === undefined || player === null || giver === null || giver === undefined || tileDistance(player.pos, giver) > 2) {
      this.sendError(session, "OUT_OF_RANGE", "Stand near the quest giver to accept this route", "accept_quest");
      return;
    }
    const result = await this.deps.acceptQuest(characterId, questId);
    if (!result.ok) {
      this.sendError(session, result.reason, "Quest cannot be accepted", "accept_quest");
      return;
    }
    this.sendQuestMutation(session, result, "accepted");
  }

  private sendQuestMutation(session: Session, result: Extract<QuestMutationResult, { ok: true }>, action: "accepted" | "delivery" | "searched" | "progress" | "stop_visited"): void {
    session.socket.send({
      type: "quest_updated",
      action,
      quest: result.quest,
      quests: result.quests,
      inventory: result.inventory,
      stamps: result.stamps,
      xp: result.xp,
      message: result.message,
      // Deliveries only: the level/rank the grant produced, so the HUD can show
      // a level-up without re-deriving the curve from total XP.
      ...(result.progression === undefined ? {} : { progression: result.progression }),
    });
    session.socket.send({
      type: "inventory_updated",
      items: result.inventory,
      stamps: result.stamps,
    });
  }

  /** Load monster templates once per zone and seed its spawn points. */
  private async seedZoneMonsters(zoneId: string): Promise<void> {
    if (this.monsters.monsters(zoneId).length > 0) return;
    const zone = this.deps.getZoneData(zoneId);
    if (zone === null || zone.monsterSpawns.length === 0) return;
    // Instances share their template's monster catalog but keep their own
    // spawned instances (the store is keyed by the full instance id).
    const templateKey = parseInstanceId(zoneId)?.templateId ?? zoneId;
    const defs =
      (await this.deps.getMonsterDefinitions?.(templateKey)) ?? [];
    this.monsters.seed(zoneId, zone.monsterSpawns, defs);
  }

  private handleMoveIntent(
    session: Session,
    msg: Record<string, unknown>,
  ): void {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId as number;
    const zoneId = session.zoneId;
    if (zoneId === null) {
      this.sendError(session, "NOT_IN_ZONE", "join_zone before move_intent", "move_intent");
      return;
    }
    const player = this.zones.get(zoneId, characterId);
    if (player === null || !player.connected) {
      this.sendError(session, "NOT_IN_ZONE", "Character is not in this zone", "move_intent");
      return;
    }
    if (player.rootedUntil > Date.now()) {
      // Root blocks movement only: attacks, interactions and chat still work.
      this.sendError(session, "IMMOBILIZED", "Rooted — you cannot move yet", "move_intent");
      return;
    }
    const zone = this.deps.getZoneData(zoneId);
    if (zone === null) return; // zone vanished; next join_zone will surface it

    const verdict = validateMoveIntent({
      from: player.pos,
      dx: Number(msg.dx),
      dy: Number(msg.dy),
      width: zone.width,
      height: zone.height,
      isWalkable: zone.isWalkable,
      lastMoveAt: player.lastMoveAt,
      now: Date.now(),
      // Phase 3 — class speed drives the movement cap (bear is slower, fox
      // faster; design/classes.md starting speeds over 48px tiles).
      minMoveIntervalMs: this.moveIntervalFor(player.speed),
    });
    if (!verdict.ok) {
      this.sendError(session, verdict.code, "Move intent rejected", "move_intent");
      return;
    }
    player.pos = verdict.to;
    player.lastMoveAt = Date.now();
    player.dirty = true; // mark for the periodic DB flush
    // One accepted step is one worn tile — the client never reports distance.
    recordParcelTravel(characterId);
    // No direct reply — the tick broadcasts the authoritative snapshot.
  }

  private handleZoneChat(session: Session, msg: Record<string, unknown>): void {
    if (!this.requireAuth(session)) return;
    const zoneId = session.zoneId;
    if (zoneId === null) {
      this.sendError(session, "NOT_IN_ZONE", "join_zone before zone_chat", "zone_chat");
      return;
    }
    const text = typeof msg.text === "string" ? msg.text.trim().slice(0, 240) : "";
    if (text === "") {
      this.sendError(session, "INVALID_CHAT", "Chat message cannot be empty", "zone_chat");
      return;
    }
    const now = Date.now();
    const player = this.zones.get(zoneId, session.characterId as number);
    if (player === null || !player.connected) return;
    const chatAt = (player as ZonePlayer & { lastChatAt?: number }).lastChatAt ?? 0;
    if (now - chatAt < 1_000) {
      this.sendError(session, "CHAT_RATE_LIMIT", "Please wait before sending another message", "zone_chat");
      return;
    }
    (player as ZonePlayer & { lastChatAt?: number }).lastChatAt = now;
    this.broadcast(zoneId, {
      type: "zone_chat",
      characterId: player.characterId,
      name: player.name,
      text,
    });
  }

  private async handleSetAppearance(session: Session, msg: Record<string, unknown>): Promise<void> {
    if (!this.requireAuth(session)) return;
    const zoneId = session.zoneId;
    const player = zoneId === null ? null : this.zones.get(zoneId, session.characterId as number);
    if (zoneId === null || player === null || !player.connected) {
      this.sendError(session, "NOT_IN_ZONE", "join_zone before set_appearance", "set_appearance");
      return;
    }
    const now = Date.now();
    if (now - (player.lastAppearanceAt ?? 0) < APPEARANCE_MIN_INTERVAL_MS) {
      this.sendError(session, "RATE_LIMITED", "Please wait before changing your look again", "set_appearance");
      return;
    }
    player.lastAppearanceAt = now;
    const appearance = normalizeAppearance(msg.appearance, toClassKey(player.classKey));
    await this.deps.persistAppearance?.(player.characterId, appearance);
    player.appearance = appearance;
    // The sender is included: its copy is the ack. The zone may have changed during the write.
    this.broadcast(session.zoneId ?? zoneId, {
      type: "player_appearance",
      characterId: player.characterId,
      appearance,
    });
  }

  private handleLeaveZone(session: Session): void {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId as number;
    const zoneId = session.zoneId;
    session.zoneId = null;
    if (zoneId === null) return;
    const player = this.zones.get(zoneId, characterId);
    if (player !== null) session.lastZone = { zoneId, pos: { ...player.pos } };
    this.removeFromZone(zoneId, characterId);
  }

  private handleAttack(session: Session, msg: Record<string, unknown>): void {
    if (!this.requireAuth(session)) return;
    const characterId = session.characterId as number;
    const zoneId = session.zoneId;
    if (zoneId === null) {
      this.sendError(session, "NOT_IN_ZONE", "join_zone before attack", "attack");
      return;
    }
    const player = this.zones.get(zoneId, characterId);
    if (player === null || !player.connected) {
      this.sendError(session, "NOT_IN_ZONE", "Character is not in this zone", "attack");
      return;
    }
    const targetId = typeof msg.targetEntityId === "string" ? msg.targetEntityId : "";
    const monster = this.monsters.get(zoneId, targetId);
    if (monster === null) {
      this.sendError(session, "INVALID_TARGET", "Unknown monster in this zone", "attack");
      return;
    }

    const now = Date.now();
    const profile = classCombatProfile(player.classKey);
    const verdict = validateAttack({
      range: tileDistance(player.pos, monster.pos),
      maxRange: profile.maxRange,
      cooldownMs: profile.cooldownMs,
      lastUseAt: player.lastAttackAt,
      now,
      targetAlive: monster.alive,
      attackerAlive: player.hp > 0,
    });
    if (!verdict.ok) {
      this.sendError(session, verdict.code, "Attack rejected", "attack");
      return;
    }

    player.lastAttackAt = now;
    const result = computeDamage(
      {
        attack: player.attack,
        critChance: player.critChance,
        critMultiplier: player.critMultiplier,
      },
      { defense: monster.defense },
    );
    const lethal = this.monsters.damage(zoneId, targetId, result.damage);
    this.monsters.aggroOn(zoneId, targetId, characterId, now);

    this.broadcast(zoneId, {
      type: "combat_event",
      instigatorId: characterId,
      targetId,
      ability: "basic_attack",
      damage: result.damage,
      targetHp: lethal ? 0 : monster.hp,
      targetMaxHp: monster.maxHp,
      outcome: lethal ? "defeated" : result.crit ? "crit" : "hit",
      resourceCost: {},
    });

    if (lethal) {
      void this.onMonsterDefeated(zoneId, characterId, targetId, monster.defKey).catch((err: unknown) => {
        logger.error("Monster reward handling failed", { characterId, error: String(err) });
      });
    }
  }

  /** Reward the killer with XP + loot after a monster dies. */
  private async onMonsterDefeated(
    zoneId: string,
    killerId: number,
    monsterId: string,
    defKey: string,
  ): Promise<void> {
    const monster = this.monsters.get(zoneId, monsterId);
    if (monster === null) return;
    // Server rates (spec §59): exp_rate scales monster XP, drop_rate scales
    // loot chances — both are read from the cached gameplay-rates snapshot.
    const { expRate, dropRate } = getGameplayRates();
    const loot = rollLoot(monster.lootTable, dropRate);
    if (loot.length > 0) {
      // Deps that report nothing (void) are treated as having stored everything.
      let granted: { itemKey: string; quantity: number }[] = loot;
      if (this.deps.grantInventory !== undefined) {
        try {
          granted = (await this.deps.grantInventory(killerId, loot)) ?? loot;
        } catch (err) {
          granted = [];
          logger.warn("grantInventory failed (best-effort)", { killerId, error: String(err) });
        }
      }
      const session = this.findSession(killerId);
      if (session !== null && granted.length > 0) {
        session.socket.send({ type: "loot_received", sourceId: monsterId, items: granted });
        if (this.deps.getInventoryState !== undefined) {
          this.sendInventoryState(session, this.deps.getInventoryState(killerId));
        }
      }
    }
    const xp = Math.round(monster.experienceReward * expRate);
    if (xp > 0 && this.deps.grantXp !== undefined) {
      try {
        const progression = await this.deps.grantXp(killerId, xp);
        // Private to the killer: XP and level are never broadcast to the zone.
        if (progression !== null) this.findSession(killerId)?.socket.send({ type: "xp_gained", xp, progression });
      } catch (err) {
        logger.warn("grantXp failed (best-effort)", {
          killerId,
          error: String(err),
        });
      }
    }
    if (this.deps.recordMonsterDefeat !== undefined) {
      const progress = await this.deps.recordMonsterDefeat(killerId, defKey);
      const session = this.findSession(killerId);
      if (progress !== null && session !== null) this.sendQuestMutation(session, progress, "progress");
    }
    // A boss kill inside a run closes the run and pays completion rewards.
    // The dependency decides what counts as a boss; other kills return null.
    const run = parseInstanceId(zoneId);
    if (run !== null && run.runId !== null && this.deps.finishDungeonRun !== undefined) {
      try {
        const completion = await this.deps.finishDungeonRun(run.runId, killerId, defKey);
        const session = this.findSession(killerId);
        if (completion !== null && session !== null) {
          session.socket.send({
            type: "dungeon_completed",
            runId: completion.runId,
            stamps: completion.stamps,
            stampsGranted: completion.stampsGranted,
            xp: completion.xp,
            progression: completion.progression,
          });
        }
      } catch (err) {
        logger.warn("finishDungeonRun failed", { runId: run.runId, killerId, error: String(err) });
      }
    }
  }

  /** Apply a monster's hit to a player; handle defeat + respawn. */
  private applyMonsterAttack(
    zoneId: string,
    event: {
      monsterId: string;
      playerId: number;
      damage: number;
      crit: boolean;
      ability?: string;
      status?: { kind: "root"; durationMs: number };
    },
    now: number,
  ): void {
    const player = this.zones.get(zoneId, event.playerId);
    if (player === null || !player.connected) return;
    if (player.invulnUntil > now) return;
    if (event.status?.kind === "root") {
      // Refresh, never stack or shorten: the later expiry wins.
      player.rootedUntil = Math.max(player.rootedUntil, now + event.status.durationMs);
    }
    player.hp = Math.max(0, player.hp - event.damage);
    this.broadcast(zoneId, {
      type: "combat_event",
      instigatorId: event.monsterId,
      targetId: event.playerId,
      ability: event.ability ?? "monster_attack",
      damage: event.damage,
      targetHp: player.hp,
      targetMaxHp: player.maxHp,
      outcome: player.hp <= 0 ? "defeated" : "hit",
      resourceCost: {},
      ...(event.status === undefined
        ? {}
        : { status: { kind: event.status.kind, until: now + event.status.durationMs } }),
    });
    if (player.hp <= 0) {
      this.defeatPlayer(zoneId, player, now);
    }
  }

  /**
   * Defeat = respawn at the safe hub with full HP + a short invuln window
   * (design/combat.md §3 — no item/XP loss). Persist HP best-effort.
   */
  private defeatPlayer(zoneId: string, player: ZonePlayer, now: number): void {
    // Defeat clears any root, so respawn is never spent standing still.
    player.rootedUntil = 0;
    const instance = parseInstanceId(zoneId);
    if (instance !== null && instance.runId !== null) {
      const run = this.deps.getDungeonRun?.(player.characterId) ?? null;
      if (run !== null && run.instanceZoneId === zoneId) {
        // Defeat inside a run costs time, never progress (dungeons.md §5):
        // revive at the instance spawn with full HP and keep the run open.
        player.hp = player.maxHp;
        player.invulnUntil = now + DEFEAT_INVULN_MS;
        player.pos = { ...(this.deps.getZoneData(zoneId)?.spawn ?? player.pos) };
        this.persistHp(player.characterId, player.hp, player.maxHp);
        void this.persist(player.characterId, zoneId, player.pos);
        this.findSession(player.characterId)?.socket.send({
          type: "player_respawned",
          zoneId,
          pos: { ...player.pos },
          hp: player.hp,
          maxHp: player.maxHp,
        });
        return;
      }
    }
    const resetFragile = this.deps.resetFragileDeliveriesOnDefeat?.(player.characterId) ?? [];
    if (resetFragile.length > 0) {
      this.findSession(player.characterId)?.socket.send({
        type: "quest_notice",
        message: "The fragile parcel was damaged when you were defeated. Return to its sender to accept the route again.",
      });
    }
    const safeZone = DEFAULT_SAFE_ZONE;
    const zone = this.deps.getZoneData(safeZone);
    if (zone === null) {
      // No safe zone configured — revive in place with full HP + invuln.
      player.hp = player.maxHp;
      player.invulnUntil = now + DEFEAT_INVULN_MS;
      this.persistHp(player.characterId, player.hp, player.maxHp);
      return;
    }
    this.zones.leave(zoneId, player.characterId);
    player.hp = player.maxHp;
    player.invulnUntil = now + DEFEAT_INVULN_MS;
    // Respawn at the safe zone's default spawn (the map JSON's spawn tile).
    player.pos = { ...zone.spawn };
    this.zones.join(safeZone, player);
    // Keep the session's zone in sync so grace reconnect and chat target the
    // safe zone, not the zone the player was defeated in.
    const session = this.findSession(player.characterId);
    if (session !== null) session.zoneId = safeZone;
    void this.persist(player.characterId, safeZone, player.pos);
    this.persistHp(player.characterId, player.hp, player.maxHp);
    session?.socket.send({
      type: "player_respawned",
      zoneId: safeZone,
      pos: { ...player.pos },
      hp: player.hp,
      maxHp: player.maxHp,
    });
    this.broadcast(zoneId, { type: "player_left", characterId: player.characterId });
  }

  /** Move-interval (ms) that yields the given px/sec class speed. */
  private moveIntervalFor(speedPx: number): number {
    if (speedPx <= 0) return this.minMoveIntervalMs;
    return moveIntervalMsForSpeed(speedPx / 48);
  }

  /** Ask the world-brain for this zone's next monster moves (non-blocking). */
  private requestMonsterDecisions(zoneId: string, now: number): void {
    const brain = this.deps.monsterBrain;
    if (brain === undefined || brain === null) return;
    const monsters = this.monsters.monsters(zoneId);
    const zone = this.deps.getZoneData(zoneId);
    if (zone === null || monsters.length === 0) return;
    const scene: ZoneScene = {
      zoneId,
      width: zone.width,
      height: zone.height,
      monsters: monsters
        .filter((m) => m.alive)
        .map((m) => ({
          id: m.id,
          name: m.displayName,
          pos: { ...m.pos },
          hp: m.hp,
          maxHp: m.maxHp,
          aggro: m.aggroBehavior === "aggro",
        })),
      players: this.zones
        .players(zoneId)
        .filter((p) => p.connected)
        .map((p) => ({
          id: p.characterId,
          name: p.name,
          pos: { ...p.pos },
          hp: p.hp,
          maxHp: p.maxHp,
        })),
      isWalkable: zone.isWalkable,
    };
    brain.requestDecision(scene, now);
  }

  /** Players in a zone shaped for monster AI (connected + combat state). */
  private zonePlayers(zoneId: string): MonsterPlayer[] {
    const now = Date.now();
    return this.zones
      .players(zoneId)
      .filter((p) => p.connected)
      .map((p) => ({
        characterId: p.characterId,
        pos: { ...p.pos },
        hp: p.hp,
        maxHp: p.maxHp,
        defense: p.defense,
        invulnUntil: p.invulnUntil,
      }));
  }

  private persistHp(characterId: number, hp: number, maxHp: number): void {
    const persist = this.deps.persistHp;
    if (persist === undefined) return;
    persist(characterId, hp, maxHp).catch((err: unknown) => {
      logger.warn("persistHp failed (best-effort)", {
        characterId,
        error: String(err),
      });
    });
  }

  private requireAuth(session: Session): boolean {
    if (session.authenticated && session.characterId !== null) return true;
    this.sendError(session, "NOT_AUTHENTICATED", "authenticate before other messages");
    return false;
  }

  private startGrace(session: Session): void {
    const characterId = session.characterId;
    const zoneId = session.zoneId;
    if (characterId === null || zoneId === null) return;
    const player = this.zones.get(zoneId, characterId);
    if (player === null) return;
    player.connected = false;
    const timer = setTimeout(() => {
      this.graceTimers.delete(characterId);
      // Still disconnected? Remove and tell the zone.
      const still = this.zones.get(zoneId, characterId);
      if (still !== null && !still.connected) {
        this.zones.leave(zoneId, characterId);
        this.broadcast(zoneId, { type: "player_left", characterId });
        void this.persist(characterId, zoneId, still.pos);
        this.persistHp(characterId, still.hp, still.maxHp);
      }
    }, this.graceMs);
    timer.unref?.();
    this.graceTimers.set(characterId, timer);
  }

  private clearGrace(characterId: number): void {
    const timer = this.graceTimers.get(characterId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.graceTimers.delete(characterId);
    }
  }

  private dropFromAllZones(characterId: number, keepZone: string): void {
    for (const zoneId of this.zones.zoneIds()) {
      if (zoneId === keepZone) continue;
      if (this.zones.get(zoneId, characterId) !== null) {
        this.removeFromZone(zoneId, characterId);
      }
    }
  }

  private removeFromZone(zoneId: string, characterId: number): void {
    const removed = this.zones.leave(zoneId, characterId);
    this.clearGrace(characterId);
    if (removed !== null) {
      this.broadcast(zoneId, { type: "player_left", characterId });
      void this.persist(characterId, zoneId, removed.pos);
      this.persistHp(characterId, removed.hp, removed.maxHp);
    }
  }

  /** The zone (and live player) currently tracking this character, if any. */
  private findTracked(characterId: number): { zoneId: string; player: ZonePlayer } | null {
    for (const zoneId of this.zones.zoneIds()) {
      const player = this.zones.get(zoneId, characterId);
      if (player !== null) return { zoneId, player };
    }
    return null;
  }

  /** Best-effort position write; resolves false when the DB write failed. */
  private persist(
    characterId: number,
    zoneId: string,
    pos: { x: number; y: number },
  ): Promise<boolean> {
    const persist = this.deps.persistPosition;
    if (persist === undefined) return Promise.resolve(true);
    return persist(characterId, zoneId, pos)
      .then(() => true)
      .catch((err: unknown) => {
        logger.warn("persistPosition failed (best-effort)", {
          characterId,
          error: String(err),
        });
        return false;
      });
  }

  private broadcast(
    zoneId: string,
    payload: unknown,
    excludeCharacterId?: number,
  ): void {
    for (const player of this.zones.players(zoneId)) {
      if (!player.connected) continue;
      if (player.characterId === excludeCharacterId) continue;
      const session = this.findSession(player.characterId);
      try {
        session?.socket.send(payload);
      } catch {
        // A broken peer must not block logout/kick teardown for everyone else.
      }
    }
  }

  private findSession(characterId: number): Session | null {
    for (const session of this.sessions.values()) {
      if (session.characterId === characterId) return session;
    }
    return null;
  }

  /**
   * Expire any other live session bound to the same character so a stale
   * socket can never yank the reconnected player's zone state. The stale
   * session's grace window starts first (the player it held is marked
   * disconnected and will be restored or cleaned up by the fresh join), then
   * its identity is cleared so its late onClose becomes a no-op.
   */
  private expireDuplicateSessions(characterId: number, keep: Session): void {
    for (const [socket, session] of [...this.sessions]) {
      if (session === keep || session.characterId !== characterId) continue;
      // A prior failed close stays in the map for disconnectCharacter retry.
      if (session.closed) continue;
      this.startGrace(session);
      session.closed = true;
      session.zoneId = null;
      session.authenticated = false;
      session.authInFlight = false;
      try {
        socket.close();
        session.accountId = null;
        session.characterId = null;
        session.pendingAccountId = null;
        session.pendingCharacterId = null;
        this.sessions.delete(socket);
      } catch {
        // Replacement auth still wins; a later kick can finish a stubborn peer.
      }
    }
  }

  private sendError(
    session: Session,
    code: string,
    message: string,
    requestType?: string,
  ): void {
    session.socket.send({ type: "error", code, message, requestType });
  }
}

function toText(raw: RawData | string): string {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  return Buffer.from(raw as ArrayBuffer).toString("utf8");
}

/** zone_state / monster_snapshot payload for a monster instance. */
function monsterSnapshot(m: {
  id: string;
  defKey: string;
  displayName: string;
  pos: { x: number; y: number };
  hp: number;
  maxHp: number;
  alive: boolean;
}): Record<string, unknown> {
  return {
    id: m.id,
    key: m.defKey,
    displayName: m.displayName,
    pos: { ...m.pos },
    hp: m.hp,
    maxHp: m.maxHp,
    alive: m.alive,
  };
}

/**
 * Roll a loot table deterministically-ish (design/monsters.md §6).
 * `dropRate` (server setting) scales each entry's chance, capped at 1 so a
 * 3× event weekend guarantees rather than multi-drops an entry.
 */
function rollLoot(
  lootTable: { key: string; chance: number; quantity: number }[],
  dropRate = 1,
): { itemKey: string; quantity: number }[] {
  return rollLootForTest(lootTable, dropRate);
}

/** Exported for tests: the deterministic loot-roll math. */
export function rollLootForTest(
  lootTable: { key: string; chance: number; quantity: number }[],
  dropRate = 1,
): { itemKey: string; quantity: number }[] {
  const out: { itemKey: string; quantity: number }[] = [];
  for (const entry of lootTable) {
    if (Math.random() < Math.min(1, Math.max(0, entry.chance) * dropRate)) {
      out.push({ itemKey: entry.key, quantity: Math.max(1, entry.quantity) });
    }
  }
  return out;
}

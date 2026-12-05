/** Typed admin API client shared by all panel screens. */
import { captureAuthSession, isCurrentAuthSession, signOutWithWarning, type AuthSessionSnapshot } from "../ui/LoginOverlay.ts";
import { withAuthSessionLock } from "../net/authCoordination.ts";

export interface ApiError extends Error {
  code: string;
  status: number;
}

const ACCOUNT_KEY = "paws.auth.account";

/** Bind this panel instance to the login it first used. */
let panelGeneration: string | null | undefined;
let panelIdentity: { accountId: number; sessionId: string } | undefined;
// A read must not update this panel from a snapshot older than a dispatched
// mutation. This covers this panel instance; it is not cross-tab invalidation.
let mutationRevision = 0;
let mutationsInFlight = 0;

function sessionChanged(message: string): ApiError {
  const error = new Error(message) as ApiError;
  error.code = "SESSION_CHANGED";
  error.status = 409;
  return error;
}

function requireCurrent(snapshot: AuthSessionSnapshot, message: string): void {
  if (!isCurrentAuthSession(snapshot)) throw sessionChanged(message);
}

function actionUnconfirmed(): ApiError {
  const error = new Error("The action could not be confirmed and may have succeeded or may still be processing. Do not retry while its outcome is unknown; a status check may be premature.") as ApiError;
  error.code = "ACTION_UNCONFIRMED";
  error.status = 0;
  return error;
}

function staleRead(): ApiError {
  const error = new Error("The view changed while loading. Refresh it before continuing.") as ApiError;
  error.code = "STALE_READ";
  error.status = 409;
  return error;
}

/** Step-up has its own response shape; ordinary admin mutations return ok. */
function hasMutationAcknowledgement(path: string, payload: unknown): boolean {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return false;
  const value = payload as Record<string, unknown>;
  const pathname = path.split("?", 1)[0] ?? "";
  if (pathname === "/api/admin/step-up") {
    return typeof value.token === "string" && value.token.length > 0 &&
      typeof value.expiresAt === "number" && Number.isFinite(value.expiresAt) && value.expiresAt > 0 &&
      typeof value.ttlSeconds === "number" && Number.isFinite(value.ttlSeconds) && value.ttlSeconds >= 0;
  }
  if (value.ok !== true) return false;
  if (/^\/api\/admin\/items(?:\/[^/]+(?:\/(?:duplicate|restore))?)?$/.test(pathname)) {
    const item = value.item;
    if (item === null || typeof item !== "object" || Array.isArray(item)) return false;
    const candidate = item as Record<string, unknown>;
    if (!Number.isSafeInteger(candidate.id) || (candidate.id as number) <= 0 ||
        typeof candidate.name !== "string" || candidate.name === "") return false;
    // Update/archive/restore must acknowledge the requested item; duplicate
    // creates a different item, so its new ID intentionally differs.
    const target = /^\/api\/admin\/items\/([^/]+)(?:\/restore)?$/.exec(pathname);
    if (target === null) return true;
    // Mirror the server's positive integer coercion, including noncanonical
    // numeric strings such as 1e0; the duplicate route is excluded above.
    let targetId: number;
    try { targetId = Number(decodeURIComponent(target[1] ?? "")); }
    catch { return false; }
    return Number.isSafeInteger(targetId) && targetId > 0 && targetId === candidate.id;
  }
  return true;
}

/** Verify each captured bearer on the server before using it in this panel. */
async function verifyPanelIdentity(snapshot: AuthSessionSnapshot): Promise<TierInfo> {
  requireCurrent(snapshot, "The session changed. Reload the admin panel before continuing.");
  const nonce = crypto.randomUUID();
  const res = await fetch("/api/admin/tier", {
    method: "GET", credentials: "include", cache: "no-store", signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${snapshot.token}`, "X-Admin-Identity-Nonce": nonce },
  });
  let payload: unknown;
  try { payload = await res.json(); } catch { payload = null; }
  requireCurrent(snapshot, "The session changed. Reload the admin panel before continuing.");
  if (!res.ok) {
    const err = new Error((payload as { message?: string } | null)?.message ?? `Request failed (${res.status})`) as ApiError;
    err.code = (payload as { error?: string } | null)?.error ?? "REQUEST_FAILED";
    err.status = res.status;
    throw err;
  }
  const candidate = payload as Partial<TierInfo> | null;
  if (!candidate || candidate.identityNonce !== nonce || !Number.isSafeInteger(candidate.accountId) ||
      typeof candidate.sessionId !== "string" || candidate.sessionId === "" ||
      typeof candidate.tier !== "string" || !["none", "support", "moderator", "admin", "developer"].includes(candidate.tier)) {
    const err = new Error("The server could not verify the admin panel's session identity.") as ApiError;
    err.code = "IDENTITY_UNAVAILABLE";
    err.status = 503;
    throw err;
  }
  const identity = { accountId: candidate.accountId as number, sessionId: candidate.sessionId };
  if (panelIdentity === undefined) panelIdentity = identity;
  else if (panelIdentity.accountId !== identity.accountId || panelIdentity.sessionId !== identity.sessionId) {
    throw sessionChanged("The account or login changed. Reload the admin panel before continuing.");
  }
  return candidate as TierInfo;
}

/** The signed-in account cached by the game client (role lives here). */
export interface CachedAccount {
  id: number;
  username: string;
  display_name: string;
  role: string;
}

export function readCachedAccount(): CachedAccount | null {
  try {
    const raw = window.localStorage.getItem(ACCOUNT_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.id !== "number" || typeof parsed.username !== "string") return null;
    return {
      id: parsed.id,
      username: parsed.username,
      display_name: String(parsed.display_name ?? parsed.username),
      role: String(parsed.role ?? "Member"),
    };
  } catch {
    return null;
  }
}

/** Sign out using the same coordinated server and local lifecycle as the game. */
export async function clearSession(): Promise<boolean> {
  return signOutWithWarning();
}

/** Cookie where the server stores the per-session CSRF secret. */
const CSRF_COOKIE = "paws_csrf";
/** Header that must echo the CSRF cookie on every admin mutation. */
export const CSRF_HEADER = "X-Admin-CSRF";
/** Header carrying the short-TTL step-up token on Level 3 operations. */
export const STEP_UP_HEADER = "X-Admin-Step-Up";

/** Read the CSRF cookie (double-submit pattern: cookie + header must match). */
function readCsrfCookie(): string | null {
  const pair = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${CSRF_COOKIE}=`));
  return pair === undefined ? null : decodeURIComponent(pair.slice(CSRF_COOKIE.length + 1));
}

/**
 * Ensure a CSRF cookie exists by touching any admin GET (the server mints it
 * in middleware), then return its value. Cached after first success.
 */
async function ensureCsrfToken(token: string): Promise<string | null> {
  const existing = readCsrfCookie();
  if (existing !== null) return existing;
  await fetch("/api/admin/tier", {
    method: "GET", credentials: "include", signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => undefined);
  return readCsrfCookie();
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const originating = captureAuthSession();
  if (originating === null || originating.token === "") {
    const error = new Error("A coordinated game session is required for the admin panel.") as ApiError;
    error.code = "NO_SESSION";
    error.status = 401;
    throw error;
  }
  if (panelGeneration === undefined) panelGeneration = originating.generation;
  if (panelGeneration !== originating.generation) {
    throw sessionChanged("The session changed. Reload the admin panel before continuing.");
  }
  const mutating = method !== "GET" && method !== "HEAD";
  const readRevision = mutationRevision;
  const perform = async (): Promise<T> => {
    const tier = await verifyPanelIdentity(originating);
    if (method === "GET" && path === "/api/admin/tier") {
      if (readRevision !== mutationRevision || mutationsInFlight > 0) throw staleRead();
      return tier as T;
    }
    const headers: Record<string, string> = { ...extraHeaders };
    headers.Authorization = `Bearer ${originating.token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (mutating) {
      const csrf = await ensureCsrfToken(originating.token);
      if (csrf !== null) headers[CSRF_HEADER] = csrf;
    }
    requireCurrent(originating, "The session changed before the action was sent. Reload the admin panel.");
    if (mutating) {
      mutationRevision++;
      mutationsInFlight++;
    }
    try {
      let res: Response;
      try {
        res = await fetch(path, {
          method,
          headers,
          credentials: "include",
          cache: "no-store",
          signal: AbortSignal.timeout(15_000),
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (error) {
        if (mutating) throw actionUnconfirmed();
        if (readRevision !== mutationRevision || mutationsInFlight > 0) throw staleRead();
        throw error;
      }
      let payload: unknown = null;
      try { payload = await res.json(); }
      catch { if (mutating && res.ok) throw actionUnconfirmed(); }
      if (mutating && res.status >= 500) throw actionUnconfirmed();
      requireCurrent(originating, mutating
        ? "The session changed while the action was in flight. It may have succeeded; check before retrying."
        : "The session changed while the request was in flight. Reload the admin panel.");
      if (!mutating && (readRevision !== mutationRevision || mutationsInFlight > 0)) throw staleRead();
      if (!res.ok) {
        const err = new Error((payload as { message?: string } | null)?.message ?? `Request failed (${res.status})`) as ApiError;
        err.code = (payload as { error?: string } | null)?.error ?? "REQUEST_FAILED";
        err.status = res.status;
        throw err;
      }
      if (mutating && !hasMutationAcknowledgement(path, payload)) throw actionUnconfirmed();
      return payload as T;
    } finally {
      // Even a lost or malformed response may have changed server state.
      if (mutating) {
        mutationsInFlight--;
        mutationRevision++;
      }
    }
  };
  // Reads carry the captured bearer and verify its server identity, so they do
  // not have to occupy the auth lock while waiting for unrelated network I/O.
  return mutating ? withAuthSessionLock(perform) : perform();
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown, extraHeaders?: Record<string, string>) => request<T>("POST", path, body ?? {}, extraHeaders),
  put: <T>(path: string, body?: unknown, extraHeaders?: Record<string, string>) => request<T>("PUT", path, body ?? {}, extraHeaders),
  del: <T>(path: string, body?: unknown, extraHeaders?: Record<string, string>) => request<T>("DELETE", path, body ?? {}, extraHeaders),

  /**
   * Mint a short-TTL step-up token for a Level 3 operation. The token is
   * single-use — send it via `stepUpHeaders()` immediately before the call.
   */
  stepUp: (reason: string) =>
    request<{ token: string; expiresAt: number; ttlSeconds: number }>("POST", "/api/admin/step-up", { reason }),
};

/** Build the step-up header object for a freshly minted token. */
export function stepUpHeaders(token: string): Record<string, string> {
  return { [STEP_UP_HEADER]: token };
}

// ---- response shapes ----

export interface Overview {
  playersOnline: number;
  maxConcurrentPlayers: number;
  registeredPlayers: number;
  characters: number;
  expRate: number;
  dropRate: number;
  honorRate: number;
  levelCap: number;
  environment: { nodeEnv: string; runningInProduction: boolean };
  serverStatus: string;
}

export interface HealthService {
  name: string;
  status: string;
  note?: string;
}

export interface ZoneStatus {
  key: string;
  name: string;
  kind: string;
  maxPlayers: number;
  isSafe: boolean;
  playersOnline: number;
}

export interface PlayerListCharacter {
  id: number;
  name: string;
  level: number;
  zoneId: string;
  classKey: string;
  stamps: number;
  experience: number;
}

export interface PlayerRow {
  accountId: number;
  username: string;
  displayName: string;
  role: string;
  status: string;
  createdAt: string | null;
  lastLoginAt: string | null;
  characters: PlayerListCharacter[];
}

export interface AdminHistoryEntry {
  id: number;
  action: string;
  reason: string;
  createdAt: string;
}

export interface PlayerDetail extends PlayerRow {
  email: string | null;
  adminHistory: AdminHistoryEntry[];
}

export interface AuditEntry {
  id: number;
  adminAccountId: number | null;
  adminUsername: string;
  action: string;
  category: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  environment: string;
  reason: string;
  beforeState: unknown;
  afterState: unknown;
  requestId: string;
  ip: string;
  createdAt: string;
}

export interface ServerSettings {
  expRate: number;
  dropRate: number;
  honorRate: number;
  maxConcurrentPlayers: number;
  levelCap: number;
  meta: { key: string; value: string; updatedBy: string; updatedAt: string }[];
}

export interface TierInfo {
  accountId: number;
  sessionId: string;
  identityNonce: string;
  tier: "none" | "support" | "moderator" | "admin" | "developer";
  role: string;
  username: string;
  displayName: string;
}

// ---- roles & permissions (spec §70–71) ----

export interface AdminRole {
  roleKey: string;
  displayName: string;
  description: string;
  minTier: string;
  isSystem: boolean;
  permissions: string[];
  assignedCount: number;
}

export interface RolesResponse {
  roles: AdminRole[];
  allPermissions: string[];
  caller: {
    accountId: number;
    username: string;
    tier: string;
    assignedRoles: string[];
    canManageRoles: boolean;
  };
}

// ---- item database & editor (spec §25–26) ----

export interface ItemRow {
  id: number;
  key: string;
  name: string;
  description: string;
  category: string;
  maxStack: number;
  icon: string;
  rarity: string;
  value: number;
  equipmentSlot: string | null;
  stats: Record<string, number>;
  courierEffects: Record<string, number>;
  requiredClass: string | null;
  requiredLevel: number;
  source: "content" | "admin";
  isDeleted: boolean;
  updatedAt: string | null;
  updatedBy: string;
}

/** Editable payload the editor form submits (mirrors ItemFields server-side). */
export interface ItemInput {
  key: string;
  name: string;
  description: string;
  category: string;
  maxStack: number;
  icon: string;
  rarity: string;
  value: number;
  equipmentSlot: string | null;
  stats: Record<string, number>;
  courierEffects: Record<string, number>;
  requiredClass: string | null;
  requiredLevel: number;
}

export interface ItemFacet {
  value: string;
  count: number;
}

export interface ItemListResponse {
  items: ItemRow[];
  total: number;
  facets: { categories: ItemFacet[]; rarities: ItemFacet[]; sources: ItemFacet[] };
  canEdit: boolean;
}

export interface ItemReferences {
  inventoryCount: number;
  equippedCount: number;
  charactersOwning: number;
  quests: { id: string; title: string; role: "required" | "reward" }[];
  monsters: { key: string; name: string }[];
}

export interface ItemMeta {
  categories: string[];
  equipmentSlots: string[];
  rarities: string[];
  statKeys: string[];
  courierEffectKeys: string[];
  classes: string[];
}

export interface ItemDetailResponse {
  item: ItemRow;
  references: ItemReferences;
  meta: ItemMeta;
  canEdit: boolean;
}

export interface AdminUserRow {
  accountId: number;
  username: string;
  displayName: string;
  hubRole: string;
  tier: string;
  status: string;
  lastLoginAt: string | null;
  assignedRoles: string[];
}

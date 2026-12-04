/** Typed admin API client shared by all panel screens. */
import { captureAuthSession, isCurrentAuthSession, signOutWithWarning } from "../ui/LoginOverlay.ts";
import { withAuthSessionLock } from "../net/authCoordination.ts";

export interface ApiError extends Error {
  code: string;
  status: number;
}

const ACCOUNT_KEY = "paws.auth.account";

/** Bind this panel instance to the login it first used. */
let panelGeneration: string | null | undefined;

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
    const error = new Error("The session changed. Reload the admin panel before continuing.") as ApiError;
    error.code = "SESSION_CHANGED";
    error.status = 409;
    throw error;
  }
  return withAuthSessionLock(async () => {
  if (!isCurrentAuthSession(originating)) {
    const error = new Error("The session changed before the action was sent. Reload the admin panel.") as ApiError;
    error.code = "SESSION_CHANGED";
    error.status = 409;
    throw error;
  }
  const headers: Record<string, string> = { ...extraHeaders };
  headers.Authorization = `Bearer ${originating.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD") {
    const csrf = await ensureCsrfToken(originating.token);
    if (csrf !== null) headers[CSRF_HEADER] = csrf;
  }
  const res = await fetch(path, {
    method,
    headers,
    credentials: "include",
    signal: AbortSignal.timeout(15_000),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    // non-JSON response body — treated as generic error below
  }
  if (!res.ok) {
    const err = new Error(
      (payload as { message?: string } | null)?.message ?? `Request failed (${res.status})`,
    ) as ApiError;
    err.code = (payload as { error?: string } | null)?.error ?? "REQUEST_FAILED";
    err.status = res.status;
    throw err;
  }
  return payload as T;
  });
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

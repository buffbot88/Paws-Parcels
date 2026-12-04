/**
 * Keeps the game session alive for as long as the player is playing.
 *
 * The server mints a sliding session (`POST /api/auth/refresh`) and re-checks
 * the account on every renewal, so nothing here is authoritative: this module
 * only decides *when* to ask. Renewing shortly before expiry means the stored
 * JWT never lapses mid-session, so WebSocket reconnects and HTTP calls keep
 * working and a reload resumes the courier with no sign-in round trip.
 */
import { apiPath } from "../config.ts";
import {
  captureAuthSession,
  isCurrentAuthSession,
  readAuthToken,
  storeAuthTokenIfCurrent,
  type AccountPublic,
  type CharacterListItem,
} from "../ui/LoginOverlay.ts";
import { AuthCoordinationBusy, AuthCoordinationUnavailable, withAuthSessionLock } from "./authCoordination.ts";

/** Renew this long before expiry so a slow round trip still beats the clock. */
export const REFRESH_LEAD_MS = 5 * 60_000;
/** Never schedule a renewal tighter than this. */
const MIN_DELAY_MS = 30_000;
/** Conservative cadence when the token's `exp` cannot be read. */
const UNKNOWN_EXPIRY_DELAY_MS = 10 * 60_000;
/** Backoff for transient failures (tab offline, server restarting). */
const RETRY_DELAYS_MS = [60_000, 120_000, 300_000];

let timer: ReturnType<typeof setTimeout> | null = null;
let retryIndex = 0;
let running = false;
let listening = false;
let active = false;

/**
 * Read a JWT's `exp` as unix milliseconds without verifying it. Scheduling
 * only — the server remains the authority on whether a token is still good.
 */
export function readTokenExpiryMs(token: string): number | null {
  const part = token.split(".")[1];
  if (part === undefined || part === "") return null;
  try {
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === "number" && payload.exp > 0 ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Delay until the next renewal for a token, clamped to a sane minimum. */
export function nextRefreshDelayMs(token: string, now: number): number {
  const expiresAt = readTokenExpiryMs(token);
  if (expiresAt === null) return UNKNOWN_EXPIRY_DELAY_MS;
  return Math.max(MIN_DELAY_MS, expiresAt - now - REFRESH_LEAD_MS);
}

/**
 * Ask the server for a fresh token and store it. Returns false only when the
 * server definitively rejected the session (in which case the next boot's
 * silent Hub resume takes over). Throws for transport failures so the caller
 * can back off instead of hammering a server that is asleep or offline.
 */
export async function refreshSessionToken(): Promise<boolean> {
  return withAuthSessionLock(async () => {
  const snapshot = captureAuthSession();
  if (snapshot === null) return false;
  const token = snapshot.token;
  let res: Response;
  try {
    res = await fetch(apiPath("/api/auth/refresh"), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      credentials: "include",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new AuthCoordinationUnavailable("Session renewal could not be confirmed. Your browser cookie or server session may still be valid.");
  }
  if (res.status === 401 || res.status === 403) return false;
  if (!res.ok) throw new Error(`Session refresh failed with HTTP ${res.status}`);
  let body: { token?: unknown; account?: AccountPublic; characters?: CharacterListItem[] };
  try { body = await res.json() as typeof body; }
  catch { throw new AuthCoordinationUnavailable("Session renewal returned an unreadable response; the browser cookie or server session may still be valid."); }
  if (typeof body.token !== "string" || body.token === "" || body.account === undefined) {
    throw new AuthCoordinationUnavailable("Session renewal returned no token; the browser cookie or server session may still be valid.");
  }
  // Logout, a new login, or another tab may have replaced the session while
  // this request was in flight. Never restore or overwrite that newer state.
  if (!isCurrentAuthSession(snapshot)) return false;
  if (!storeAuthTokenIfCurrent(snapshot, body.token, body.account, body.characters ?? [])) {
    throw new AuthCoordinationUnavailable("Could not save the renewed session; the browser cookie or server session may still be valid.");
  }
  return true;
  });
}

function cancelTimer(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function schedule(delayMs: number): void {
  if (!active) return;
  cancelTimer();
  timer = setTimeout(() => {
    void run();
  }, Math.max(0, delayMs));
}

async function run(): Promise<void> {
  if (running || !active) return;
  running = true;
  cancelTimer();
  const initial = captureAuthSession();
  if (initial === null) {
    // Signed out — nothing to renew, and no reason to keep a timer alive.
    running = false;
    return;
  }
  try {
    const renewed = await refreshSessionToken();
    if (!renewed) {
      // A competing tab may have rotated the token while this request lost.
      const replacement = captureAuthSession();
      if (replacement !== null && (replacement.token !== initial.token || replacement.generation !== initial.generation)) {
        retryIndex = 0;
        schedule(nextRefreshDelayMs(replacement.token, Date.now()));
      }
      return;
    }
    retryIndex = 0;
    const fresh = readAuthToken();
    if (fresh !== null) schedule(nextRefreshDelayMs(fresh, Date.now()));
  } catch (error) {
    if (error instanceof AuthCoordinationBusy) {
      schedule(RETRY_DELAYS_MS[0] ?? 60_000);
      return;
    }
    if (error instanceof AuthCoordinationUnavailable) {
      active = false;
      if (typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent("paws:auth:coordination-error", { detail: error.message }));
      }
      return;
    }
    const delay = RETRY_DELAYS_MS[Math.min(retryIndex, RETRY_DELAYS_MS.length - 1)] ?? 300_000;
    retryIndex += 1;
    schedule(delay);
  } finally {
    running = false;
  }
}

/**
 * Renew immediately when the session is at or past its renewal window — used
 * when a throttled background tab wakes up or the network comes back.
 */
export function refreshIfDue(): void {
  if (!active) return;
  const token = readAuthToken();
  if (token === null) return;
  const expiresAt = readTokenExpiryMs(token);
  if (expiresAt !== null && expiresAt - Date.now() > REFRESH_LEAD_MS) {
    schedule(nextRefreshDelayMs(token, Date.now()));
    return;
  }
  void run();
}

function installWakeListeners(): void {
  if (listening || typeof window === "undefined" || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshIfDue();
  });
  window.addEventListener("online", () => refreshIfDue());
  window.addEventListener("storage", (event: StorageEvent) => {
    // Also wake a losing tab if the winning response arrives after its 401.
    if ((event.key === "paws.auth.token" || event.key === "paws.auth.sessionGeneration") && event.newValue !== null) refreshIfDue();
  });
}

/** Start renewing the stored session (idempotent; safe after a re-boot). */
export function startSessionRefresh(): void {
  active = true;
  retryIndex = 0;
  installWakeListeners();
  const token = readAuthToken();
  if (token === null) return;
  schedule(nextRefreshDelayMs(token, Date.now()));
}

/** Stop renewing (sign-out, teardown). */
export function stopSessionRefresh(): void {
  active = false;
  cancelTimer();
  retryIndex = 0;
}

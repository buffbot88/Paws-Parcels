/**
 * Phase 3 — LoginOverlay (OIDC redirect pattern). The whole page redirects
 * to ASHAT Hub's /authorize endpoint with PKCE; /oidc-callback.html receives
 * the code, POSTs it to /api/auth/oidc/callback, and returns here with a
 * stored JWT. The auth session (lifetime per server config) lives in
 * localStorage so a page refresh does not require another sign-in; PKCE
 * verifier + state remain
 * tab-scoped in sessionStorage and die with the tab.
 */
import { SELECTED_CHARACTER_KEY } from "../net/bootTarget.ts";
import { apiPath } from "../config.ts";
import { AuthCoordinationUnavailable, withAuthSessionLock } from "../net/authCoordination.ts";

const TOKEN_KEY = "paws.auth.token";
const ACCOUNT_KEY = "paws.auth.account";
const CHARACTERS_KEY = "paws.auth.characters";
const GENERATION_KEY = "paws.auth.sessionGeneration";
const AUTO_TRANSITION_KEY = "paws.auth.autoTransition";
const REVOKE_TARGET_KEY = "paws.auth.revokeTarget";
/** Keep enough automatic hops for queued logout, but fail closed once pruned. */
const AUTO_TRANSITION_LIMIT = 64;

/** Generation is a uniqueness marker, not a secret or an authentication token. */
function newSessionGeneration(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random()}-${Math.random()}`;
}

interface AutoTransitionHop {
  from: string | null;
  to: string;
  /** Automatic clear/promotion vs an explicit login attempt in this tab. */
  kind?: "auto" | "login";
}

function readAutoTransitionHistory(storage: Storage): AutoTransitionHop[] {
  try {
    const raw = storage.getItem(AUTO_TRANSITION_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    const asHop = (value: unknown): AutoTransitionHop | null => {
      if (typeof value !== "object" || value === null) return null;
      const hop = value as AutoTransitionHop;
      if (typeof hop.to !== "string") return null;
      if (hop.from !== null && typeof hop.from !== "string") return null;
      if (hop.kind !== undefined && hop.kind !== "auto" && hop.kind !== "login") return null;
      return hop;
    };
    if (Array.isArray(parsed)) return parsed.map(asHop).filter((hop): hop is AutoTransitionHop => hop !== null);
    const single = asHop(parsed);
    return single === null ? [] : [single];
  } catch { /* treat as empty */ }
  return [];
}

function appendAutoTransition(
  storage: Storage,
  from: string | null,
  to: string,
  kind: "auto" | "login" = "auto",
): void {
  const history = readAutoTransitionHistory(storage);
  history.push({ from, to, kind });
  storage.setItem(AUTO_TRANSITION_KEY, JSON.stringify(history.slice(-AUTO_TRANSITION_LIMIT)));
}

function transitionConnects(
  storage: Storage,
  from: string | null,
  to: string | null,
  allowed: ReadonlySet<"auto" | "login">,
): boolean {
  if (from === to) return true;
  if (to === null) return false;
  const history = readAutoTransitionHistory(storage).filter((hop) => allowed.has(hop.kind ?? "auto"));
  let cursor: string | null = from;
  const used = new Set<number>();
  while (cursor !== to) {
    const idx = history.findIndex((hop, index) => !used.has(index) && hop.from === cursor);
    if (idx < 0) return false;
    used.add(idx);
    cursor = history[idx]?.to ?? null;
  }
  return !history.some((hop) => hop.from === to);
}

/** Persistent auth storage survives page refreshes for the server JWT TTL. */
function persistentStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Tab-scoped fallback for private browsing or legacy sessions. */
function tabStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}
const OIDC_STATE_KEY = "paws.oidc.state";
const OIDC_VERIFIER_KEY = "paws.oidc.verifier";
const OIDC_GENERATION_KEY = "paws.oidc.generation";
/** One-shot per-tab guard so a silent Hub re-auth can never loop back here. */
const OIDC_AUTO_RESUME_KEY = "paws.oidc.autoResume";

export interface AccountPublic {
  id: number;
  username: string;
  display_name: string;
  role: string;
  ashat_user_id: string;
}

export interface CharacterListItem {
  id: number;
  name: string;
  class_id: number;
  zone_id: string;
  pos_x: number;
  pos_y: number;
  level: number;
}

export interface AuthFinishDetail {
  account: AccountPublic & { last_played_character_id?: number | null };
  characters: CharacterListItem[];
  token: string;
}

/** Read a persistent auth value, falling back to an older tab-scoped value. */
function readAuthValue(key: string): string | null {
  try {
    const storage = persistentStore();
    const persistent = storage?.getItem(key);
    if (persistent !== null && persistent !== undefined) return persistent;
    // Once a shared session or sign-out generation exists, old per-tab data
    // must never resurrect it after another tab removes the persistent token.
    if (storage?.getItem(GENERATION_KEY) !== null && storage?.getItem(GENERATION_KEY) !== undefined) return null;
    if (storage?.getItem(TOKEN_KEY) !== null && storage?.getItem(TOKEN_KEY) !== undefined) return null;
  } catch {
    // Persistent storage is unavailable; try the tab-scoped fallback below.
  }
  try {
    return tabStore()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

// Reading is side-effect-free: a legacy tab token is promoted only by a
// successful coordinated validation or refresh, never by an arbitrary API read.
function readToken(): string | null {
  return readAuthValue(TOKEN_KEY);
}

/** Read the stored session JWT (null when signed out) — for API calls. */
export function readAuthToken(): string | null {
  return readToken();
}

/** Snapshot the token and login generation before an asynchronous auth request. */
export interface AuthSessionSnapshot { token: string; generation: string | null }

export function captureAuthSession(): AuthSessionSnapshot | null {
  const token = readAuthToken();
  if (token === null) return null;
  let generation: string | null = null;
  try {
    const persistent = persistentStore();
    const persistentToken = persistent?.getItem(TOKEN_KEY);
    generation = persistentToken !== null && persistentToken !== undefined
      ? persistent?.getItem(GENERATION_KEY) ?? null
      : tabStore()?.getItem(GENERATION_KEY) ?? null;
  } catch {
    try { generation = tabStore()?.getItem(GENERATION_KEY) ?? null; } catch { /* unavailable */ }
  }
  return { token, generation };
}

export function isCurrentAuthSession(snapshot: AuthSessionSnapshot): boolean {
  const current = captureAuthSession();
  return current !== null && current.token === snapshot.token && current.generation === snapshot.generation;
}

/** Admin is the only role allowed to use in-game developer tools. */
export function hasAdminDevAccess(): boolean {
  try {
    const raw = readAuthValue(ACCOUNT_KEY);
    if (raw === null) return false;
    const account = JSON.parse(raw) as { role?: unknown };
    return account.role === "Admin";
  } catch {
    return false;
  }
}

function writeAuthValues(token: string, account: AccountPublic, characters: CharacterListItem[], generation: string): boolean {
  const storage = persistentStore();
  if (storage === null) return false;
  const keys = [TOKEN_KEY, ACCOUNT_KEY, CHARACTERS_KEY, GENERATION_KEY];
  const previous = new Map<string, string | null>();
  try {
    for (const key of keys) previous.set(key, storage.getItem(key));
    // All cooperating writers hold the same lock. Write the credential last.
    storage.setItem(ACCOUNT_KEY, JSON.stringify(account));
    storage.setItem(CHARACTERS_KEY, JSON.stringify(characters));
    storage.setItem(GENERATION_KEY, generation);
    storage.setItem(TOKEN_KEY, token);
    const legacy = tabStore();
    for (const key of keys) legacy?.removeItem(key);
    return true;
  } catch {
    // Best-effort rollback; do not report a successful session if any write failed.
    try {
      for (const key of keys) {
        const old = previous.get(key);
        if (old === null || old === undefined) storage.removeItem(key);
        else storage.setItem(key, old);
      }
    } catch {
      try { storage.removeItem(TOKEN_KEY); } catch { /* local state cannot be guaranteed */ }
    }
    return false;
  }
}

/** A new sign-in changes the generation even if an older request is pending. */
export function storeAuthToken(token: string, account: AccountPublic, characters: CharacterListItem[]): boolean {
  return writeAuthValues(token, account, characters, newSessionGeneration());
}

/** Apply an asynchronous result only if the originating session is still current. */
export function storeAuthTokenIfCurrent(
  snapshot: AuthSessionSnapshot, token: string, account: AccountPublic, characters: CharacterListItem[],
): boolean {
  if (!isCurrentAuthSession(snapshot)) return false;
  const storage = persistentStore();
  if (storage === null) return false;
  const generation = snapshot.generation ?? newSessionGeneration();
  try {
    const previous = storage.getItem(GENERATION_KEY);
    if (previous !== generation) appendAutoTransition(storage, previous, generation, "auto");
  } catch { return false; }
  return writeAuthValues(token, account, characters, generation);
}

/** Mark a sign-out or replacement before clearing any shared credentials. */
export function markAuthSessionChanged(automatic = false): boolean {
  const generation = newSessionGeneration();
  let sharedMarked = false;
  try {
    const shared = persistentStore();
    if (shared !== null) {
      appendAutoTransition(
        shared,
        shared.getItem(GENERATION_KEY),
        generation,
        automatic ? "auto" : "login",
      );
      shared.setItem(GENERATION_KEY, generation);
      sharedMarked = shared.getItem(GENERATION_KEY) === generation;
    }
  } catch { /* reported to caller */ }
  try { tabStore()?.setItem(GENERATION_KEY, generation); } catch { /* tab storage unavailable */ }
  return sharedMarked;
}

/** Clear local state only; caller must hold the lock except on an explicit failure path. */
function clearLocalAuthStorage(automatic = false): boolean {
  const persistent = persistentStore();
  let tokenToRevoke: string | null = null;
  try {
    const raw = persistent?.getItem(TOKEN_KEY) ?? null;
    if (raw !== null && raw.trim() !== "") tokenToRevoke = raw;
  } catch { /* reported by caller paths that require coordination */ }
  let cleared = markAuthSessionChanged(automatic);
  if (automatic && tokenToRevoke !== null && persistent !== null) {
    try { persistent.setItem(REVOKE_TARGET_KEY, tokenToRevoke); } catch { cleared = false; }
  }
  for (const storage of [persistent, tabStore()]) {
    try {
      storage?.removeItem(TOKEN_KEY);
      storage?.removeItem(ACCOUNT_KEY);
      storage?.removeItem(CHARACTERS_KEY);
      storage?.removeItem(SELECTED_CHARACTER_KEY);
    } catch { cleared = false; }
  }
  return cleared;
}

export type LogoutResult = "confirmed" | "unconfirmed" | "local_failed" | "coordination_failed" | "superseded";

/** Await server acknowledgement before navigation, but clear locally even on failure. */
export async function clearAuthStorage(): Promise<LogoutResult> {
  let requestedGeneration: string | null;
  let requestedToken: string | null;
  try {
    const storage = persistentStore();
    if (storage === null) return "coordination_failed";
    requestedGeneration = storage.getItem(GENERATION_KEY);
    try {
      requestedToken = storage.getItem(TOKEN_KEY);
    } catch {
      return "coordination_failed";
    }
    if ((requestedToken === null || requestedToken === undefined) &&
        (requestedGeneration === null || requestedGeneration === undefined)) {
      try {
        requestedToken = tabStore()?.getItem(TOKEN_KEY) ?? null;
        requestedGeneration = tabStore()?.getItem(GENERATION_KEY) ?? null;
      } catch {
        return "coordination_failed";
      }
    }
  } catch {
    return "coordination_failed";
  }
  try {
    return await withAuthSessionLock(async () => {
      const storage = persistentStore();
      if (storage === null) return "coordination_failed";
      let currentGeneration: string | null;
      let currentToken: string | null;
      try {
        currentGeneration = storage.getItem(GENERATION_KEY);
        currentToken = storage.getItem(TOKEN_KEY);
      } catch {
        return "coordination_failed";
      }
      let revokeTarget: string | null = null;
      try { revokeTarget = storage.getItem(REVOKE_TARGET_KEY); } catch { /* optional */ }

      let bearer: string | null = null;
      if (currentGeneration === requestedGeneration) {
        if (requestedToken !== currentToken) return "superseded";
        bearer = requestedToken ?? revokeTarget;
      } else if (transitionConnects(storage, requestedGeneration, currentGeneration, new Set(["auto"]))) {
        // Another active credential under an automatic hop means a different session won.
        if (currentToken !== null && currentToken !== requestedToken) return "superseded";
        bearer = requestedToken ?? revokeTarget;
      } else if (transitionConnects(storage, requestedGeneration, currentGeneration, new Set(["login"]))) {
        // Explicit login in this tab completed while sign-out waited — revoke that login.
        bearer = (currentToken !== null && currentToken.trim() !== "") ? currentToken : (requestedToken ?? revokeTarget);
      } else {
        return "superseded";
      }

      const trimmed = bearer?.trim() ?? "";
      let confirmed = false;
      if (trimmed !== "") {
        try {
          const res = await fetch(apiPath("/api/auth/logout"), {
            method: "POST", credentials: "include", signal: AbortSignal.timeout(15_000),
            headers: { Authorization: `Bearer ${trimmed}` },
          });
          // A proxy or fallback page can return HTTP 200 without revoking this
          // session. Confirm the server's explicit logout acknowledgement too.
          const payload: unknown = res.ok ? await res.json() : null;
          confirmed = res.ok && payload !== null && typeof payload === "object" &&
            (payload as { ok?: unknown }).ok === true;
        } catch { /* local sign-out still proceeds; caller shows a warning */ }
      }
      const cleared = clearLocalAuthStorage();
      try { storage.removeItem(REVOKE_TARGET_KEY); } catch { /* best effort */ }
      try { storage.removeItem(AUTO_TRANSITION_KEY); } catch { /* best effort */ }
      return !cleared ? "local_failed" : confirmed ? "confirmed" : "unconfirmed";
    });
  } catch {
    // Never mutate shared auth state without the lock: an in-flight login can
    // otherwise write credentials back after this clear.
    return "coordination_failed";
  }
}

/** Show the owner's selected warning before any caller navigates away. */
export async function signOutWithWarning(): Promise<boolean> {
  const result = await clearAuthStorage();
  if (result === "superseded") {
    window.alert("Sign-out was interrupted by another authentication change. The earlier server session may still be valid. Check which account is currently signed in.");
    return false;
  }
  if (result === "coordination_failed") {
    window.alert("Sign-out could not be coordinated with another tab. Credentials may still be present and the server session may remain valid. Please try again.");
    return false;
  }
  if (result === "unconfirmed") {
    window.alert("Local credentials were cleared, but sign-out could not be confirmed. The browser cookie or server session may still be valid.");
  } else if (result === "local_failed") {
    window.alert("Sign-out could not be fully verified on this device. Your server session may also still be valid.");
  }
  return true;
}

/** base64url-encode a random byte string (PKCE per RFC 7636). */
function randomBase64Url(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let binary = "";
  for (const b of buf) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** S256 PKCE challenge for a verifier. */
async function sha256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const bytes = new Uint8Array(digest);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Status string for the cozy status line under the sign-in button. */
export type LoginOverlayStatus =
  | { kind: "idle" }
  | { kind: "loading"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; message: string };

/**
 * Singleton — the Phaser boot sequence calls LoginOverlay.boot() once before
 * the game starts. The class also wires a global `paws:auth:complete` event
 * so main.ts doesn't have to know about the overlay internals.
 */
export class LoginOverlay {
  private overlayEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private buttonEl: HTMLButtonElement | null = null;
  private errorEl: HTMLElement | null = null;
  /**
   * Outcome of the last checkExistingSession() call. `expired` means a stored
   * JWT was rejected — distinct from a visitor who never signed in, and from a
   * server we could not reach at all.
   */
  public lastCheckOutcome: "unchecked" | "ok" | "none" | "expired" | "offline" | "unsupported" = "unchecked";
  public coordinationErrorMessage: string | null = null;
  /** True when the rejected session came from a browser that had signed in. */
  private knownBrowser = false;
  private resumeGeneration: string | null = null;

  /** Find the overlay mount point that index.html provides. */
  private ensureMounted(): void {
    if (this.overlayEl) return;
    this.overlayEl = document.getElementById("login-overlay");
    this.statusEl = document.getElementById("login-status");
    this.buttonEl = document.getElementById(
      "login-button",
    ) as HTMLButtonElement | null;
    this.errorEl = document.getElementById("login-error");
    if (this.buttonEl) {
      this.buttonEl.addEventListener("click", () => {
        this.openLogin().catch((err: unknown) => {
          this.setStatus({
            kind: "error",
            message: err instanceof Error ? err.message : "Sign-in failed",
          });
        });
      });
    }
    window.addEventListener("storage", this.handleStorage);
    window.addEventListener("paws:auth:coordination-error", (event: Event) => {
      const detail = event instanceof CustomEvent && typeof event.detail === "string"
        ? event.detail : "Secure session renewal could not be coordinated.";
      this.show({ kind: "error", message: detail });
    });
  }

  /** Show the overlay. Used by main.ts when /api/auth/me responds 401. */
  public show(status: LoginOverlayStatus = { kind: "idle" }): void {
    this.ensureMounted();
    if (!this.overlayEl) return;
    this.overlayEl.removeAttribute("hidden");
    this.overlayEl.classList.add("login-overlay--visible");
    this.setStatus(status);
  }

  /** Hide the overlay. Called after a successful sign-in. */
  public hide(): void {
    if (!this.overlayEl) return;
    this.overlayEl.setAttribute("hidden", "");
    this.overlayEl.classList.remove("login-overlay--visible");
  }

  private setStatus(status: LoginOverlayStatus): void {
    if (!this.statusEl || !this.errorEl) return;
    if (status.kind === "error") {
      this.errorEl.textContent = status.message;
      this.errorEl.removeAttribute("hidden");
      this.statusEl.textContent = "The courier's phone line is busy — try again.";
    } else if (status.kind === "loading") {
      this.errorEl.setAttribute("hidden", "");
      this.errorEl.textContent = "";
      this.statusEl.textContent = status.message;
    } else if (status.kind === "ready") {
      this.errorEl.setAttribute("hidden", "");
      this.errorEl.textContent = "";
      this.statusEl.textContent = status.message;
    } else {
      this.errorEl.setAttribute("hidden", "");
      this.errorEl.textContent = "";
      this.statusEl.textContent =
        "Sign in with your ASHAT Hub account to start your day as a courier.";
    }
  }

  /**
   * Kick off the OIDC authorization-code flow: generate PKCE verifier +
   * state, stash them in sessionStorage, ask the server for the authorize
   * URL, and redirect the whole page to ASHAT Hub.
   */
  public async openLogin(): Promise<void> {
    this.ensureMounted();
    try {
      await withAuthSessionLock(() => this.openLoginLocked());
    } catch (error) {
      this.setStatus({ kind: "error", message: error instanceof Error ? error.message : "Secure sign-in could not be coordinated." });
    }
  }

  private async openLoginLocked(): Promise<void> {
    const isLocalOrigin =
      window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (isLocalOrigin && new URLSearchParams(window.location.search).get("dev-login") === "1") {
      this.setStatus({ kind: "loading", message: "Connecting to local dev server…" });
      try {
        if (!markAuthSessionChanged()) throw new AuthCoordinationUnavailable("Could not secure the shared sign-in state.");
        const attemptGeneration = window.localStorage.getItem(GENERATION_KEY);
        const res = await fetch(apiPath("/api/auth/dev-login"), {
          method: "POST",
          credentials: "include",
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          const body = (await res.json()) as { token: string; account: AccountPublic; characters: CharacterListItem[] };
          if (attemptGeneration === null || window.localStorage.getItem(GENERATION_KEY) !== attemptGeneration ||
              !writeAuthValues(body.token, body.account, body.characters, attemptGeneration)) {
            await fetch(apiPath("/api/auth/logout"), {
              method: "POST", credentials: "include", signal: AbortSignal.timeout(15_000),
              headers: { Authorization: `Bearer ${body.token}` },
            }).catch(() => undefined);
            this.setStatus({ kind: "error", message: "Could not save this session; server sign-out may be unconfirmed." });
            return;
          }
          const url = new URL(window.location.href);
          url.searchParams.delete("dev-login");
          window.history.replaceState({}, "", url.href);
          window.location.reload();
          return;
        } else {
          this.setStatus({ kind: "error", message: "Dev login rejected or disabled by server." });
          return;
        }
      } catch (error) {
        this.setStatus({ kind: "error", message: error instanceof AuthCoordinationUnavailable ? error.message : "Sign-in could not be confirmed; the browser cookie or server session may still be valid." });
        return;
      }
    }

    this.setStatus({ kind: "loading", message: "Taking you to ASHAT Hub…" });

    const verifier = randomBase64Url(32);
    const state = randomBase64Url(24);
    const challenge = await sha256Challenge(verifier);
    let generation: string | null = null;
    try {
      if (!markAuthSessionChanged()) throw new Error("shared session generation unavailable");
      generation = window.localStorage.getItem(GENERATION_KEY);
      if (generation === null) throw new Error("shared session generation unavailable");
      window.sessionStorage.setItem(OIDC_STATE_KEY, state);
      window.sessionStorage.setItem(OIDC_VERIFIER_KEY, verifier);
      window.sessionStorage.setItem(OIDC_GENERATION_KEY, generation);
    } catch {
      this.setStatus({
        kind: "error",
        message: "This browser blocks session storage — sign-in can't work here.",
      });
      return;
    }

    let authorizeUrl: string | null = null;
    try {
      const res = await fetch(
        apiPath(`/api/auth/login-url?state=${encodeURIComponent(state)}&code_challenge=${encodeURIComponent(challenge)}`),
        { credentials: "include", signal: AbortSignal.timeout(15_000) },
      );
      if (res.ok) {
        const body = (await res.json()) as { url?: string };
        if (typeof body.url === "string" && body.url.length > 0) {
          authorizeUrl = body.url;
        }
      }
    } catch {
      // Network blip — fall through to the error message below.
    }

    if (authorizeUrl === null || window.localStorage.getItem(GENERATION_KEY) !== generation) {
      try {
        window.sessionStorage.removeItem(OIDC_STATE_KEY);
        window.sessionStorage.removeItem(OIDC_VERIFIER_KEY);
        window.sessionStorage.removeItem(OIDC_GENERATION_KEY);
      } catch { /* no usable attempt remains */ }
      this.setStatus({
        kind: "error",
        message:
          "The post office is unreachable right now. Check your connection and try again.",
      });
      return;
    }

    window.location.assign(authorizeUrl);
  }

  /**
   * Validate the existing JWT against /api/auth/me. Returns the account if
   * valid; null otherwise. Does NOT show/hide the overlay.
   */
  public async checkExistingSession(): Promise<AuthFinishDetail | null> {
    this.ensureMounted();
    try {
      return await withAuthSessionLock(async () => {
        // A non-cooperating older tab can still replace storage; retry once.
        for (let attempt = 0; attempt < 2; attempt++) {
          const snapshot = captureAuthSession();
          if (snapshot === null || snapshot.token.length === 0) {
            this.lastCheckOutcome = "none";
            return null;
          }
          const token = snapshot.token;
          const res = await fetch(apiPath("/api/auth/me"), {
            headers: { Authorization: `Bearer ${token}` }, credentials: "include",
            signal: AbortSignal.timeout(15_000),
          });
          if (res.status === 200) {
            const body = (await res.json()) as { account: AccountPublic; characters: CharacterListItem[] };
            if (!isCurrentAuthSession(snapshot)) continue;
            if (!storeAuthTokenIfCurrent(snapshot, token, body.account, body.characters)) {
              throw new AuthCoordinationUnavailable("Could not save the shared session securely.");
            }
            this.lastCheckOutcome = "ok";
            this.clearAutoResumeFlag();
            return { ...body, token };
          }
          if (res.status === 401) {
            if (!isCurrentAuthSession(snapshot)) continue;
            this.knownBrowser = readAuthValue(ACCOUNT_KEY) !== null;
            this.lastCheckOutcome = "expired";
            if (!clearLocalAuthStorage(true)) throw new AuthCoordinationUnavailable("Could not clear the shared session securely.");
            this.resumeGeneration = window.localStorage.getItem(GENERATION_KEY);
          }
          return null;
        }
        return null;
      });
    } catch (error) {
      if (error instanceof AuthCoordinationUnavailable) {
        this.lastCheckOutcome = "unsupported";
        this.coordinationErrorMessage = error.message;
      } else {
        this.lastCheckOutcome = "offline";
      }
      return null;
    }
  }

  /**
   * Restore an expired session through ASHAT Hub's existing sign-in, without
   * asking the player to sign in again. Only runs when the stored JWT was
   * rejected for a browser that had signed in before (so a first-time or
   * signed-out visitor still gets the ordinary card), and at most once per tab
   * so a failing Hub hand-off cannot ping-pong the page.
   *
   * Returns true when this call took over the boot (redirect started, or the
   * failure card is already on screen); false when the caller should show the
   * normal sign-in overlay.
   */
  public async trySilentResume(): Promise<boolean> {
    if (this.lastCheckOutcome !== "expired" || !this.knownBrowser || this.resumeGeneration === null) return false;
    try {
      if (window.sessionStorage.getItem(OIDC_AUTO_RESUME_KEY) === "1") return false;
      window.sessionStorage.setItem(OIDC_AUTO_RESUME_KEY, "1");
    } catch {
      return false;
    }
    this.ensureMounted();
    this.setStatus({ kind: "loading", message: "Welcome back — reconnecting with ASHAT Hub…" });
    try {
      const started = await withAuthSessionLock(async () => {
        // An explicit sign-out or later login must cancel this silent resume.
        if (window.localStorage.getItem(GENERATION_KEY) !== this.resumeGeneration || readAuthToken() !== null) return false;
        await this.openLoginLocked();
        return true;
      });
      if (!started) return false;
    } catch (error) {
      this.show({ kind: "error", message: error instanceof Error ? error.message : "Secure sign-in could not be coordinated." });
      return true;
    }
    // A Hub we cannot reach leaves an error in the card; surface it rather than
    // stranding the player on an empty canvas.
    if (this.errorEl !== null && !this.errorEl.hasAttribute("hidden")) {
      this.show();
      this.setStatus({
        kind: "error",
        message: "Couldn't reach ASHAT Hub to restore your session — sign in again.",
      });
    }
    return true;
  }

  /** Allow one fresh silent re-auth per tab once a session is healthy again. */
  private clearAutoResumeFlag(): void {
    try {
      window.sessionStorage.removeItem(OIDC_AUTO_RESUME_KEY);
    } catch {
      // Storage blocked — the guard simply is not reused.
    }
  }

  /**
   * Storage event from another tab logging out — drop our cached copy.
   */
  private handleStorage = (event: StorageEvent): void => {
    if (event.storageArea === window.localStorage && event.key === TOKEN_KEY && event.newValue === null) {
      this.show({
        kind: "error",
        message: "This shared session ended or changed — sign in again to keep playing.",
      });
    }
  };
}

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

const TOKEN_KEY = "paws.auth.token";
const ACCOUNT_KEY = "paws.auth.account";
const CHARACTERS_KEY = "paws.auth.characters";
const GENERATION_KEY = "paws.auth.sessionGeneration";

/** Generation is a uniqueness marker, not a secret or an authentication token. */
function newSessionGeneration(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random()}-${Math.random()}`;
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

/** Promote a legacy tab session into the persistent auth session (JWT TTL per server config). */
function migrateLegacyAuth(): void {
  const persistent = persistentStore();
  const legacy = tabStore();
  if (persistent === null || legacy === null) return;
  try {
    if (persistent.getItem(TOKEN_KEY) !== null || persistent.getItem(GENERATION_KEY) !== null || legacy.getItem(TOKEN_KEY) === null) return;
    for (const key of [TOKEN_KEY, ACCOUNT_KEY, CHARACTERS_KEY]) {
      const value = legacy.getItem(key);
      if (value !== null) persistent.setItem(key, value);
    }
    persistent.setItem(GENERATION_KEY, newSessionGeneration());
    for (const key of [TOKEN_KEY, ACCOUNT_KEY, CHARACTERS_KEY]) legacy.removeItem(key);
  } catch {
    // Storage may be unavailable or quota-limited; the tab session can continue.
  }
}

function readToken(): string | null {
  const token = readAuthValue(TOKEN_KEY);
  if (token !== null) migrateLegacyAuth();
  return token;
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

function writeAuthValues(token: string, account: AccountPublic, characters: CharacterListItem[], generation: string | null): void {
  try {
    const storage = persistentStore() ?? tabStore();
    storage?.setItem(TOKEN_KEY, token);
    if (generation !== null) storage?.setItem(GENERATION_KEY, generation);
    storage?.setItem(ACCOUNT_KEY, JSON.stringify(account));
    storage?.setItem(CHARACTERS_KEY, JSON.stringify(characters));
    if (storage === persistentStore()) {
      const legacy = tabStore();
      for (const key of [TOKEN_KEY, ACCOUNT_KEY, CHARACTERS_KEY, GENERATION_KEY]) legacy?.removeItem(key);
    }
  } catch {
    // If persistent storage is blocked, the tab-scoped session can continue.
    try {
      const fallback = tabStore();
      fallback?.setItem(TOKEN_KEY, token);
      if (generation !== null) fallback?.setItem(GENERATION_KEY, generation);
      fallback?.setItem(ACCOUNT_KEY, JSON.stringify(account));
      fallback?.setItem(CHARACTERS_KEY, JSON.stringify(characters));
    } catch {
      // The callback will report the sign-in failure when storage is unavailable.
    }
  }
}

/** A new sign-in changes the generation even if an older request is pending. */
export function storeAuthToken(token: string, account: AccountPublic, characters: CharacterListItem[]): void {
  writeAuthValues(token, account, characters, newSessionGeneration());
}

/** Apply an asynchronous result only if the originating session is still current. */
export function storeAuthTokenIfCurrent(
  snapshot: AuthSessionSnapshot, token: string, account: AccountPublic, characters: CharacterListItem[],
): boolean {
  if (!isCurrentAuthSession(snapshot)) return false;
  writeAuthValues(token, account, characters, snapshot.generation);
  return true;
}

/** Mark a sign-out or replacement before clearing any shared credentials. */
export function markAuthSessionChanged(): void {
  const generation = newSessionGeneration();
  for (const storage of [persistentStore(), tabStore()]) {
    try { storage?.setItem(GENERATION_KEY, generation); } catch { /* storage unavailable */ }
  }
}

/** Drop the persistent auth and any legacy tab-scoped credentials. */
export function clearAuthStorage(): void {
  // Capture the actual tab session before clearing storage: the browser cookie
  // may already have been replaced by an in-flight refresh response.
  const token = readAuthToken();
  void fetch(apiPath("/api/auth/logout"), {
    method: "POST",
    credentials: "include",
    ...(token !== null ? { headers: { Authorization: `Bearer ${token}` } } : {}),
  }).catch(() => { /* Local logout remains best effort while offline. */ });
  // The generation stays after deletion to block legacy-tab resurrection.
  markAuthSessionChanged();
  for (const storage of [persistentStore(), tabStore()]) {
    try {
      storage?.removeItem(TOKEN_KEY);
      storage?.removeItem(ACCOUNT_KEY);
      storage?.removeItem(CHARACTERS_KEY);
      storage?.removeItem(SELECTED_CHARACTER_KEY);
    } catch {
      // best effort
    }
  }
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
  public lastCheckOutcome: "unchecked" | "ok" | "none" | "expired" | "offline" = "unchecked";
  /** True when the rejected session came from a browser that had signed in. */
  private knownBrowser = false;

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

    const isLocalOrigin =
      window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (isLocalOrigin && new URLSearchParams(window.location.search).get("dev-login") === "1") {
      this.setStatus({ kind: "loading", message: "Connecting to local dev server…" });
      try {
        const res = await fetch(apiPath("/api/auth/dev-login"), {
          method: "POST",
          credentials: "include",
        });
        if (res.ok) {
          const body = (await res.json()) as { token: string; account: AccountPublic; characters: CharacterListItem[] };
          storeAuthToken(body.token, body.account, body.characters);
          const url = new URL(window.location.href);
          url.searchParams.delete("dev-login");
          window.history.replaceState({}, "", url.href);
          window.location.reload();
          return;
        } else {
          this.setStatus({ kind: "error", message: "Dev login rejected or disabled by server." });
          return;
        }
      } catch {
        this.setStatus({ kind: "error", message: "Dev server unreachable." });
        return;
      }
    }

    this.setStatus({ kind: "loading", message: "Taking you to ASHAT Hub…" });

    const verifier = randomBase64Url(32);
    const state = randomBase64Url(24);
    const challenge = await sha256Challenge(verifier);
    try {
      window.sessionStorage.setItem(OIDC_STATE_KEY, state);
      window.sessionStorage.setItem(OIDC_VERIFIER_KEY, verifier);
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
        { credentials: "include" },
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

    if (authorizeUrl === null) {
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
    const snapshot = captureAuthSession();
    const token = snapshot?.token ?? null;
    if (snapshot === null || token === null || token.length === 0) {
      this.lastCheckOutcome = "none";
      return null;
    }
    try {
      const res = await fetch(apiPath("/api/auth/me"), {
        headers: { Authorization: `Bearer ${token}` },
        credentials: "include",
      });
      if (res.status === 200) {
        const body = (await res.json()) as {
          account: AccountPublic;
          characters: CharacterListItem[];
        };
        if (!storeAuthTokenIfCurrent(snapshot, token, body.account, body.characters)) return null;
        this.lastCheckOutcome = "ok";
        this.clearAutoResumeFlag();
        return { ...body, token };
      }
      if (res.status === 401) {
        if (!isCurrentAuthSession(snapshot)) return null;
        // JWT invalid/expired. Remember whether this browser had a signed-in
        // account before clearing: an expired session for a known courier can
        // be restored by ASHAT Hub's own session, no sign-in card needed.
        this.knownBrowser = readAuthValue(ACCOUNT_KEY) !== null;
        this.lastCheckOutcome = "expired";
        clearAuthStorage();
      }
      return null;
    } catch {
      // Server unreachable — keep the token so the next online attempt works.
      this.lastCheckOutcome = "offline";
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
    if (this.lastCheckOutcome !== "expired" || !this.knownBrowser) return false;
    try {
      if (window.sessionStorage.getItem(OIDC_AUTO_RESUME_KEY) === "1") return false;
      window.sessionStorage.setItem(OIDC_AUTO_RESUME_KEY, "1");
    } catch {
      return false;
    }
    this.ensureMounted();
    this.setStatus({ kind: "loading", message: "Welcome back — reconnecting with ASHAT Hub…" });
    await this.openLogin();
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
        message: "Signed out in another tab — sign in again to keep playing.",
      });
    }
  };
}

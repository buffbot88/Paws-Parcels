import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function makeStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  } as Storage;
}

/** Build an unsigned JWT-shaped string carrying only the claims under test. */
function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

const ACCOUNT = {
  id: 7,
  username: "pip",
  display_name: "Pip the Hedgehog",
  role: "Member",
  ashat_user_id: "u-abc",
};

function stubWindow(local: Storage, session = makeStorage()): void {
  vi.stubGlobal("window", {
    localStorage: local,
    sessionStorage: session,
    location: { href: "http://localhost/game", origin: "http://localhost", hostname: "localhost", search: "" },
    addEventListener: () => {},
  });
  vi.stubGlobal("document", { getElementById: () => null, addEventListener: () => {}, visibilityState: "visible" });
  // These unit tests exercise callback behavior, not the browser's lock queue.
  vi.stubGlobal("navigator", { locks: { request: (_name: string, _options: unknown, callback: () => unknown) => callback() } });
}

function installQueuedLocks(): void {
  let tail: Promise<unknown> = Promise.resolve();
  vi.stubGlobal("navigator", { locks: {
    request: (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
      const next = tail.then(callback);
      tail = next.catch(() => undefined);
      return next;
    },
  } });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("readTokenExpiryMs", () => {
  it("reads exp as milliseconds", async () => {
    const { readTokenExpiryMs } = await import("../../src/net/sessionRefresh.ts");
    expect(readTokenExpiryMs(jwt({ exp: 1_700_000_000 }))).toBe(1_700_000_000_000);
  });

  it("returns null for a malformed token or a token without exp", async () => {
    const { readTokenExpiryMs } = await import("../../src/net/sessionRefresh.ts");
    expect(readTokenExpiryMs("not-a-jwt")).toBeNull();
    expect(readTokenExpiryMs(jwt({ sub: "u-abc" }))).toBeNull();
  });
});

describe("nextRefreshDelayMs", () => {
  it("renews one lead time before expiry", async () => {
    const { nextRefreshDelayMs, REFRESH_LEAD_MS } = await import(
      "../../src/net/sessionRefresh.ts"
    );
    const now = 1_700_000_000_000;
    const token = jwt({ exp: Math.floor((now + 3_600_000) / 1000) });
    expect(nextRefreshDelayMs(token, now)).toBe(3_600_000 - REFRESH_LEAD_MS);
  });

  it("clamps a token that is already inside the renewal window", async () => {
    const { nextRefreshDelayMs } = await import("../../src/net/sessionRefresh.ts");
    const now = 1_700_000_000_000;
    const token = jwt({ exp: Math.floor((now + 1_000) / 1000) });
    expect(nextRefreshDelayMs(token, now)).toBe(30_000);
  });
});

describe("refreshSessionToken", () => {
  it("exchanges the stored token and persists the renewed session", async () => {
    const oldToken = jwt({ exp: Math.floor(Date.now() / 1000) + 60 });
    const newToken = jwt({ exp: Math.floor(Date.now() / 1000) + 86_400 });
    const local = makeStorage({ "paws.auth.token": oldToken });
    stubWindow(local);
    const fetchMock = vi.fn(async () =>
      jsonResponse({ token: newToken, expiresIn: 86_400, account: ACCOUNT, characters: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    await expect(refreshSessionToken()).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/refresh");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${oldToken}`);
    expect(local.getItem("paws.auth.token")).toBe(newToken);
    expect(local.getItem("paws.auth.account")).toContain("pip");
  });

  it("reports a rejected session without overwriting the stored token", async () => {
    const oldToken = jwt({ exp: Math.floor(Date.now() / 1000) + 60 });
    const local = makeStorage({ "paws.auth.token": oldToken });
    stubWindow(local);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: "INVALID_TOKEN" }, 401)));

    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    await expect(refreshSessionToken()).resolves.toBe(false);
    expect(local.getItem("paws.auth.token")).toBe(oldToken);
  });

  it("reports an indeterminate session on refresh transport failure", async () => {
    stubWindow(makeStorage({ "paws.auth.token": jwt({ exp: 1_700_000_000 }) }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    await expect(refreshSessionToken()).rejects.toThrow("could not be confirmed");
  });

  it.each([null, "different-login"])("does not restore a stale refresh after the stored token becomes %s", async (replacement) => {
    const local = makeStorage({ "paws.auth.token": "old-token" });
    stubWindow(local);
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    vi.stubGlobal("fetch", vi.fn(() => pending));
    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    const request = refreshSessionToken();
    if (replacement === null) local.removeItem("paws.auth.token");
    else local.setItem("paws.auth.token", replacement);
    release(jsonResponse({ token: "stale-successor", account: ACCOUNT, characters: [] }));
    await expect(request).resolves.toBe(false);
    expect(local.getItem("paws.auth.token")).toBe(replacement);
  });

  it("rejects a stale refresh even when a new generation reuses the same token string", async () => {
    const local = makeStorage({ "paws.auth.token": "old-token", "paws.auth.sessionGeneration": "first" });
    stubWindow(local);
    let release!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { release = resolve; })));
    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    const request = refreshSessionToken();
    local.setItem("paws.auth.sessionGeneration", "second");
    release(jsonResponse({ token: "stale-successor", account: ACCOUNT, characters: [] }));
    await expect(request).resolves.toBe(false);
    expect(local.getItem("paws.auth.token")).toBe("old-token");
  });

  it("does not resurrect legacy tab storage after another tab signs out", async () => {
    const local = makeStorage({ "paws.auth.token": "old-token" });
    const session = makeStorage({ "paws.auth.token": "old-token" });
    stubWindow(local, session);
    let release!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { release = resolve; })));
    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    const request = refreshSessionToken();
    // The shared marker represents logout from the other tab.
    local.setItem("paws.auth.sessionGeneration", "signed-out-generation");
    local.removeItem("paws.auth.token");
    release(jsonResponse({ token: "stale-successor", account: ACCOUNT, characters: [] }));
    await expect(request).resolves.toBe(false);
    expect(local.getItem("paws.auth.token")).toBeNull();
  });

  it("does nothing when signed out", async () => {
    stubWindow(makeStorage());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    await expect(refreshSessionToken()).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("stale session validation", () => {
  it.each([200, 401])("does not overwrite or log out a replacement login after stale /me status %s", async (status) => {
    const local = makeStorage({ "paws.auth.token": "old-token" });
    stubWindow(local);
    let release!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }))
      .mockImplementationOnce(async () => jsonResponse({ account: ACCOUNT, characters: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const { LoginOverlay } = await import("../../src/ui/LoginOverlay.ts");
    const pending = new LoginOverlay().checkExistingSession();
    local.setItem("paws.auth.sessionGeneration", "replacement-generation");
    local.setItem("paws.auth.token", "replacement-token");
    release(jsonResponse({ account: ACCOUNT, characters: [] }, status));
    await expect(pending).resolves.toMatchObject({ token: "replacement-token" });
    expect(local.getItem("paws.auth.token")).toBe("replacement-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("queued explicit sign-out", () => {
  it.each(["expired", "legacy-valid"])("survives automatic validation transition: %s", async (scenario) => {
    const local = makeStorage(scenario === "expired"
      ? { "paws.auth.token": "old-token", "paws.auth.sessionGeneration": "original", "paws.auth.account": JSON.stringify(ACCOUNT) }
      : {});
    const session = makeStorage(scenario === "legacy-valid" ? { "paws.auth.token": "old-token" } : {});
    stubWindow(local, session);
    installQueuedLocks();
    let release!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }))
      .mockImplementationOnce(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { LoginOverlay, clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const overlay = new LoginOverlay();
    const validation = overlay.checkExistingSession();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const logout = clearAuthStorage();
    release(jsonResponse({ account: ACCOUNT, characters: [] }, scenario === "expired" ? 401 : 200));
    await validation;
    await expect(logout).resolves.toBe("confirmed");
    expect(local.getItem("paws.auth.token")).toBeNull();
    expect(await overlay.trySilentResume()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("additional authentication lifecycle regressions", () => {
  it("honors a sign-out queued after a login that is itself waiting for the lock", async () => {
    const local = makeStorage({ "paws.auth.token": "old-token", "paws.auth.sessionGeneration": "original" });
    stubWindow(local);
    installQueuedLocks();
    Object.assign(window.location, { search: "?dev-login=1", reload: vi.fn() });
    Object.assign(window, { history: { replaceState: vi.fn() } });
    let releaseHolder!: () => void;
    const { withAuthSessionLock } = await import("../../src/net/authCoordination.ts");
    const { LoginOverlay, clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const holding = withAuthSessionLock(() => new Promise<void>((resolve) => { releaseHolder = resolve; }));
    await Promise.resolve();
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => jsonResponse({ token: "new-token", account: ACCOUNT, characters: [] }))
      .mockImplementationOnce(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const login = new LoginOverlay().openLogin();
    const logout = clearAuthStorage();
    releaseHolder();
    await holding;
    await login;
    await expect(logout).resolves.toBe("confirmed");
    expect(local.getItem("paws.auth.token")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("revokes the originally targeted bearer if automatic validation clears it", async () => {
    const local = makeStorage({ "paws.auth.token": "original-token", "paws.auth.sessionGeneration": "original" });
    stubWindow(local);
    installQueuedLocks();
    let release!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }))
      .mockImplementationOnce(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { LoginOverlay, clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const validation = new LoginOverlay().checkExistingSession();
    await Promise.resolve();
    const logout = clearAuthStorage();
    release(jsonResponse({ error: "expired" }, 401));
    await validation;
    await expect(logout).resolves.toBe("confirmed");
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/logout");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer original-token");
  });

  it("does not sign out a replacement token published under the pending login generation", async () => {
    const local = makeStorage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "pending-login" });
    stubWindow(local);
    installQueuedLocks();
    let release!: () => void;
    let locked!: () => void;
    const started = new Promise<void>((resolve) => { locked = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { withAuthSessionLock } = await import("../../src/net/authCoordination.ts");
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const holder = withAuthSessionLock(async () => {
      locked();
      await gate;
      local.setItem("paws.auth.token", "token-b");
    });
    await started;
    const logout = clearAuthStorage();
    release();
    await holder;
    await expect(logout).resolves.toBe("superseded");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(local.getItem("paws.auth.token")).toBe("token-b");
  });

  it("does not sign out another tab's different legacy session after promotion", async () => {
    const local = makeStorage();
    const legacyA = makeStorage({ "paws.auth.token": "legacy-a" });
    const legacyB = makeStorage({ "paws.auth.token": "legacy-b" });
    stubWindow(local, legacyB);
    installQueuedLocks();
    let release!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }))
      .mockImplementationOnce(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { LoginOverlay, clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const validationB = new LoginOverlay().checkExistingSession();
    await Promise.resolve();
    Object.assign(window, { sessionStorage: legacyA });
    const logoutA = clearAuthStorage();
    Object.assign(window, { sessionStorage: legacyB });
    release(jsonResponse({ account: ACCOUNT, characters: [] }));
    await validationB;
    Object.assign(window, { sessionStorage: legacyA });
    await expect(logoutA).resolves.toBe("superseded");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(local.getItem("paws.auth.token")).toBe("legacy-b");
  });

  it("follows consecutive automatic transitions for a queued logout", async () => {
    const local = makeStorage({ "paws.auth.token": "original-token", "paws.auth.sessionGeneration": "original" });
    stubWindow(local);
    installQueuedLocks();
    let release!: () => void;
    let locked!: () => void;
    const started = new Promise<void>((resolve) => { locked = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { withAuthSessionLock } = await import("../../src/net/authCoordination.ts");
    const { clearAuthStorage, markAuthSessionChanged } = await import("../../src/ui/LoginOverlay.ts");
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const holder = withAuthSessionLock(async () => {
      locked();
      await gate;
      expect(markAuthSessionChanged(true)).toBe(true);
      expect(markAuthSessionChanged(true)).toBe(true);
      expect(markAuthSessionChanged(true)).toBe(true);
    });
    await started;
    const logout = clearAuthStorage();
    release();
    await holder;
    await expect(logout).resolves.toBe("confirmed");
    expect(local.getItem("paws.auth.token")).toBeNull();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer original-token");
  });

  it("fails closed if a queued logout's automatic history is invalid", async () => {
    const local = makeStorage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "generation-a" });
    stubWindow(local);
    installQueuedLocks();
    let release!: () => void;
    let locked!: () => void;
    const started = new Promise<void>((resolve) => { locked = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { withAuthSessionLock } = await import("../../src/net/authCoordination.ts");
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const holder = withAuthSessionLock(async () => {
      locked();
      await gate;
      local.setItem("paws.auth.token", "token-b");
      local.setItem("paws.auth.sessionGeneration", "generation-b");
      local.setItem("paws.auth.autoTransition", JSON.stringify([
        { from: "generation-a", to: "unrelated" },
        { from: "broken-chain", to: "generation-b" },
      ]));
    });
    await started;
    const logout = clearAuthStorage();
    release();
    await holder;
    await expect(logout).resolves.toBe("superseded");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(local.getItem("paws.auth.token")).toBe("token-b");
  });

  it("rejects a connected automatic history that extends past the current generation", async () => {
    const local = makeStorage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "generation-a" });
    stubWindow(local);
    installQueuedLocks();
    let release!: () => void;
    let locked!: () => void;
    const started = new Promise<void>((resolve) => { locked = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { withAuthSessionLock } = await import("../../src/net/authCoordination.ts");
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const holder = withAuthSessionLock(async () => {
      locked();
      await gate;
      local.setItem("paws.auth.token", "token-b");
      local.setItem("paws.auth.sessionGeneration", "generation-b");
      local.setItem("paws.auth.autoTransition", JSON.stringify([
        { from: "generation-a", to: "generation-b" },
        { from: "generation-b", to: "generation-c" },
      ]));
    });
    await started;
    const logout = clearAuthStorage();
    release();
    await holder;
    await expect(logout).resolves.toBe("superseded");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(local.getItem("paws.auth.token")).toBe("token-b");
  });

  it("fails closed when a queued logout's automatic history is pruned", async () => {
    const local = makeStorage({ "paws.auth.token": "original-token", "paws.auth.sessionGeneration": "original" });
    stubWindow(local);
    installQueuedLocks();
    let release!: () => void;
    let locked!: () => void;
    const started = new Promise<void>((resolve) => { locked = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { withAuthSessionLock } = await import("../../src/net/authCoordination.ts");
    const { clearAuthStorage, markAuthSessionChanged } = await import("../../src/ui/LoginOverlay.ts");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const holder = withAuthSessionLock(async () => {
      locked();
      await gate;
      for (let i = 0; i < 65; i += 1) expect(markAuthSessionChanged(true)).toBe(true);
    });
    await started;
    const logout = clearAuthStorage();
    release();
    await holder;
    await expect(logout).resolves.toBe("superseded");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(local.getItem("paws.auth.token")).toBe("original-token");
  });

  it("preserves queued sign-out across legacy promotion followed by a 401", async () => {
    const local = makeStorage();
    const session = makeStorage({ "paws.auth.token": "legacy-token", "paws.auth.account": JSON.stringify(ACCOUNT) });
    stubWindow(local, session);
    installQueuedLocks();
    let releaseFirst!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { releaseFirst = resolve; }))
      .mockImplementationOnce(async () => jsonResponse({ error: "expired" }, 401))
      .mockImplementationOnce(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { LoginOverlay, clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const first = new LoginOverlay().checkExistingSession();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const second = new LoginOverlay().checkExistingSession();
    const logout = clearAuthStorage();
    releaseFirst(jsonResponse({ account: ACCOUNT, characters: [] }));
    await first;
    await second;
    await expect(logout).resolves.toBe("confirmed");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(local.getItem("paws.auth.token")).toBeNull();
  });

  it("does not lose an explicit sign-out queued during silent-resume PKCE preparation", async () => {
    const local = makeStorage({ "paws.auth.token": "old-token", "paws.auth.sessionGeneration": "original", "paws.auth.account": JSON.stringify(ACCOUNT) });
    stubWindow(local);
    installQueuedLocks();
    const realCrypto = globalThis.crypto;
    let releaseDigest!: (value: ArrayBuffer) => void;
    let digestStarted!: () => void;
    const started = new Promise<void>((resolve) => { digestStarted = resolve; });
    vi.stubGlobal("crypto", {
      getRandomValues: realCrypto.getRandomValues.bind(realCrypto),
      randomUUID: realCrypto.randomUUID.bind(realCrypto),
      subtle: { digest: () => { digestStarted(); return new Promise<ArrayBuffer>((resolve) => { releaseDigest = resolve; }); } },
    });
    Object.assign(window.location, { assign: vi.fn() });
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => jsonResponse({ error: "expired" }, 401))
      .mockImplementationOnce(async () => jsonResponse({ url: "https://hub.example/authorize" }))
      .mockImplementationOnce(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { LoginOverlay, clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const overlay = new LoginOverlay();
    await overlay.checkExistingSession();
    const resume = overlay.trySilentResume();
    await started;
    const logout = clearAuthStorage();
    releaseDigest(new Uint8Array(32).buffer);
    await resume;
    await expect(logout).resolves.toBe("confirmed");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(local.getItem("paws.auth.token")).toBeNull();
  });
});

describe("admin authentication", () => {
  it("does not send a queued action using a replacement account's session", async () => {
    const local = makeStorage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "generation-a" });
    stubWindow(local);
    let release!: () => void;
    vi.stubGlobal("navigator", { locks: { request: (_name: string, _options: unknown, callback: () => unknown) => new Promise((resolve) => { release = () => resolve(callback()); }) } });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    const pending = api.post("/api/admin/action");
    local.setItem("paws.auth.token", "token-b");
    local.setItem("paws.auth.sessionGeneration", "generation-b");
    release();
    await expect(pending).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(api.get("/api/admin/tier")).rejects.toMatchObject({ code: "SESSION_CHANGED" });
  });
  it("refuses cookie-only admin requests when the stored bearer is absent", async () => {
    stubWindow(makeStorage());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    await expect(api.get("/api/admin/tier")).rejects.toMatchObject({ code: "NO_SESSION" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the raw shared bearer token rather than relying on a possibly stale cookie", async () => {
    const local = makeStorage({ "paws.auth.token": "header.payload.signature" });
    stubWindow(local);
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => jsonResponse({ tier: "admin", accountId: 1, sessionId: "family-a", identityNonce: (init.headers as Record<string, string>)["X-Admin-Identity-Nonce"] }));
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    await api.get("/api/admin/tier");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer header.payload.signature");
  });
});

describe("logout", () => {
  it("uses coordinated admin sign-out so old tab credentials cannot resurrect", async () => {
    const local = makeStorage({ "paws.auth.token": "current-token" });
    const session = makeStorage({ "paws.auth.token": "legacy-token" });
    stubWindow(local, session);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ ok: true })));
    const { clearSession } = await import("../../src/admin/api.ts");
    const { readAuthToken } = await import("../../src/ui/LoginOverlay.ts");
    await clearSession();
    expect(readAuthToken()).toBeNull();
    expect(local.getItem("paws.auth.sessionGeneration")).not.toBeNull();
  });

  it.each(["HTML success", "missing acknowledgement", "false acknowledgement"])("does not claim server logout was confirmed after %s", async (kind) => {
    const local = makeStorage({ "paws.auth.token": "the-current-token" });
    stubWindow(local);
    const payload = kind === "HTML success"
      ? new Response("<html>fallback</html>", { status: 200, headers: { "Content-Type": "text/html" } })
      : jsonResponse(kind === "missing acknowledgement" ? {} : { ok: false });
    vi.stubGlobal("fetch", vi.fn(async () => payload));
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    await expect(clearAuthStorage()).resolves.toBe("unconfirmed");
    expect(local.getItem("paws.auth.token")).toBeNull();
  });

  it("does not send a whitespace bearer that can fall back to another cookie", async () => {
    const local = makeStorage({ "paws.auth.token": "   ", "paws.auth.sessionGeneration": "original" });
    stubWindow(local);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    await expect(clearAuthStorage()).resolves.toBe("unconfirmed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not send a cookie-only logout without a known bearer", async () => {
    stubWindow(makeStorage());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    await expect(clearAuthStorage()).resolves.toBe("unconfirmed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the stored bearer token before clearing local credentials", async () => {
    const local = makeStorage({ "paws.auth.token": "the-current-token" });
    stubWindow(local);
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    expect(await clearAuthStorage()).toBe("confirmed");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/logout");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer the-current-token");
    expect(local.getItem("paws.auth.token")).toBeNull();
  });
});

describe("superseded silent resume", () => {
  it("does not silently log in after a later explicit sign-out", async () => {
    const local = makeStorage({ "paws.auth.token": "old-token", "paws.auth.account": JSON.stringify(ACCOUNT) });
    stubWindow(local);
    const fetchMock = vi.fn(async () => jsonResponse({ error: "expired" }, 401));
    vi.stubGlobal("fetch", fetchMock);
    const { LoginOverlay, markAuthSessionChanged } = await import("../../src/ui/LoginOverlay.ts");
    const overlay = new LoginOverlay();
    expect(await overlay.checkExistingSession()).toBeNull();
    expect(overlay.lastCheckOutcome).toBe("expired");
    markAuthSessionChanged(); // simulate a later explicit, coordinated sign-out
    expect(await overlay.trySilentResume()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("superseded login", () => {
  it("does not restore a dev login after a fallback sign-out changes its generation", async () => {
    const local = makeStorage();
    stubWindow(local);
    window.location.search = "?dev-login=1";
    let release!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }))
      .mockImplementationOnce(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { LoginOverlay } = await import("../../src/ui/LoginOverlay.ts");
    const pending = new LoginOverlay().openLogin();
    local.setItem("paws.auth.sessionGeneration", "later-signout");
    release(jsonResponse({ token: "orphaned-token", account: ACCOUNT, characters: [] }));
    await pending;
    expect(local.getItem("paws.auth.token")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/logout");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer orphaned-token");
  });
});

describe("coordination and logout failures", () => {
  it("warns when a queued sign-out is superseded without touching the replacement session", async () => {
    const local = makeStorage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "generation-a" });
    stubWindow(local);
    installQueuedLocks();
    const alert = vi.fn();
    Object.assign(window, { alert });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { withAuthSessionLock } = await import("../../src/net/authCoordination.ts");
    const { signOutWithWarning } = await import("../../src/ui/LoginOverlay.ts");
    let release!: () => void;
    let locked!: () => void;
    const started = new Promise<void>((resolve) => { locked = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const holder = withAuthSessionLock(async () => {
      locked();
      await gate;
      local.setItem("paws.auth.token", "token-b");
      local.setItem("paws.auth.sessionGeneration", "generation-b");
    });
    await started;
    const signOut = signOutWithWarning();
    release();
    await holder;
    await expect(signOut).resolves.toBe(false);
    expect(alert).toHaveBeenCalledOnce();
    expect(alert.mock.calls[0]?.[0]).toMatch(/server session may still be valid/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(local.getItem("paws.auth.token")).toBe("token-b");
    expect(local.getItem("paws.auth.sessionGeneration")).toBe("generation-b");
  });

  it("warns when the sign-out lock is unavailable without touching credentials", async () => {
    const local = makeStorage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "generation-a" });
    stubWindow(local);
    vi.stubGlobal("navigator", {});
    const alert = vi.fn();
    Object.assign(window, { alert });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { signOutWithWarning } = await import("../../src/ui/LoginOverlay.ts");
    await expect(signOutWithWarning()).resolves.toBe(false);
    expect(alert).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(local.getItem("paws.auth.token")).toBe("token-a");
    expect(local.getItem("paws.auth.sessionGeneration")).toBe("generation-a");
  });

  it("blocks authentication without cross-tab locks rather than fetching", async () => {
    stubWindow(makeStorage({ "paws.auth.token": "token" }));
    vi.stubGlobal("navigator", {});
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    await expect(refreshSessionToken()).rejects.toThrow("coordinate secure sign-in");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed if the shared token cannot be read instead of using a legacy token", async () => {
    const local = makeStorage({ "paws.auth.token": "shared-token", "paws.auth.sessionGeneration": "shared-generation" });
    const getItem = local.getItem.bind(local);
    local.getItem = (key) => {
      if (key === "paws.auth.token") throw new Error("storage read failed");
      return getItem(key);
    };
    stubWindow(local, makeStorage({ "paws.auth.token": "legacy-token" }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    await expect(clearAuthStorage()).resolves.toBe("coordination_failed");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getItem("paws.auth.token")).toBe("shared-token");
  });

  it("does not clear shared credentials when the auth lock is unavailable", async () => {
    const local = makeStorage({ "paws.auth.token": "token", "paws.auth.sessionGeneration": "original" });
    stubWindow(local);
    vi.stubGlobal("navigator", {});
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    await expect(clearAuthStorage()).resolves.toBe("coordination_failed");
    expect(local.getItem("paws.auth.token")).toBe("token");
    expect(local.getItem("paws.auth.sessionGeneration")).toBe("original");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks authentication when shared storage is not writable", async () => {
    const local = makeStorage({ "paws.auth.token": "token" });
    local.setItem = () => { throw new Error("quota exceeded"); };
    stubWindow(local);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    await expect(refreshSessionToken()).rejects.toThrow("shared storage");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("waits for logout, then reports failure and clears local credentials", async () => {
    const local = makeStorage({ "paws.auth.token": "token" });
    stubWindow(local);
    let reject!: (error: Error) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((_resolve, fail) => { reject = fail; })));
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    const pending = clearAuthStorage();
    expect(local.getItem("paws.auth.token")).toBe("token");
    reject(new Error("offline"));
    await expect(pending).resolves.toBe("unconfirmed");
    expect(local.getItem("paws.auth.token")).toBeNull();
    expect(local.getItem("paws.auth.sessionGeneration")).not.toBeNull();
  });

  it("reports failure if the sign-out generation cannot be stored", async () => {
    const local = makeStorage({ "paws.auth.token": "token" });
    const original = local.setItem.bind(local);
    local.setItem = (key, value) => {
      if (key === "paws.auth.sessionGeneration") throw new Error("quota");
      original(key, value);
    };
    stubWindow(local);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ ok: true })));
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    await expect(clearAuthStorage()).resolves.toBe("local_failed");
    expect(local.getItem("paws.auth.token")).toBeNull();
  });
});

describe("scheduling", () => {
  it("reschedules a losing refresh when another tab has stored a newer token", async () => {
    vi.useFakeTimers();
    const oldToken = jwt({ exp: Math.floor(Date.now() / 1000) + 120 });
    const local = makeStorage({ "paws.auth.token": oldToken });
    stubWindow(local);
    let release!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }))
      .mockImplementation(() => Promise.resolve(jsonResponse({ error: "REJECTED" }, 401)));
    vi.stubGlobal("fetch", fetchMock);
    const mod = await import("../../src/net/sessionRefresh.ts");
    mod.startSessionRefresh();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const successor = jwt({ exp: Math.floor(Date.now() / 1000) + 600 });
    local.setItem("paws.auth.token", successor);
    release(jsonResponse({ error: "SESSION_REVOKED" }, 401));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(301_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    mod.stopSessionRefresh();
  });

  it("renews automatically without reloading, and stops on sign-out teardown", async () => {
    vi.useFakeTimers();
    const token = jwt({ exp: Math.floor(Date.now() / 1000) + 120 });
    stubWindow(makeStorage({ "paws.auth.token": token }));
    const renewed = jwt({ exp: Math.floor(Date.now() / 1000) + 86_400 });
    const fetchMock = vi.fn(async () =>
      jsonResponse({ token: renewed, account: ACCOUNT, characters: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("../../src/net/sessionRefresh.ts");
    mod.startSessionRefresh();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    mod.stopSessionRefresh();
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

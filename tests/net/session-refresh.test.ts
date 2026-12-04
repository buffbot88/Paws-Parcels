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
    location: { href: "http://localhost/game", origin: "http://localhost" },
    addEventListener: () => {},
  });
  vi.stubGlobal("document", { getElementById: () => null, addEventListener: () => {}, visibilityState: "visible" });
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

  it("throws on transport failure so the scheduler can back off", async () => {
    stubWindow(makeStorage({ "paws.auth.token": jwt({ exp: 1_700_000_000 }) }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    const { refreshSessionToken } = await import("../../src/net/sessionRefresh.ts");
    await expect(refreshSessionToken()).rejects.toThrow("offline");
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
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const { LoginOverlay } = await import("../../src/ui/LoginOverlay.ts");
    const pending = new LoginOverlay().checkExistingSession();
    local.setItem("paws.auth.sessionGeneration", "replacement-generation");
    local.setItem("paws.auth.token", "replacement-token");
    release(jsonResponse({ account: ACCOUNT, characters: [] }, status));
    await expect(pending).resolves.toBeNull();
    expect(local.getItem("paws.auth.token")).toBe("replacement-token");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("admin authentication", () => {
  it("sends the raw shared bearer token rather than relying on a possibly stale cookie", async () => {
    const local = makeStorage({ "paws.auth.token": "header.payload.signature" });
    stubWindow(local);
    const fetchMock = vi.fn(async () => jsonResponse({ tier: "admin" }));
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    await api.get("/api/admin/tier");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer header.payload.signature");
  });
});

describe("logout", () => {
  it("marks admin local sign-out so old tab credentials cannot resurrect", async () => {
    const local = makeStorage({ "paws.auth.token": "current-token" });
    const session = makeStorage({ "paws.auth.token": "legacy-token" });
    stubWindow(local, session);
    const { clearSession } = await import("../../src/admin/api.ts");
    const { readAuthToken } = await import("../../src/ui/LoginOverlay.ts");
    clearSession();
    expect(readAuthToken()).toBeNull();
    expect(local.getItem("paws.auth.sessionGeneration")).not.toBeNull();
  });

  it("sends the stored bearer token before clearing local credentials", async () => {
    const local = makeStorage({ "paws.auth.token": "the-current-token" });
    stubWindow(local);
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { clearAuthStorage } = await import("../../src/ui/LoginOverlay.ts");
    clearAuthStorage();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/logout");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer the-current-token");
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

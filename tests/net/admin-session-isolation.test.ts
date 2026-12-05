import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function storage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  } as Storage;
}

function setup(local: Storage): void {
  vi.stubGlobal("window", { localStorage: local, sessionStorage: storage() });
  vi.stubGlobal("document", { cookie: "" });
  let tail: Promise<unknown> = Promise.resolve();
  vi.stubGlobal("navigator", { locks: {
    request: (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
      const next = tail.then(callback);
      tail = next.catch(() => undefined);
      return next;
    },
  } });
}

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function identity(init: RequestInit, accountId = 1, sessionId = "family-a"): Response {
  return response({ tier: "admin", accountId, sessionId, identityNonce: (init.headers as Record<string, string>)["X-Admin-Identity-Nonce"] });
}

beforeEach(() => { vi.resetModules(); vi.unstubAllGlobals(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("admin panel session isolation", () => {
  it("does not act under account B after binding to account A during B's pending login", async () => {
    // The existing callback reuses its pending attempt generation on commit.
    const local = storage({ "paws.auth.token": "account-a-token", "paws.auth.sessionGeneration": "pending-attempt-b" });
    setup(local);
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const bearer = (init.headers as Record<string, string>).Authorization;
      return bearer === "Bearer account-a-token" ? identity(init) : identity(init, 2, "family-b");
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    await api.get("/api/admin/tier");
    local.setItem("paws.auth.token", "account-b-token");
    // Session generation remains pending-attempt-b across this replacement.
    await expect(api.get("/api/admin/overview")).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/admin/tier", "/api/admin/tier"]);
  });

  it("rejects an old cached identity even if it is returned for a replacement bearer", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "pending-b" });
    setup(local);
    let oldNonce = "";
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.cache).toBe("no-store");
      const nonce = (init.headers as Record<string, string>)["X-Admin-Identity-Nonce"];
      if (oldNonce === "") oldNonce = nonce;
      return response({ tier: "admin", accountId: 1, sessionId: "family-a", identityNonce: oldNonce });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    await api.get("/api/admin/tier");
    local.setItem("paws.auth.token", "token-b");
    await expect(api.post("/api/admin/players/1/kick", {})).rejects.toMatchObject({ code: "IDENTITY_UNAVAILABLE" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("allows unrelated dashboard reads to run concurrently", async () => {
    const local = storage({ "paws.auth.token": "account-a-token", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    let release!: (response: Response) => void;
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => { started = resolve; });
    const fetchMock = vi.fn((url: string, init: RequestInit) => {
      if (url === "/api/admin/tier") return Promise.resolve(identity(init));
      if (url === "/api/admin/overview") { started(); return new Promise<Response>((resolve) => { release = resolve; }); }
      return Promise.resolve(response({ status: "ok" }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    const first = api.get("/api/admin/overview");
    const second = api.get("/api/admin/health");
    await firstStarted;
    // Give an immediately dispatchable second request an event-loop turn.
    await new Promise((resolve) => setTimeout(resolve, 0));
    try { expect(fetchMock.mock.calls.map(([url]) => url)).toContain("/api/admin/health"); }
    finally {
      release(response({ status: "ok" }));
      await Promise.allSettled([first, second]);
    }
  });

  it("accepts a refreshed token only when the server verifies the same account and family", async () => {
    const local = storage({ "paws.auth.token": "token-1", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => url === "/api/admin/tier" ? identity(init) : response({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    await api.get("/api/admin/tier");
    local.setItem("paws.auth.token", "token-2");
    await expect(api.get("/api/admin/overview")).resolves.toEqual({ ok: true });
  });

  it("fails closed when the server does not provide verified identity", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    const fetchMock = vi.fn(async (_url: string) => response({ tier: "admin" }));
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    await expect(api.post("/api/admin/players/1/kick", {})).rejects.toMatchObject({ code: "IDENTITY_UNAVAILABLE" });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/admin/tier"]);
  });

  it("discards an identity response when a different login arrives during verification", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "pending-b" });
    setup(local);
    let release!: (res: Response) => void;
    let started!: () => void;
    const began = new Promise<void>((resolve) => { started = resolve; });
    const fetchMock = vi.fn(() => { started(); return new Promise<Response>((resolve) => { release = resolve; }); });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    const pending = api.get("/api/admin/overview");
    await began;
    local.setItem("paws.auth.token", "token-b");
    release(response({ tier: "admin", accountId: 1, sessionId: "family-a" }));
    await expect(pending).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not dispatch a mutation if the bearer changes during CSRF bootstrap", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "pending-b" });
    setup(local);
    let release!: (res: Response) => void;
    let started!: () => void;
    const began = new Promise<void>((resolve) => { started = resolve; });
    let tierCalls = 0;
    const fetchMock = vi.fn((url: string, init: RequestInit) => {
      if (url === "/api/admin/tier" && ++tierCalls === 2) {
        started();
        return new Promise<Response>((resolve) => { release = resolve; });
      }
      return Promise.resolve(identity(init));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    const pending = api.post("/api/admin/players/1/kick", {});
    await began;
    local.setItem("paws.auth.token", "token-b");
    release(response({ tier: "admin", accountId: 1, sessionId: "family-a" }));
    await expect(pending).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/admin/tier", "/api/admin/tier"]);
  });

  it("warns that a dispatched mutation may have succeeded if the session changes", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "pending-b" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    let release!: (res: Response) => void;
    let started!: () => void;
    const began = new Promise<void>((resolve) => { started = resolve; });
    const fetchMock = vi.fn((url: string, init: RequestInit) => {
      if (url === "/api/admin/tier") return Promise.resolve(identity(init));
      started();
      return new Promise<Response>((resolve) => { release = resolve; });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    const pending = api.post("/api/admin/players/1/kick", {});
    await began;
    local.setItem("paws.auth.token", "token-b");
    release(response({ ok: true }));
    await expect(pending).rejects.toMatchObject({ code: "SESSION_CHANGED", message: expect.stringContaining("may have succeeded") });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/admin/tier", "/api/admin/players/1/kick"]);
  });

  it("discards a read issued before an admin mutation finishes", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    let release!: (res: Response) => void;
    let started!: () => void;
    const began = new Promise<void>((resolve) => { started = resolve; });
    const fetchMock = vi.fn((url: string, init: RequestInit) => {
      if (url === "/api/admin/tier") return Promise.resolve(identity(init));
      if (url === "/api/admin/players/1") {
        started();
        return new Promise<Response>((resolve) => { release = resolve; });
      }
      return Promise.resolve(response({ ok: true }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    const oldRead = api.get("/api/admin/players/1");
    await began;
    await api.post("/api/admin/players/1/status", { status: "suspended" });
    release(response({ player: { status: "active" } }));
    await expect(oldRead).rejects.toMatchObject({ code: "STALE_READ" });
  });

  it("discards a read started during a mutation that later has an uncertain result", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    let releaseMutation!: () => void;
    let mutationStarted!: () => void;
    let releaseRead!: (res: Response) => void;
    let readStarted!: () => void;
    const mutationBegan = new Promise<void>((resolve) => { mutationStarted = resolve; });
    const readBegan = new Promise<void>((resolve) => { readStarted = resolve; });
    const mutationGate = new Promise<void>((resolve) => { releaseMutation = resolve; });
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === "/api/admin/tier") return identity(init);
      if (url === "/api/admin/players/1/status") { mutationStarted(); await mutationGate; throw new Error("connection lost"); }
      readStarted();
      return await new Promise<Response>((resolve) => { releaseRead = resolve; });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    const mutation = api.post("/api/admin/players/1/status", {});
    const mutationResult = expect(mutation).rejects.toMatchObject({ code: "ACTION_UNCONFIRMED" });
    await mutationBegan;
    const read = api.get("/api/admin/players/1");
    await readBegan;
    releaseMutation();
    await mutationResult;
    releaseRead(response({ player: { status: "active" } }));
    await expect(read).rejects.toMatchObject({ code: "STALE_READ" });
  });

  it("does not publish a read while a mutation remains in flight", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    let releaseMutation!: (res: Response) => void;
    let mutationStarted!: () => void;
    const mutationBegan = new Promise<void>((resolve) => { mutationStarted = resolve; });
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => {
      if (url === "/api/admin/tier") return Promise.resolve(identity(init));
      if (url === "/api/admin/players/1/status") {
        mutationStarted();
        return new Promise<Response>((resolve) => { releaseMutation = resolve; });
      }
      return Promise.resolve(response({ player: { status: "active" } }));
    }));
    const { api } = await import("../../src/admin/api.ts");
    const mutation = api.post("/api/admin/players/1/status", {});
    await mutationBegan;
    try {
      await expect(api.get("/api/admin/players/1")).rejects.toMatchObject({ code: "STALE_READ" });
    } finally {
      releaseMutation(response({ ok: true }));
      await mutation;
    }
  });

  it("accepts the distinct valid step-up acknowledgement", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => url === "/api/admin/tier"
      ? identity(init) : response({ token: "step-up-token", expiresAt: 9999999999999, ttlSeconds: 60 })));
    const { api } = await import("../../src/admin/api.ts");
    await expect(api.stepUp("test action")).resolves.toMatchObject({ token: "step-up-token" });
  });

  it("does not claim item creation succeeded when its required item is missing", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => url === "/api/admin/tier"
      ? identity(init) : response({ ok: true })));
    const { api } = await import("../../src/admin/api.ts");
    await expect(api.post("/api/admin/items", {})).rejects.toMatchObject({ code: "ACTION_UNCONFIRMED" });
  });

  it("rejects a successful item update that identifies a different item", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => url === "/api/admin/tier"
      ? identity(init) : response({ ok: true, item: { id: 2, name: "Wrong item" } })));
    const { api } = await import("../../src/admin/api.ts");
    await expect(api.put("/api/admin/items/1", {})).rejects.toMatchObject({ code: "ACTION_UNCONFIRMED" });
  });

  it("rejects a mismatched item response for a noncanonical numeric ID", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => url === "/api/admin/tier"
      ? identity(init) : response({ ok: true, item: { id: 2, name: "Wrong item" } })));
    const { api } = await import("../../src/admin/api.ts");
    await expect(api.put("/api/admin/items/1e0", {})).rejects.toMatchObject({ code: "ACTION_UNCONFIRMED" });
  });

  it("accepts the server-confirmed item for a URL-encoded numeric ID", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => url === "/api/admin/tier"
      ? identity(init) : response({ ok: true, item: { id: 1, name: "Correct item" } })));
    const { api } = await import("../../src/admin/api.ts");
    await expect(api.put("/api/admin/items/%31", {})).resolves.toMatchObject({ item: { id: 1 } });
  });

  it("accepts an item acknowledgement with the fields required by the editor", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => url === "/api/admin/tier"
      ? identity(init) : response({ ok: true, item: { id: 1, name: "Test item" } })));
    const { api } = await import("../../src/admin/api.ts");
    await expect(api.post("/api/admin/items", {})).resolves.toMatchObject({ item: { id: 1, name: "Test item" } });
  });

  it("does not cache account-specific admin reads", async () => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.cache).toBe("no-store");
      return url === "/api/admin/tier" ? identity(init) : response({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    await api.get("/api/admin/overview");
  });

  it.each(["network failure", "unreadable success", "server error", "null success", "missing acknowledgement"])("warns that an action may have succeeded after %s", async (failure) => {
    const local = storage({ "paws.auth.token": "token-a", "paws.auth.sessionGeneration": "session-a" });
    setup(local);
    vi.stubGlobal("document", { cookie: "paws_csrf=test" });
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === "/api/admin/tier") return identity(init);
      if (failure === "network failure") throw new Error("connection lost");
      if (failure === "unreadable success") return new Response("not json", { status: 200 });
      if (failure === "null success") return response(null);
      if (failure === "missing acknowledgement") return response({});
      return new Response("failure", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("../../src/admin/api.ts");
    await expect(api.post("/api/admin/players/1/kick", {})).rejects.toMatchObject({
      code: "ACTION_UNCONFIRMED", message: expect.stringContaining("may have succeeded"),
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/admin/tier", "/api/admin/players/1/kick"]);
  });
});

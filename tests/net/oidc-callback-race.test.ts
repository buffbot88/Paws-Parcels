import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function storage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  } as Storage;
}

function callbackSource(): string {
  const html = readFileSync("public/oidc-callback.html", "utf8");
  const match = html.match(/<script>\s*([\s\S]*?)\s*<\/script>/);
  if (!match?.[1]) throw new Error("OIDC callback script missing");
  return match[1];
}

describe("OIDC attempt consumption", () => {
  it("does not exchange the same attempt from two cloned callback tabs", async () => {
    const shared = storage({ "paws.auth.sessionGeneration": "attempt-one" });
    const cloned = {
      "paws.oidc.state": "state-one",
      "paws.oidc.verifier": "verifier-one",
      "paws.oidc.generation": "attempt-one",
    };
    let tail: Promise<unknown> = Promise.resolve();
    const locks = {
      request: (_name: string, _options: unknown, operation: () => Promise<unknown>) => {
        const next = tail.then(operation);
        tail = next.catch(() => undefined);
        return next;
      },
    };
    let release!: () => void;
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => { firstStarted = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let exchanges = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("client-config.txt")) return new Response("{}", { status: 200 });
      if (url.includes("/api/auth/oidc/callback")) {
        exchanges += 1;
        if (exchanges === 1) { firstStarted(); await gate; }
        return new Response(JSON.stringify({ token: `token-${exchanges}`, account: { id: 7 }, characters: [] }), { status: 200 });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const runTab = () => {
      const title = { textContent: "" };
      const detail = { textContent: "", innerHTML: "" };
      const spinner = { style: { display: "" } };
      const document = {
        getElementById: (id: string) => id === "title" ? title : detail,
        querySelector: () => spinner,
      };
      const window = {
        location: { search: "?code=code-one&state=state-one", origin: "http://localhost", replace: vi.fn() },
        crypto: { randomUUID: () => "unused-id" },
      };
      runInNewContext(callbackSource(), {
        window, document, navigator: { locks }, localStorage: shared,
        sessionStorage: storage(cloned), URL, URLSearchParams, AbortController, AbortSignal,
        setTimeout, clearTimeout, fetch: fetchMock,
      });
    };
    runTab();
    runTab();
    await started;
    release();
    await tail;
    expect(exchanges).toBe(1);
    expect(shared.getItem("paws.auth.token")).toBe("token-1");
  });

  it("does not exchange a cloned attempt again after a lost response", async () => {
    const shared = storage({ "paws.auth.sessionGeneration": "attempt-one" });
    const cloned = {
      "paws.oidc.state": "state-one",
      "paws.oidc.verifier": "verifier-one",
      "paws.oidc.generation": "attempt-one",
    };
    let tail: Promise<unknown> = Promise.resolve();
    const locks = {
      request: (_name: string, _options: unknown, operation: () => Promise<unknown>) => {
        const next = tail.then(operation);
        tail = next.catch(() => undefined);
        return next;
      },
    };
    let exchanges = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("client-config.txt")) return new Response("{}", { status: 200 });
      if (url.includes("/api/auth/oidc/callback")) {
        exchanges += 1;
        throw new Error("response lost");
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const runTab = () => {
      const title = { textContent: "" };
      const detail = { textContent: "", innerHTML: "" };
      const spinner = { style: { display: "" } };
      runInNewContext(callbackSource(), {
        window: { location: { search: "?code=code-one&state=state-one", origin: "http://localhost", replace: vi.fn() } },
        document: { getElementById: (id: string) => id === "title" ? title : detail, querySelector: () => spinner },
        navigator: { locks }, localStorage: shared, sessionStorage: storage(cloned), URL, URLSearchParams,
        AbortController, AbortSignal, setTimeout, clearTimeout, fetch: fetchMock,
      });
    };
    runTab();
    runTab();
    await tail;
    expect(exchanges).toBe(1);
    expect(shared.getItem("paws.auth.token")).toBeNull();
  });

  it("does not exchange when the attempt claim cannot be persisted", async () => {
    const shared = storage({ "paws.auth.sessionGeneration": "attempt-one" });
    const setItem = shared.setItem.bind(shared);
    shared.setItem = (key, value) => {
      if (key === "paws.oidc.consumedGeneration") return;
      setItem(key, value);
    };
    const fetchMock = vi.fn();
    const title = { textContent: "" };
    const detail = { textContent: "", innerHTML: "" };
    const spinner = { style: { display: "" } };
    let pending: Promise<unknown> = Promise.resolve();
    const locks = {
      request: (_name: string, _options: unknown, operation: () => Promise<unknown>) => {
        pending = operation();
        return pending;
      },
    };
    runInNewContext(callbackSource(), {
      window: { location: { search: "?code=code-one&state=state-one", origin: "http://localhost", replace: vi.fn() } },
      document: { getElementById: (id: string) => id === "title" ? title : detail, querySelector: () => spinner },
      navigator: { locks }, localStorage: shared,
      sessionStorage: storage({ "paws.oidc.state": "state-one", "paws.oidc.verifier": "verifier-one", "paws.oidc.generation": "attempt-one" }),
      URL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout, fetch: fetchMock,
    });
    await pending;
    expect(fetchMock).not.toHaveBeenCalled();
    expect(title.textContent).toBe("Sign-in didn't complete");
  });

  it("allows a fresh attempt after a previously consumed generation", async () => {
    const shared = storage({ "paws.auth.sessionGeneration": "attempt-two", "paws.oidc.consumedGeneration": "attempt-one" });
    const fetchMock = vi.fn(async (url: string) => url.includes("client-config.txt")
      ? new Response("{}", { status: 200 })
      : new Response(JSON.stringify({ token: "new-token", account: { id: 7 }, characters: [] }), { status: 200 }));
    const title = { textContent: "" };
    const detail = { textContent: "", innerHTML: "" };
    const spinner = { style: { display: "" } };
    let pending: Promise<unknown> = Promise.resolve();
    const locks = {
      request: (_name: string, _options: unknown, operation: () => Promise<unknown>) => {
        pending = operation();
        return pending;
      },
    };
    runInNewContext(callbackSource(), {
      window: { location: { search: "?code=code-two&state=state-two", origin: "http://localhost", replace: vi.fn() } },
      document: { getElementById: (id: string) => id === "title" ? title : detail, querySelector: () => spinner },
      navigator: { locks }, localStorage: shared,
      sessionStorage: storage({ "paws.oidc.state": "state-two", "paws.oidc.verifier": "verifier-two", "paws.oidc.generation": "attempt-two" }),
      URL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout, fetch: fetchMock,
    });
    await pending;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(shared.getItem("paws.oidc.consumedGeneration")).toBe("attempt-two");
    expect(shared.getItem("paws.auth.token")).toBe("new-token");
  });
});

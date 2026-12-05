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
  vi.stubGlobal("window", { localStorage: local });
  let tail: Promise<unknown> = Promise.resolve();
  vi.stubGlobal("navigator", { locks: {
    request: (_name: string, _options: unknown, callback: () => unknown) => {
      const next = tail.then(callback);
      tail = next.catch(() => undefined);
      return next;
    },
  } });
}

beforeEach(() => { vi.resetModules(); vi.unstubAllGlobals(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("explicit authentication intent record", () => {
  it("orders login and logout independently of automatic session changes", async () => {
    const local = storage();
    setup(local);
    const mod = await import("../../src/net/authIntent.ts");
    const [login, logout] = await Promise.all([
      mod.registerNewAuthIntent("login", "session-a"),
      mod.registerNewAuthIntent("logout", "session-a"),
    ]);
    expect(login.sequence).toBe(1);
    expect(login.logoutFence).toBeTruthy();
    expect(logout.sequence).toBe(2);
    expect(logout.logoutFence).not.toBe(login.logoutFence);
    expect(mod.readAuthIntent()?.latest).toEqual(logout);
    expect(local.getItem("paws.auth.token")).toBeNull();
  });

  it("does not turn a retry into a second logout after a newer login", async () => {
    setup(storage());
    const mod = await import("../../src/net/authIntent.ts");
    const first = await mod.registerNewAuthIntent("logout", "session-a");
    const login = await mod.registerNewAuthIntent("login", "session-a");
    expect(await mod.findAuthIntentReceipt(first.id)).toEqual(first);
    expect(mod.readAuthIntent()?.latest).toEqual(login);
    expect(mod.readAuthIntent()?.sequence).toBe(2);
  });

  it("records an uncertain sent request without blindly sending it again", async () => {
    setup(storage());
    const mod = await import("../../src/net/authIntent.ts");
    const receipt = await mod.registerNewAuthIntent("logout", "session-a");
    expect((await mod.markAuthIntentSending(receipt.id)).status).toBe("sending");
    await expect(mod.markAuthIntentSending(receipt.id)).rejects.toThrow("outcome is unknown");
    const completed = await mod.completeAuthIntent(receipt.id, "unconfirmed");
    expect(completed).toMatchObject({ status: "completed", outcome: "unconfirmed" });
    expect(await mod.markAuthIntentSending(receipt.id)).toEqual(completed);
    await expect(mod.completeAuthIntent(receipt.id, "confirmed")).rejects.toThrow("already been recorded");
  });

  it("does not mark an unsent request confirmed or hide a sent request as superseded", async () => {
    setup(storage());
    const mod = await import("../../src/net/authIntent.ts");
    const receipt = await mod.registerNewAuthIntent("logout", "session-a");
    await expect(mod.completeAuthIntent(receipt.id, "confirmed")).rejects.toThrow("not marked as sent");
    await mod.markAuthIntentSending(receipt.id);
    await expect(mod.completeAuthIntent(receipt.id, "superseded")).rejects.toThrow("may still have taken effect");
  });

  it("does not claim an older logout after a newer login intent", async () => {
    setup(storage());
    const mod = await import("../../src/net/authIntent.ts");
    const logout = await mod.registerNewAuthIntent("logout", "session-a");
    await mod.registerNewAuthIntent("login", "session-a");
    const result = await mod.markAuthIntentSending(logout.id);
    expect(result).toMatchObject({ status: "completed", outcome: "superseded" });
  });

  it("rejects invalid runtime outcomes without corrupting the record", async () => {
    const local = storage();
    setup(local);
    const mod = await import("../../src/net/authIntent.ts");
    const receipt = await mod.registerNewAuthIntent("logout", "session-a");
    await mod.markAuthIntentSending(receipt.id);
    const before = local.getItem(mod.AUTH_INTENT_KEY);
    await expect(mod.completeAuthIntent(receipt.id, "bogus" as never)).rejects.toThrow();
    expect(local.getItem(mod.AUTH_INTENT_KEY)).toBe(before);
  });

  it("does not prune a receipt whose request may still be in flight", async () => {
    setup(storage());
    const mod = await import("../../src/net/authIntent.ts");
    const first = await mod.registerNewAuthIntent("logout", "session-a");
    await mod.markAuthIntentSending(first.id);
    for (let i = 1; i < 128; i++) {
      const receipt = await mod.registerNewAuthIntent("login", null);
      await mod.completeAuthIntent(receipt.id, "superseded");
    }
    await expect(mod.registerNewAuthIntent("login", null)).rejects.toThrow("history is full");
    expect(await mod.findAuthIntentReceipt(first.id)).toMatchObject({ status: "sending" });
  });

  it("rejects a truncated record that could not arise from bounded pruning", async () => {
    const local = storage();
    setup(local);
    const mod = await import("../../src/net/authIntent.ts");
    for (let i = 0; i < 5; i++) await mod.registerNewAuthIntent("login", null);
    const record = JSON.parse(local.getItem(mod.AUTH_INTENT_KEY)!) as NonNullable<ReturnType<typeof mod.readAuthIntent>>;
    record.receipts = record.receipts.slice(-1);
    const broken = JSON.stringify(record);
    local.setItem(mod.AUTH_INTENT_KEY, broken);
    await expect(mod.registerNewAuthIntent("login", null)).rejects.toThrow("invalid");
    expect(local.getItem(mod.AUTH_INTENT_KEY)).toBe(broken);
  });

  it("does not create an unknown or pruned retry", async () => {
    setup(storage());
    const mod = await import("../../src/net/authIntent.ts");
    const first = await mod.registerNewAuthIntent("login", null);
    await mod.completeAuthIntent(first.id, "superseded");
    for (let i = 1; i < 130; i++) {
      const receipt = await mod.registerNewAuthIntent("login", null);
      await mod.completeAuthIntent(receipt.id, "superseded");
    }
    expect(await mod.findAuthIntentReceipt(first.id)).toBeNull();
    await expect(mod.markAuthIntentSending(first.id)).rejects.toThrow("unknown or expired");
    expect(mod.readAuthIntent()?.sequence).toBe(130);
    expect(mod.readAuthIntent()?.receipts).toHaveLength(128);
  });

  it("fails closed when locks or writable storage are unavailable", async () => {
    const local = storage();
    setup(local);
    vi.stubGlobal("navigator", {});
    const mod = await import("../../src/net/authIntent.ts");
    await expect(mod.registerNewAuthIntent("logout", null)).rejects.toThrow("coordinate");
    expect(local.getItem(mod.AUTH_INTENT_KEY)).toBeNull();
    setup(local);
    local.setItem = () => { throw new Error("quota"); };
    await expect(mod.registerNewAuthIntent("logout", null)).rejects.toThrow("could not be confirmed");
    expect(local.getItem(mod.AUTH_INTENT_KEY)).toBeNull();
  });

  it("returns the original operation ID if a post-write read fails", async () => {
    const local = storage();
    setup(local);
    const originalGet = local.getItem.bind(local);
    const originalSet = local.setItem.bind(local);
    let failReadback = false;
    local.setItem = (key, value) => { originalSet(key, value); failReadback = true; };
    local.getItem = (key) => {
      if (failReadback) { failReadback = false; throw new Error("read failure"); }
      return originalGet(key);
    };
    const mod = await import("../../src/net/authIntent.ts");
    const error = await mod.registerNewAuthIntent("logout", "session-a").catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(mod.AuthIntentIndeterminate);
    const id = (error as InstanceType<typeof mod.AuthIntentIndeterminate>).operationId;
    expect(await mod.findAuthIntentReceipt(id)).toMatchObject({ id, kind: "logout", sequence: 1 });
    expect(mod.readAuthIntent()?.sequence).toBe(1);
  });

  it("rejects an impossible retained fence history without replacing it", async () => {
    const local = storage();
    setup(local);
    const mod = await import("../../src/net/authIntent.ts");
    await mod.registerNewAuthIntent("login", null);
    await mod.registerNewAuthIntent("logout", null);
    const value = JSON.parse(local.getItem(mod.AUTH_INTENT_KEY)!) as NonNullable<ReturnType<typeof mod.readAuthIntent>>;
    value.receipts[1]!.logoutFence = value.receipts[0]!.logoutFence;
    value.logoutFence = value.receipts[1]!.logoutFence;
    value.latest = value.receipts[1]!;
    const corrupt = JSON.stringify(value);
    local.setItem(mod.AUTH_INTENT_KEY, corrupt);
    await expect(mod.registerNewAuthIntent("login", null)).rejects.toThrow("invalid");
    expect(local.getItem(mod.AUTH_INTENT_KEY)).toBe(corrupt);
  });

  it("does not overwrite an invalid persisted intent record", async () => {
    const local = storage({ "paws.auth.intent.v1": "{invalid" });
    setup(local);
    const mod = await import("../../src/net/authIntent.ts");
    await expect(mod.registerNewAuthIntent("login", null)).rejects.toThrow("invalid");
    expect(local.getItem(mod.AUTH_INTENT_KEY)).toBe("{invalid");
  });
});

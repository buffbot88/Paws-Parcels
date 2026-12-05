import { test, expect, type Page, type Route } from "@playwright/test";

/**
 * List responses can arrive out of order even when they were requested in
 * order. These are browser-only regressions: all admin APIs are mocked and no
 * real account, game server, or administrator action is needed.
 */
async function installAdminFixture(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("paws.auth.token", "isolated-admin-token");
    localStorage.setItem("paws.auth.sessionGeneration", "isolated-admin-generation");
  });
  await page.route("**/api/admin/tier", async (route) => {
    await route.fulfill({ json: {
      tier: "developer", role: "Developer", username: "test", displayName: "Test",
      accountId: 1, sessionId: "test-family",
      identityNonce: route.request().headers()["x-admin-identity-nonce"],
    } });
  });
  await page.route("**/api/admin/overview", async (route) => {
    await route.fulfill({ json: { environment: { nodeEnv: "testing", runningInProduction: false } } });
  });
}

function player(id: number, username: string) {
  return { accountId: id, username, displayName: username, role: "Member", status: "active", createdAt: null, lastLoginAt: null, characters: [] };
}

function item(id: number, name: string) {
  return { id, key: `item-${id}`, name, icon: "item", category: "material", rarity: "common", maxStack: 1, value: 1, source: "content", isDeleted: false, updatedAt: null, updatedBy: "" };
}

async function testOutOfOrder(
  page: Page,
  config: {
    pattern: RegExp;
    hash: string;
    label: string;
    filter: string;
    parameter: string;
    oldName: string;
    newName: string;
    data: (old: boolean) => object;
  },
): Promise<void> {
  await installAdminFixture(page);
  let releaseOld!: () => void;
  let announceOld!: () => void;
  let completeOld!: () => void;
  const waitForOld = new Promise<void>((resolve) => { announceOld = resolve; });
  const oldCompleted = new Promise<void>((resolve) => { completeOld = resolve; });
  const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
  await page.route(config.pattern, async (route: Route) => {
    const old = new URL(route.request().url()).searchParams.get(config.parameter) === null;
    if (old) { announceOld(); await oldGate; }
    try { await route.fulfill({ json: config.data(old) }); }
    finally { if (old) completeOld(); }
  });
  try {
    await page.goto(`/admin.html#/${config.hash}`, { waitUntil: "domcontentloaded" });
    await page.getByLabel(config.label).waitFor({ state: "visible" });
    await waitForOld;
    await page.getByLabel(config.label).selectOption(config.filter);
    await expect(page.getByText(config.newName, { exact: true })).toBeVisible();
    releaseOld();
    await oldCompleted;
    // Let the client process the released response before asserting the view.
    await page.waitForTimeout(500);
    await expect(page.getByText(config.oldName, { exact: true })).toHaveCount(0);
    await expect(page.getByText(config.newName, { exact: true })).toBeVisible();
  } finally {
    releaseOld();
  }
}

test("an open admin profile is cleared after another tab signs out", async ({ page }) => {
  await installAdminFixture(page);
  await page.route("**/api/admin/players/1", (route) => route.fulfill({ json: {
    player: { ...player(1, "Courier"), email: "private@example.test", adminHistory: [] },
  } }));
  await page.route("**/api/admin/zones/status", (route) => route.fulfill({ json: { zones: [] } }));
  await page.goto("/admin.html#/players/1", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await expect(page.getByText("private@example.test", { exact: true })).toBeVisible();
  const other = await page.context().newPage();
  try {
    await other.goto("/client-config.txt", { waitUntil: "domcontentloaded" });
    await other.evaluate(() => localStorage.removeItem("paws.auth.token"));
    await expect(page.getByText("private@example.test", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Access restricted", { exact: true })).toBeVisible();
  } finally {
    await other.close();
  }
});

test("a same-family token rotation re-verifies and restores the admin view", async ({ page }) => {
  await installAdminFixture(page);
  await page.route("**/api/admin/players/1", (route) => route.fulfill({ json: {
    player: { ...player(1, "Courier"), email: "private@example.test", adminHistory: [] },
  } }));
  await page.route("**/api/admin/zones/status", (route) => route.fulfill({ json: { zones: [] } }));
  await page.goto("/admin.html#/players/1", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await expect(page.getByText("private@example.test", { exact: true })).toBeVisible();
  const other = await page.context().newPage();
  try {
    await other.goto("/client-config.txt", { waitUntil: "domcontentloaded" });
    const verification = page.waitForResponse((response) => response.url().endsWith("/api/admin/tier") &&
      response.request().headers().authorization === "Bearer rotated-admin-token");
    await other.evaluate(() => localStorage.setItem("paws.auth.token", "rotated-admin-token"));
    await verification;
    await expect(page.getByText("private@example.test", { exact: true })).toBeVisible();
    await expect(page.getByText("Access restricted", { exact: true })).toHaveCount(0);
  } finally {
    await other.close();
  }
});

test("navigation during a same-family token check keeps the displayed profile and URL aligned", async ({ page }) => {
  await installAdminFixture(page);
  let release!: () => void;
  let announce!: () => void;
  const blocked = new Promise<void>((resolve) => { announce = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/admin/tier", async (route) => {
    if (route.request().headers().authorization === "Bearer rotated-admin-token") { announce(); await gate; }
    await route.fulfill({ json: { tier: "developer", role: "Developer", username: "test", displayName: "Test", accountId: 1, sessionId: "test-family", identityNonce: route.request().headers()["x-admin-identity-nonce"] } });
  });
  await page.route(/\/api\/admin\/players\/[12]$/, (route) => {
    const id = Number(route.request().url().slice(-1));
    return route.fulfill({ json: { player: { ...player(id, `Courier${id}`), email: `${id}@example.test`, adminHistory: [] } } });
  });
  await page.route("**/api/admin/zones/status", (route) => route.fulfill({ json: { zones: [] } }));
  await page.goto("/admin.html#/players/1", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("@Courier1", { exact: false }).first()).toBeVisible();
  const other = await page.context().newPage();
  try {
    await other.goto("/client-config.txt", { waitUntil: "domcontentloaded" });
    await other.evaluate(() => localStorage.setItem("paws.auth.token", "rotated-admin-token"));
    await blocked;
    await page.evaluate(() => { window.location.hash = "#/players/2"; });
    release();
    await expect(page).toHaveURL(/#\/players\/1$/);
    await expect(page.getByText("@Courier1", { exact: false }).first()).toBeVisible();
    await expect(page.getByText("Navigation paused while the session was checked.", { exact: false })).toBeVisible();
  } finally {
    release();
    await other.close();
  }
});

test("a pending navigation before a token change cannot mislabel the displayed player", async ({ page }) => {
  await installAdminFixture(page);
  await page.route("**/api/admin/players/1", (route) => route.fulfill({ json: {
    player: { ...player(1, "Courier1"), email: "1@example.test", adminHistory: [] },
  } }));
  await page.route("**/api/admin/zones/status", (route) => route.fulfill({ json: { zones: [] } }));
  await page.goto("/admin.html#/players/1", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("@Courier1", { exact: false }).first()).toBeVisible();
  const other = await page.context().newPage();
  try {
    await other.goto("/client-config.txt", { waitUntil: "domcontentloaded" });
    // Model a new hash whose queued event has not yet routed the screen.
    await page.evaluate(() => history.replaceState(history.state, "", "#/players/2"));
    const verified = page.waitForResponse((response) => response.url().endsWith("/api/admin/tier") &&
      response.request().headers().authorization === "Bearer rotated-admin-token");
    await other.evaluate(() => localStorage.setItem("paws.auth.token", "rotated-admin-token"));
    await verified;
    await expect(page).toHaveURL(/#\/players\/1$/);
    await expect(page.getByText("@Courier1", { exact: false }).first()).toBeVisible();
  } finally { await other.close(); }
});

test("deferred navigation does not discard an unsaved item editor", async ({ page }) => {
  await installAdminFixture(page);
  let release!: () => void;
  let announce!: () => void;
  const blocked = new Promise<void>((resolve) => { announce = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/admin/tier", async (route) => {
    if (route.request().headers().authorization === "Bearer rotated-admin-token") { announce(); await gate; }
    await route.fulfill({ json: { tier: "developer", role: "Developer", username: "test", displayName: "Test", accountId: 1, sessionId: "test-family", identityNonce: route.request().headers()["x-admin-identity-nonce"] } });
  });
  await page.route("**/api/admin/items/meta", (route) => route.fulfill({ json: { canEdit: true, meta: {
    categories: ["material"], equipmentSlots: ["head"], rarities: ["common"], statKeys: [], courierEffectKeys: [], classes: [],
  } } }));
  await page.goto("/admin.html#/items/new", { waitUntil: "domcontentloaded" });
  await page.getByLabel("Name", { exact: true }).fill("Unsaved item");
  const other = await page.context().newPage();
  try {
    await other.goto("/client-config.txt", { waitUntil: "domcontentloaded" });
    await other.evaluate(() => localStorage.setItem("paws.auth.token", "rotated-admin-token"));
    await blocked;
    // Model a changed hash before its queued hashchange handler has run.
    await page.evaluate(() => history.replaceState(history.state, "", "#/players"));
    release();
    await expect(page).toHaveURL(/#\/items\/new$/);
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Unsaved item");
  } finally {
    release();
    await other.close();
  }
});

test("a stale hash event does not discard edits on an encoded item route", async ({ page }) => {
  await installAdminFixture(page);
  await page.route("**/api/admin/items/1", (route) => route.fulfill({ json: {
    canEdit: true,
    item: { ...item(1, "Original"), description: "", equipmentSlot: null, stats: {}, courierEffects: {}, requiredClass: null, requiredLevel: 1 },
    references: null,
    meta: { categories: ["material"], equipmentSlots: ["head"], rarities: ["common"], statKeys: [], courierEffectKeys: [], classes: [] },
  } }));
  await page.goto("/admin.html#/items/%31", { waitUntil: "domcontentloaded" });
  await page.getByLabel("Name", { exact: true }).fill("Unsaved encoded item");
  const other = await page.context().newPage();
  try {
    await other.goto("/client-config.txt", { waitUntil: "domcontentloaded" });
    const verified = page.waitForResponse((response) => response.url().endsWith("/api/admin/tier") &&
      response.request().headers().authorization === "Bearer rotated-admin-token");
    await other.evaluate(() => localStorage.setItem("paws.auth.token", "rotated-admin-token"));
    await verified;
    await expect(page.getByLabel("Name", { exact: true })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Unsaved encoded item");
  } finally { await other.close(); }
});

test("an account replacement hides the profile until verified and then clears it", async ({ page }) => {
  await installAdminFixture(page);
  let release!: () => void;
  let announce!: () => void;
  const blocked = new Promise<void>((resolve) => { announce = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/admin/tier", async (route) => {
    const replacement = route.request().headers().authorization === "Bearer replacement-token";
    if (replacement) { announce(); await gate; }
    await route.fulfill({ json: {
      tier: "developer", role: "Developer", username: "test", displayName: "Test",
      accountId: replacement ? 2 : 1, sessionId: replacement ? "other-family" : "test-family",
      identityNonce: route.request().headers()["x-admin-identity-nonce"],
    } });
  });
  await page.route("**/api/admin/players/1", (route) => route.fulfill({ json: {
    player: { ...player(1, "Courier"), email: "private@example.test", adminHistory: [] },
  } }));
  await page.route("**/api/admin/zones/status", (route) => route.fulfill({ json: { zones: [] } }));
  await page.goto("/admin.html#/players/1", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await expect(page.getByText("private@example.test", { exact: true })).toBeVisible();
  const other = await page.context().newPage();
  try {
    await other.goto("/client-config.txt", { waitUntil: "domcontentloaded" });
    await other.evaluate(() => localStorage.setItem("paws.auth.token", "replacement-token"));
    await blocked;
    await expect(page.getByText("private@example.test", { exact: true })).not.toBeVisible();
    release();
    await expect(page.getByText("private@example.test", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Access restricted", { exact: true })).toBeVisible();
  } finally {
    release();
    await other.close();
  }
});

test("an older player response cannot overwrite a newer account filter", async ({ page }) => {
  await testOutOfOrder(page, {
    pattern: /\/api\/admin\/players\?/, hash: "players", label: "Account status filter",
    filter: "banned", parameter: "status", oldName: "OldResult", newName: "NewResult",
    data: (old) => ({ players: [old ? player(1, "OldResult") : player(2, "NewResult")], total: 1 }),
  });
});

test("an older item response cannot overwrite a newer source filter", async ({ page }) => {
  await testOutOfOrder(page, {
    pattern: /\/api\/admin\/items\?/, hash: "items", label: "Source filter",
    filter: "admin", parameter: "source", oldName: "Old Item Result", newName: "New Item Result",
    data: (old) => ({ items: [old ? item(1, "Old Item Result") : item(2, "New Item Result")], total: 1, canEdit: true, facets: { categories: [], rarities: [], sources: [] } }),
  });
});

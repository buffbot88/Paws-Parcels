import { expect, test } from "@playwright/test";

function profile(id: number, name: string) {
  return {
    character: { id, name, classId: 1, level: 1, experience: 0, stamps: 0, courierRank: "Trainee", hp: 100, maxHp: 100, resource: 100, zoneId: "zone-clover-village", pos: { x: 37, y: 31 } },
    class: { name: "Warrior", role: "Courier", primaryResource: "stamina", description: "" },
    stats: {}, inventory: { slotCount: 12, items: [] }, equipment: [],
    derived: { attack: 1, defense: 1, speed: 1, critChance: 0, critMultiplier: 1, parcelCapacity: 1, movementBonus: 0, fragileProtection: 0, weatherProtection: 0, navigationBonus: 0 },
    skills: { skillPoints: 1, entries: [{ key: "test-skill", name: "Test Skill", description: "", cost: 1, requiredLevel: 1, prerequisiteKey: null, unlocked: false }] },
  };
}

test("a late profile response cannot replace the newly selected courier", async ({ page }) => {
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  await page.route("**/api/characters/*/profile", async (route) => {
    const id = Number(new URL(route.request().url()).pathname.split("/")[3]);
    if (id === 1) await firstGate;
    await route.fulfill({ json: { profile: profile(id, id === 1 ? "First Courier" : "Second Courier") } });
  });
  await page.goto("/");
  await expect(page.locator(".profile-panel")).toHaveCount(1);
  await page.evaluate(async () => {
    document.body.classList.remove("home-view");
    document.body.classList.add("game-view");
    const moduleUrl = "/src/ui/CharacterProfilePanel.ts";
    const { CharacterProfilePanel } = await import(/* @vite-ignore */ moduleUrl);
    const panel = new CharacterProfilePanel();
    panel.open(1, "local-test-token");
    panel.open(2, "local-test-token");
  });
  const title = page.locator(".profile-panel__title").last();
  await expect(title).toHaveText("Second Courier");
  const firstResponse = page.waitForResponse((response) => response.url().includes("/api/characters/1/profile"));
  releaseFirst();
  await firstResponse;
  await page.waitForTimeout(250);
  await expect(title).toHaveText("Second Courier");
});

test("opening another courier clears the old details while loading", async ({ page }) => {
  let releaseSecond!: () => void;
  const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
  await page.route("**/api/characters/*/profile", async (route) => {
    const id = Number(new URL(route.request().url()).pathname.split("/")[3]);
    if (id === 2) await secondGate;
    await route.fulfill({ json: { profile: profile(id, id === 1 ? "First Courier" : "Second Courier") } });
  });
  await page.goto("/");
  await expect(page.locator(".profile-panel")).toHaveCount(1);
  await page.evaluate(async () => {
    document.body.classList.remove("home-view");
    document.body.classList.add("game-view");
    const moduleUrl = "/src/ui/CharacterProfilePanel.ts";
    const { CharacterProfilePanel } = await import(/* @vite-ignore */ moduleUrl);
    const panel = new CharacterProfilePanel();
    panel.open(1, "local-test-token");
    (window as unknown as { testProfilePanel: typeof panel }).testProfilePanel = panel;
  });
  const panel = page.locator(".profile-panel").last();
  await expect(panel.locator(".profile-panel__title")).toHaveText("First Courier");
  await page.evaluate(() => (window as unknown as { testProfilePanel: { open: (id: number, token: string) => void } }).testProfilePanel.open(2, "local-test-token"));
  await expect(panel.locator(".profile-panel__title")).toHaveText("Character");
  await expect(panel.locator(".profile-panel__content")).toBeEmpty();
  await expect(panel.locator(".profile-panel__status")).toHaveText("Opening the courier ledger…");
  releaseSecond();
  await expect(panel.locator(".profile-panel__title")).toHaveText("Second Courier");
});

test("a late skill response cannot overwrite a different courier", async ({ page }) => {
  let releaseUnlock!: () => void;
  let unlockStarted!: () => void;
  const unlockGate = new Promise<void>((resolve) => { releaseUnlock = resolve; });
  const started = new Promise<void>((resolve) => { unlockStarted = resolve; });
  await page.route("**/api/characters/*/profile", async (route) => {
    const id = Number(new URL(route.request().url()).pathname.split("/")[3]);
    await route.fulfill({ json: { profile: profile(id, id === 1 ? "First Courier" : "Second Courier") } });
  });
  await page.route("**/api/characters/1/skills/test-skill/unlock", async (route) => {
    unlockStarted();
    await unlockGate;
    await route.fulfill({ json: { profile: profile(1, "First Courier") } });
  });
  await page.goto("/");
  await expect(page.locator(".profile-panel")).toHaveCount(1);
  await page.evaluate(async () => {
    document.body.classList.remove("home-view");
    document.body.classList.add("game-view");
    const moduleUrl = "/src/ui/CharacterProfilePanel.ts";
    const { CharacterProfilePanel } = await import(/* @vite-ignore */ moduleUrl);
    const panel = new CharacterProfilePanel();
    panel.open(1, "local-test-token");
    (window as unknown as { testProfilePanel: typeof panel }).testProfilePanel = panel;
  });
  const panel = page.locator(".profile-panel").last();
  await expect(panel.locator(".profile-panel__title")).toHaveText("First Courier");
  await panel.getByRole("button", { name: "Skill Tree" }).click();
  await panel.getByRole("button", { name: "Unlock", exact: true }).click();
  await started;
  await page.evaluate(() => (window as unknown as { testProfilePanel: { open: (id: number, token: string) => void } }).testProfilePanel.open(2, "local-test-token"));
  await expect(panel.locator(".profile-panel__title")).toHaveText("Second Courier");
  const unlockResponse = page.waitForResponse((response) => response.url().includes("/api/characters/1/skills/test-skill/unlock"));
  releaseUnlock();
  await unlockResponse;
  await page.waitForTimeout(250);
  await expect(panel.locator(".profile-panel__title")).toHaveText("Second Courier");
  await panel.getByRole("button", { name: "Skill Tree" }).click();
  await expect(panel.getByRole("button", { name: "Unlock", exact: true })).toBeEnabled();
});

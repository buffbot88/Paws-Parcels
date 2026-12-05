import { expect, test } from "@playwright/test";

test("the tracker accepts the offered quest rather than the first available quest", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/");
  await page.evaluate(async () => {
    document.body.classList.remove("home-view");
    document.body.classList.add("game-view");
    const moduleUrl = "/src/ui/QuestTracker.ts";
    const { QuestTracker } = await import(/* @vite-ignore */ moduleUrl);
    const received: string[] = [];
    const tracker = new QuestTracker((id: string) => received.push(id));
    const common = {
      type: "delivery", targetId: null, requiredItemId: null, requiredQuantity: 1,
      state: "available", progress: 0, stampReward: 0, xpReward: 0,
      reputationNpcId: null, reputationPoints: 0, chainPosition: 0,
      parcelCondition: "normal", parcel: null, deadlineAt: null,
      findAt: null, searchObjectId: null, rewardItemId: null, friendshipGate: null,
      defeat: null, additionalStops: [], visitedStops: [],
    };
    tracker.setQuests([
      { ...common, questId: "first", title: "First route", description: "The first route", giverId: "npc-pip", sideQuest: false },
      { ...common, questId: "second", title: "Second quest", description: "The second quest", giverId: "npc-maple", sideQuest: true },
    ]);
    tracker.setOffer("second");
    (window as unknown as { questOfferReceived: string[] }).questOfferReceived = received;
  });

  await expect(page.locator(".quest-tracker__title")).toHaveText("Second quest");
  const accept = page.getByRole("button", { name: "Accept side quest" });
  await expect(accept).toBeVisible();
  await accept.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { questOfferReceived: string[] }).questOfferReceived)).toEqual(["second"]);
});

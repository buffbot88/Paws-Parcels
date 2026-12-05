import { expect, test } from "@playwright/test";

test("landing-page sections and every Play link reach their intended destination", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/");

  const sections = [
    { name: "The game", hash: "#what" },
    { name: "The route", hash: "#route" },
    { name: "The village", hash: "#village" },
  ];
  for (const section of sections) {
    await page.getByRole("navigation", { name: "Home page sections" }).getByRole("link", { name: section.name }).click();
    await expect(page).toHaveURL(new RegExp(`${section.hash}$`));
    await expect(page.locator(section.hash)).toBeVisible();
  }

  const playLinks = page.locator('#home-page a[href="/game"]');
  const count = await playLinks.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index++) {
    await page.goto("/");
    await playLinks.nth(index).click();
    await expect(page).toHaveURL(/\/game$/);
    await expect(page.locator(".login-overlay--visible")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in with ASHAT Hub" })).toBeVisible();
  }
});

import { expect, test } from "@playwright/test";

for (const hubSignedIn of [true, false]) {
  test(`studio Play returns to the game with Hub ${hubSignedIn ? "signed in" : "signed out"}`, async ({ page, baseURL }) => {
    const hub = "https://hub.test/authorize";
    const session = {
      token: "test-game-session",
      account: { id: 7, username: "pip", display_name: "Pip", role: "Member", ashat_user_id: "test-pip" },
      characters: [],
    };
    const loginPaths: string[] = [];
    await page.route("**/api/**", (route) => route.abort());
    await page.route("**/api/auth/login-url?*", (route) => {
      loginPaths.push(new URL(route.request().frame().url()).pathname);
      const state = new URL(route.request().url()).searchParams.get("state")!;
      return route.fulfill({ json: { url: `${hub}?state=${encodeURIComponent(state)}` } });
    });
    await page.route(`${hub}?*`, (route) => {
      const callback = new URL("/oidc-callback.html", baseURL);
      callback.searchParams.set("code", "test-code");
      callback.searchParams.set("state", new URL(route.request().url()).searchParams.get("state")!);
      return hubSignedIn
        ? route.fulfill({ status: 303, headers: { location: callback.href } })
        : route.fulfill({ contentType: "text/html", body: `<a href="${callback.href.replaceAll("&", "&amp;")}">Sign in to test Hub</a>` });
    });
    await page.route("**/api/auth/oidc/callback", (route) => route.fulfill({ json: session }));
    await page.route("**/api/auth/me", (route) => route.fulfill({ json: session }));

    await page.goto("/?auth=1");
    if (!hubSignedIn) await page.getByRole("link", { name: "Sign in to test Hub" }).click();
    await expect(page).toHaveURL(new URL("/game", baseURL).href);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("paws.auth.token"))).toBe(session.token);
    expect(loginPaths).toEqual(["/game"]);
  });
}

test("plain home and game visits do not start Hub sign-in", async ({ page, baseURL }) => {
  const loginRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    loginRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto("/");
  await expect(page.getByRole("link", { name: /play now/i }).first()).toBeVisible();
  await expect(page).toHaveURL(new URL("/", baseURL).href);
  await page.goto("/game");
  await expect(page.locator(".login-overlay--visible")).toBeVisible();
  await expect(page).toHaveURL(new URL("/game", baseURL).href);
  expect(loginRequests.filter((url) => new URL(url).pathname === "/api/auth/login-url")).toEqual([]);
});

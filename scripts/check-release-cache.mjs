#!/usr/bin/env node
/**
 * Verify the deployed client entry points and cache policy.
 *
 * Usage:
 *   npm run release:smoke
 *   npm run release:smoke -- https://example.test
 *   SMOKE_BASE_URL=https://example.test npm run release:smoke
 */

const DEFAULT_BASE_URL = "https://pawsandparcels.agpstudios.org";
const REQUEST_TIMEOUT_MS = 15_000;
const CLIENT_VERSION_PATH = /^static\/[A-Za-z0-9._-]+\.js$/;

function fail(message) {
  throw new Error(message);
}

function baseUrl() {
  const raw = process.argv[2] ?? process.env.SMOKE_BASE_URL ?? DEFAULT_BASE_URL;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    fail(`Invalid base URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    fail(`Base URL must use http or https: ${raw}`);
  }
  return url;
}

function withCacheBuster(url) {
  const busted = new URL(url);
  busted.searchParams.set("smoke", Date.now().toString());
  return busted;
}

async function get(url, label) {
  let response;
  try {
    response = await fetch(url, {
      headers: { "cache-control": "no-cache" },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    fail(`${label}: request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status !== 200) {
    fail(`${label}: expected HTTP 200, got ${response.status} (${url})`);
  }
  return response;
}

function cacheDirectives(response) {
  const header = response.headers.get("cache-control") ?? "";
  const directives = new Map();
  for (const part of header.split(",")) {
    const [name, ...valueParts] = part.trim().split("=");
    if (name) directives.set(name.toLowerCase(), valueParts.join("="));
  }
  return { header, directives };
}

function requireNoCache(response, label) {
  const { header, directives } = cacheDirectives(response);
  if (!directives.has("no-cache")) {
    fail(`${label}: expected Cache-Control containing no-cache, got "${header || "(missing)"}"`);
  }
  return header;
}

function requireImmutableAsset(response, label) {
  const { header, directives } = cacheDirectives(response);
  if (!directives.has("public") || directives.get("max-age") !== "31536000" || !directives.has("immutable")) {
    fail(
      `${label}: expected Cache-Control "public, max-age=31536000, immutable", got "${header || "(missing)"}"`,
    );
  }
  return header;
}

async function checkHtml(url, label, requiredBodyText) {
  const response = await get(withCacheBuster(url), label);
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("text/html")) {
    fail(`${label}: expected text/html, got "${contentType || "(missing)"}"`);
  }
  const cacheControl = requireNoCache(response, label);
  const body = await response.text();
  if (!body.includes(requiredBodyText)) {
    fail(`${label}: response body is missing ${JSON.stringify(requiredBodyText)}`);
  }
  console.log(`PASS ${label} — 200 text/html, Cache-Control: ${cacheControl}`);
}

async function main() {
  const base = baseUrl();
  console.log(`Release cache smoke check: ${base.origin}`);

  await checkHtml(new URL("/", base), "/", 'href="/game"');
  await checkHtml(new URL("/game", base), "/game", 'id="home-page"');

  const versionLabel = "/client-version.txt";
  const versionResponse = await get(withCacheBuster(new URL("/client-version.txt", base)), versionLabel);
  const versionContentType = versionResponse.headers.get("content-type") ?? "";
  if (!versionContentType.toLowerCase().startsWith("text/plain")) {
    fail(`${versionLabel}: expected text/plain, got "${versionContentType || "(missing)"}"`);
  }
  const versionCacheControl = requireNoCache(versionResponse, versionLabel);
  const clientPath = (await versionResponse.text()).trim();
  if (!CLIENT_VERSION_PATH.test(clientPath)) {
    fail(`${versionLabel}: expected a hashed static JS path, got ${JSON.stringify(clientPath)}`);
  }
  console.log(`PASS ${versionLabel} — 200 text/plain, Cache-Control: ${versionCacheControl} (${clientPath})`);

  const assetLabel = `/${clientPath}`;
  const assetResponse = await get(withCacheBuster(new URL(assetLabel, base)), assetLabel);
  const assetContentType = assetResponse.headers.get("content-type") ?? "";
  if (!assetContentType.toLowerCase().includes("javascript")) {
    fail(`${assetLabel}: expected JavaScript, got "${assetContentType || "(missing)"}"`);
  }
  const assetCacheControl = requireImmutableAsset(assetResponse, assetLabel);
  console.log(`PASS ${assetLabel} — 200 JavaScript, Cache-Control: ${assetCacheControl}`);

  console.log("Release cache smoke check passed.");
}

main().catch((error) => {
  console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

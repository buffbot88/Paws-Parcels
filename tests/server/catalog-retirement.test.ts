import { describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createStaticClientServer } from "../../server/src/static/client.ts";

function request(url: string, method = "GET"): IncomingMessage {
  return { method, url, headers: {} } as IncomingMessage;
}

function response() {
  const state = { status: 0, body: "" };
  const res = {
    setHeader() { return res; },
    writeHead(status: number) { state.status = status; return res; },
    end(body?: Buffer | string) { state.body = body?.toString() ?? ""; return res; },
  } as unknown as ServerResponse;
  return { res, state };
}

describe("retired catalog paths", () => {
  // Deliberately mount the retained legacy directories: stale or accidental
  // mounts must not expose the old catalog through the Node static server.
  const serve = createStaticClientServer(".", {
    "/BrowseAssets": "deploy/BrowseAssets",
    "/asset-catalog": "deploy/asset-catalog",
  });

  for (const url of [
    "/BrowseAssets", "/BrowseAssets/", "/BrowseAssets/index.html",
    "/BrowseAssets/api/index.json", "/%42rowseAssets/api/index.json",
    "/asset-catalog", "/asset-catalog/", "/asset-catalog/index.html",
    "/asset-catalog/api/index.json?old=1",
  ]) {
    for (const method of ["GET", "HEAD"]) {
      it(`does not serve ${method} ${url}`, () => {
        const { res } = response();
        expect(serve(request(url, method), res)).toBe(false);
      });
    }
  }

  it("still serves the game entry", () => {
    const { res, state } = response();
    expect(serve(request("/game"), res)).toBe(true);
    expect(state.status).toBe(200);
    expect(state.body).toContain("Paws & Parcels");
  });
});

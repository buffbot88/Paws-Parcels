import { describe, expect, it } from "vitest";
import { readRendererMode } from "../../src/render3d/rendererMode.ts";

describe("renderer mode", () => {
  it("defaults to the 3D billboard world", () => {
    expect(readRendererMode("")).toBe("3d");
  });

  it("keeps the sprite world as an explicit fallback", () => {
    expect(readRendererMode("?renderer=2d")).toBe("2d");
  });

  it("keeps the GLB experiment opt-in", () => {
    expect(readRendererMode("?renderer=3d-glb")).toBe("3d-glb");
  });

  it("falls back to 3D for an unknown renderer value", () => {
    expect(readRendererMode("?renderer=wat")).toBe("3d");
  });
});

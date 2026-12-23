import { expect, test } from "bun:test";
import { LIMITS, newLayer } from "../studio/scene";
import { Compositor } from "./compositor";
import { MASK_FS } from "./shaders";

/** A WebGL context that draws nothing and keeps the uniforms it is given. */
function fakeCanvas() {
  const uniforms = new Map<string, unknown>();
  const set = (name: string, ...v: unknown[]) => void uniforms.set(name, v.length > 1 ? v : v[0]);
  const gl = new Proxy(
    {
      getUniformLocation: (_: unknown, name: string) => name,
      isContextLost: () => false,
      getAttribLocation: () => 0,
    } as Record<string, unknown>,
    {
      get: (o, k: string) => o[k] ?? (k.startsWith("uniform") ? set : () => ({})),
    },
  );
  const canvas = { width: 0, height: 0, getContext: () => gl, addEventListener: () => {} };
  return { canvas: canvas as unknown as HTMLCanvasElement, uniforms };
}

test("every privacy mask of a full scene is drawn", () => {
  const { canvas, uniforms } = fakeCanvas();
  const compositor = new Compositor(canvas);
  compositor.resize(1280, 720);
  const layers = Array.from({ length: LIMITS.layers }, (_, i) => ({
    ...newLayer("mask"),
    rect: { x: i / LIMITS.layers, y: 0, w: 0.02, h: 0.5 },
  }));

  compositor.render({ id: "s", name: "Masks", layers }, () => null);

  expect(uniforms.get("u_count")).toBe(LIMITS.layers);
  const rects = uniforms.get("u_rects") as Float32Array;
  expect(rects).toHaveLength(LIMITS.layers * 4);
  expect(rects[(LIMITS.layers - 1) * 4]).toBeCloseTo((LIMITS.layers - 1) / LIMITS.layers);
  // The shader has room for them, and goes through them all.
  expect(MASK_FS).toContain(`u_rects[${LIMITS.layers}]`);
  expect(MASK_FS).toContain(`i < ${LIMITS.layers}`);
});

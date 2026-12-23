import { expect, test } from "bun:test";
import { mergeDocs } from "./merge";
import { defaultDoc, newLayer, type Scene, type StudioDoc } from "./scene";

const scene = (id: string, layers = [newLayer("text")]): Scene => ({ id, name: id, layers });
const layout = (...scenes: Scene[]): StudioDoc => ({ ...defaultDoc(), scenes });
const ids = (list: { id: string }[] | undefined) => (list ?? []).map((x) => x.id);

test("each side's additions, removals and order are kept", () => {
  const [a, b, c] = [scene("a"), scene("b"), scene("c")];
  const [x, y] = [scene("x"), scene("y")];
  const base = layout(a, b, c);
  const merge = (ours: StudioDoc, theirs: StudioDoc) => ids(mergeDocs(base, ours, theirs).scenes);
  expect(merge(layout(a, x, b, c), layout(a, b, c, y))).toEqual(["a", "x", "b", "c", "y"]);
  expect(merge(layout(b, c), layout(a, b, y))).toEqual(["b", "y"]);
  expect(merge(layout(c, a, b), layout(a, b, x, c))).toEqual(["c", "a", "b", "x"]);
  // Removed on one side, edited on the other: the edit stays.
  expect(merge(layout(a, b), layout(a, b, { ...c, name: "Edited" }))).toEqual(["a", "b", "c"]);
});

test("one scene edited on both sides keeps the layers of both, and the scene shown here", () => {
  const [one, two] = [newLayer("text"), newLayer("camera")];
  const base = layout(scene("a"), scene("b", [one, two]));
  const added = newLayer("mask");
  const ours = { ...layout(scene("a"), scene("b", [{ ...one, opacity: 0.5 }, two])), active: 1 };
  const theirs = layout(
    scene("new"),
    scene("a"),
    scene("b", [one, { ...two, flip: false }, added]),
  );
  const got = mergeDocs(base, ours, theirs);
  const b = got.scenes[got.active];
  expect(b?.id).toBe("b");
  expect(ids(b?.layers)).toEqual([one.id, two.id, added.id]);
  expect(b?.layers[0]?.opacity).toBe(0.5);
  expect(b?.layers[1]?.flip).toBe(false);
});

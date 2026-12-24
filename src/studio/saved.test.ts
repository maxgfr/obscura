import { afterEach, describe, expect, test } from "bun:test";
import { defaultDoc, encodeLink, newLayer, type StudioDoc } from "./scene";
import type * as Store from "./store";

/** The studio as it starts on a page whose localStorage holds `saved`. */
let pages = 0;
async function start(saved: string | null, room = Number.POSITIVE_INFINITY) {
  const data = new Map<string, string>();
  if (saved !== null) data.set("obscura.studio.v1", saved);
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        const others = [...data].filter(([x]) => x !== k).reduce((n, [, x]) => n + x.length, 0);
        if (others + v.length > room) throw new DOMException("full", "QuotaExceededError");
        data.set(k, v);
      },
    },
    configurable: true,
  });
  const store = (await import(`./store.ts?page=${pages++}`)) as typeof Store;
  return { store, data };
}

const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
afterEach(() => {
  if (original) Object.defineProperty(globalThis, "localStorage", original);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

function mine(): StudioDoc {
  const d = defaultDoc();
  if (d.scenes[0]) d.scenes[0].name = "My talk";
  return d;
}

describe("the saved layout", () => {
  test("a layer out of bounds does not cost the whole layout", async () => {
    const d = mine();
    const layer = d.scenes[0]?.layers[1];
    if (!layer) throw new Error("fixture");
    // What earlier versions could save: 2 px wide on a 1920 px canvas, far off to the left.
    layer.rect = { x: -7, y: 0.5, w: 2 / 1920, h: 0.2 };
    const { store } = await start(JSON.stringify(d));
    expect(store.doc.value.scenes[0]?.name).toBe("My talk");
    expect(store.doc.value.scenes[0]?.layers[1]?.rect).toEqual({ x: -2, y: 0.5, w: 0.005, h: 0.2 });
  });

  test("one that cannot be read is put aside, not written over", async () => {
    const newer = JSON.stringify({ ...mine(), v: 2 });
    const { store, data } = await start(newer);
    expect(store.doc.value.scenes[0]?.name).toBe("Screen + camera");
    await Bun.sleep(300);
    expect([...data.values()]).toContain(newer);
  });

  test("one that cannot be read nor copied, for lack of room, stays where it is", async () => {
    const newer = JSON.stringify({ ...mine(), v: 2, more: "x".repeat(5000) });
    // Room for it, or for a smaller one in its place, not for a copy of it.
    const { store, data } = await start(newer, newer.length + 100);
    store.addScene();
    await Bun.sleep(300);
    expect(data.get("obscura.studio.v1")).toBe(newer);
    expect(store.saveFailed.value).toBe(true);
  });

  test("an edit from another tab is taken, and this tab keeps its scene", async () => {
    const d = mine();
    const { store, data } = await start(JSON.stringify(d));
    store.goToScene(1);
    const other = structuredClone(d);
    other.scenes.push({ id: "fromtheother", name: "Third", layers: [] });
    const raw = JSON.stringify(other);
    data.set("obscura.studio.v1", raw);
    store.adoptSaved(raw);
    expect(store.doc.value.scenes).toHaveLength(3);
    expect(store.doc.value.active).toBe(1);
    // Not written back: two tabs would answer each other for ever.
    await Bun.sleep(300);
    expect(data.get("obscura.studio.v1")).toBe(raw);
  });
});

test("edits of two tabs are both kept, though one is recording and does not show the other's", async () => {
  const d = mine();
  const { store, data } = await start(JSON.stringify(d));
  const saved = () => JSON.parse(data.get("obscura.studio.v1") ?? "") as StudioDoc;
  const other = structuredClone(d);
  other.scenes.push({ id: "fromtheother", name: "Third", layers: [] });
  if (other.scenes[1]) other.scenes[1].name = "Renamed there";
  data.set("obscura.studio.v1", JSON.stringify(other));

  // Twice: the second save starts from what the first one wrote.
  for (const name of ["Edited", "Edited again"]) {
    store.update((x) => store.mapScene(x, d.scenes[0]?.id as string, (s) => ({ ...s, name })));
    await Bun.sleep(300);
    expect(saved().scenes.map((s) => s.name)).toEqual([name, "Renamed there", "Third"]);
  }
  expect(store.doc.value.scenes).toHaveLength(2);

  store.takeIn();
  expect(store.doc.value).toEqual(saved());
});

describe("undo", () => {
  test("a removed scene comes back, then goes again", async () => {
    const { store } = await start(JSON.stringify(mine()));
    const first = store.doc.value.scenes[0]?.id as string;
    store.update((d) => store.removeScene(d, first));
    expect(store.doc.value.scenes).toHaveLength(1);
    expect(store.undo()).toBe(true);
    expect(store.doc.value.scenes[0]?.name).toBe("My talk");
    expect(store.redo()).toBe(true);
    expect(store.doc.value.scenes).toHaveLength(1);
    expect(store.redo()).toBe(false);
  });

  test("undone back to what another tab had saved, it is saved so", async () => {
    const d = mine();
    const { store, data } = await start(JSON.stringify(d));
    const saved = () => JSON.parse(data.get("obscura.studio.v1") ?? "") as StudioDoc;
    const raw = JSON.stringify({ ...d, scenes: d.scenes.slice(0, 1) });
    data.set("obscura.studio.v1", raw);
    store.adoptSaved(raw);
    store.addScene();
    await Bun.sleep(300);
    expect(saved().scenes).toHaveLength(2);
    expect(store.undo()).toBe(true);
    await Bun.sleep(300);
    expect(saved().scenes).toHaveLength(1);
  });

  test("a drag is one step, and a recording keeps its canvas", async () => {
    const { store } = await start(JSON.stringify(mine()));
    const layer = store.doc.value.scenes[0]?.layers[1];
    if (!layer) throw new Error("fixture");
    store.update((d) => ({ ...d, canvas: { ...d.canvas, width: 1280, height: 720 } }));
    for (let i = 0; i < 20; i++) store.setLayer(layer.id, { rect: { ...layer.rect, x: i / 20 } });
    store.undo();
    expect(store.doc.value.scenes[0]?.layers[1]?.rect).toEqual(layer.rect);
    expect(store.doc.value.canvas.width).toBe(1280);
    store.undo(true);
    expect(store.doc.value.canvas.width).toBe(1280);
  });
});

test("a layout too large for a link is refused by the sender, not by who receives it", async () => {
  const d = defaultDoc();
  while (d.scenes.length < 20)
    d.scenes.push({
      id: `scene${d.scenes.length}`,
      name: crypto.randomUUID(),
      // Names that do not compress: the link is too long, though the layout itself is not.
      layers: Array.from({ length: 30 }, () => newLayer("camera", 1, crypto.randomUUID())),
    });
  await expect(encodeLink(d)).rejects.toThrow("too large");
});

test("so is one that compresses well but is too large to be opened", async () => {
  const text = newLayer("text");
  if (text.text) text.text.value = "a".repeat(500);
  const d = defaultDoc();
  d.scenes = Array.from({ length: 12 }, (_, i) => ({
    id: `scene${i}`,
    name: "Same",
    layers: Array.from({ length: 32 }, (_, j) => ({ ...text, id: `l${i}x${j}` })),
  }));
  await expect(encodeLink(d)).rejects.toThrow("too large");
});

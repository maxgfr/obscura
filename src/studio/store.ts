/**
 * Studio state: the document (scenes and layers), the selection and the
 * running transition. The document is saved to localStorage on change —
 * layout only (see scene.ts) — and validated when read back. Edits can be
 * undone for as long as the page is open.
 */
import { computed, effect, signal } from "@preact/signals";
import { mergeDocs, same } from "./merge";
import {
  clampRect,
  defaultDoc,
  type Layer,
  type LayerKind,
  LIMITS,
  newId,
  newLayer,
  readSaved,
  type Scene,
  type StudioDoc,
  validateDoc,
} from "./scene";

export const STORAGE_KEY = "obscura.studio.v1";
/** A saved layout this version cannot read (damaged, or from a newer one) is put aside here. */
export const UNREADABLE_KEY = "obscura.studio.unreadable";

/** The saved layout could not be read: the studio started from the default one. */
export const unreadable = signal(false);
/** The layout cannot be saved: storage is full or blocked. */
export const saveFailed = signal(false);

/** What is in localStorage, as last read or written by this page. */
let stored: string | null = null;
/** A saved layout that cannot be read and has no copy yet: not to be written over. */
let onlyCopy: string | null = null;

/** Puts it aside; throws when there is no room to. */
function putAside(): void {
  if (onlyCopy === null) return;
  globalThis.localStorage?.setItem(UNREADABLE_KEY, onlyCopy);
  onlyCopy = null;
}

function load(): StudioDoc {
  let raw: string | null = null;
  try {
    raw = globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
    if (raw) {
      const d = readSaved(raw);
      stored = raw;
      return d;
    }
  } catch {
    // Start over rather than run on bad data, but do not write over it.
    if (raw) {
      unreadable.value = true;
      onlyCopy = raw;
      try {
        putAside();
      } catch {
        // No room for a copy: it stays where it is, and nothing is saved over it.
      }
    }
  }
  return defaultDoc();
}

export const doc = signal<StudioDoc>(load());
export const selected = signal<string | null>(null);
/** The scene being faded out, and when the fade started (performance.now()). */
export const transition = signal<{ from: Scene; start: number } | null>(null);

export const activeScene = computed(
  () => doc.value.scenes[doc.value.active] ?? (doc.value.scenes[0] as Scene),
);
export const aspect = computed(() => doc.value.canvas.width / doc.value.canvas.height);
export const selectedLayer = computed(
  () => activeScene.value.layers.find((l) => l.id === selected.value) ?? null,
);

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** The document taken from another tab, which has saved it already. */
let adopted: StudioDoc | null = null;
/** This tab's document when it last agreed with the saved one: what was edited since is told from it. */
let base: StudioDoc = doc.peek();
/** The saved layout has edits of another tab that this one does not show yet. */
let behind = false;

/** This tab's document and what another tab has saved in the meantime; null if that cannot be used. */
function withSaved(raw: string, ours: StudioDoc): StudioDoc | null {
  try {
    return validateDoc(mergeDocs(base, ours, readSaved(raw)));
  } catch {
    onlyCopy = raw;
    return null;
  }
}

/** Writes the last edits now (nothing to do when there are none). */
export function flush(): void {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const ours = doc.peek();
  try {
    const now = globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
    const both = now !== null && (behind || now !== stored) ? withSaved(now, ours) : null;
    const json = JSON.stringify(both ?? ours);
    if (json !== now) {
      putAside();
      globalThis.localStorage?.setItem(STORAGE_KEY, json);
    }
    stored = json;
    base = ours;
    behind = both !== null && !same(both, ours);
    saveFailed.value = false;
  } catch {
    // Storage full or blocked: the studio keeps working, unsaved.
    saveFailed.value = true;
  }
}

effect(() => {
  const d = doc.value;
  clearTimeout(saveTimer);
  saveTimer = d === adopted ? undefined : setTimeout(flush, 250);
  adopted = null; // an undo back to it is an edit like any other
});

// Closing the tab right after an edit must not lose it.
if (typeof document !== "undefined") {
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}

/**
 * Shows what other tabs have saved, with this tab's last edits. Not while
 * recording or streaming: the picture would change by itself. Edits saved
 * meanwhile keep theirs all the same (see `flush`).
 */
export function takeIn(): void {
  flush();
  if (saveFailed.peek()) return; // what is here is saved nowhere else
  let now: string | null = null;
  try {
    now = globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    // Storage blocked: nothing to take.
  }
  if (now !== null && (behind || now !== stored)) adoptSaved(now);
}

/** Takes the layout another tab has just saved, in place of this one. */
export function adoptSaved(raw: string): void {
  let next: StudioDoc;
  try {
    next = readSaved(raw);
  } catch {
    // From a newer version of the page: this one keeps its own, and that one is put aside
    // before anything is saved over it.
    onlyCopy = raw;
    return;
  }
  stored = raw;
  onlyCopy = null;
  adopted = base = onScene(next, activeScene.peek().id);
  behind = false;
  past.length = future.length = 0;
  doc.value = adopted;
  keepSelection();
}

// ── Pure updates (tested) ─────────────────────────────────────────────────

export function mapScene(d: StudioDoc, sceneId: string, fn: (s: Scene) => Scene): StudioDoc {
  return { ...d, scenes: d.scenes.map((s) => (s.id === sceneId ? fn(s) : s)) };
}

export function patchLayer(d: StudioDoc, layerId: string, change: Partial<Layer>): StudioDoc {
  const patch = change.rect ? { ...change, rect: clampRect(change.rect) } : change;
  return {
    ...d,
    scenes: d.scenes.map((s) =>
      s.layers.some((l) => l.id === layerId)
        ? { ...s, layers: s.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l)) }
        : s,
    ),
  };
}

/** Moves a layer up (+1, towards the front) or down (-1) in its scene. */
export function moveLayer(d: StudioDoc, layerId: string, by: number): StudioDoc {
  return {
    ...d,
    scenes: d.scenes.map((s) => {
      const i = s.layers.findIndex((l) => l.id === layerId);
      if (i < 0) return s;
      const j = Math.max(0, Math.min(s.layers.length - 1, i + by));
      if (i === j) return s;
      const layers = s.layers.slice();
      const [l] = layers.splice(i, 1);
      layers.splice(j, 0, l as Layer);
      return { ...s, layers };
    }),
  };
}

export function removeLayerFrom(d: StudioDoc, layerId: string): StudioDoc {
  return {
    ...d,
    scenes: d.scenes.map((s) => ({ ...s, layers: s.layers.filter((l) => l.id !== layerId) })),
  };
}

/** Copies a layer into another scene; screen/camera/mic copies share the capture. */
export function copyLayerTo(d: StudioDoc, layerId: string, sceneId: string): StudioDoc {
  const layer = d.scenes.flatMap((s) => s.layers).find((l) => l.id === layerId);
  if (!layer) return d;
  return mapScene(d, sceneId, (s) =>
    s.layers.length >= LIMITS.layers
      ? s
      : { ...s, layers: [...s.layers, structuredClone({ ...layer, id: newId() })] },
  );
}

export function duplicateScene(d: StudioDoc, sceneId: string): StudioDoc {
  const i = d.scenes.findIndex((s) => s.id === sceneId);
  const s = d.scenes[i];
  if (!s || d.scenes.length >= LIMITS.scenes) return d;
  const copy: Scene = {
    id: newId(),
    name: `${s.name} copy`.slice(0, LIMITS.name),
    layers: s.layers.map((l) => structuredClone({ ...l, id: newId() })),
  };
  const scenes = d.scenes.slice();
  scenes.splice(i + 1, 0, copy);
  return onScene({ ...d, scenes }, d.scenes[d.active]?.id);
}

/** The scene shown stays the one shown; when it is the one removed, the next takes its place. */
export function removeScene(d: StudioDoc, sceneId: string): StudioDoc {
  if (d.scenes.length <= 1) return d;
  const scenes = d.scenes.filter((s) => s.id !== sceneId);
  const next = { ...d, scenes, active: Math.min(d.active, scenes.length - 1) };
  return onScene(next, d.scenes[d.active]?.id);
}

/** The document showing scene `sceneId`, when it still has it. */
function onScene(d: StudioDoc, sceneId: string | undefined): StudioDoc {
  const i = d.scenes.findIndex((s) => s.id === sceneId);
  return i < 0 || i === d.active ? d : { ...d, active: i };
}

// ── Undo ──────────────────────────────────────────────────────────────────

const HISTORY = 100;
/** Edits of the same thing closer than this are one step (a drag, a word typed). */
const SAME_STEP_MS = 1000;
const past: StudioDoc[] = [];
const future: StudioDoc[] = [];
let lastEdit = { key: "", at: 0 };

function remember(before: StudioDoc, key: string): void {
  const now = performance.now();
  const same = key !== "" && key === lastEdit.key && now - lastEdit.at < SAME_STEP_MS;
  lastEdit = { key, at: now };
  future.length = 0;
  if (same) return;
  past.push(before);
  if (past.length > HISTORY) past.shift();
}

function keepSelection(): void {
  if (!activeScene.peek().layers.some((l) => l.id === selected.peek())) selected.value = null;
}

function travel(from: StudioDoc[], to: StudioDoc[], keepCanvas: boolean): boolean {
  const d = from.pop();
  if (!d) return false;
  const now = doc.peek();
  to.push(now);
  lastEdit = { key: "", at: 0 };
  transition.value = null;
  const next = onScene(d, activeScene.peek().id);
  // The canvas is locked while recording, against undo too.
  doc.value = keepCanvas ? { ...next, canvas: now.canvas } : next;
  keepSelection();
  return true;
}

/** Takes back the last edit of the layout; false when there is none. */
export function undo(keepCanvas = false): boolean {
  return travel(past, future, keepCanvas);
}

export function redo(keepCanvas = false): boolean {
  return travel(future, past, keepCanvas);
}

// ── Actions ───────────────────────────────────────────────────────────────

/** Edits the document. Edits in a row with the same `step` are undone together. */
export function update(fn: (d: StudioDoc) => StudioDoc, step = ""): void {
  const before = doc.value;
  const next = fn(before);
  if (next === before) return;
  remember(before, step);
  doc.value = next;
}

export function setLayer(layerId: string, patch: Partial<Layer>): void {
  update((d) => patchLayer(d, layerId, patch), `${layerId}:${Object.keys(patch)}`);
}

export function addLayer(kind: LayerKind, extra: Partial<Layer> = {}): Layer | null {
  const scene = activeScene.value;
  if (scene.layers.length >= LIMITS.layers) return null;
  const layer = { ...newLayer(kind, aspect.value), ...extra };
  update((d) => mapScene(d, scene.id, (s) => ({ ...s, layers: [...s.layers, layer] })));
  selected.value = layer.id;
  return layer;
}

export function removeLayer(layerId: string): void {
  update((d) => removeLayerFrom(d, layerId));
  if (selected.value === layerId) selected.value = null;
}

export function addScene(): void {
  update((d) =>
    d.scenes.length >= LIMITS.scenes
      ? d
      : {
          ...d,
          scenes: [...d.scenes, { id: newId(), name: `Scene ${d.scenes.length + 1}`, layers: [] }],
        },
  );
}

export function goToScene(index: number): void {
  const d = doc.value;
  if (index === d.active || index < 0 || index >= d.scenes.length) return;
  const from = activeScene.value;
  transition.value =
    d.transition.kind === "fade" && d.transition.ms > 0 ? { from, start: performance.now() } : null;
  doc.value = { ...d, active: index };
  selected.value = null;
}

export function replaceDoc(next: StudioDoc): void {
  remember(doc.value, "");
  doc.value = next;
  selected.value = null;
  transition.value = null;
}

/** Every capture slot in use, with its kind. */
export function sourcesIn(d: StudioDoc): Map<string, LayerKind> {
  const out = new Map<string, LayerKind>();
  for (const s of d.scenes) for (const l of s.layers) if (l.source) out.set(l.source, l.kind);
  return out;
}

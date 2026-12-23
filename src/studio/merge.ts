/**
 * Two tabs edited the same layout: what each changed since the copy they both
 * started from is kept, scene by scene and layer by layer. Where both changed
 * the same thing, `ours` wins.
 */
import type { Layer, Scene, StudioDoc } from "./scene";

/** Same content, whatever the order of the fields. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => same(x[k], y[k]));
}

function pick<T>(base: T, ours: T, theirs: T): T {
  return same(ours, base) ? theirs : ours;
}

function mergeList<T extends { id: string }>(
  base: T[],
  ours: T[],
  theirs: T[],
  both: (base: T | undefined, ours: T, theirs: T) => T,
): T[] {
  const find = (list: T[], id: string) => list.find((x) => x.id === id);
  const kept = (id: string): T | null => {
    const b = find(base, id);
    const o = find(ours, id);
    const t = find(theirs, id);
    if (o && t) return b && same(o, b) ? t : b && same(t, b) ? o : both(b, o, t);
    // Only one side has it: the other never had it, or removed it as it was.
    const one = o ?? t;
    return one && !(b && same(one, b)) ? one : null;
  };
  // The order of the side that moved things; what only the other has comes after its neighbour.
  const order = (list: T[], among: T[]) => list.filter((x) => find(among, x.id)).map((x) => x.id);
  const moved = !same(order(ours, base), order(base, ours));
  const [lead, other] = moved ? [ours, theirs] : [theirs, ours];
  const out = lead.flatMap((x) => kept(x.id) ?? []);
  let at = 0;
  for (const x of other) {
    const i = out.findIndex((y) => y.id === x.id);
    if (i >= 0) at = i + 1;
    else if (!find(lead, x.id)) {
      const item = kept(x.id);
      if (item) out.splice(at++, 0, item);
    }
  }
  return out;
}

function mergeScene(base: Scene | undefined, ours: Scene, theirs: Scene): Scene {
  return {
    id: ours.id,
    name: base ? pick(base.name, ours.name, theirs.name) : ours.name,
    layers: mergeList<Layer>(base?.layers ?? [], ours.layers, theirs.layers, (_, o) => o),
  };
}

/** The result may break a limit (too many scenes): it is to be validated. */
export function mergeDocs(base: StudioDoc, ours: StudioDoc, theirs: StudioDoc): StudioDoc {
  const scenes = mergeList(base.scenes, ours.scenes, theirs.scenes, mergeScene);
  const shown = scenes.findIndex((s) => s.id === ours.scenes[ours.active]?.id);
  return {
    v: 1,
    canvas: pick(base.canvas, ours.canvas, theirs.canvas),
    transition: pick(base.transition, ours.transition, theirs.transition),
    active: shown >= 0 ? shown : Math.max(0, Math.min(ours.active, scenes.length - 1)),
    scenes,
  };
}

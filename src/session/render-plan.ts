/**
 * Presentation-only keyed reconciliation. No store writes, DOM reads or guessed revisions.
 * Callers supply immutable values (or snapshots) of every observable render dependency.
 * Publish snapshot only after rendering succeeds; keep scope/lifecycle in the owning view.
 */
export interface RenderItem<T> { key: string; value: T }
export function planSessionRender<T>(
  previous: ReadonlyMap<string, T>,
  items: readonly RenderItem<T>[],
  equal: (a: T, b: T) => boolean = Object.is,
) {
  const snapshot = new Map<string, T>();
  const changed = new Set<string>();
  for (const { key, value } of items) {
    if (snapshot.has(key)) throw new Error("Duplicate presentation key: " + key);
    snapshot.set(key, value);
    if (!previous.has(key) || !equal(previous.get(key)!, value)) changed.add(key);
  }
  const removed = new Set([...previous.keys()].filter(key => !snapshot.has(key)));
  return { snapshot, changed, removed };
}


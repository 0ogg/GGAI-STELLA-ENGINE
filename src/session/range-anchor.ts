import type { Patch, StellaSession } from "../types/session";
import { pathToLeaf, spansLength } from "../util/session-text";
import type { SessionDocument } from "./document-cache";

/** Opaque, process-local source for pending range operations, not a persistent media ID.
 * Keep the original token: JSON copies deliberately lose authority to resolve/edit.
 */
export interface SessionRangeSource {
  readonly sessionId: string;
  readonly rootId: string;
  readonly leafId: string;
  readonly revision: number;
}
export type SessionRangeResult =
  | { ok: true; from: number; to: number; projection: SessionDocument }
  | { ok: false; reason: "unknown-source" | "stale-source" | "different-branch" | "invalid-range" | "range-changed" };

/** Nonempty half-open ranges exclude insertions at either boundary.
 * Never search for matching text: identical passages have different ancestry/offsets.
 */
export function mapUnchangedRange(from: number, to: number, patch: Patch): { from: number; to: number } | null {
  if (patch.op === "append") return { from, to };
  const inserted = patch.op === "replace" ? spansLength(patch.spans) : 0;
  if (patch.from === patch.to && inserted === 0) return { from, to };
  if (patch.to <= from) {
    const delta = inserted - (patch.to - patch.from);
    return { from: from + delta, to: to + delta };
  }
  if (patch.from >= to) return { from, to };
  return null;
}

export class SessionRangeSources {
  private readonly sources = new WeakMap<SessionRangeSource, {
    session: StellaSession; nodes: StellaSession["nodes"]; projection: SessionDocument;
  }>();

  capture(session: StellaSession, projection: SessionDocument): SessionRangeSource | null {
    const path = pathToLeaf(session, projection.leafId);
    if (!path.length || path[0].id !== projection.rootId || projection.rootId !== session.meta.rootId) return null;
    // Materialize once, shared with the projection cache. Never retain a mutable baseline.
    void projection.text;
    const source = Object.freeze({ sessionId: session.meta.id, rootId: projection.rootId,
      leafId: projection.leafId, revision: projection.revision });
    this.sources.set(source, { session, nodes: session.nodes, projection });
    return source;
  }

  resolve(session: StellaSession, source: SessionRangeSource, from: number, to: number, expected: string,
    read: (leafId: string) => SessionDocument): SessionRangeResult {
    const captured = this.sources.get(source);
    if (!captured || captured.session !== session) return { ok: false, reason: "unknown-source" };
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from ||
        to > captured.projection.length || captured.projection.textRange(from, to) !== expected) {
      return { ok: false, reason: "invalid-range" };
    }
    if (captured.nodes !== session.nodes || source.sessionId !== session.meta.id || source.rootId !== session.meta.rootId) {
      return { ok: false, reason: "stale-source" };
    }
    const path = pathToLeaf(session, session.meta.activeLeafId);
    const index = path.findIndex(node => node.id === source.leafId);
    if (index < 0 || path[0]?.id !== source.rootId) return { ok: false, reason: "different-branch" };
    // A live node or externally changed ancestor must not masquerade as an unchanged checkpoint.
    if (read(source.leafId).text !== captured.projection.text) return { ok: false, reason: "stale-source" };
    for (let i = index + 1; i < path.length; i++) {
      for (const patch of path[i].patches) {
        const mapped = mapUnchangedRange(from, to, patch);
        if (!mapped) return { ok: false, reason: "range-changed" };
        ({ from, to } = mapped);
      }
    }
    const projection = read(session.meta.activeLeafId);
    if (projection.textRange(from, to) !== expected) return { ok: false, reason: "range-changed" };
    return { ok: true, from, to, projection };
  }
}

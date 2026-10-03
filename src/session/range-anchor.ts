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

/** JSON contract. No runtime revision, file path, object reference or mutable media payload. */
export interface SessionRangeAnchor {
  readonly version: 1;
  readonly sessionId: string;
  readonly rootId: string;
  readonly leafId: string;
  readonly checkpoint: string;
  readonly from: number;
  readonly to: number;
  readonly expected: string;
  readonly affinity: "before" | "after";
  readonly paragraphIds: readonly string[];
}

function paragraphIdsAt(projection: SessionDocument, from: number, to: number): string[] {
  return projection.paragraphs.filter(p => from === to ? p.from <= from && from <= p.to : p.from < to && p.to > from).map(p => p.id);
}

export function createRangeAnchor(session: StellaSession, projection: SessionDocument, from: number, to: number,
  affinity: "before" | "after" = "after"): SessionRangeAnchor | null {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > projection.length ||
      projection.checkpoint === "invalid" || (affinity !== "before" && affinity !== "after")) return null;
  return Object.freeze({ version: 1, sessionId: session.meta.id, rootId: projection.rootId, leafId: projection.leafId,
    checkpoint: projection.checkpoint, from, to, expected: projection.textRange(from, to), affinity,
    paragraphIds: Object.freeze(paragraphIdsAt(projection, from, to)) });
}

function validAnchor(value: unknown): value is SessionRangeAnchor {
  if (!value || typeof value !== "object") return false;
  const a = value as SessionRangeAnchor;
  return a.version === 1 && [a.sessionId, a.rootId, a.leafId, a.checkpoint, a.expected].every(v => typeof v === "string") &&
    Number.isInteger(a.from) && Number.isInteger(a.to) && a.from >= 0 && a.to >= a.from &&
    a.expected.length === a.to - a.from && (a.affinity === "before" || a.affinity === "after") &&
    Array.isArray(a.paragraphIds) && a.paragraphIds.every(id => typeof id === "string");
}

/** Resolve unchanged ranges; do not guess across deleted checkpoints or sibling branches.
 * IDs/checksum are integrity witnesses, not authorization for a write.
 */
export function resolveRangeAnchor(session: StellaSession, value: unknown,
  read: (leafId: string) => SessionDocument): SessionRangeResult {
  if (!validAnchor(value)) return { ok: false, reason: "invalid-range" };
  const anchor = value;
  if (anchor.sessionId !== session.meta.id || anchor.rootId !== session.meta.rootId) return { ok: false, reason: "stale-source" };
  const path = pathToLeaf(session, session.meta.activeLeafId);
  const index = path.findIndex(node => node.id === anchor.leafId);
  if (index < 0 || path[0]?.id !== anchor.rootId) return { ok: false, reason: "different-branch" };
  const base = read(anchor.leafId);
  if (base.checkpoint !== anchor.checkpoint || anchor.to > base.length ||
      base.textRange(anchor.from, anchor.to) !== anchor.expected ||
      JSON.stringify(paragraphIdsAt(base, anchor.from, anchor.to)) !== JSON.stringify(anchor.paragraphIds)) {
    return { ok: false, reason: "stale-source" };
  }
  let { from, to } = anchor;
  let length = base.length;
  for (let i = index + 1; i < path.length; i++) for (const patch of path[i].patches) {
    if (from === to) {
      const a = patch.op === "append" ? length : patch.from;
      const b = patch.op === "append" ? length : patch.to;
      const inserted = patch.op === "delete" ? 0 : spansLength(patch.spans);
      if (a < from && from < b) return { ok: false, reason: "range-changed" };
      if (from > b || (from === b && a < b)) from += inserted - (b - a);
      else if (from === a && anchor.affinity === "after") from = a + inserted;
      to = from;
    } else {
      const mapped = mapUnchangedRange(from, to, patch);
      if (!mapped) return { ok: false, reason: "range-changed" };
      ({ from, to } = mapped);
    }
    if (patch.op !== "append") length -= patch.to - patch.from;
    if (patch.op !== "delete") length += spansLength(patch.spans);
  }
  const projection = read(session.meta.activeLeafId);
  if (from < 0 || to > projection.length || projection.textRange(from, to) !== anchor.expected) return { ok: false, reason: "range-changed" };
  return { ok: true, from, to, projection };
}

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
    const anchor = createRangeAnchor(session, captured.projection, from, to);
    return resolveRangeAnchor(session, anchor, read);
  }
}

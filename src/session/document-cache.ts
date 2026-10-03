import type { SessionNode, Span, StellaSession } from "../types/session";
import { applyPatch, buildSpans, normalize, spansToText } from "../util/session-text";

export interface SessionDocument {
  readonly revision: number;
  readonly rootId: string;
  readonly leafId: string;
  readonly text: string;
  readonly spans: readonly Readonly<Span>[];
}

interface Entry {
  nodes: StellaSession["nodes"];
  projection: SessionDocument;
}

/** One active projection per live session, not one full snapshot per history node.
 * Callers must advance revision for every mutation; untracked raw objects are not supported.
 */
export class SessionDocumentCache {
  private readonly entries = new WeakMap<StellaSession, Entry>();

  constructor(private readonly replay: (session: StellaSession) => Span[] = buildSpans) {}

  read(session: StellaSession, revision: number): SessionDocument {
    const entry = this.entries.get(session);
    if (entry && entry.nodes === session.nodes && entry.projection.revision === revision &&
      entry.projection.rootId === session.meta.rootId && entry.projection.leafId === session.meta.activeLeafId) {
      return entry.projection;
    }
    return this.remember(session, revision, this.replay(session));
  }

  /** Only a successfully accepted new child may extend the cached parent. */
  advance(session: StellaSession, previousRevision: number, revision: number, node: SessionNode): void {
    const entry = this.entries.get(session);
    if (!entry || entry.nodes !== session.nodes || entry.projection.revision !== previousRevision ||
      entry.projection.rootId !== session.meta.rootId || entry.projection.leafId !== node.parent ||
      session.meta.activeLeafId !== node.id || session.nodes[node.id] !== node ||
      revision !== previousRevision + 1) {
      this.entries.delete(session);
      return;
    }
    let spans: Span[] = entry.projection.spans.map(span => ({ ...span }));
    for (const patch of node.patches) spans = applyPatch(spans, patch);
    this.remember(session, revision, normalize(spans));
  }

  private remember(session: StellaSession, revision: number, spans: Span[]): SessionDocument {
    // Never expose mutable node spans or allow consumers to poison later reads.
    const detached = spans.map(span => Object.freeze({ author: span.author, text: span.text }));
    const projection: SessionDocument = Object.freeze({
      revision, rootId: session.meta.rootId, leafId: session.meta.activeLeafId,
      text: spansToText(detached), spans: Object.freeze(detached),
    });
    this.entries.set(session, { nodes: session.nodes, projection });
    return projection;
  }
}

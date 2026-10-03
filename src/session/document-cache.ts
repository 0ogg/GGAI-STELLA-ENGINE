import type { SessionNode, Span, StellaSession } from "../types/session";
import { piecesFromSpans, patchPieces, pieceSpans, pieceText, pieceLineAt, pieceLineStart, concatPieces, type PieceTree } from "./piece-tree";

export interface SessionDocument {
  readonly revision: number;
  readonly rootId: string;
  readonly leafId: string;
  readonly length: number;
  readonly lineCount: number;
  readonly text: string;
  readonly spans: readonly Readonly<Span>[];
  textRange(from: number, to: number): string;
  lineAt(offset: number): number;
  lineStart(line: number): number;
}
export type DocumentChange = "retain" | "reset" | "node" | "drop";
interface CachedNode {
  tree: PieceTree;
  node: SessionNode;
  append?: { author: Span["author"]; text: string };
}
interface Entry {
  nodes: StellaSession["nodes"];
  rootId: string;
  revision: number;
  trees: Map<string, CachedNode>;
  projection?: SessionDocument;
  content?: { tree: PieceTree; text?: string; spans?: readonly Readonly<Span>[] };
  replayedNodes: number;
  materializations: number;
}
const LIMIT = 16;

/** Bounded structurally shared history roots. Only the last projection holds flattened output.
 * Store transitions are authoritative; an unexplained revision always discards the cache.
 */
export class SessionDocumentCache {
  private readonly entries = new WeakMap<StellaSession, Entry>();

  read(session: StellaSession, revision: number, leafId = session.meta.activeLeafId): SessionDocument {
    let entry = this.entries.get(session);
    if (!entry || entry.nodes !== session.nodes || entry.rootId !== session.meta.rootId || entry.revision !== revision) {
      entry = { nodes: session.nodes, rootId: session.meta.rootId, revision, trees: new Map(), replayedNodes: 0, materializations: 0 };
      this.entries.set(session, entry);
    }
    if (entry.projection?.leafId === leafId) return entry.projection;
    const tree = this.resolve(session, entry, leafId);
    const content = entry.content?.tree === tree ? entry.content : { tree };
    entry.content = content;
    const state = entry;
    const integer = (n: number) => { if (!Number.isFinite(n)) throw new RangeError("유효한 본문 위치가 아닙니다."); return Math.trunc(n); };
    const projection: SessionDocument = Object.freeze({
      revision, rootId: session.meta.rootId, leafId, length: tree?.length ?? 0, lineCount: (tree?.breaks ?? 0) + 1,
      get text() { if (content.text === undefined) { content.text = pieceText(tree); state.materializations++; } return content.text; },
      get spans() {
        if (!content.spans) { content.spans = Object.freeze(pieceSpans(tree).map(span => Object.freeze(span))); state.materializations++; }
        return content.spans;
      },
      textRange: (from: number, to: number) => pieceText(tree, integer(from), integer(to)),
      lineAt: (offset: number) => pieceLineAt(tree, integer(offset)),
      lineStart: (line: number) => pieceLineStart(tree, integer(line)),
    });
    entry.projection = projection;
    return projection;
  }

  transition(session: StellaSession, previous: number, revision: number, change: DocumentChange, nodeId?: string): void {
    const entry = this.entries.get(session);
    if (!entry || change === "reset" || entry.nodes !== session.nodes || entry.rootId !== session.meta.rootId ||
      entry.revision !== previous || revision !== previous + 1) {
      this.entries.delete(session);
      return;
    }
    entry.revision = revision;
    entry.projection = undefined;
    if (change === "drop" && nodeId) entry.trees.delete(nodeId);
    if (change !== "node" || !nodeId) return;
    const node = session.nodes[nodeId];
    const old = entry.trees.get(nodeId);
    const parent = node?.parent ? entry.trees.get(node.parent) : undefined;
    // Only the immutable parent can survive arbitrary edits to this live node.
    entry.trees.clear();
    if (parent) this.remember(entry, parent.node, parent.tree);
    const append = this.appendValue(node);
    if (old?.node === node && old.append && append && append.author === old.append.author && append.text.startsWith(old.append.text)) {
      this.remember(entry, node, concatPieces(old.tree, piecesFromSpans([{ author: append.author, text: append.text.slice(old.append.text.length) }])));
    }
  }

  inspect(session: StellaSession) {
    const entry = this.entries.get(session);
    return { cachedRoots: entry?.trees.size ?? 0, replayedNodes: entry?.replayedNodes ?? 0,
      materializations: entry?.materializations ?? 0, limit: LIMIT };
  }

  private appendValue(node: SessionNode | undefined) {
    const patch = node?.patches.length === 1 ? node.patches[0] : undefined;
    return patch?.op === "append" && patch.spans.length === 1
      ? { author: patch.spans[0].author, text: patch.spans[0].text } : undefined;
  }

  private remember(entry: Entry, node: SessionNode | undefined, tree: PieceTree): void {
    if (!node) return;
    entry.trees.delete(node.id);
    entry.trees.set(node.id, { tree, node, append: this.appendValue(node) });
    while (entry.trees.size > LIMIT) entry.trees.delete(entry.trees.keys().next().value!);
  }

  private resolve(session: StellaSession, entry: Entry, leafId: string): PieceTree {
    const path: SessionNode[] = [];
    const seen = new Set<string>();
    let node: SessionNode | undefined = session.nodes[leafId];
    let tree: PieceTree = null;
    if (!node) return null;
    while (node) {
      if (seen.has(node.id)) return null;
      seen.add(node.id);
      const cached = entry.trees.get(node.id);
      if (cached && cached.node === node) { tree = cached.tree; break; }
      path.push(node);
      if (node.parent == null) break;
      node = session.nodes[node.parent];
      if (!node) return null;
    }
    for (let i = path.length - 1; i >= 0; i--) {
      for (const patch of path[i].patches) tree = patchPieces(tree, patch);
      entry.replayedNodes++;
      this.remember(entry, path[i], tree);
    }
    const leaf = session.nodes[leafId];
    this.remember(entry, leaf, tree);
    return tree;
  }
}

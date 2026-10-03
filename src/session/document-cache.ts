import type { SessionNode, Span, StellaSession } from "../types/session";
import { pieceSpans, pieceText, pieceLineAt, pieceLineStart, type PieceTree } from "./piece-tree";
import { paragraphProjection, patchParagraphPieces, type SessionParagraph } from "./paragraph-index";
import { sourceFingerprint } from "./fingerprint";

export interface SessionDocument {
  readonly revision: number;
  readonly rootId: string;
  readonly leafId: string;
  readonly checkpoint: string;
  readonly paragraphs: readonly SessionParagraph[];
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
  checkpoint: string;
  parentCheckpoint: string;
  append?: { author: Span["author"]; text: string };
}
interface Entry {
  nodes: StellaSession["nodes"];
  rootId: string;
  revision: number;
  trees: Map<string, CachedNode>;
  projection?: SessionDocument;
  content?: { tree: PieceTree; text?: string; spans?: readonly Readonly<Span>[]; paragraphs?: readonly SessionParagraph[] };
  replayedNodes: number;
  materializations: number;
  paragraphMaterializations: number;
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
      entry = { nodes: session.nodes, rootId: session.meta.rootId, revision, trees: new Map(), replayedNodes: 0, materializations: 0, paragraphMaterializations: 0 };
      this.entries.set(session, entry);
    }
    if (entry.projection?.leafId === leafId) return entry.projection;
    const resolved = this.resolve(session, entry, leafId);
    const tree = resolved?.tree ?? null;
    const content = entry.content?.tree === tree ? entry.content : { tree };
    entry.content = content;
    const state = entry;
    const integer = (n: number) => { if (!Number.isFinite(n)) throw new RangeError("유효한 본문 위치가 아닙니다."); return Math.trunc(n); };
    const projection: SessionDocument = Object.freeze({
      revision, rootId: session.meta.rootId, leafId,
      get checkpoint() { return resolved?.checkpoint ?? "invalid"; },
      length: tree?.length ?? 0, lineCount: (tree?.breaks ?? 0) + 1,
      get paragraphs() {
        if (!content.paragraphs) { content.paragraphs = paragraphProjection(tree); state.paragraphMaterializations++; }
        return content.paragraphs;
      },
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
    if (parent) entry.trees.set(parent.node.id, parent);
    const append = this.appendValue(node);
    if (old?.node === node && old.append && append && append.author === old.append.author && append.text.startsWith(old.append.text)) {
      const tree = patchParagraphPieces(old.tree,
        { op: "append", spans: [{ author: append.author, text: append.text.slice(old.append.text.length) }] },
        node.id, 0, old.append.text.length);
      this.remember(entry, node, tree, old.parentCheckpoint);
    }
  }

  inspect(session: StellaSession) {
    const entry = this.entries.get(session);
    return { cachedRoots: entry?.trees.size ?? 0, replayedNodes: entry?.replayedNodes ?? 0,
      materializations: entry?.materializations ?? 0, paragraphMaterializations: entry?.paragraphMaterializations ?? 0, limit: LIMIT };
  }

  private appendValue(node: SessionNode | undefined) {
    const patch = node?.patches.length === 1 ? node.patches[0] : undefined;
    return patch?.op === "append" && patch.spans.length === 1
      ? { author: patch.spans[0].author, text: patch.spans[0].text } : undefined;
  }

  private remember(entry: Entry, node: SessionNode, tree: PieceTree, parentCheckpoint: string): CachedNode {
    // Capture strings/scalars, not the live mutable patch objects. Hash only on demand.
    const witness = [parentCheckpoint, node.id, node.parent, node.patches.map(p => p.op === "delete"
      ? [p.op, p.from, p.to] : [p.op, p.op === "append" ? null : p.from, p.op === "append" ? null : p.to,
        p.spans.map(s => [s.author, s.text])])];
    let checkpoint: string | undefined;
    const cached = { tree, node, append: this.appendValue(node), parentCheckpoint,
      get checkpoint() { return checkpoint ??= sourceFingerprint(JSON.stringify(witness)); } };
    entry.trees.delete(node.id);
    entry.trees.set(node.id, cached);
    while (entry.trees.size > LIMIT) entry.trees.delete(entry.trees.keys().next().value!);
    return cached;
  }

  private resolve(session: StellaSession, entry: Entry, leafId: string): CachedNode | undefined {
    const path: SessionNode[] = [];
    const seen = new Set<string>();
    let node: SessionNode | undefined = session.nodes[leafId];
    let tree: PieceTree = null;
    let result: CachedNode | undefined;
    if (!node) return undefined;
    while (node) {
      if (seen.has(node.id)) return undefined;
      seen.add(node.id);
      const cached = entry.trees.get(node.id);
      if (cached && cached.node === node) { result = cached; tree = cached.tree; break; }
      path.push(node);
      if (node.parent == null) break;
      node = session.nodes[node.parent];
      if (!node) return undefined;
    }
    for (let i = path.length - 1; i >= 0; i--) {
      for (let p = 0; p < path[i].patches.length; p++) tree = patchParagraphPieces(tree, path[i].patches[p], path[i].id, p);
      entry.replayedNodes++;
      result = this.remember(entry, path[i], tree, result?.checkpoint ?? "root");
    }
    if (result) { entry.trees.delete(leafId); entry.trees.set(leafId, result); }
    return result;
  }
}

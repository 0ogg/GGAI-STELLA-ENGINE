import type { Patch, Span } from "../types/session";
import { normalize } from "../util/session-text";

type Tree = Leaf | Branch;
interface Base { readonly length: number; readonly breaks: number; readonly height: number }
export interface PieceMark { readonly offset: number; readonly id: string }
interface Leaf extends Base { readonly span: Readonly<Span>; readonly marks: readonly PieceMark[] }
interface Branch extends Base { readonly left: Tree; readonly right: Tree }
export type PieceTree = Tree | null;
const CHUNK = 1024;
const length = (tree: PieceTree) => tree?.length ?? 0;
const height = (tree: PieceTree) => tree?.height ?? 0;

function leaf(author: Span["author"], text: string, marks: readonly PieceMark[] = []): PieceTree {
  if (!text) return null;
  let breaks = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) breaks++;
  return Object.freeze({ span: Object.freeze({ author, text }), marks: Object.freeze(marks.map(m => Object.freeze({ ...m }))),
    length: text.length, breaks, height: 1 });
}
function branch(left: Tree, right: Tree): Tree {
  return Object.freeze({ left, right, length: left.length + right.length,
    breaks: left.breaks + right.breaks, height: Math.max(left.height, right.height) + 1 });
}
function balance(left: Tree, right: Tree): Tree {
  if (left.height > right.height + 1 && "left" in left) {
    if (height(left.left) >= height(left.right)) return branch(left.left, branch(left.right, right));
    const pivot = left.right as Branch;
    return branch(branch(left.left, pivot.left), branch(pivot.right, right));
  }
  if (right.height > left.height + 1 && "left" in right) {
    if (height(right.right) >= height(right.left)) return branch(branch(left, right.left), right.right);
    const pivot = right.left as Branch;
    return branch(branch(left, pivot.left), branch(pivot.right, right.right));
  }
  return branch(left, right);
}
export function concatPieces(left: PieceTree, right: PieceTree): PieceTree {
  if (!left) return right;
  if (!right) return left;
  if (left.height > right.height + 1 && "left" in left) {
    return balance(left.left, concatPieces(left.right, right)!);
  }
  if (right.height > left.height + 1 && "left" in right) {
    return balance(concatPieces(left, right.left)!, right.right);
  }
  return branch(left, right);
}
export function piecesFromSpans(spans: readonly Readonly<Span>[], marks: readonly PieceMark[] = []): PieceTree {
  const pieces: Tree[] = [];
  let offset = 0, markIndex = 0;
  for (const span of spans) {
    for (let i = 0; i < span.text.length; i += CHUNK) {
      const text = span.text.slice(i, i + CHUNK), local: PieceMark[] = [];
      while (markIndex < marks.length && marks[markIndex].offset < offset + text.length) {
        const mark = marks[markIndex++];
        if (mark.offset >= offset) local.push({ id: mark.id, offset: mark.offset - offset });
      }
      pieces.push(leaf(span.author, text, local)!);
      offset += text.length;
    }
  }
  const join = (from: number, to: number): PieceTree => {
    if (from === to) return null;
    if (to - from === 1) return pieces[from];
    const mid = (from + to) >>> 1;
    return concatPieces(join(from, mid), join(mid, to));
  };
  return join(0, pieces.length);
}
export function splitPieces(tree: PieceTree, at: number): [PieceTree, PieceTree] {
  if (!tree) return [null, null];
  if (at <= 0) return [null, tree];
  if (at >= tree.length) return [tree, null];
  if ("span" in tree) return [
    leaf(tree.span.author, tree.span.text.slice(0, at), tree.marks.filter(m => m.offset < at)),
    leaf(tree.span.author, tree.span.text.slice(at), tree.marks.filter(m => m.offset >= at).map(m => ({ id: m.id, offset: m.offset - at }))),
  ];
  if (at < tree.left.length) {
    const [a, b] = splitPieces(tree.left, at);
    return [a, concatPieces(b, tree.right)];
  }
  const [a, b] = splitPieces(tree.right, at - tree.left.length);
  return [concatPieces(tree.left, a), b];
}
export function patchPieces(tree: PieceTree, patch: Patch): PieceTree {
  if (patch.op === "append") return concatPieces(tree, piecesFromSpans(patch.spans));
  if (patch.op === "delete" && patch.from >= patch.to) return tree;
  const [left, rest] = splitPieces(tree, patch.from);
  const [, right] = splitPieces(rest, patch.to - patch.from);
  return concatPieces(concatPieces(left, patch.op === "replace" ? piecesFromSpans(patch.spans) : null), right);
}
export function pieceSpans(tree: PieceTree): Span[] {
  const spans: Span[] = [];
  const visit = (part: PieceTree): void => {
    if (!part) return;
    if ("span" in part) spans.push({ ...part.span });
    else { visit(part.left); visit(part.right); }
  };
  visit(tree);
  return normalize(spans);
}

/** Marks shift with persistent pieces; only visited range contributes output. */
export function pieceMarks(tree: PieceTree, from = 0, to = length(tree)): PieceMark[] {
  const out: PieceMark[] = [];
  const visit = (part: PieceTree, start: number): void => {
    if (!part || start >= to || start + part.length <= from) return;
    if ("span" in part) {
      for (const mark of part.marks) if (start + mark.offset >= from && start + mark.offset < to)
        out.push({ id: mark.id, offset: start + mark.offset });
    } else { visit(part.left, start); visit(part.right, start + part.left.length); }
  };
  visit(tree, 0);
  return out;
}
export function pieceText(tree: PieceTree, from = 0, to = length(tree)): string {
  const parts: string[] = [];
  const visit = (part: PieceTree, start: number): void => {
    if (!part || start >= to || start + part.length <= from) return;
    if ("span" in part) parts.push(part.span.text.slice(Math.max(0, from - start), Math.max(0, to - start)));
    else { visit(part.left, start); visit(part.right, start + part.left.length); }
  };
  visit(tree, 0);
  return parts.join("");
}
/** Zero-based source line at UTF-16 offset. CR remains ordinary content, LF starts a line. */
export function pieceLineAt(tree: PieceTree, offset: number): number {
  if (!tree || offset <= 0) return 0;
  if (offset >= tree.length) return tree.breaks;
  if ("span" in tree) {
    let count = 0;
    for (let i = 0; i < offset; i++) if (tree.span.text.charCodeAt(i) === 10) count++;
    return count;
  }
  return offset <= tree.left.length ? pieceLineAt(tree.left, offset)
    : tree.left.breaks + pieceLineAt(tree.right, offset - tree.left.length);
}
/** Start offset of a zero-based line, clamped to the end if it does not exist. */
export function pieceLineStart(tree: PieceTree, line: number): number {
  if (!tree || line <= 0) return 0;
  if (line > tree.breaks) return tree.length;
  if ("span" in tree) {
    for (let i = 0; i < tree.length; i++) if (tree.span.text.charCodeAt(i) === 10 && --line === 0) return i + 1;
    return tree.length;
  }
  return line <= tree.left.breaks ? pieceLineStart(tree.left, line)
    : tree.left.length + pieceLineStart(tree.right, line - tree.left.breaks);
}

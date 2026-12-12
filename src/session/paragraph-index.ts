import type { Patch } from "../types/session";
import { spansLength } from "../util/session-text";
import { listParagraphRanges as ranges } from "../util/paragraph-regen";
import { concatPieces, patchPieces, pieceLineAt, pieceLineStart, pieceMarks, pieceSpans, pieceText,
  piecesFromSpans, splitPieces, type PieceTree, type PieceMark } from "./piece-tree";

export interface SessionParagraph {
  readonly id: string;
  readonly index: number;
  readonly from: number;
  readonly to: number;
  readonly source: string;
  /** Existing translation lookup key, deliberately NOT identity. */
  readonly hash: string;
}
/** Retokenize only touched source lines; untouched markers remain shared in the rope.
 * Boundary insertions follow the original content. Interior splits keep the left ID;
 * merges keep the first surviving/replacement candidate, retiring the other IDs.
 */
export function patchParagraphPieces(tree: PieceTree, patch: Patch, nodeId: string, patchIndex: number, insertionBase = 0): PieceTree {
  const length = tree?.length ?? 0;
  if (patch.op === "append" || (patch.op === "replace" && patch.from === length && patch.to === length)) {
    const text = patch.spans.map(s => s.text).join("");
    const continuing = length > 0 && pieceText(tree, length - 1, length) !== "\n";
    const marks = ranges(text).filter(p => p.from !== 0 || !continuing)
      .map(p => ({ offset: p.from, id: "p1:" + JSON.stringify([nodeId, patchIndex, p.from + insertionBase]) }));
    return concatPieces(tree, piecesFromSpans(patch.spans, marks));
  }
  if (patch.op === "delete" && patch.from >= patch.to) return tree;
  const from = Math.max(0, Math.min(length, patch.from));
  const to = Math.max(from, Math.min(length, patch.to));
  const inserted = patch.op === "delete" ? 0 : spansLength(patch.spans);
  if (from === to && inserted === 0) return tree;
  const start = pieceLineStart(tree, pieceLineAt(tree, from));
  const end = pieceLineStart(tree, pieceLineAt(tree, to) + 1);
  const old = ranges(pieceText(tree, start, end));
  const marks = new Map(pieceMarks(tree, start, end).map(m => [m.offset, m.id]));
  const candidates: PieceMark[] = [];
  const replacementStart = patch.op === "replace" ? patch.spans.map(s => s.text).join("").search(/[^\n]/) : -1;
  for (const paragraph of old) {
    const a = paragraph.from + start, b = paragraph.to + start, id = marks.get(a);
    if (!id) continue;
    if (a < from) candidates.push({ offset: a, id });
    else if (a >= to) candidates.push({ offset: a + inserted - (to - from), id });
    else if (replacementStart >= 0 && candidates.every(c => c.offset !== from + replacementStart))
      candidates.push({ offset: from + replacementStart, id });
    else if (b > to) candidates.push({ offset: from + inserted, id });
  }
  const changed = patchPieces(tree, patch);
  const newEnd = end + inserted - (to - from);
  const [left, rest] = splitPieces(changed, start);
  const [middle, right] = splitPieces(rest, newEnd - start);
  const updated = ranges(pieceText(middle));
  const used = new Set<string>(), nextMarks: PieceMark[] = [];
  candidates.sort((a, b) => a.offset - b.offset);
  let candidateIndex = 0;
  for (const paragraph of updated) {
    const a = paragraph.from + start, b = paragraph.to + start;
    while (candidateIndex < candidates.length && candidates[candidateIndex].offset < a) candidateIndex++;
    let id: string | undefined;
    while (candidateIndex < candidates.length && candidates[candidateIndex].offset < b) {
      const candidate = candidates[candidateIndex++];
      if (!id && !used.has(candidate.id)) id = candidate.id;
    }
    id ??= "p1:" + JSON.stringify([nodeId, patchIndex, a - from + insertionBase]);
    used.add(id);
    nextMarks.push({ offset: paragraph.from, id });
  }
  return concatPieces(concatPieces(left, piecesFromSpans(pieceSpans(middle), nextMarks)), right);
}

/** 번역 키가 바뀐 문단 한 건 — 옛 키(from)의 번역을 새 키(to)에서도 찾게 한다. */
export interface ParagraphRekey { from: string; to: string }

/**
 * 원문 수정 전·후 문단 목록에서 **같은 문단(id)인데 내용은 그대로이고 번역 키만 달라진** 것을 모은다.
 * 번역 키는 `내용 + 앞 문단`이라, 한 문단을 고치면(재생성 적용·손 수정·삭제·삽입) 바로 아래 문단의
 * 키가 따라 바뀐다. 글자 비교가 아니라 문단 식별자로 맞추므로, 같은 대사가 반복돼도 엉뚱한 자리의
 * 번역을 끌어오지 않는다. 내용이 바뀐 문단은 대상이 아니다(그 번역은 낡은 것).
 */
export function rekeyedParagraphs(before: readonly SessionParagraph[], after: readonly SessionParagraph[]): ParagraphRekey[] {
  const previous = new Map(before.map(p => [p.id, p]));
  const out: ParagraphRekey[] = [];
  for (const p of after) {
    const old = previous.get(p.id);
    if (old && old.hash !== p.hash && old.source === p.source) out.push({ from: old.hash, to: p.hash });
  }
  return out;
}

export function paragraphProjection(tree: PieceTree): readonly SessionParagraph[] {
  const marks = new Map(pieceMarks(tree).map(m => [m.offset, m.id]));
  return Object.freeze(ranges(pieceText(tree)).map((range, index) => {
    const id = marks.get(range.from);
    if (!id) throw new Error("문단 식별자 인덱스가 본문과 일치하지 않습니다.");
    return Object.freeze({ ...range, id, index });
  }));
}

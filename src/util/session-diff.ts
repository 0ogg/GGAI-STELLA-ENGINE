import type { Patch } from "../types/session";

/**
 * 본문 편집 한 덩어리의 좌표. 소설 편집기(`NovelEditor.pending`)가 기준 문서에 대한 변경 구간을
 * 이 모양으로 돌려주고, 세션창이 저장용 패치로 바꾼다(`displayDiffToStoredPatch`).
 */
export interface TextDiff {
  /** old 문자열 기준 치환 구간 시작 (UTF-16 code unit). */
  from: number;
  /** old 문자열 기준 치환 구간 끝 (exclusive). */
  to: number;
  /** 중간 구간을 대체할 새 문자열. 삭제만 하는 경우 "". */
  inserted: string;
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * 두 글의 차이를 **한 덩어리 최소 구간**(앞뒤 공통 부분 제외)으로 구한다. 같으면 null.
 * 서로게이트 쌍(이모지 등) 한가운데서 자르지 않는다.
 */
export function textDiff(before: string, after: string): TextDiff | null {
  if (before === after) return null;
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  if (start > 0 && isLowSurrogate(before.charCodeAt(start))) start--;
  let endBefore = before.length, endAfter = after.length;
  while (endBefore > start && endAfter > start && before.charCodeAt(endBefore - 1) === after.charCodeAt(endAfter - 1)) {
    endBefore--; endAfter--;
  }
  if (endBefore < before.length && isLowSurrogate(before.charCodeAt(endBefore))) { endBefore++; endAfter++; }
  return { from: start, to: endBefore, inserted: after.slice(start, endAfter) };
}

/**
 * 저장 본문 좌표의 바뀐 구간을 노드 patch 하나로 바꾼다. 끝에 덧붙이면 append, 지우기만 하면 delete,
 * 그 외엔 그 구간만 replace — 바뀌지 않은 글의 작성자(AI/사용자)와 챗 메시지 경계는 그대로 남는다.
 */
export function rangePatch(from: number, to: number, inserted: string, baselineLength: number): Patch {
  if (from === baselineLength && to === baselineLength && inserted.length > 0) {
    return { op: "append", spans: [{ author: "user", text: inserted }] };
  }
  if (inserted.length === 0) return { op: "delete", from, to };
  return { op: "replace", from, to, spans: [{ author: "user", text: inserted }] };
}

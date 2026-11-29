import type { StellaSession } from "../types/session";
import { pathToLeaf } from "./session-text";

/**
 * 소설 본문을 로어북 스캔 깊이의 "메시지" 단위로 나눈다.
 *
 * 챗의 스캔 깊이는 최근 메시지 N개다. 소설에는 메시지가 없으므로 같은 의미가 되도록 노드로 센다:
 * AI 생성(이어쓰기·재생성) 한 번이 한 단위, 그 사이에 이어서 쓴 사용자 글은 한 덩어리(챗이
 * 연속된 같은 쪽 메시지를 묶는 것과 같다 — 타이핑 중 자동 저장마다 생기는 작은 노드가 깊이를
 * 잡아먹지 않게 한다). 기존 구간을 고친 편집 노드는 새 단위를 만들지 않고 해당 위치의 글만 바꾼다.
 *
 * 단위의 경계는 각 패치를 따라 옮겨 최종 본문 기준 위치로 유지한다. 반환값은 최종 본문을
 * 경계로 자른 조각들이며 이어 붙이면 `text` 와 같다(숨긴 단위 제외). `text` 는 숨김을 빼지 않은 전체 본문이어야 한다. 순수 함수.
 */
export function novelScanUnits(
  session: StellaSession,
  leafId: string,
  text: string,
  hiddenNodeIds: ReadonlySet<string> = new Set()
): string[] {
  const path = pathToLeaf(session, leafId);
  // 단위 시작 위치(오름차순)와 그 단위를 만든 쪽.
  const starts: number[] = [];
  const owners: ("seed" | "ai" | "user")[] = [];
  // 단위에 글을 덧붙인 노드들 — 모두 'AI에게 숨김'이면 그 단위는 스캔에서도 뺀다(전송본과 같게).
  const writers: Set<string>[] = [];
  let length = 0;
  for (const node of path) {
    const owner = node.kind === "root" ? "seed" : node.kind.startsWith("ai-") ? "ai" : "user";
    for (const patch of node.patches) {
      if (patch.op === "append") {
        const added = patch.spans.reduce((n, s) => n + s.text.length, 0);
        if (!added) continue;
        // 편집 노드가 끝에 덧붙인 글은 마지막 단위에 이어진다. 사용자 글끼리는 묶고, AI 생성은 매번 새 단위.
        const continues = starts.length > 0 &&
          (node.kind === "user-edit" || (owner === "user" && owners[owners.length - 1] === "user"));
        if (!continues) { starts.push(length); owners.push(owner); writers.push(new Set()); }
        writers[writers.length - 1].add(node.id);
        length += added;
        continue;
      }
      const from = Math.max(0, Math.min(patch.from, length));
      const to = Math.max(from, Math.min(patch.to, length));
      const inserted = patch.op === "replace" ? patch.spans.reduce((n, s) => n + s.text.length, 0) : 0;
      const delta = inserted - (to - from);
      for (let i = 0; i < starts.length; i++) {
        if (starts[i] >= to) starts[i] += delta;      // 고친 구간 뒤 — 함께 밀린다.
        else if (starts[i] > from) starts[i] = from;  // 고친 구간 안 — 구간 시작으로 모인다.
      }
      length += delta;
    }
  }
  if (!starts.length) return text ? [text] : [];
  const units: string[] = [];
  for (let i = 0; i < starts.length; i++) {
    if ([...writers[i]].every((id) => hiddenNodeIds.has(id))) continue;
    const begin = Math.min(starts[i], text.length);
    const end = i + 1 < starts.length ? Math.min(starts[i + 1], text.length) : text.length;
    if (end > begin) units.push(text.slice(begin, end));
  }
  // 경계 계산이 본문과 어긋나도(첨부 설명 등 덧붙은 글) 앞쪽 글이 스캔에서 빠지지 않게 남은 글을 붙인다.
  const first = Math.min(starts[0], text.length);
  if (first > 0) units.unshift(text.slice(0, first));
  return units.filter((u) => u.trim());
}

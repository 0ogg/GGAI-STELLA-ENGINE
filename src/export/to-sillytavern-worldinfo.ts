/**
 * 통합 로어북 → SillyTavern 월드인포 JSON (익스포트).
 *
 * `parse-sillytavern.ts` 의 역방향이다. 두 함수의 필드 대응이 어긋나면 왕복이 깨지므로
 * 매핑을 바꿀 때는 반드시 양쪽을 같이 고친다.
 *
 * ST 숫자 UID 는 보존한다. Stella에서 만든 UUID 항목만 비어 있는 번호를 배정한다.
 *
 * 순수 함수 — vault 접근 없음.
 */

import type { StellaLorebook, StellaLorebookEntry } from "../types/lorebook";

/** 통합 position → ST position 번호. */
const POSITION_NUM: Record<StellaLorebookEntry["position"], number> = {
  before_char: 0,
  after_char: 1,
  before_examples: 2,
  after_examples: 3,
  at_depth: 4,
};

/** 통합 role → ST role 번호. */
const ROLE_NUM: Record<StellaLorebookEntry["role"], number> = {
  system: 0,
  user: 1,
  assistant: 2,
};

/** 엔트리 하나를 ST 월드인포 항목으로. `uid` 는 호출부가 매기는 번호. */
export function entryToSillyTavern(
  entry: StellaLorebookEntry,
  uid: number
): Record<string, unknown> {
  return {
    uid,
    key: [...entry.keys],
    keysecondary: [...entry.secondaryKeys],
    comment: entry.name,
    content: entry.content,
    constant: entry.constant,
    vectorized: false,
    selective: entry.selective,
    selectiveLogic: entry.selectiveLogic,
    addMemo: entry.addMemo,
    order: entry.order,
    position: POSITION_NUM[entry.position] ?? 1,
    disable: !entry.enabled,
    excludeRecursion: entry.excludeRecursion,
    preventRecursion: entry.preventRecursion,
    delayUntilRecursion: entry.delayUntilRecursion,
    probability: entry.probability,
    useProbability: true,
    depth: entry.depth,
    group: entry.group,
    groupOverride: false,
    groupWeight: entry.groupWeight,
    scanDepth: entry.scanDepth,
    caseSensitive: entry.caseSensitive,
    matchWholeWords: entry.matchWholeWords,
    useGroupScoring: null,
    automationId: "",
    role: ROLE_NUM[entry.role] ?? 0,
    sticky: entry.sticky ?? 0,
    cooldown: entry.cooldown ?? 0,
    delay: entry.delay ?? 0,
    displayIndex: uid,
  };
}

/** 원본 숫자 UID를 우선 예약한 뒤 UUID·병합 충돌 항목에 빈 번호를 배정한다. */
export function allocateLorebookEntryIds(items: readonly StellaLorebookEntry[]): number[] {
  const numericUid = (uid: string): number | null =>
    /^(0|[1-9]\d*)$/.test(uid) && Number.isSafeInteger(Number(uid)) ? Number(uid) : null;
  const reserved = new Set(items.map(e => numericUid(e.uid)).filter((v): v is number => v !== null));
  const used = new Set<number>();
  let next = 0;
  return items.map((entry) => {
    let uid = numericUid(entry.uid);
    if (uid === null || used.has(uid)) {
      while (reserved.has(next) || used.has(next)) next++;
      uid = next++;
    }
    used.add(uid);
    return uid;
  });
}

/** 책 하나 → ST 월드인포. 재임포트용 이름도 남긴다. */
export function lorebookToSillyTavern(book: StellaLorebook): Record<string, unknown> {
  const entries: Record<string, unknown> = {};
  const ids = allocateLorebookEntryIds(book.entries);
  book.entries.forEach((entry, index) => {
    const uid = ids[index];
    entries[String(uid)] = entryToSillyTavern(entry, uid);
  });
  return { name: book.meta.name, entries };
}

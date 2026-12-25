/**
 * 리모컨에 올린 항목 id 의 순수 계산 — 옛 id 옮기기, 보이는 이름 기억, 지금 쓸 수 없는 항목의 이름 (설정 스펙.md).
 * id 규칙과 저장은 `views/detail/remote-config.ts` 가 맡는다.
 */

/** 확장 목록의 스위치 하나로 합쳐져 없어진 줄("○○ 사용")의 id. */
const REMOVED_ROW_IDS: ReadonlySet<string> = new Set([
  "row:stella:translation::translation.enabled",
  "row:stella:illustration::illustration.enabled",
  "row:stella:summary::summarize.enabled",
  "row:stella:lorebook-gen::lorebookPlus.autoGen",
  "row:stella:repetition::반복 표현 알려주기",
]);

/**
 * 올려 둔 별을 지금 화면에 맞춘다 — "로어북 자동 기록"의 줄이 제 패널(`stella:lorebook-gen`)로 나뉘기 전의
 * id 를 새 id 로 옮기고, 없어진 줄의 별은 내린다.
 * 순서는 그대로이고, 바뀔 것이 없으면 받은 목록을 그대로 돌려준다(그래서 여러 번 불러도 한 번만 바뀐다).
 */
export function migrateRemoteItemIds(ids: string[]): string[] {
  const from = "row:stella:lorebook-plus::lorebookPlus.autoGen";
  const to = "row:stella:lorebook-gen::lorebookPlus.autoGen";
  const moved = ids.map((id) =>
    typeof id === "string" && id.startsWith(from) ? to + id.slice(from.length) : id
  );
  const next = moved.filter((id) => !REMOVED_ROW_IDS.has(id));
  if (next.length === ids.length && next.every((id, index) => id === ids[index])) return ids;
  return [...new Set(next)];
}

/**
 * 목록형 확장 설정(정규식·변수)의 항목 하나를 가리키는 줄 열쇠 — 항목 id 는 `row:<패널 id>::<범위>::<항목>` 이 된다.
 * 범위는 같은 항목 열쇠가 다른 목록에 있어도 겹치지 않게 한다(모든 세션 공통 / 이 세션 / 시나리오 …).
 */
export function listItemRowKey(scope: string, itemKey: string): string {
  return `${scope}::${itemKey}`;
}

export type RemoteItemLabels = Record<string, string>;

/**
 * 올린 항목의 보이는 이름을 갱신한다. 내려간 항목의 이름은 버린다.
 * 달라진 것이 없으면 받은 객체를 그대로 돌려준다(호출자는 그때 저장하지 않는다).
 */
export function mergeRemoteItemLabels(
  current: RemoteItemLabels | undefined,
  ids: readonly string[],
  shown: Iterable<{ id: string; label: string }>
): RemoteItemLabels | undefined {
  const fresh = new Map([...shown].map((item) => [item.id, item.label]));
  const next: RemoteItemLabels = {};
  for (const id of ids) {
    const label = fresh.get(id) ?? current?.[id];
    if (typeof label === "string" && label) next[id] = label;
  }
  const before = Object.keys(current ?? {});
  const same = before.length === Object.keys(next).length && before.every((id) => current?.[id] === next[id]);
  return same ? current : next;
}

/** 이름을 찾는 데 쓰는 표들 — 화면 쪽이 넘긴다. */
export interface RemoteItemNames {
  /** 별을 찍었을 때·그려졌을 때 기억해 둔 이름. */
  remembered?: RemoteItemLabels;
  /** 파라미터 키 → 이름. */
  param(key: string): string | undefined;
  /** 확장 id → 이름. */
  extension(id: string): string | undefined;
  /** 활성 설정 경로(`묶음.항목`) → 이름. */
  setting(path: string): string;
  /** 설정 경로가 없는 확장 설정 줄의 열쇠 → 지금 화면의 줄 이름. */
  row(panelId: string, key: string): string | undefined;
}

/** 지금 그릴 수 없는 항목(꺼진 확장, 다른 프롬프트 세트의 항목, 이 모델에 없는 파라미터)을 부르는 이름. */
export function unavailableRemoteItemLabel(id: string, names: RemoteItemNames): string {
  const remembered = names.remembered?.[id];
  if (remembered) return remembered;
  const colon = id.indexOf(":");
  if (colon < 0) return id;
  const kind = id.slice(0, colon);
  const rest = id.slice(colon + 1);
  if (kind === "param") return names.param(rest) ?? rest;
  if (kind === "panel") return names.extension(rest) ?? rest;
  const split = rest.indexOf("::");
  if (kind === "row" && split >= 0) {
    const panelId = rest.slice(0, split);
    const key = rest.slice(split + 2).replace(/#\d+$/, "");
    if (/^[A-Za-z]+\.[A-Za-z]+$/.test(key)) return names.setting(key);
    const label = names.row(panelId, key) ?? key;
    const extension = names.extension(panelId);
    return extension ? `${extension} · ${label}` : label;
  }
  return rest;
}

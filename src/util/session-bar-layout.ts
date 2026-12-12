/**
 * 세션창 하단 막대의 아랫줄 구성 — 순서·폴더의 순수 계산 (하단 막대 스펙.md).
 *
 * 저장 형식은 플러그인 설정(`data.sessionBar`)의 JSON 그대로다. 화면(DOM)·옵시디언에 의존하지 않는다.
 * 소설·챗이 같은 구성을 쓴다 — 그 화면에서 쓸 수 없는 버튼(챗 전용, 꺼진 확장)은 지우지 않고
 * 그릴 때만 건너뛴다. 그래야 확장을 다시 켜면 원래 자리로 돌아온다.
 */

export interface SessionBarFolder {
  /** 폴더 식별자 — 버튼 id 와 겹치지 않게 `folder:` 로 시작한다. */
  folder: string;
  name: string;
  /** lucide 아이콘 이름. */
  icon: string;
  items: string[];
}
/** 버튼 id 문자열 또는 폴더. */
export type SessionBarEntry = string | SessionBarFolder;

export interface SessionBarLayout {
  entries: SessionBarEntry[];
  /** 아랫줄 펼침 상태 — QR 바처럼 전역으로 기억한다. */
  open?: boolean;
}

/** 내장 버튼 id. 확장이 등록한 버튼은 확장이 정한 id(`stella:phone:open` 등)를 그대로 쓴다. */
export const BAR_TRANSLATE = "translate";
export const BAR_ILLUSTRATE = "illustrate";
export const BAR_PARA_REGEN = "para-regen";
export const BAR_SAVE = "save";
export const BAR_AUTHOR_NOTE = "author-note";
export const BAR_PROACTIVE = "proactive";

/** 처음 쓰는 사람에게 주는 다섯 개 (카드: 앞의 다섯 개는 기본 제공). */
export const DEFAULT_BAR_ENTRIES: readonly string[] = [
  BAR_TRANSLATE, BAR_ILLUSTRATE, BAR_PARA_REGEN, BAR_SAVE, BAR_AUTHOR_NOTE,
];
/** 평소(접힌) 상태에 보이는 개수와, 그중 왼쪽에 놓는 개수. */
export const BAR_PINNED_COUNT = 5;
export const BAR_PINNED_LEFT = 3;

export const DEFAULT_FOLDER_ICON = "folder";
/** 폴더 아이콘으로 고를 수 있는 목록. */
export const FOLDER_ICONS: readonly string[] = [
  "folder", "star", "heart", "bookmark", "zap", "sparkles", "wrench", "music",
  "image", "message-circle", "book-open", "smile", "flag", "box", "layers", "coffee",
];

export function isBarFolder(entry: SessionBarEntry): entry is SessionBarFolder {
  return typeof entry !== "string";
}

/** 드래그·넣기·빼기가 가리키는 위치. parent 가 null 이면 막대 줄, 아니면 그 폴더 안. */
export interface BarSlot {
  parent: string | null;
  index: number;
}

/**
 * 저장된 값을 안전한 구성으로 만든다. 저장된 적이 없으면 기본 다섯 개.
 * 같은 버튼이 두 번 나오면 처음 것만 남긴다(막대에 같은 버튼이 두 개 뜨지 않게).
 */
export function normalizeBarLayout(raw: unknown): SessionBarLayout {
  const source = raw && typeof raw === "object" ? (raw as { entries?: unknown; open?: unknown }) : null;
  if (!source || !Array.isArray(source.entries)) return { entries: [...DEFAULT_BAR_ENTRIES] };
  const seen = new Set<string>();
  const take = (id: unknown): id is string => {
    if (typeof id !== "string" || !id || id.startsWith("folder:") || seen.has(id)) return false;
    seen.add(id);
    return true;
  };
  const entries: SessionBarEntry[] = [];
  for (const entry of source.entries) {
    if (typeof entry === "string") {
      if (take(entry)) entries.push(entry);
    } else if (entry && typeof entry === "object") {
      const f = entry as Partial<SessionBarFolder>;
      if (typeof f.folder !== "string" || !f.folder.startsWith("folder:") || seen.has(f.folder)) continue;
      seen.add(f.folder);
      entries.push({
        ...f,
        folder: f.folder,
        name: typeof f.name === "string" && f.name.trim() ? f.name : "폴더",
        icon: typeof f.icon === "string" && f.icon ? f.icon : DEFAULT_FOLDER_ICON,
        items: (Array.isArray(f.items) ? f.items : []).filter(take),
      });
    }
  }
  return { entries, ...(source.open === true ? { open: true } : {}) };
}

/** 구성에 이미 들어 있는 버튼 id 전부(폴더 안 포함). */
export function placedBarIds(layout: SessionBarLayout): Set<string> {
  const out = new Set<string>();
  for (const entry of layout.entries) {
    if (isBarFolder(entry)) entry.items.forEach(id => out.add(id));
    else out.add(entry);
  }
  return out;
}

/**
 * 이 화면에서 실제로 그릴 줄. 쓸 수 없는 버튼은 건너뛰고, 그릴 버튼이 하나도 없는 폴더도 건너뛴다.
 */
export function visibleBarEntries(layout: SessionBarLayout, available: ReadonlySet<string>): SessionBarEntry[] {
  const out: SessionBarEntry[] = [];
  for (const entry of layout.entries) {
    if (isBarFolder(entry)) {
      const items = entry.items.filter(id => available.has(id));
      if (items.length) out.push({ ...entry, items });
    } else if (available.has(entry)) out.push(entry);
  }
  return out;
}

/** 넣을 수 있는 버튼 — 쓸 수 있는데 아직 막대에 없는 것(주어진 순서 유지). */
export function barPool(layout: SessionBarLayout, candidates: readonly string[]): string[] {
  const placed = placedBarIds(layout);
  return candidates.filter(id => !placed.has(id));
}

function cloneLayout(layout: SessionBarLayout): SessionBarLayout {
  return { ...layout, entries: layout.entries.map(e => isBarFolder(e) ? { ...e, items: [...e.items] } : e) };
}

function listOf(layout: SessionBarLayout, parent: string | null): SessionBarEntry[] | string[] | null {
  if (parent == null) return layout.entries;
  const folder = layout.entries.find((e): e is SessionBarFolder => isBarFolder(e) && e.folder === parent);
  return folder ? folder.items : null;
}

function idOf(entry: SessionBarEntry): string {
  return isBarFolder(entry) ? entry.folder : entry;
}

/** id(버튼 또는 폴더)가 지금 어디 있는지. 없으면 null. */
export function findBarEntry(layout: SessionBarLayout, id: string): BarSlot | null {
  for (let i = 0; i < layout.entries.length; i++) {
    const entry = layout.entries[i];
    if (idOf(entry) === id) return { parent: null, index: i };
    if (isBarFolder(entry)) {
      const at = entry.items.indexOf(id);
      if (at >= 0) return { parent: entry.folder, index: at };
    }
  }
  return null;
}

/**
 * 버튼·폴더를 옮긴다. `to.index` 는 옮기기 **전** 목록 기준 삽입 위치(그 칸 앞)다.
 * 폴더는 폴더 안에 넣을 수 없다(그 경우 그대로 돌려준다).
 */
export function moveBarEntry(layout: SessionBarLayout, id: string, to: BarSlot): SessionBarLayout {
  const from = findBarEntry(layout, id);
  if (!from) return layout;
  const next = cloneLayout(layout);
  const source = listOf(next, from.parent);
  const target = listOf(next, to.parent);
  if (!source || !target) return layout;
  const moving = source[from.index];
  if (isBarFolder(moving as SessionBarEntry) && to.parent != null) return layout;
  if (to.parent === id) return layout;
  let index = Math.max(0, Math.min(to.index, target.length));
  source.splice(from.index, 1);
  if (source === target && from.index < index) index--;
  (target as SessionBarEntry[]).splice(index, 0, moving as SessionBarEntry);
  return next;
}

/** 넣을 수 있는 버튼을 막대 줄 끝에 넣는다. 이미 있으면 그대로. */
export function addBarButton(layout: SessionBarLayout, id: string): SessionBarLayout {
  if (!id || id.startsWith("folder:") || placedBarIds(layout).has(id)) return layout;
  const next = cloneLayout(layout);
  next.entries.push(id);
  return next;
}

/**
 * 막대에서 뺀다. 버튼은 넣을 수 있는 목록으로 돌아간다.
 * 폴더를 빼면 안에 있던 버튼은 그 자리의 막대 줄로 나온다(같이 사라지지 않는다).
 */
export function removeBarEntry(layout: SessionBarLayout, id: string): SessionBarLayout {
  const at = findBarEntry(layout, id);
  if (!at) return layout;
  const next = cloneLayout(layout);
  const list = listOf(next, at.parent)!;
  const removed = list[at.index] as SessionBarEntry;
  if (isBarFolder(removed)) next.entries.splice(at.index, 1, ...removed.items);
  else list.splice(at.index, 1);
  return next;
}

/** 빈 폴더를 막대 줄 끝에 만든다. 이름은 "폴더 N" 중 안 쓰는 번호. */
export function addBarFolder(layout: SessionBarLayout, folderId: string): SessionBarLayout {
  if (!folderId.startsWith("folder:") || findBarEntry(layout, folderId)) return layout;
  const names = new Set(layout.entries.filter(isBarFolder).map(f => f.name));
  let n = 1;
  while (names.has(`폴더 ${n}`)) n++;
  const next = cloneLayout(layout);
  next.entries.push({ folder: folderId, name: `폴더 ${n}`, icon: DEFAULT_FOLDER_ICON, items: [] });
  return next;
}

/** 폴더 이름·아이콘 바꾸기. 빈 이름은 무시한다. */
export function patchBarFolder(layout: SessionBarLayout, folderId: string, patch: { name?: string; icon?: string }): SessionBarLayout {
  const next = cloneLayout(layout);
  const folder = next.entries.find((e): e is SessionBarFolder => isBarFolder(e) && e.folder === folderId);
  if (!folder) return layout;
  if (typeof patch.name === "string" && patch.name.trim()) folder.name = patch.name.trim();
  if (typeof patch.icon === "string" && patch.icon) folder.icon = patch.icon;
  return next;
}

/** 평소(접힌) 상태의 좌·우 배치 — 앞의 다섯 개 중 셋은 왼쪽, 나머지는 오른쪽(펼치기 옆). */
export function pinnedBarEntries(visible: readonly SessionBarEntry[]): { left: SessionBarEntry[]; right: SessionBarEntry[] } {
  const pinned = visible.slice(0, BAR_PINNED_COUNT);
  return { left: pinned.slice(0, BAR_PINNED_LEFT), right: pinned.slice(BAR_PINNED_LEFT) };
}

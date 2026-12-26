/**
 * 없어진 옛 저장 이름을 지금 이름으로 읽는다 — 옛 이름을 아는 코드는 이 파일뿐이다 (양방향 번역 스펙.md §6).
 *
 * 저장된 것을 읽는 경계(플러그인 데이터·session.json·translations.json)에서 한 번 부른다. 파일은 쓰지 않는다 —
 * 옛 이름은 메모리에서 사라지고, 다음에 저장할 때 디스크에서도 사라진다.
 * 새 이름이 이미 있으면 새 값이 이긴다. 옮길 것이 없으면 받은 객체를 그대로 돌려주고, 옮길 때도 키 순서와
 * 모르는 필드는 그대로 둔다(글자 단위 비교가 외부 수정으로 오인하지 않게).
 */

type Bag = Record<string, unknown>;

const SETTINGS_GROUP = { from: "pro", to: "bidirectional" };
const PROMPT_BUCKET = { from: "proConvert", to: "bidirectionalConvert" };
const PROMPT_ID = { from: "builtin:proConvert:1", to: "builtin:bidirectionalConvert:1" };
/** 없어진 집필 프로 집중 화면의 고정 목록 — 읽는 코드가 없어 버린다. */
const DEAD_DATA_KEY = "proFocusPins";
const DRAFT_FIELD = { from: "proDraft", to: "pendingDraft" };

const isBag = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
const has = (bag: Bag, key: string): boolean => Object.prototype.hasOwnProperty.call(bag, key);

/** 키 하나를 제자리에서 바꾼 사본. 새 키가 이미 있으면 옛 키만 빼고 `merge` 로 두 값을 합친다. */
function renameKey(
  bag: Bag,
  { from, to }: { from: string; to: string },
  merge: (current: unknown, old: unknown) => unknown = (current) => current
): Bag {
  if (!has(bag, from)) return bag;
  const taken = has(bag, to);
  return Object.fromEntries(
    Object.entries(bag).flatMap(([key, value]): [string, unknown][] => {
      if (key === from) return taken ? [] : [[to, value]];
      return key === to ? [[to, merge(value, bag[from])]] : [[key, value]];
    })
  );
}

/** 값 하나를 바꾼 사본. 같으면 받은 객체 그대로. */
function withValue(bag: Bag, key: string, value: unknown): Bag {
  return bag[key] === value ? bag : { ...bag, [key]: value };
}

/** 배열의 문자열을 바꾼다. 바뀐 것이 없으면 받은 배열 그대로, 바뀌면 겹친 것을 뺀다. */
function renameList(list: unknown, rename: (item: string) => string): unknown {
  if (!Array.isArray(list)) return list;
  const next = list.map((item) => (typeof item === "string" ? rename(item) : item));
  return next.every((item, index) => item === list[index]) ? list : [...new Set(next)];
}

/** 활성 설정 묶음 — 공통값, 공통값 기준 사본, 세션 메타에 같은 모양으로 들어 있다. */
export function renameLegacySettings<T>(settings: T): T {
  if (!isBag(settings)) return settings;
  // 두 이름이 다 있으면 항목마다 새 값이 이기고, 새 쪽에 없는 항목만 옛 값으로 채운다.
  const next = renameKey(settings, SETTINGS_GROUP, (current, old) =>
    isBag(current) && isBag(old) ? { ...old, ...current } : current
  );
  const group = next[SETTINGS_GROUP.to];
  if (!isBag(group) || group.promptId !== PROMPT_ID.from) return next as T;
  return withValue(next, SETTINGS_GROUP.to, { ...group, promptId: PROMPT_ID.to }) as T;
}

/** 설정 경로(`묶음` 또는 `묶음.항목`). */
function renameSettingPath(path: string): string {
  const { from, to } = SETTINGS_GROUP;
  return path === from || path.startsWith(`${from}.`) ? to + path.slice(from.length) : path;
}

/** 세션 메타 — 설정 묶음과 고정 목록. */
export function renameLegacySessionMeta<T>(meta: T): T {
  const next = renameLegacySettings(meta);
  if (!isBag(next)) return next;
  return withValue(next, "pinnedSettings", renameList(next.pinnedSettings, renameSettingPath)) as T;
}

/** 미디어 프롬프트 저장소 — 묶음 이름과, 기본 프롬프트를 고친 사본의 id. */
export function renameLegacyMediaPrompts<T>(library: T): T {
  if (!isBag(library) || !has(library, PROMPT_BUCKET.from)) return library;
  const idOf = (item: unknown): unknown => (isBag(item) ? item.id : undefined);
  const old = library[PROMPT_BUCKET.from];
  const items = Array.isArray(old)
    ? old.map((item) => (idOf(item) === PROMPT_ID.from ? { ...item, id: PROMPT_ID.to } : item))
    : old;
  // 두 이름이 다 있으면 새 목록이 이기고, 거기 없는 프롬프트만 뒤에 붙인다.
  return renameKey({ ...library, [PROMPT_BUCKET.from]: items }, PROMPT_BUCKET, (current, rest) => {
    if (!Array.isArray(current) || !Array.isArray(rest)) return current;
    const ids = new Set(current.map(idOf));
    return [...current, ...rest.filter((item) => !ids.has(idOf(item)))];
  }) as T;
}

/** translations.json — 쓰던 초고. 지원하지 않는 버전의 문서는 해석하지 않는다. */
export function renameLegacyTranslations<T>(doc: T): T {
  if (!isBag(doc) || (doc.schemaVersion !== undefined && doc.schemaVersion !== 1)) return doc;
  return renameKey(doc, DRAFT_FIELD) as T;
}

/** 리모컨에 올린 줄의 id(`row:<패널 id>::<설정 경로>`) — 스텔라 자체 패널의 줄만. */
function renameRemoteItemId(id: string): string {
  const split = id.indexOf("::");
  if (split < 0 || !id.startsWith("row:stella:")) return id;
  return id.slice(0, split + 2) + renameSettingPath(id.slice(split + 2));
}

function renameLegacyRemote(remote: unknown): unknown {
  if (!isBag(remote)) return remote;
  const next = withValue(remote, "items", renameList(remote.items, renameRemoteItemId));
  const labels = next.labels;
  if (!isBag(labels)) return next;
  const renamed = Object.keys(labels).reduce(
    (bag, id) => {
      const to = renameRemoteItemId(id);
      return to === id ? bag : renameKey(bag, { from: id, to });
    },
    labels
  );
  return withValue(next, "labels", renamed);
}

/** 플러그인 data.json — 공통값과 그 기준 사본, 리모컨 구성, 미디어 프롬프트. 죽은 키는 뺀다. */
export function renameLegacyPluginData<T>(data: T): T {
  if (!isBag(data)) return data;
  let next: Bag = data;
  next = withValue(next, "current", renameLegacySettings(data.current));
  next = withValue(next, "settingsPinBaseline", renameLegacySettings(data.settingsPinBaseline));
  next = withValue(next, "remote", renameLegacyRemote(data.remote));
  next = withValue(next, "mediaPrompts", renameLegacyMediaPrompts(data.mediaPrompts));
  if (has(next, DEAD_DATA_KEY)) {
    next = Object.fromEntries(Object.entries(next).filter(([key]) => key !== DEAD_DATA_KEY));
  }
  return next as T;
}

/**
 * 없어진 '집필 프로' 표시(`proWriting`)가 남은 세션을 양방향 번역이 그 세션에 고정으로 켜진
 * 세션으로 바꾼다(메타를 바꾼다). 챗은 원래 대상이 아니라 건드리지 않는다. 바뀌었으면 true.
 */
export function migrateProWriting(meta: Bag): boolean {
  if (meta.proWriting !== true || meta.mode === "chat") return false;
  const path = "translation.bidirectional";
  const pins = Array.isArray(meta.pinnedSettings) ? meta.pinnedSettings : [];
  meta.translation = { ...(isBag(meta.translation) ? meta.translation : {}), bidirectional: true };
  if (!pins.includes("translation") && !pins.includes(path)) meta.pinnedSettings = [...pins, path];
  delete meta.proWriting;
  return true;
}

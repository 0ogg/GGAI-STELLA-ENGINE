/**
 * 공통값과 세션 고정(핀) — 활성 설정의 순수 계산 (설정 스펙.md).
 *
 * 값은 공통 하나(`PluginData.current`)이고 세션은 그 값을 따라간다. 세션에 핀을 꽂은
 * 항목만 그 세션의 값으로 남는다. 세션 메타에는 항상 "지금 이 세션에 실제로 쓰이는 값"이
 * 들어 있어(읽는 쪽은 메타만 보면 된다), 불러올 때와 공통값이 바뀔 때 핀이 없는 항목을
 * 공통값으로 덮어 맞춘다.
 *
 * 항목 경로: 낱개 키는 그 이름(`modelProfileId`), 묶음 키는 `묶음.항목`(`translation.auto`).
 * 묶음 이름만 적은 핀(`params`)은 그 묶음의 모든 항목을 고정한다.
 */

import { ACTIVE_SETTINGS_KEYS, type ActiveSettings } from "../types/preset";
import type { PromptPresetParams } from "../types/prompt";

type Bag = Record<string, unknown>;

/** 안의 항목 하나하나가 따로 공통값을 따라가거나 세션에 고정되는 묶음 키. */
export const SETTING_GROUP_KEYS: readonly string[] = [
  "params", "translation", "illustration", "summarize", "lorebookPlus", "quickReply", "pro",
];

/**
 * 파라미터 묶음의 모든 항목. 프리셋째 고정은 "모델 기본값"(미설정)인 항목도 고정하는데,
 * 미설정 항목은 어느 설정에도 나오지 않아 `settingLeafPaths` 만으로는 찾을 수 없다.
 */
const PARAM_LEAVES: Record<keyof PromptPresetParams, true> = {
  temperature: true, topP: true, topK: true, minP: true, maxContext: true, maxOutputTokens: true,
};

/**
 * 확장 목록의 스위치 하나로 합쳐져 더는 쓰지 않는 항목. 저장된 값과 핀은 그대로 보존하지만
 * 화면의 고정 목록에는 내지 않는다.
 */
const RETIRED_SETTING_PATHS: ReadonlySet<string> = new Set([
  "translation.enabled", "illustration.enabled", "summarize.enabled", "lorebookPlus.autoGen",
]);

const isGroupKey = (key: string): boolean => SETTING_GROUP_KEYS.includes(key);
const isBag = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
const sameValue = (a: unknown, b: unknown): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);
const cloneValue = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** 활성 설정 키만 골라 독립 사본으로. */
export function pickActiveSettings(source: unknown): ActiveSettings {
  const out: Bag = {};
  if (!isBag(source)) return out as ActiveSettings;
  for (const key of ACTIVE_SETTINGS_KEYS) {
    if (source[key] !== undefined) out[key] = cloneValue(source[key]);
  }
  return out as ActiveSettings;
}

/** 주어진 설정들에 나오는 모든 항목 경로. */
export function settingLeafPaths(...sources: Array<ActiveSettings | undefined>): string[] {
  const out: string[] = [];
  for (const key of ACTIVE_SETTINGS_KEYS) {
    if (!isGroupKey(key)) {
      out.push(key);
      continue;
    }
    const subs = new Set<string>();
    for (const source of sources) {
      const group = (source as Bag | undefined)?.[key];
      if (isBag(group)) for (const sub of Object.keys(group)) subs.add(sub);
    }
    for (const sub of subs) out.push(`${key}.${sub}`);
  }
  return out;
}

export function readSettingLeaf(settings: ActiveSettings | undefined, path: string): unknown {
  if (!settings) return undefined;
  const dot = path.indexOf(".");
  if (dot < 0) return (settings as Bag)[path];
  const group = (settings as Bag)[path.slice(0, dot)];
  return isBag(group) ? group[path.slice(dot + 1)] : undefined;
}

/** 항목 하나를 써 넣는다(대상을 바꾼다). undefined 는 지우기 — 비게 된 묶음도 지운다. */
export function writeSettingLeaf(settings: ActiveSettings, path: string, value: unknown): void {
  const bag = settings as Bag;
  const dot = path.indexOf(".");
  if (dot < 0) {
    if (value === undefined) delete bag[path];
    else bag[path] = cloneValue(value);
    return;
  }
  const key = path.slice(0, dot);
  const sub = path.slice(dot + 1);
  const group: Bag = isBag(bag[key]) ? { ...(bag[key] as Bag) } : {};
  if (value === undefined) delete group[sub];
  else group[sub] = cloneValue(value);
  if (Object.keys(group).length === 0) delete bag[key];
  else bag[key] = group;
}

export function isSettingPinned(pins: readonly string[] | undefined, path: string): boolean {
  if (!pins || pins.length === 0) return false;
  if (pins.includes(path)) return true;
  const dot = path.indexOf(".");
  return dot > 0 && pins.includes(path.slice(0, dot));
}

/** 핀 목록 정리 — 문자열만, 중복 없이. */
export function normalizeSettingPins(pins: unknown): string[] {
  if (!Array.isArray(pins)) return [];
  return [...new Set(pins.filter((p): p is string => typeof p === "string" && p.length > 0))];
}

/** 화면에 보여 줄 핀 목록 — 더는 쓰지 않는 항목은 뺀다. */
export function visibleSettingPins(pins: unknown): string[] {
  return normalizeSettingPins(pins).filter((pin) => !RETIRED_SETTING_PATHS.has(pin));
}

/**
 * 핀을 푼 뒤의 핀 목록. 묶음 이름만 적은 경로를 풀면 그 묶음 전체(항목별 핀 포함)가 풀린다.
 * 묶음 핀이 걸린 채 그 안의 항목 하나를 풀면, 묶음 핀을 항목별 핀으로 풀어 쓰고 그 항목만 뺀다 —
 * 나머지 항목은 지금 세션 값 그대로 고정으로 남는다.
 */
export function releaseSettingPins(
  pins: readonly string[],
  release: readonly string[],
  own: ActiveSettings,
  common: ActiveSettings
): string[] {
  const out = new Set<string>();
  for (const pin of pins) {
    if (isGroupKey(pin) && release.some((path) => path.startsWith(`${pin}.`))) {
      for (const path of settingLeafPaths(own, common)) {
        if (path.startsWith(`${pin}.`)) out.add(path);
      }
      if (pin === "params") for (const key of Object.keys(PARAM_LEAVES)) out.add(`params.${key}`);
    } else {
      out.add(pin);
    }
  }
  return [...out].filter((pin) => !isSettingPinned(release, pin));
}

/** 세션이 실제로 쓰는 값 — 핀이 꽂힌 항목은 세션 값, 나머지는 공통값. */
export function overlayCommonSettings(
  own: ActiveSettings,
  common: ActiveSettings,
  pins: readonly string[]
): ActiveSettings {
  const out: ActiveSettings = {};
  for (const path of settingLeafPaths(own, common)) {
    const value = readSettingLeaf(isSettingPinned(pins, path) ? own : common, path);
    if (value !== undefined) writeSettingLeaf(out, path, value);
  }
  return out;
}

/**
 * 핀 개념이 생기기 전에 만든 세션의 분류 — 기준값(전환 시점의 공통값)과 다른 항목만 고정한다.
 * 그래서 전환 직후에는 어떤 세션도 쓰는 값이 달라지지 않는다.
 */
export function classifyLegacyPins(own: ActiveSettings, baseline: ActiveSettings): string[] {
  return settingLeafPaths(own, baseline).filter(
    (path) => !sameValue(readSettingLeaf(own, path), readSettingLeaf(baseline, path))
  );
}

/**
 * patch 가 실제로 바꾸는 항목들(경로 → 새 값).
 * patch 의 낱개 키는 undefined 면 건드리지 않고, 묶음 키는 통째 교체다(빠진 항목 = 지우기).
 * `mergeGroups` 면 묶음 키도 적힌 항목만 바꾼다 — 빠진 항목은 그대로 두고, undefined 를 적은 항목은 지운다.
 */
export function changedSettingLeaves(
  base: ActiveSettings,
  patch: Partial<ActiveSettings>,
  opts: { mergeGroups?: boolean } = {}
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const bag = patch as Bag;
  for (const key of ACTIVE_SETTINGS_KEYS) {
    const next = bag[key];
    if (next === undefined) continue;
    if (!isGroupKey(key)) {
      if (!sameValue((base as Bag)[key], next)) out.set(key, next);
      continue;
    }
    const before = (base as Bag)[key];
    const subs = new Set<string>([
      ...(isBag(before) && !opts.mergeGroups ? Object.keys(before) : []),
      ...(isBag(next) ? Object.keys(next) : []),
    ]);
    for (const sub of subs) {
      const a = isBag(before) ? before[sub] : undefined;
      const b = isBag(next) ? next[sub] : undefined;
      if (!sameValue(a, b)) out.set(`${key}.${sub}`, b);
    }
  }
  return out;
}

/** 두 설정이 항목 단위로 같은가. */
export function sameActiveSettings(a: ActiveSettings, b: ActiveSettings): boolean {
  return settingLeafPaths(a, b).every((path) =>
    sameValue(readSettingLeaf(a, path), readSettingLeaf(b, path))
  );
}

/**
 * 핀이 없는 항목을 공통값으로 맞춘다(메타를 바꾼다). 바뀐 것이 있으면 true.
 * 다른 항목·키 순서는 건드리지 않는다 — 디스크 사본과 메모리 사본이 글자 단위로 달라지면
 * 외부 수정으로 오인된다.
 */
export function followCommonSettings(
  meta: Bag,
  common: ActiveSettings,
  pins: readonly string[]
): boolean {
  const own = pickActiveSettings(meta);
  let changed = false;
  for (const path of settingLeafPaths(own, common)) {
    if (isSettingPinned(pins, path)) continue;
    const value = readSettingLeaf(common, path);
    if (sameValue(readSettingLeaf(own, path), value)) continue;
    writeSettingLeaf(meta as ActiveSettings, path, value);
    changed = true;
  }
  return changed;
}

/**
 * 없어진 '집필 프로' 표시(`proWriting`)가 남은 세션을 양방향 번역이 그 세션에 고정으로 켜진
 * 세션으로 바꾼다(메타를 바꾼다). 챗은 원래 대상이 아니라 건드리지 않는다. 바뀌었으면 true.
 */
export function migrateProWriting(meta: Bag): boolean {
  if (meta.proWriting !== true || meta.mode === "chat") return false;
  const path = "translation.bidirectional";
  const pins = normalizeSettingPins(meta.pinnedSettings);
  writeSettingLeaf(meta as ActiveSettings, path, true);
  if (!isSettingPinned(pins, path)) meta.pinnedSettings = [...pins, path];
  delete meta.proWriting;
  return true;
}

/**
 * 불러온 세션 메타를 "실제로 쓰는 값"으로 맞춘다(메타를 바꾼다).
 * 핀 목록이 없는 옛 세션은 기준값과 비교해 분류한다. 바뀐 것이 있으면 true.
 * 디스크에는 쓰지 않는다 — 바뀐 내용은 그 세션을 다음에 저장할 때 함께 남는다.
 */
export function hydrateSessionSettings(
  meta: Bag,
  common: ActiveSettings,
  baseline: ActiveSettings | undefined
): boolean {
  if (!Array.isArray(meta.pinnedSettings)) {
    meta.pinnedSettings = classifyLegacyPins(pickActiveSettings(meta), baseline ?? common);
  }
  // 분류 뒤에 옮긴다 — 먼저 고정을 만들면 옛 세션이 분류를 건너뛰고 공통값으로 덮인다.
  const migrated = migrateProWriting(meta);
  return followCommonSettings(meta, common, normalizeSettingPins(meta.pinnedSettings)) || migrated;
}

/** 모델 프로필 id 를 담는 항목인가 — 지워진 모델에 고정된 핀을 찾을 때 쓴다. */
export function isModelSettingPath(path: string): boolean {
  const leaf = path.slice(path.lastIndexOf(".") + 1);
  return leaf === "imageProfileId" || /modelProfileId$/i.test(leaf);
}

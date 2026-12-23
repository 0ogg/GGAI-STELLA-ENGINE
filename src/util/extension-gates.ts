/**
 * 내장 확장이 "지금 켜져 있는가"의 단일 판정 — 확장 목록의 스위치 하나만 본다.
 *
 * 켜고 끄는 스위치는 확장마다 하나다. 세션·공통값에 남아 있는 옛 안쪽 스위치
 * (`translation.enabled`·`illustration.enabled`·`summarize.enabled`·`lorebookPlus.autoGen`·
 * `repetition.enabled`)는 읽지도 쓰지도 않는다. 실행·표시 여부는 여기 함수로만 정한다.
 */

import type { ActiveSettings, LorebookPlusActiveSettings } from "../types/preset";

export interface ExtensionGateHost {
  isExtensionEnabled(id: string): boolean;
}

/** 확장 id → 켜짐. 기본값과 같은 확장은 적지 않는다. */
export type ExtensionSwitches = Record<string, boolean>;

/** 직접 켜기 전에는 꺼져 있는 확장. 나머지는 기본이 켜짐이다. */
const DEFAULT_OFF_EXTENSIONS: ReadonlySet<string> = new Set([
  "stella:translation",
  "stella:illustration",
  "stella:summary",
  "stella:lorebook-gen",
  "stella:repetition",
  "stella:character-assets",
  "stella:helper-runtime",
]);

/** 저장된 스위치 표에서 확장 하나의 켜짐을 읽는다. */
export function readExtensionSwitch(switches: ExtensionSwitches | undefined, id: string): boolean {
  return switches?.[id] ?? !DEFAULT_OFF_EXTENSIONS.has(id);
}

/** 확장 하나를 켜거나 끈 새 스위치 표 — 기본값과 같아지면 항목을 지운다. */
export function writeExtensionSwitch(
  switches: ExtensionSwitches | undefined,
  id: string,
  enabled: boolean
): ExtensionSwitches {
  const next = { ...switches };
  if (enabled === !DEFAULT_OFF_EXTENSIONS.has(id)) delete next[id];
  else next[id] = enabled;
  return next;
}

type Settings<K extends keyof ActiveSettings> = Pick<ActiveSettings, K> | null | undefined;

/** 번역을 지금 쓰는가 — 전환 버튼·번역 보기·양방향이 모두 이 값을 본다. */
export function isTranslationActive(host: ExtensionGateHost): boolean {
  return host.isExtensionEnabled("stella:translation");
}

/** 양방향 번역을 지금 쓰는가 — 번역이 켜져 있고 그 안의 '양방향 번역'도 켜져 있을 때만. */
export function isBidirectionalActive(
  host: ExtensionGateHost,
  settings: Settings<"translation">
): boolean {
  return isTranslationActive(host) && settings?.translation?.bidirectional === true;
}

/** 요약을 지금 쓰는가. */
export function isSummaryActive(host: ExtensionGateHost): boolean {
  return host.isExtensionEnabled("stella:summary");
}

/** 삽화를 지금 쓰는가. */
export function isIllustrationActive(host: ExtensionGateHost): boolean {
  return host.isExtensionEnabled("stella:illustration");
}

/** 로어북 자동 기록을 지금 쓰는가. */
export function isLorebookGenActive(host: ExtensionGateHost): boolean {
  return host.isExtensionEnabled("stella:lorebook-gen");
}

/** 반복 표현 피하기를 지금 쓰는가. */
export function isRepetitionActive(host: ExtensionGateHost): boolean {
  return host.isExtensionEnabled("stella:repetition");
}

/** 정규식 치환을 지금 쓰는가. */
export function isRegexActive(host: ExtensionGateHost): boolean {
  return host.isExtensionEnabled("stella:regex");
}

/**
 * 지금 적용할 '로어북 AI 선택' 설정. 확장이 꺼져 있으면 빈 설정 = 확장이 없을 때의 기본 동작
 * (AI 선택 없음, 키워드 매칭 켜짐).
 */
export function activeLorebookPlus(
  host: ExtensionGateHost,
  settings: Settings<"lorebookPlus">
): LorebookPlusActiveSettings {
  return host.isExtensionEnabled("stella:lorebook-plus") ? settings?.lorebookPlus ?? {} : {};
}

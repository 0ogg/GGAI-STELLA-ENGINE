/**
 * 내장 확장이 "지금 유효한가"의 단일 판정 — 확장 켜짐(확장 탭) + 그 기능의 사용 설정.
 *
 * 확장을 꺼도 세션에 저장된 안쪽 설정은 그대로 남는다(다시 켰을 때 이어지도록). 그래서 안쪽
 * 설정만 보고 실행하면 꺼진 확장이 계속 돈다. 실행·표시 여부는 여기 함수로만 정한다.
 */

import type { ActiveSettings, LorebookPlusActiveSettings } from "../types/preset";

export interface ExtensionGateHost {
  isExtensionEnabled(id: string): boolean;
}

type Settings<K extends keyof ActiveSettings> = Pick<ActiveSettings, K> | null | undefined;

/** 번역을 지금 쓰는가 — 전환 버튼·번역 보기·양방향이 모두 이 값을 본다. */
export function isTranslationActive(
  host: ExtensionGateHost,
  settings: Settings<"translation">
): boolean {
  return host.isExtensionEnabled("stella:translation") && settings?.translation?.enabled === true;
}

/** 양방향 번역을 지금 쓰는가 — 번역이 유효할 때만. */
export function isBidirectionalActive(
  host: ExtensionGateHost,
  settings: Settings<"translation">
): boolean {
  return isTranslationActive(host, settings) && settings?.translation?.bidirectional === true;
}

/** 요약을 지금 쓰는가. */
export function isSummaryActive(
  host: ExtensionGateHost,
  settings: Settings<"summarize">
): boolean {
  return host.isExtensionEnabled("stella:summary") && settings?.summarize?.enabled === true;
}

/** 삽화를 지금 쓰는가. 이미 만든 그림을 갤러리에서 보는 것은 확장 켜짐만 본다. */
export function isIllustrationActive(
  host: ExtensionGateHost,
  settings: Settings<"illustration">
): boolean {
  return host.isExtensionEnabled("stella:illustration") && settings?.illustration?.enabled === true;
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

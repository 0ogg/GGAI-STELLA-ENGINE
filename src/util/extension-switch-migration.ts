/**
 * 두 겹이던 스위치를 하나로 합치는 데이터 이전 — 플러그인을 처음 띄울 때 한 번만 돈다.
 *
 * 예전에는 확장 목록의 스위치와 확장 설정 안의 "○○ 사용"이 둘 다 켜져 있어야 동작했다. 실제로
 * 동작하던 확장만 켜진 채로 넘기고, 동작하지 않던 확장은 꺼진 상태로 맞춘다.
 * 옛 안쪽 값은 지우지 않는다(여기 말고는 읽는 곳이 없다).
 */

import type { ActiveSettings } from "../types/preset";
import { writeExtensionSwitch, type ExtensionSwitches } from "./extension-gates";

/** 이전이 읽고 쓰는 플러그인 데이터의 부분. */
export interface ExtensionSwitchData {
  current?: ActiveSettings;
  /** 옛 `enabled` 는 타입에서 뺐지만 저장 파일에는 남아 있을 수 있다. */
  repetition?: object;
  extensionsEnabled?: ExtensionSwitches;
  extensionSwitchesMerged?: boolean;
}

const OLD_INNER_SWITCHES: ReadonlyArray<{
  id: string;
  read(data: ExtensionSwitchData): unknown;
}> = [
  { id: "stella:translation", read: (d) => d.current?.translation?.enabled },
  { id: "stella:illustration", read: (d) => d.current?.illustration?.enabled },
  { id: "stella:summary", read: (d) => d.current?.summarize?.enabled },
  { id: "stella:lorebook-gen", read: (d) => d.current?.lorebookPlus?.autoGen },
  { id: "stella:repetition", read: (d) => (d.repetition as { enabled?: unknown } | undefined)?.enabled },
];

/** 아직 옮기지 않았으면 옮긴다(받은 데이터를 바꾼다). 바뀐 것이 있으면 true. */
export function mergeExtensionSwitches(data: ExtensionSwitchData): boolean {
  if (data.extensionSwitchesMerged) return false;
  let switches = data.extensionsEnabled;
  for (const { id, read } of OLD_INNER_SWITCHES) {
    // 그때는 다섯 확장 모두 항목이 없으면 켜짐이었다.
    const wasRunning = data.extensionsEnabled?.[id] !== false && read(data) === true;
    switches = writeExtensionSwitch(switches, id, wasRunning);
  }
  data.extensionsEnabled = switches;
  data.extensionSwitchesMerged = true;
  return true;
}

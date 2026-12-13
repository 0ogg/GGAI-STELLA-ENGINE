import type StellaEnginePlugin from "../../main";
import type { StellaPluginData } from "../../main";

/**
 * 기본 묶음(`BasicPane`) 안에서 세션과 무관하게 플러그인 데이터에 바로 저장하는 옵션
 * (프리셋 랜덤 순환, 보조 프롬프트 선택)이 바뀌었다.
 *
 * 같은 묶음이 우측 패널과 설정 창에 함께 떠 있을 수 있어, 한쪽에서 바꾸면 다른 쪽이 따라오도록 알린다.
 */
export const BASIC_OPTIONS_CHANGED = "basic-options-changed";

export function notifyBasicOptionsChanged(plugin: StellaEnginePlugin): void {
  plugin.store.trigger(BASIC_OPTIONS_CHANGED);
}

/** 옵션을 저장하고 알린다. 저장이 실패하면 알리지 않고 오류를 그대로 던진다. */
export async function saveBasicOption(
  plugin: StellaEnginePlugin,
  patch: Partial<StellaPluginData>
): Promise<void> {
  await plugin.savePluginData(patch);
  notifyBasicOptionsChanged(plugin);
}

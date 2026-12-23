import { Notice } from "obsidian";
import type StellaEnginePlugin from "../../main";
import type { GenerationProfileLite } from "../../services/ai-service";

/**
 * 글 모델 고르기 — 우측 패널 기본 탭의 모델 섹션과 리모컨이 같은 동작을 쓴다.
 * 저장에 실패하면 false.
 */
export async function selectActiveModel(
  plugin: StellaEnginePlugin,
  profile: GenerationProfileLite,
  sessionFile: string | null
): Promise<boolean> {
  try {
    if (!(await plugin.patchActiveSettings({ modelProfileId: profile.id }, sessionFile))) return false;
  } catch (err) {
    console.error("[GGAI Stella] modelProfileId 저장 실패:", err);
    new Notice(`모델 변경 저장 실패: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
  // 사용자가 모델을 직접 지정 — 프리셋 선택이 풀리고, 순환이 켜져 있어도 다음
  // 1회 생성은 이 선택 그대로 간다.
  await plugin.noteManualSettingChange();
  // 텍스트 모델이면 "NAI 형식으로 보내기"를 자동으로 켜고, 채팅이면 끈다.
  await plugin.setNaiFormatForModel(profile.kind, sessionFile);
  return true;
}

/** GGAI Core 설정 창 열기. */
export function openCoreSettings(plugin: StellaEnginePlugin): void {
  const setting = (plugin.app as any).setting;
  if (!setting?.open) {
    new Notice("설정 창을 열 수 없습니다.");
    return;
  }
  setting.open();
  try {
    setting.openTabById?.("ggai-core");
  } catch {
    // openTabById 가 없거나 탭 id 가 다르면 그냥 일반 설정창에 머무름.
  }
}

/** 모델 버튼 꾹 누르기 — Core 의 그 프로필 편집으로. */
export function editCoreProfile(plugin: StellaEnginePlugin, profileId: string): void {
  if (!plugin.ai.editProfile(profileId)) {
    new Notice(
      "GGAI Core 가 이 기능을 지원하지 않습니다. Core 를 최신 버전으로 업데이트해주세요."
    );
  }
}

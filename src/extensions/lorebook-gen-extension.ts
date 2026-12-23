/**
 * 로어북 자동 기록 확장 — 생성 완료 훅과 설정 패널 등록.
 *
 * 실제 판정(사용 여부/주기/새 본문 유무)과 실행은 `plugin.lorebookGen`
 * (LorebookGenService)이 소유하고, 설정 UI 는 같은 id 의 패널
 * (`panels/lorebook-gen-panel.ts`)이 그린다.
 */

import type StellaEnginePlugin from "../main";
import type {
  GenerationCompleteInput,
  StellaExtension,
} from "../services/extension-registry";
import { createLorebookGenSettingsPanel } from "../views/detail/panels/lorebook-gen-panel";

function createLorebookGenExtension(): StellaExtension {
  return {
    id: "stella:lorebook-gen",

    async onGenerationComplete(input: GenerationCompleteInput): Promise<void> {
      // generateIfNeeded 가 사용 여부/주기/새 본문 유무를 스스로 판정한다.
      // 자동 경로의 실패는 조용히 넘어간다 — 다음 생성 때 같은 구간을 다시 시도.
      await input.plugin.lorebookGen.generateIfNeeded(
        input.sessionFile,
        input.nodeId
      );
    },
  };
}

/** 반환된 함수를 호출하면 해제된다(설정 '확장' 탭에서 끌 때 사용). */
export function registerLorebookGenExtension(plugin: StellaEnginePlugin): () => void {
  const offExtension = plugin.extensions.register(createLorebookGenExtension());
  const offPanel = plugin.registerSettingsPanel(createLorebookGenSettingsPanel());
  return () => {
    offPanel();
    offExtension();
  };
}

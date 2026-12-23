import type { SettingsPanel, SettingsPanelContext } from "../../../services/settings-panel-registry";
import type { TranslationActiveSettings, TranslationOutputMode } from "../../../types/preset";
import { getDefaultPrompts } from "../../../util/default-media-prompts";
import { TRANSLATION_CONTEXT_SETS_DEFAULT } from "../../../util/translate-paragraphs";
import { renderBidirectionalConvertSettings } from "../bidirectional-settings";
import {
  renderMediaLorebookPicker,
  renderMediaModelPicker,
  renderMediaPromptPicker,
} from "../media-prompt-panel";
import {
  renderEnableToggle,
  renderNumberRow,
  renderOptionGrid,
} from "../setting-controls";

/**
 * 번역 설정 — 확장 탭 패널 (구 기본 탭 미디어 영역 `MediaSection` 에서 이관).
 * 번역 확장 모듈(`extensions/translation-extension.ts`)이 함께 등록한다.
 */
export function createTranslationSettingsPanel(): SettingsPanel {
  return {
    id: "stella:translation",
    title: "번역",
    order: 0,
    render(body, ctx) {
      const { plugin, settings } = ctx;

      renderEnableToggle({
        parent: body,
        label: "번역 사용",
        setting: "translation.enabled",
        checked: settings.translation?.enabled === true,
        onChange: (enabled) => void patchTranslation(ctx, { enabled }),
      });

      renderEnableToggle({
        parent: body,
        label: "실패하면 다시 시도",
        desc: "번역이 실패하면 자동으로 다시 시도합니다. 실패가 10번 쌓이면 멈춥니다",
        setting: "translation.retryOnFormatError",
        checked: settings.translation?.retryOnFormatError === true,
        onChange: (retryOnFormatError) =>
          void patchTranslation(ctx, { retryOnFormatError }),
      });

      renderMediaModelPicker({
        plugin,
        parent: body,
        label: "번역 모델",
        setting: "translation.modelProfileId",
        profiles: plugin.ai.listGenerationProfiles(),
        activeId: settings.translation?.modelProfileId,
        onSelect: (modelProfileId) => void patchTranslation(ctx, { modelProfileId }),
        emptyText: "GGAI Core에 등록된 글 모델이 없습니다.",
      });

      renderMediaPromptPicker({
        plugin,
        parent: body,
        label: "번역 프롬프트",
        setting: "translation.promptId",
        bucket: "translation",
        activeId: settings.translation?.promptId,
        onSelect: (promptId) => void patchTranslation(ctx, { promptId }),
        onChanged: () => ctx.rerender(),
        onDeleted: (promptId) => {
          if (settings.translation?.promptId === promptId) {
            void patchTranslation(ctx, { promptId: undefined });
          } else {
            ctx.rerender();
          }
        },
      });

      // 보여 주는 방식 — translations.json 의 문단별 번역을 어디에 표시할지 선택.
      renderOptionGrid<TranslationOutputMode>({
        parent: body,
        label: "보여 주는 방식",
        setting: "translation.output",
        options: [
          { id: "replace", label: "번역문만" },
          { id: "split-h", label: "원문과 나란히" },
        ],
        activeId: settings.translation?.output ?? "replace",
        onSelect: (output) => void patchTranslation(ctx, { output }),
      });

      renderMediaLorebookPicker({
        plugin,
        parent: body,
        label: "참고할 로어북",
        desc: "고유명사 표기를 맞추려고 번역할 때 함께 보여 줍니다",
        setting: "translation.lorebookIds",
        selectedIds: settings.translation?.lorebookIds ?? [],
        onToggle: (lorebookIds) => void patchTranslation(ctx, { lorebookIds }),
      });

      // 앞 내용 참고(원문 + 번역) — 로어북과 같은 참고자료 위치에 삽입. 1세트=직전 6문단.
      renderNumberRow({
        parent: body,
        label: "앞 내용 참고",
        desc: "번역할 때 바로 앞 내용과 그 번역을 함께 보여 줍니다. 1 = 직전 6문단, 0 = 끄기",
        setting: "translation.contextSets",
        value: settings.translation?.contextSets ?? TRANSLATION_CONTEXT_SETS_DEFAULT,
        fallback: TRANSLATION_CONTEXT_SETS_DEFAULT,
        min: 0,
        step: 1,
        integer: true,
        onChange: (contextSets) => void patchTranslation(ctx, { contextSets }),
      });

      // ── 양방향 번역 — 번역 화면에서 직접 쓰기/수정 → 원장(원문) 자동 반영.
      renderEnableToggle({
        parent: body,
        label: "양방향 번역",
        desc: "번역 화면에서 내 언어로 쓰고 고치면, 이어쓰기할 때 원문 언어로 바꿔 반영합니다",
        setting: "translation.bidirectional",
        checked: settings.translation?.bidirectional === true,
        // 켜고 끌 때 아래 변환/용어집 섹션이 나타나고 사라진다(값이 바뀌면 패널이 다시 그려진다).
        onChange: (bidirectional) => void patchTranslation(ctx, { bidirectional }),
        help:
          "번역 화면에서 내 언어로 직접 쓰고 고칠 수 있게 됩니다. " +
          "쓰고 고친 내용은 이어쓰기를 누르는 순간 스토리 원문 언어로 변환되어 원문에 " +
          "반영됩니다(그전까지는 대기 상태로 안전하게 보관 — 쓰는 도중에 AI 가 끼어들지 " +
          "않습니다). 내가 쓴 문장은 번역 화면에 그대로 남습니다. 채팅 세션에서는 " +
          "입력창의 메시지가 원문 언어로 변환되어 전송됩니다. 원문 언어는 지금까지의 " +
          "스토리를 보고 따라갑니다. 켜면 용어집 자동 수집도 함께 동작합니다.",
      });
      if (settings.translation?.bidirectional === true) {
        renderBidirectionalConvertSettings(body, ctx);
      }
    },
  };
}

async function patchTranslation(
  ctx: SettingsPanelContext,
  patch: Partial<TranslationActiveSettings>
): Promise<void> {
  await ctx.patchSettings(
    (current) => {
      // 번역 사용 시 기본 프롬프트 자동 지정 (사용자가 아직 아무 것도 선택하지 않은 경우)
      const next = { ...current.translation, ...patch };
      const def =
        next.enabled && !next.promptId ? getDefaultPrompts("translation")[0] : undefined;
      return { translation: def ? { ...patch, promptId: def.id } : patch };
    },
    { mergeGroups: true }
  );
}

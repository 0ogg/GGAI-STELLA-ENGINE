import type { SettingsPanel, SettingsPanelContext } from "../../../services/settings-panel-registry";
import type { LorebookPlusActiveSettings } from "../../../types/preset";
import { LOREBOOK_SELECT_TASK_DEFAULT_PROMPT_ID } from "../../../util/default-media-prompts";
import { DEFAULT_LOREBOOK_SELECT_CONTEXT_CHARS } from "../../../util/lorebook-ai-select";
import { renderMediaModelPicker, renderMediaPromptPicker } from "../media-prompt-panel";
import { renderEnableToggle, renderNumberRow, renderOptionGrid } from "../setting-controls";

/**
 * 로어북 AI 선택 설정 — 로어북 활성화 방식을 제어하는 내장 패널.
 * 키워드/AI 매칭 각각 독립 체크 — 둘 다 켜면 합집합, 둘 다 끄면 상시 엔트리만.
 * 로어북 자동 기록은 다른 확장이라 제 패널(`lorebook-gen-panel.ts`)을 쓴다.
 */
export function createLorebookPlusSettingsPanel(): SettingsPanel {
  return {
    id: "stella:lorebook-plus",
    title: "로어북",
    order: 4, // 번역(0)/삽화(1)/요약(2)/정규식(3) 다음.
    render(body, ctx) {
      const { plugin, settings } = ctx;
      const lp = settings.lorebookPlus ?? {};

      renderEnableToggle({
        parent: body,
        label: "키워드로 넣기",
        desc: "본문에 키워드가 나오면 그 항목을 넣습니다",
        setting: "lorebookPlus.keywordMatching",
        checked: lp.keywordMatching !== false,
        onChange: (keywordMatching) =>
          void patchLorebookPlus(ctx, { keywordMatching }),
      });

      renderEnableToggle({
        parent: body,
        label: "AI가 골라 넣기",
        desc: "생성 전에 AI가 지금 상황에 맞는 항목을 고릅니다",
        setting: "lorebookPlus.aiMatching",
        checked: lp.aiMatching === true,
        onChange: (aiMatching) => {
          void patchLorebookPlus(ctx, { aiMatching });
        },
      });

      if (lp.aiMatching === true) {
        renderMediaModelPicker({
          plugin,
          parent: body,
          label: "고르는 모델",
          setting: "lorebookPlus.modelProfileId",
          profiles: plugin.ai.listGenerationProfiles(),
          activeId: lp.modelProfileId,
          onSelect: (modelProfileId) =>
            void patchLorebookPlus(ctx, { modelProfileId }),
          emptyText: "GGAI Core에 등록된 글 모델이 없습니다.",
        });

        // 고르는 프롬프트 — 편집 가능. {{lorebook}} = 엔트리 번호 목록, {{main}} = 최근 본문.
        renderMediaPromptPicker({
          plugin,
          parent: body,
          label: "고르는 프롬프트",
          setting: "lorebookPlus.promptId",
          bucket: "lorebookSelect",
          activeId: lp.promptId,
          onSelect: (promptId) => void patchLorebookPlus(ctx, { promptId }),
          onChanged: () => ctx.rerender(),
          onDeleted: (promptId) => {
            if (lp.promptId === promptId) {
              void patchLorebookPlus(ctx, { promptId: undefined });
            } else {
              ctx.rerender();
            }
          },
        });

        renderNumberRow({
          parent: body,
          label: "참고할 본문 길이",
          desc: "고를 때 읽는 최근 본문 분량(글자 수)",
          setting: "lorebookPlus.contextChars",
          value: lp.contextChars ?? DEFAULT_LOREBOOK_SELECT_CONTEXT_CHARS,
          fallback: DEFAULT_LOREBOOK_SELECT_CONTEXT_CHARS,
          min: 200,
          step: 500,
          integer: true,
          onChange: (contextChars) =>
            void patchLorebookPlus(ctx, { contextChars }),
        });

        renderOptionGrid({
          parent: body,
          label: "고르는 때",
          desc: "재생성할 때 다시 고를지, 앞서 고른 것을 그대로 쓸지",
          setting: "lorebookPlus.reuseOnRegen",
          options: [
            { id: "always", label: "매번" },
            { id: "reuse", label: "재생성 땐 그대로" },
          ],
          activeId: lp.reuseOnRegen === true ? "reuse" : "always",
          onSelect: (id) =>
            void patchLorebookPlus(ctx, { reuseOnRegen: id === "reuse" }),
        });

        // 번역·삽화에도 쓰기 — 번역/삽화 등 로어북을 쓰는 확장의 로어북 텍스트도
        // AI 선별 합집합으로 만든다 (허브: LorebookPlusService.buildTaskLorebookText).
        renderEnableToggle({
          parent: body,
          label: "번역·삽화에도 쓰기",
          desc: "번역·삽화가 로어북을 참고할 때도 AI가 함께 골라 줍니다",
          setting: "lorebookPlus.applyToExtensions",
          checked: lp.applyToExtensions === true,
          onChange: (applyToExtensions) =>
            void patchLorebookPlus(ctx, { applyToExtensions }),
        });

        if (lp.applyToExtensions === true) {
          // 번역·삽화용 고르는 프롬프트 — {{task}} = 그 확장의 프롬프트 전문, {{main}} = 대상 본문.
          renderMediaPromptPicker({
            plugin,
            parent: body,
            label: "번역·삽화용 고르는 프롬프트",
            setting: "lorebookPlus.taskPromptId",
            bucket: "lorebookSelect",
            activeId: lp.taskPromptId ?? LOREBOOK_SELECT_TASK_DEFAULT_PROMPT_ID,
            onSelect: (taskPromptId) =>
              void patchLorebookPlus(ctx, { taskPromptId }),
            onChanged: () => ctx.rerender(),
            onDeleted: (promptId) => {
              if (lp.taskPromptId === promptId) {
                void patchLorebookPlus(ctx, { taskPromptId: undefined });
              } else {
                ctx.rerender();
              }
            },
          });
        }
      }
    },
  };
}

async function patchLorebookPlus(
  ctx: SettingsPanelContext,
  patch: Partial<LorebookPlusActiveSettings>
): Promise<void> {
  await ctx.patchSettings({ lorebookPlus: patch }, { mergeGroups: true });
}

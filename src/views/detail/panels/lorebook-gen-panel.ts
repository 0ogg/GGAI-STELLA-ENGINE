import { Notice, setIcon } from "obsidian";
import type { SettingsPanel, SettingsPanelContext } from "../../../services/settings-panel-registry";
import type { LorebookPlusActiveSettings } from "../../../types/preset";
import {
  DEFAULT_LOREBOOK_GEN_INTERVAL,
  DEFAULT_LOREBOOK_GEN_MAX_CHARS,
} from "../../../util/lorebook-auto-gen";
import { renderMediaModelPicker, renderMediaPromptPicker } from "../media-prompt-panel";
import { renderEnableToggle, renderNumberRow } from "../setting-controls";

/**
 * 로어북 자동 기록 설정 — 세션 전용 로어북에 새 인물/사건/고유명사를 자동 기록.
 * 값은 로어북 AI 선택과 같은 묶음(`lorebookPlus.autoGen*`)에 저장한다.
 */
export function createLorebookGenSettingsPanel(): SettingsPanel {
  return {
    id: "stella:lorebook-gen",
    title: "로어북 자동 기록",
    order: 4,
    render(body, ctx) {
      const { plugin, settings } = ctx;
      const lp = settings.lorebookPlus ?? {};

      renderEnableToggle({
        parent: body,
        label: "로어북 자동 기록",
        desc: "새로 나온 인물·사건을 이 세션의 로어북에 적어 둡니다",
        setting: "lorebookPlus.autoGen",
        checked: lp.autoGen === true,
        onChange: (autoGen) => {
          void (async () => {
            await patchLorebookGen(ctx, { autoGen });
            // 켜는 순간 세션 전용 로어북(세션명 + 시나리오 표지)을 바로 만든다.
            if (autoGen && ctx.activeSessionFile) {
              await plugin.lorebookGen.ensureSessionLorebook(ctx.activeSessionFile);
            }
          })();
        },
      });
      if (lp.autoGen !== true) return;

      renderMediaModelPicker({
        plugin,
        parent: body,
        label: "기록 모델",
        setting: "lorebookPlus.autoGenModelProfileId",
        profiles: plugin.ai.listGenerationProfiles(),
        activeId: lp.autoGenModelProfileId,
        onSelect: (autoGenModelProfileId) => void patchLorebookGen(ctx, { autoGenModelProfileId }),
        emptyText: "GGAI Core에 등록된 글 모델이 없습니다.",
      });

      // 기록 프롬프트 — 편집 가능. {{lorebook}} = 기존 항목 목록, {{main}} = 새 본문.
      renderMediaPromptPicker({
        plugin,
        parent: body,
        label: "기록 프롬프트",
        setting: "lorebookPlus.autoGenPromptId",
        bucket: "lorebookGen",
        activeId: lp.autoGenPromptId,
        onSelect: (autoGenPromptId) => void patchLorebookGen(ctx, { autoGenPromptId }),
        onChanged: () => ctx.rerender(),
        onDeleted: (promptId) => {
          if (lp.autoGenPromptId === promptId) {
            void patchLorebookGen(ctx, { autoGenPromptId: undefined });
          } else {
            ctx.rerender();
          }
        },
      });

      renderNumberRow({
        parent: body,
        label: "기록 주기",
        desc: "AI가 몇 번 쓸 때마다 살펴볼지",
        setting: "lorebookPlus.autoGenInterval",
        value: lp.autoGenInterval ?? DEFAULT_LOREBOOK_GEN_INTERVAL,
        fallback: DEFAULT_LOREBOOK_GEN_INTERVAL,
        min: 1,
        step: 1,
        integer: true,
        onChange: (autoGenInterval) => void patchLorebookGen(ctx, { autoGenInterval }),
      });

      renderNumberRow({
        parent: body,
        label: "살펴볼 본문 길이",
        desc: "한 번에 읽는 본문 분량(글자 수). 넘으면 최근 쪽만 읽습니다",
        setting: "lorebookPlus.autoGenMaxChars",
        value: lp.autoGenMaxChars ?? DEFAULT_LOREBOOK_GEN_MAX_CHARS,
        fallback: DEFAULT_LOREBOOK_GEN_MAX_CHARS,
        min: 500,
        step: 1000,
        integer: true,
        onChange: (autoGenMaxChars) => void patchLorebookGen(ctx, { autoGenMaxChars }),
      });

      // 지금 기록 — 주기를 기다리지 않고 밀린 구간을 바로 살펴본다.
      const actions = body.createDiv({ cls: "ggai-summary-actions" });
      const scanBtn = actions.createEl("button", { cls: "ggai-btn" });
      setIcon(scanBtn.createSpan(), "book-plus");
      scanBtn.createSpan({ text: "지금 기록" });
      scanBtn.addEventListener("click", () => {
        void (async () => {
          if (!ctx.activeSessionFile) {
            new Notice("활성 세션이 없습니다.");
            return;
          }
          scanBtn.disabled = true;
          try {
            const result = await plugin.lorebookGen.scan(ctx.activeSessionFile);
            if (!result.ok) {
              new Notice(`로어북 기록 실패: ${result.errors[0] ?? "알 수 없는 오류"}`);
            } else if (result.skipped || result.added === 0) {
              new Notice("추가할 새 항목이 없습니다.");
            }
            // 추가 성공 Notice 는 서비스가 띄운다.
          } finally {
            scanBtn.disabled = false;
          }
        })();
      });
    },
  };
}

async function patchLorebookGen(
  ctx: SettingsPanelContext,
  patch: Partial<LorebookPlusActiveSettings>
): Promise<void> {
  await ctx.patchSettings({ lorebookPlus: patch }, { mergeGroups: true });
}

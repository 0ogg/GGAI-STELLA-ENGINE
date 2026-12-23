import type { SettingsPanel, SettingsPanelContext } from "../../../services/settings-panel-registry";
import type {
  IllustrationActiveSettings,
  IllustrationOutputPosition,
  IllustrationSize,
} from "../../../types/preset";
import { DEFAULT_ILLUSTRATION_AUTO_MIN_PARAGRAPHS } from "../../../util/illustration-anchors";
import {
  ILLUSTRATION_SIZE_OPTIONS,
  resolveIllustrationOutput,
  resolveIllustrationSize,
} from "../../../util/illustrations";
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

const DEFAULT_ILLUSTRATION_CONTEXT_CHARS = 4000;

/** 크기 버튼의 모양 아이콘. "기본"(profile)은 글자 그대로 둔다. */
const ILLUSTRATION_SIZE_ICONS: Partial<Record<IllustrationSize, string>> = {
  landscape: "rectangle-horizontal",
  portrait: "rectangle-vertical",
  square: "square",
};

/**
 * 삽화 설정 — 확장 탭 패널 (구 기본 탭 미디어 영역 `MediaSection` 에서 이관).
 * 삽화 확장 모듈(`extensions/illustration-extension.ts`)이 함께 등록한다.
 */
export function createIllustrationSettingsPanel(): SettingsPanel {
  return {
    id: "stella:illustration",
    title: "삽화",
    order: 1,
    render(body, ctx) {
      const { plugin, settings } = ctx;

      renderEnableToggle({
        parent: body,
        label: "삽화 사용",
        setting: "illustration.enabled",
        checked: settings.illustration?.enabled === true,
        onChange: (enabled) => void patchIllustration(ctx, { enabled }),
      });

      // 그림 위치 — 따로 보기(우측 전용 패널) / 본문 안(원문과 나란히면 넓은 쪽).
      renderOptionGrid<IllustrationOutputPosition>({
        parent: body,
        label: "그림 위치",
        desc: "그림을 본문 안에 둘지, 옆 패널에 따로 둘지",
        setting: "illustration.output",
        options: [
          { id: "panel", label: "따로 보기" },
          { id: "inline", label: "본문 안" },
        ],
        activeId: resolveIllustrationOutput(settings.illustration?.output),
        onSelect: (output) => {
          void patchIllustration(ctx, { output });
          // 따로 보기 ↔ 본문 안은 둘 중 하나만 보이는 토글이다 — 여는 것과 대칭으로 닫는다.
          if (output === "panel") void plugin.revealIllustrationOutput();
          else plugin.closeIllustrationOutput();
        },
      });

      renderMediaModelPicker({
        plugin,
        parent: body,
        label: "그림 모델",
        setting: "illustration.imageProfileId",
        profiles: plugin.ai.listImageProfiles(),
        activeId: settings.illustration?.imageProfileId,
        onSelect: (imageProfileId) => void patchIllustration(ctx, { imageProfileId }),
        emptyText: "GGAI Core에 등록된 그림 모델이 없습니다.",
      });

      // 크기 — 기본(프로필 그대로) / 가로 / 세로 / 정사각. 모양 셋은 아이콘 버튼.
      // 고른 크기는 요청에만 덮어 보낸다(프로필은 그대로).
      renderOptionGrid<IllustrationSize>({
        parent: body,
        label: "그림 크기",
        desc: "기본은 모델 프로필에 적힌 크기 그대로",
        setting: "illustration.size",
        options: ILLUSTRATION_SIZE_OPTIONS.map(({ id, label, width, height }) => ({
          id,
          label,
          icon: ILLUSTRATION_SIZE_ICONS[id],
          hint: width && height ? `${label} ${width}×${height}` : "모델 프로필에 적힌 크기 그대로",
        })),
        activeId: resolveIllustrationSize(settings.illustration?.size),
        onSelect: (size) => void patchIllustration(ctx, { size }),
      });

      renderMediaModelPicker({
        plugin,
        parent: body,
        label: "지시문 작성 모델",
        desc: "본문을 읽고 그림 지시문을 쓰는 글 모델",
        setting: "illustration.promptGenModelProfileId",
        profiles: plugin.ai.listGenerationProfiles(),
        activeId: settings.illustration?.promptGenModelProfileId,
        onSelect: (promptGenModelProfileId) =>
          void patchIllustration(ctx, { promptGenModelProfileId }),
        emptyText: "GGAI Core에 등록된 글 모델이 없습니다.",
      });

      renderMediaPromptPicker({
        plugin,
        parent: body,
        label: "지시문 작성 프롬프트",
        desc: "그림 지시문을 어떻게 쓸지 알려 주는 글",
        setting: "illustration.promptGenPromptId",
        bucket: "illustrationPromptGen",
        activeId: settings.illustration?.promptGenPromptId,
        onSelect: (promptGenPromptId) =>
          void patchIllustration(ctx, { promptGenPromptId }),
        onChanged: () => ctx.rerender(),
        onDeleted: (promptId) => {
          if (settings.illustration?.promptGenPromptId === promptId) {
            void patchIllustration(ctx, { promptGenPromptId: undefined });
          } else {
            ctx.rerender();
          }
        },
      });

      renderMediaLorebookPicker({
        plugin,
        parent: body,
        label: "참고할 로어북",
        desc: "인물 생김새처럼 지시문을 쓸 때 참고할 설정",
        setting: "illustration.lorebookIds",
        selectedIds: settings.illustration?.lorebookIds ?? [],
        onToggle: (lorebookIds) => void patchIllustration(ctx, { lorebookIds }),
      });

      renderNumberRow({
        parent: body,
        label: "참고할 본문 길이",
        desc: "지시문을 쓸 때 읽는 최근 본문 분량(글자 수). 0 = 전체",
        setting: "illustration.contextChars",
        value: settings.illustration?.contextChars ?? DEFAULT_ILLUSTRATION_CONTEXT_CHARS,
        fallback: DEFAULT_ILLUSTRATION_CONTEXT_CHARS,
        min: 0,
        step: 500,
        onChange: (contextChars) => void patchIllustration(ctx, { contextChars }),
      });

      renderNumberRow({
        parent: body,
        label: "자동 삽화 간격",
        desc: "마지막 그림 뒤로 몇 문단이 쌓이면 그릴지. 0 = 생성할 때마다",
        setting: "illustration.autoMinParagraphs",
        value:
          settings.illustration?.autoMinParagraphs ??
          DEFAULT_ILLUSTRATION_AUTO_MIN_PARAGRAPHS,
        fallback: DEFAULT_ILLUSTRATION_AUTO_MIN_PARAGRAPHS,
        min: 0,
        step: 1,
        integer: true,
        onChange: (autoMinParagraphs) =>
          void patchIllustration(ctx, { autoMinParagraphs }),
      });
    },
  };
}

async function patchIllustration(
  ctx: SettingsPanelContext,
  patch: Partial<IllustrationActiveSettings>
): Promise<void> {
  await ctx.patchSettings({ illustration: patch }, { mergeGroups: true });
}

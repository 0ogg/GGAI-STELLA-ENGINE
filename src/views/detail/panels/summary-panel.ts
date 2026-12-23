import { type EventRef, Notice, setIcon } from "obsidian";
import type { SettingsPanel, SettingsPanelContext } from "../../../services/settings-panel-registry";
import type { StellaStore } from "../../../state/store";
import type { SummaryActiveSettings } from "../../../types/preset";
import { getDefaultPrompts } from "../../../util/default-media-prompts";
import {
  DEFAULT_SUMMARY_KEEP_RECENT,
  DEFAULT_SUMMARY_THRESHOLD,
} from "../../../util/summarize-session";
import { SummaryManagerModal } from "../../summary-manager-modal";
import { renderMediaModelPicker, renderMediaPromptPicker } from "../media-prompt-panel";
import {
  renderEnableToggle,
  renderNumberRow,
} from "../setting-controls";

/**
 * 요약 설정 — 확장 탭에 등록되는 1호 내장 패널. 외부 확장이 같은 방식으로
 * `plugin.registerSettingsPanel(...)` 을 부르는 예시이기도 하다 (`확장 패널 스펙.md` 참고).
 */
export function createSummarySettingsPanel(): SettingsPanel {
  // 같은 패널이 여러 화면에 그려질 수 있어, 진행 표시는 그려진 화면마다 따로 받는다. 이벤트 구독은
  // 표시할 화면이 있는 동안 하나만 두고, 화면에서 사라진 것은 다음에 그리거나 알림이 올 때 버린다.
  const views = new Set<RunningView>();
  let runningRef: { store: StellaStore; ref: EventRef } | null = null;
  const pruneViews = () => {
    for (const view of views) if (!view.el.isConnected) views.delete(view);
    if (views.size > 0 || !runningRef) return;
    runningRef.store.offref(runningRef.ref);
    runningRef = null;
  };
  const syncViews = () => {
    pruneViews();
    for (const view of views) view.sync();
  };
  const showProgress = (text: string) => {
    pruneViews();
    for (const view of views) view.showProgress(text);
  };
  return {
    id: "stella:summary",
    title: "요약",
    order: 2, // 번역(0)/삽화(1) 다음 — 구 미디어 영역과 같은 순서.
    render(body, ctx) {
      const { plugin, settings } = ctx;

      renderEnableToggle({
        parent: body,
        label: "요약 사용",
        setting: "summarize.enabled",
        checked: settings.summarize?.enabled === true,
        onChange: (enabled) => void patchSummarize(ctx, { enabled }),
      });

      renderMediaModelPicker({
        plugin,
        parent: body,
        label: "요약 모델",
        setting: "summarize.modelProfileId",
        profiles: plugin.ai.listGenerationProfiles(),
        activeId: settings.summarize?.modelProfileId,
        onSelect: (modelProfileId) => void patchSummarize(ctx, { modelProfileId }),
        emptyText: "GGAI Core에 등록된 글 모델이 없습니다.",
      });

      renderMediaPromptPicker({
        plugin,
        parent: body,
        label: "요약 프롬프트",
        setting: "summarize.promptId",
        bucket: "summary",
        activeId: settings.summarize?.promptId,
        onSelect: (promptId) => void patchSummarize(ctx, { promptId }),
        onChanged: () => ctx.rerender(),
        onDeleted: (promptId) => {
          if (settings.summarize?.promptId === promptId) {
            void patchSummarize(ctx, { promptId: undefined });
          } else {
            ctx.rerender();
          }
        },
      });

      // 요약 주기 — 마지막 요약 이후 AI 생성이 이 횟수만큼 쌓이면 자동 요약.
      renderNumberRow({
        parent: body,
        label: "요약 주기",
        desc: "AI가 몇 번 쓸 때마다 요약할지",
        setting: "summarize.threshold",
        value: settings.summarize?.threshold ?? DEFAULT_SUMMARY_THRESHOLD,
        fallback: DEFAULT_SUMMARY_THRESHOLD,
        min: 1,
        step: 1,
        integer: true,
        onChange: (threshold) => void patchSummarize(ctx, { threshold }),
      });

      // 그대로 둘 요약 수 — 최근 이만큼의 사건 조각만 그대로 두고 그 앞은 자동 압축.
      // 0 = 개수 기준 압축 안 함.
      renderNumberRow({
        parent: body,
        label: "그대로 둘 요약 수",
        desc: "최근 요약 몇 개는 그대로 두고 그보다 오래된 것은 줄입니다. 0 = 개수로는 줄이지 않음",
        setting: "summarize.keepRecent",
        value: settings.summarize?.keepRecent ?? DEFAULT_SUMMARY_KEEP_RECENT,
        fallback: DEFAULT_SUMMARY_KEEP_RECENT,
        min: 0,
        step: 1,
        integer: true,
        onChange: (keepRecent) => void patchSummarize(ctx, { keepRecent }),
      });

      // 요약 길이 상한 — 누적 요약이 이 토큰을 넘으면 오래된 상위 절반을 압축.
      // 0 = 압축 안 함.
      renderNumberRow({
        parent: body,
        label: "요약 길이 상한",
        desc: "요약이 이 토큰 수를 넘으면 오래된 쪽을 줄입니다. 0 = 길이로는 줄이지 않음",
        setting: "summarize.maxTokens",
        value: settings.summarize?.maxTokens ?? 0,
        fallback: 0,
        min: 0,
        step: 100,
        integer: true,
        onChange: (maxTokens) => void patchSummarize(ctx, { maxTokens }),
      });

      // 나눠 배치 — 지난 이야기는 본문 앞, 현재 상황만 본문 끝 근처.
      renderEnableToggle({
        parent: body,
        label: "지난 이야기를 앞쪽에 두기",
        desc: "지난 사건은 본문 앞에, 현재 상황만 본문 끝 근처에 넣습니다",
        setting: "summarize.splitPlacement",
        checked: settings.summarize?.splitPlacement === true,
        help:
          "지난 사건 목록은 본문이 시작되기 전(로어북 뒤)에 두고, 현재 상황만 본문 끝 근처에 넣습니다. " +
          "긴 과거 목록이 가장 최근 문단 바로 앞을 차지하지 않아 최근 흐름이 살아납니다. " +
          "다만 요약이 갱신될 때마다 프롬프트 앞부분이 바뀌어, 프롬프트 캐시를 쓰는 모델에서는 비용이 조금 오를 수 있습니다. " +
          "{{summary}} 매크로를 직접 써 둔 경우 그 자리에는 현재 상황만 들어갑니다.",
        onChange: (splitPlacement) =>
          void patchSummarize(ctx, { splitPlacement }),
      });

      // 본문에 그대로 남아 있는 구간은 요약에서 빼기 (중복 전송 방지).
      renderEnableToggle({
        parent: body,
        label: "본문과 겹치는 요약 빼기",
        desc: "이번에 보내는 본문에 그대로 있는 대목은 요약에서 빼 토큰을 아낍니다",
        setting: "summarize.skipVisibleBody",
        checked: settings.summarize?.skipVisibleBody === true,
        help:
          "요약한 대목이 이번에 보내는 본문에도 통째로 들어 있으면, 그 부분의 사건 요약은 빼고 보냅니다. " +
          "같은 내용을 본문과 요약으로 두 번 보내지 않아 토큰이 절약됩니다. " +
          "본문이 길어져 앞부분이 잘려 나가면 그 구간의 요약은 다시 들어갑니다. " +
          "'현재 상황'은 언제나 들어갑니다.",
        onChange: (skipVisibleBody) =>
          void patchSummarize(ctx, { skipVisibleBody }),
      });

      // 수동 요약 / 요약 관리 — 즉시 요약하거나, 사건 조각을 확인·수정·재생성하는
      // 관리 창을 연다. 현재 요약 컨텍스트도 관리 창에서 본다 (패널에는 안 그린다).
      // 요약이 진행 중(수동/자동)이면 [지금 요약] 버튼이 [요약 정지]로 바뀐다.
      const actions = body.createDiv({ cls: "ggai-summary-actions" });
      const summarizeNowBtn = actions.createEl("button", { cls: "ggai-btn" });
      const nowIcon = summarizeNowBtn.createSpan();
      const summarizeNowLabel = summarizeNowBtn.createSpan();
      summarizeNowBtn.addEventListener("click", () => {
        if (plugin.summary.running) {
          plugin.summary.cancelAll();
        } else {
          void runManualSummarize(ctx, showProgress, syncViews);
        }
      });
      const manageBtn = actions.createEl("button", { cls: "ggai-btn" });
      setIcon(manageBtn.createSpan(), "list");
      manageBtn.createSpan({ text: "요약 관리" });
      manageBtn.addEventListener("click", () => {
        if (!ctx.activeSessionFile) {
          new Notice("활성 세션이 없습니다.");
          return;
        }
        SummaryManagerModal.open(plugin, ctx.activeSessionFile);
      });
      const progressEl = body.createDiv({ cls: "ggai-summary-progress" });

      // 진행 상태에 따라 버튼 모양/라벨을 맞춘다. 실시간 반영은 store 이벤트로.
      const syncRunning = () => {
        const running = plugin.summary.running;
        setIcon(nowIcon, running ? "square" : "zap");
        summarizeNowLabel.setText(running ? "요약 정지" : "지금 요약");
        if (!running) progressEl.setText("");
        else if (!progressEl.textContent) progressEl.setText("요약 중…");
      };
      syncRunning();
      pruneViews();
      // 리모컨은 이 패널을 화면 밖에서 그려 설정 줄만 가져간다 — 버튼은 화면에 나오지 않으니 받을 것이 없다.
      if (!body.isConnected) return;
      // 수동 요약의 진행(n/m)은 이 패널이 직접 표시한다 (자동 요약은 "요약 중…"만).
      views.add({ el: actions, sync: syncRunning, showProgress: (text) => progressEl.setText(text) });
      runningRef ??= {
        store: plugin.store,
        ref: plugin.store.on("summary-running-changed", syncViews),
      };
    },
  };
}

/** 화면에 떠 있는 요약 패널 하나의 진행 표시. */
interface RunningView {
  el: HTMLElement;
  /** 버튼 모양과 진행 글을 지금 요약 상태에 맞춘다. */
  sync(): void;
  showProgress(text: string): void;
}

/** "지금 요약" — 주기 판정을 건너뛰고 활성 세션을 즉시 요약한다. */
async function runManualSummarize(
  ctx: SettingsPanelContext,
  showProgress: (text: string) => void,
  onDone: () => void
): Promise<void> {
  if (!ctx.activeSessionFile) {
    new Notice("활성 세션이 없습니다.");
    return;
  }
  const result = await ctx.plugin.summary.summarize(ctx.activeSessionFile, undefined, {
    // 밀린 구간을 주기 단위로 나눠 요약할 때 진행 표시 (구간 하나씩 즉시 저장됨).
    onProgress: (done, total) => {
      if (total > 1) showProgress(`요약 중… ${done}/${total}`);
    },
  });
  onDone();
  if (result.cancelled) {
    new Notice("요약을 취소했습니다.");
    ctx.rerender();
    return;
  }
  if (!result.ok) {
    new Notice(`요약 실패: ${result.errors[0] ?? "알 수 없는 오류"}`);
    return;
  }
  if (result.skipped) {
    new Notice("요약할 새 내용이 없습니다.");
    return;
  }
  new Notice("요약을 갱신했습니다.");
  ctx.rerender();
}

async function patchSummarize(
  ctx: SettingsPanelContext,
  patch: Partial<SummaryActiveSettings>
): Promise<void> {
  await ctx.patchSettings(
    (current) => {
      // 요약 사용 시 기본 프롬프트 자동 지정 (사용자가 아직 아무 것도 선택하지 않은 경우)
      const next = { ...current.summarize, ...patch };
      const def = next.enabled && !next.promptId ? getDefaultPrompts("summary")[0] : undefined;
      return { summarize: def ? { ...patch, promptId: def.id } : patch };
    },
    { mergeGroups: true }
  );
}

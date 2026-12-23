import { MODEL_REMOTE_ITEM_ID } from "./remote-config";
import { renderRemoteStar } from "./remote-star";
import { syncHeadPin } from "./pin-mark";
import { isSettingPinned } from "../../util/settings-pins";
import type {
  AIService,
  GenerationProfileLite,
} from "../../services/ai-service";
import type StellaEnginePlugin from "../../main";
import { renderCollapsibleShell, renderModelPicker } from "./setting-controls";
import { editCoreProfile, openCoreSettings, selectActiveModel } from "./model-actions";

/**
 * ModelSection — 활성 모델 프로필 버튼.
 *
 *  - 클릭 → `plugin.patchActiveSettings({ modelProfileId }, sessionFile)`.
 *  - 꾹 누르기 → Core 의 해당 프로필 편집.
 *  - ⚙ 클릭 → `app.setting.open()` (가능하면 ggai-core 탭).
 *  - 활성 세션 있으면 그 세션 메타에, 없으면 PluginData.current 에 저장 — 항상 동작.
 *
 * 접이식 껍데기·모델 버튼줄·롱프레스 편집은 공용 킷(`setting-controls`)을 쓴다.
 *
 * 호스트(detail-view) 가 호출:
 *  - `setActive(modelProfileId, sessionFile)` — 활성값 갱신.
 *  - `refresh()` — Core profiles-changed 시.
 */
export class ModelSection {
  private root: HTMLElement;
  private bodyEl!: HTMLElement;
  private headerEl!: HTMLElement;
  private collapsed = false;
  private setCollapsedFn: ((v: boolean) => void) | null = null;

  private ai: AIService;

  private activeModelProfileId: string | undefined;
  private activeSessionFile: string | null = null;

  constructor(
    container: HTMLElement,
    private plugin: StellaEnginePlugin,
    private onActiveChanged?: () => void,
    collapsed = false
  ) {
    this.root = container.createDiv({ cls: "ggai-model-section ggai-collapsible" });
    this.ai = plugin.ai;
    this.collapsed = collapsed;
    this.renderShell();
  }

  isCollapsed(): boolean {
    return this.collapsed;
  }

  setCollapsed(v: boolean): void {
    this.setCollapsedFn?.(v);
  }

  setActive(
    modelProfileId: string | undefined,
    sessionFile: string | null
  ): void {
    const same = modelProfileId === this.activeModelProfileId;
    this.activeModelProfileId = modelProfileId;
    this.activeSessionFile = sessionFile;
    // 다른 설정이 바뀔 때마다 버튼을 새로 만들면 누르던 버튼이 사라진다. 목록이 바뀐 것은 `refresh()` 로 온다.
    if (!same) this.render();
  }

  refresh(): void {
    this.render();
  }

  /** 이 세션에 고정된 설정 경로 — 모델이 고정돼 있으면 머리에 핀을 표시한다. */
  setPins(pins: readonly string[]): void {
    syncHeadPin(this.headerEl, isSettingPinned(pins, "modelProfileId"));
  }

  // ─── render ──────────────────────────────────────────────────────────

  private renderShell(): void {
    const { header, body, setCollapsed } = renderCollapsibleShell({
      container: this.root,
      title: "모델",
      icon: "layers",
      bodyCls: "ggai-model-body",
      collapsed: this.collapsed,
      onToggle: (c) => (this.collapsed = c),
    });
    this.headerEl = header;
    renderRemoteStar(header, this.plugin, MODEL_REMOTE_ITEM_ID, "모델");
    this.bodyEl = body;
    this.setCollapsedFn = setCollapsed;
    this.render();
  }

  private render(): void {
    this.bodyEl.empty();
    const available = this.ai.isAvailable();
    renderModelPicker({
      parent: this.bodyEl,
      profiles: available ? this.ai.listGenerationProfiles() : [],
      activeId: this.activeModelProfileId,
      emptyText: available
        ? "GGAI Core에 등록된 글 모델이 없습니다."
        : "GGAI Core 가 설치되지 않았습니다.",
      onSelect: (p) => void this.handleSelect(p as GenerationProfileLite),
      onOpenSettings: () => openCoreSettings(this.plugin),
      onLongPressEdit: (p) => editCoreProfile(this.plugin, p.id),
    });
  }

  private async handleSelect(profile: GenerationProfileLite): Promise<void> {
    if (this.activeModelProfileId === profile.id) return;
    if (!(await selectActiveModel(this.plugin, profile, this.activeSessionFile))) return;
    this.activeModelProfileId = profile.id;
    this.render();
    // 모델이 바뀌면 allowedParams 게이트도 바뀔 수 있어 ParamsSection 도 재렌더해야 함.
    // (프롬프트 세트 전환도 onActiveChanged → refreshActiveSettings 로 UI 반영됨.)
    this.onActiveChanged?.();
  }
}

import { bindIllustrationControls } from "./illustration-carousel";
import { ItemView, WorkspaceLeaf, setIcon } from "obsidian";
import { VIEW_TYPE_DETAIL } from "../constants";
import type StellaEnginePlugin from "../main";
import type { SessionChangeDetail } from "../state/store";
import { BranchSection } from "./detail/branch-section";
import { RemoteSection } from "./detail/remote-section";
import { GLOBAL_VARIABLES_CHANGED } from "../services/variables-service";
import { REMOTE_CHANGED } from "./detail/remote-config";
import { BASIC_OPTIONS_CHANGED } from "./detail/basic-options";
import { MEDIA_PROMPTS_CHANGED } from "./detail/media-prompt-panel";
import { PANEL_DATA_CHANGED } from "./detail/panel-rows";
import { BasicPane, type BasicPaneUiState } from "./detail/basic-pane";
import {
  ScenarioSection,
  type ScenarioSectionUiState,
} from "./detail/scenario-section";
import { OPEN_SESSIONS_CHANGED, isSessionHostView } from "./session-host";

/**
 * DetailView — 우측 사이드바 편집기.
 *
 * R3: 빈 컨테이너 + 두 탭(`기본` / `시나리오`).
 * R4a~b: 기본 탭에 preset / model / params 섹션.
 * R4e2: 활성 설정(modelProfileId / params / promptSetId) 을 활성 세션 또는 PluginData.current
 *       에서 직접 읽어 model/params 섹션에 주입. 프리셋은 그 위 단순 북마크.
 * R4c (예정): 기본 탭에 prompts-section 추가.
 * R5 (예정): 시나리오 탭 내용.
 */

type DetailTab = "basic" | "scenario" | "branch" | "expand";

export class DetailView extends ItemView {
  /** 시나리오·분기 탭이 보여 주는 세션 — 세션창이 모두 닫혀도 마지막 세션을 유지한다. */
  private activeSessionFile: string | null = null;
  /** 기본·리모컨 탭이 보여 주고 고치는 세션. null = 공통값(열린 세션창이 없다). 설정 창과 같은 규칙이다. */
  private settingsSessionFile: string | null = null;
  private activeTab: DetailTab = "basic";
  private reloadSeq = 0;

  private tabHeaderEls: Record<DetailTab, HTMLElement> = {
    basic: null as unknown as HTMLElement,
    scenario: null as unknown as HTMLElement,
    branch: null as unknown as HTMLElement,
    expand: null as unknown as HTMLElement,
  };
  private tabContentEl!: HTMLElement;

  /** 기본 탭 — 프리셋·모델·파라미터·프롬프트·보조 프롬프트 묶음(설정 창의 기본 탭과 같은 것). */
  private basicPane: BasicPane | null = null;
  private scenarioSection: ScenarioSection | null = null;
  private branchSection: BranchSection | null = null;
  /** 리모컨 탭 — 옛 확장 탭 자리(탭 id 는 저장값 호환을 위해 "expand" 그대로). */
  private remoteSection: RemoteSection | null = null;

  private basicUiState: BasicPaneUiState = {};
  private scenarioUiState: Partial<ScenarioSectionUiState> = {};
  private tabScrollTop: Record<DetailTab, number> = {
    basic: 0,
    scenario: 0,
    branch: 0,
    expand: 0,
  };

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: StellaEnginePlugin
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_DETAIL;
  }

  getDisplayText(): string {
    return "Stella 세부";
  }

  getIcon(): string {
    return "panel-right";
  }

  /** visibilitychange 핸들러 — 모바일 백그라운드 진입 시 모든 펜딩 저장. */
  private visibilityHandler = () => {
    if (document.visibilityState === "hidden") {
      void this.basicPane?.flush();
      this.remoteSection?.flush();
      this.scenarioSection?.flush();
    } else {
      void this.refreshVisibleSectionsFromDisk();
    }
  };

  async onOpen(): Promise<void> {
    bindIllustrationControls(this, this.plugin);
    const root = this.containerEl.children[1];
    root.empty();
    root.addClass("ggai-detail");

    this.activeTab = this.plugin.data.lastDetailTab ?? "basic";
    this.basicUiState =
      (this.plugin.data.detailUi?.basic as BasicPaneUiState) ?? {};
    this.scenarioUiState =
      (this.plugin.data.detailUi?.scenario as Partial<ScenarioSectionUiState>) ??
      {};
    this.activeSessionFile = this.captureActiveSessionFile();
    this.settingsSessionFile = this.plugin.getSettingsSessionFile();

    this.renderShell(root as HTMLElement);

    document.addEventListener("visibilitychange", this.visibilityHandler);
    this.registerDomEvent(window, "blur", () => {
      this.captureVisibleUiState();
      void this.basicPane?.flush();
      this.remoteSection?.flush();
      this.scenarioSection?.flush();
    });
    this.registerDomEvent(window, "focus", () => void this.refreshVisibleSectionsFromDisk());

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        // detail view 자신이나 사이드바 등 세션 뷰가 아닌 leaf 가 active 되어도
        // 마지막 세션을 유지한다(세션 뷰가 모두 닫혀도 — 설정 대상은 아래 OPEN_SESSIONS_CHANGED).
        let next: string | null = this.activeSessionFile;
        if (isSessionHostView(leaf?.view)) {
          next = leaf.view.getSessionFile();
        } else {
          next = this.plugin.getActiveOrLastSessionFile();
        }
        this.reloadActiveSessionFile(next);
      })
    );
    // SessionView 의 setState 가 onOpen 후에 비동기로 끝날 수 있고, 사이드바 진입은
    // 항상 active-leaf-change 를 트리거하지 않는다. layout-change 로 한 번 더 보정.
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        const captured = this.captureActiveSessionFile();
        if (captured) this.reloadActiveSessionFile(captured);
      })
    );

    // 세션창이 열리거나 닫혀 기본·리모컨 탭이 고칠 대상이 달라졌다.
    this.registerEvent(
      this.plugin.store.on(OPEN_SESSIONS_CHANGED, () => this.syncSettingsSessionFile())
    );

    // 프리셋 변경(다른 곳에서 저장 / 외부 편집기) 구독
    this.registerEvent(
      this.plugin.store.on("presets-changed", () => {
        void this.basicPane?.refreshPresets();
        void this.remoteSection?.refresh();
      })
    );
    // 프롬프트 세트 목록/내용 변경
    this.registerEvent(
      this.plugin.store.on("prompt-presets-changed", () => {
        void this.basicPane?.refreshPrompts();
        // 프롬프트 항목의 이름·켜짐이 바뀌었을 수 있다 — 리모컨의 그 줄을 다시 만든다.
        void this.remoteSection?.refresh();
      })
    );
    // 활성 세션이 바뀐 경우 (같은 세션 뷰 leaf 안의 setState 전환 포함 — active-leaf-change 가
    // 안 터지는 경로를 보강). 시나리오·분기 탭이 새 세션으로 실시간 전환된다.
    this.registerEvent(
      this.plugin.store.on("active-session-changed", (file: string) => {
        this.reloadActiveSessionFile(file);
      })
    );
    // 현재 세션의 번역(translations.json)이 바뀌면 분기 탭 번역 표시를 실시간 갱신.
    this.registerEvent(
      this.plugin.store.on("session-translations-changed", (file: string) => {
        if (file === this.activeSessionFile && this.activeTab === "branch") {
          void this.branchSection?.onTranslationsChanged();
        }
      })
    );
    // 랜덤 순환·보조 프롬프트를 설정 창의 기본 탭에서 바꿨다.
    this.registerEvent(
      this.plugin.store.on(BASIC_OPTIONS_CHANGED, () => this.basicPane?.refreshOptions())
    );
    // 리모컨에 올린 것·순서가 바뀌었거나, 확장이 켜지고 꺼져 올릴 수 있는 항목이 달라졌다.
    // 저장 프롬프트 목록이 바뀐 것도 마찬가지 — 리모컨의 프롬프트 고르기 줄이 따라온다.
    for (const name of [
      REMOTE_CHANGED,
      "settings-panels-changed",
      "extensions-changed",
      MEDIA_PROMPTS_CHANGED,
    ]) {
      this.registerEvent(
        this.plugin.store.on(name, () => void this.remoteSection?.refresh())
      );
    }
    // 확장 설정이 플러그인 데이터에 바로 저장하는 값(반복 표현)을 다른 화면에서 바꿨다.
    this.registerEvent(
      this.plugin.store.on(PANEL_DATA_CHANGED, (_panelId: string, origin: unknown) =>
        this.remoteSection?.onPanelDataChanged(origin)
      )
    );
    // 빠른 답장 등이 전역 변수를 바꿨다 — 리모컨에 올린 변수의 값이 따라온다.
    this.registerEvent(
      this.plugin.store.on(GLOBAL_VARIABLES_CHANGED, () => void this.remoteSection?.refreshSettings())
    );
    // 세션 없이 공통값을 보고 있을 때의 공통값 변경(세션이 있으면 아래 session-changed 가 온다).
    this.registerEvent(
      this.plugin.store.on("common-settings-changed", () => {
        if (this.settingsSessionFile) return;
        void this.refreshActiveSettings();
        void this.remoteSection?.refreshSettings();
      })
    );
    // 활성 세션 메타가 외부에서 갱신된 경우
    this.registerEvent(
      this.plugin.store.on(
        "session-changed",
        (file: string, detail?: SessionChangeDetail) => {
          const settingsOnly = detail?.kinds?.every((k) => k === "settings") === true;
          const active = file === this.activeSessionFile;
          if (active) this.plugin.rememberActiveSessionFile(file);
          if (file === this.settingsSessionFile && (settingsOnly || !active)) {
            // 활성 설정만 바뀜 — 섹션 DOM 을 부수지 않고 값만 제자리 동기화.
            // (구 동작: 현재 탭 전체 refresh → 설정 하나에 모든 섹션이 깔짝거림)
            void this.refreshActiveSettings();
            void this.remoteSection?.refreshSettings();
          }
          if (active && !settingsOnly) this.reloadActiveSessionFile(file, true);
        }
      )
    );
    this.registerEvent(
      this.plugin.store.on("session-deleted", (file: string) => {
        if (file === this.activeSessionFile) {
          this.reloadActiveSessionFile(null, true);
        }
      })
    );
    // 시나리오 변경 (이름/메타) → 시나리오 탭 다시 그림
    this.registerEvent(
      this.plugin.store.on("scenarios-changed", () => {
        if (this.activeTab === "scenario" && this.scenarioSection) {
          this.scenarioSection.setActiveSessionFile(this.activeSessionFile);
        }
      })
    );
    // 세션 목록 변경 (다음화 생성/이름변경 등) → 시나리오 탭 시리즈 화 목록만 부분 갱신.
    this.registerEvent(
      this.plugin.store.on("sessions-changed", () => {
        if (this.activeTab === "scenario") {
          void this.scenarioSection?.renderSeriesArea();
        }
      })
    );
    // 로어북 목록 변경 → 시나리오 탭의 로어북 영역만 부분 갱신.
    this.registerEvent(
      this.plugin.store.on("lorebooks-changed", () => {
        void this.scenarioSection?.refreshLorebooks();
      })
    );
    // Core 프로필 목록 변경 → model 섹션 갱신 + params 섹션도 (allowedParams 변경 가능).
    this.registerEvent(
      this.plugin.ai.on("profiles-changed", () => {
      this.basicPane?.refreshModels();
      void this.remoteSection?.refresh();
    })
    );
  }

  async onClose(): Promise<void> {
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    this.captureVisibleUiState();
    this.remoteSection?.flush();
    this.scenarioSection?.flush();
    await this.basicPane?.flush();
  }

  // ─── 렌더 ────────────────────────────────────────────────────────────

  private renderShell(root: HTMLElement): void {
    const tabs = root.createDiv({ cls: "ggai-detail-tabs" });
    this.tabHeaderEls.basic = tabs.createDiv({
      cls: "ggai-detail-tab",
      text: "기본",
    });
    this.tabHeaderEls.scenario = tabs.createDiv({
      cls: "ggai-detail-tab",
      text: "시나리오",
    });
    this.tabHeaderEls.branch = tabs.createDiv({
      cls: "ggai-detail-tab",
      text: "분기",
    });
    this.tabHeaderEls.expand = tabs.createDiv({
      cls: "ggai-detail-tab",
      text: "리모컨",
    });
    this.tabHeaderEls.basic.addEventListener("click", () =>
      void this.setTab("basic")
    );
    this.tabHeaderEls.scenario.addEventListener("click", () =>
      void this.setTab("scenario")
    );
    this.tabHeaderEls.branch.addEventListener("click", () =>
      void this.setTab("branch")
    );
    this.tabHeaderEls.expand.addEventListener("click", () =>
      void this.setTab("expand")
    );

    this.tabContentEl = root.createDiv({ cls: "ggai-detail-content" });

    this.renderTabHeaders();
    this.renderTabContent();
  }

  private renderTabHeaders(): void {
    const sessionMissing = this.activeSessionFile == null;
    for (const tab of ["basic", "scenario", "branch", "expand"] as DetailTab[]) {
      const el = this.tabHeaderEls[tab];
      el.toggleClass("is-active", this.activeTab === tab);
      el.toggleClass(
        "is-disabled",
        // 리모컨은 세션이 없어도 쓴다 — 그때는 공통값을 고친다.
        (tab === "scenario" || tab === "branch") && sessionMissing
      );
    }
  }

  private renderTabContent(): void {
    this.tabContentEl.empty();
    this.basicPane = null;
    this.scenarioSection = null;
    this.branchSection = null;
    this.remoteSection?.flush();
    this.remoteSection = null;

    if (this.activeTab === "basic") {
      this.basicPane = new BasicPane(
        this.tabContentEl,
        this.plugin,
        this.settingsSessionFile,
        this.basicUiState,
        () => void this.refreshActiveSettings()
      );
      this.renderCollapseAllFooter("basic");
      const seq = this.reloadSeq;
      void this.basicPane.load().finally(() => this.scheduleRestoreScroll("basic", seq));
      this.scheduleRestoreScroll("basic", seq);
      return;
    }

    if (this.activeTab === "branch") {
      this.branchSection = new BranchSection(
        this.tabContentEl,
        this.plugin,
        this.activeSessionFile,
        { autoCenterCurrent: true }
      );
      const seq = this.reloadSeq;
      void this.branchSection
        .load()
        .finally(() => this.scheduleRestoreScroll("branch", seq));
      this.scheduleRestoreScroll("branch", seq);
      return;
    }

    if (this.activeTab === "expand") {
      this.remoteSection = new RemoteSection(
        this.tabContentEl,
        this.plugin,
        this.settingsSessionFile
      );
      const seq = this.reloadSeq;
      void this.remoteSection
        .load()
        .finally(() => this.scheduleRestoreScroll("expand", seq));
      return;
    }

    // scenario
    this.scenarioSection = new ScenarioSection(
      this.tabContentEl,
      this.plugin,
      this.activeSessionFile,
      this.scenarioUiState
    );
    const seq = this.reloadSeq;
    void this.scenarioSection
      .load()
      .finally(() => {
        this.renderCollapseAllFooter("scenario");
        this.scheduleRestoreScroll("scenario", seq);
      });
  }

  /**
   * 탭 맨 아래 "전체 접기/펼치기" 버튼 — 스크롤이 길어질 때 모든 섹션을 한 번에
   * 접고 원하는 항목만 펼쳐 본다. 접힘 상태는 기존 detailUi 경로로 영속된다.
   */
  private renderCollapseAllFooter(tab: DetailTab): void {
    // 시나리오 탭은 세션이 없으면 빈 안내만 뜨므로 접기 버튼을 두지 않는다.
    if (tab !== "basic" && !this.activeSessionFile) return;
    const footer = this.tabContentEl.createDiv({
      cls: "ggai-detail-collapse-footer",
    });
    const btn = footer.createEl("button", {
      cls: "ggai-btn ggai-collapse-all-btn",
    });
    const iconEl = btn.createSpan({ cls: "ggai-collapse-all-icon" });
    const labelEl = btn.createSpan();
    const sync = () => {
      const allCollapsed = this.areAllCollapsed(tab);
      setIcon(iconEl, allCollapsed ? "chevrons-up-down" : "chevrons-down-up");
      labelEl.setText(allCollapsed ? "전체 펼치기" : "전체 접기");
    };
    btn.addEventListener("click", () => {
      const collapse = !this.areAllCollapsed(tab);
      this.setAllCollapsed(tab, collapse);
      this.captureVisibleUiState();
      sync();
    });
    sync();
  }

  private setAllCollapsed(tab: DetailTab, v: boolean): void {
    if (tab === "basic") {
      this.basicPane?.setAllCollapsed(v);
    } else if (tab === "scenario") {
      this.scenarioSection?.setCollapsed(v);
    }
  }

  private areAllCollapsed(tab: DetailTab): boolean {
    if (tab === "basic") {
      return this.basicPane?.areAllCollapsed() ?? true;
    }
    if (tab === "scenario") {
      const s = this.scenarioSection?.getUiState();
      return (
        !!s &&
        s.sessionFieldsCollapsed &&
        s.sessionLorebookCollapsed &&
        s.seriesCollapsed
      );
    }
    return false;
  }

  private async setTab(next: DetailTab): Promise<void> {
    if (this.activeTab === next) return;
    this.captureVisibleUiState();
    void this.basicPane?.flush();
    this.remoteSection?.flush();
    this.scenarioSection?.flush();
    this.activeTab = next;
    this.renderTabHeaders();
    this.renderTabContent();
    await this.plugin.savePluginData({ lastDetailTab: next });
  }

  /** 활성 설정을 다시 lookup 해서 model/params/prompts 섹션에 주입. */
  private async refreshActiveSettings(): Promise<void> {
    // active-leaf-change 가 안 도는 경로(사이드바 진입 / 초기 timing) 보정 — 매번 재캡처 시도.
    const captured = this.captureActiveSessionFile();
    if (captured && captured !== this.activeSessionFile) {
      this.reloadActiveSessionFile(captured);
    }
    await this.basicPane?.refreshActiveSettings();
  }

  private async refreshVisibleSectionsFromDisk(): Promise<void> {
    this.captureVisibleUiState();
    for (const file of new Set([this.activeSessionFile, this.settingsSessionFile])) {
      if (file) await this.plugin.store.refreshSession(file);
    }
    await this.refreshVisibleSections();
  }

  /** 기본·리모컨 탭 — 값의 대상이 activeSessionFile 이 아니라 settingsSessionFile 이다. */
  private showsSettings(): boolean {
    return this.activeTab === "basic" || this.activeTab === "expand";
  }

  /** 설정 대상 세션이 달라졌으면 기본·리모컨 탭을 새 대상으로 다시 그린다. */
  private syncSettingsSessionFile(): void {
    const next = this.plugin.getSettingsSessionFile();
    if (next === this.settingsSessionFile) return;
    if (!this.showsSettings()) {
      this.settingsSessionFile = next;
      return;
    }
    this.captureVisibleUiState();
    // 저장 대기 중인 값은 그 값을 보고 고친 대상에 먼저 저장한다.
    void this.basicPane?.flush();
    this.remoteSection?.flush();
    this.settingsSessionFile = next;
    this.reloadSeq++;
    this.renderTabContent();
  }

  /** activeSessionFile 변경을 현재 탭 전체 reload 로 반영한다(기본·리모컨 탭은 대상이 따로라 그대로 둔다). */
  private reloadActiveSessionFile(next: string | null, force = false): void {
    const sameSession = next === this.activeSessionFile;
    if (!force && sameSession) return;
    if (!sameSession && this.showsSettings()) {
      this.activeSessionFile = next;
      this.renderTabHeaders();
      return;
    }
    this.captureVisibleUiState();
    void this.basicPane?.flush();
    this.remoteSection?.flush();
    this.scenarioSection?.flush();
    this.activeSessionFile = next;
    this.reloadSeq++;
    this.renderTabHeaders();
    if (force && sameSession) {
      void this.refreshVisibleSections();
      return;
    }
    this.renderTabContent();
  }

  // ─── 활성 세션 캡처 ──────────────────────────────────────────────────

  private captureVisibleUiState(): void {
    if (this.tabContentEl) {
      this.tabScrollTop[this.activeTab] = this.tabContentEl.scrollTop;
    }
    if (this.activeTab === "basic" && this.basicPane) {
      this.basicUiState = this.basicPane.getUiState();
    }
    if (this.activeTab === "scenario" && this.scenarioSection) {
      this.scenarioUiState = this.scenarioSection.getUiState();
    }
    this.persistUiStateIfChanged();
  }

  /** 섹션 접힘 등 UI 상태를 PluginData 에 영속화 (변경 시에만 저장). */
  private lastUiStateJson = "";
  private persistUiStateIfChanged(): void {
    const detailUi = {
      basic: this.basicUiState as Record<string, unknown>,
      scenario: this.scenarioUiState as Record<string, unknown>,
    };
    const json = JSON.stringify(detailUi);
    if (json === this.lastUiStateJson) return;
    this.lastUiStateJson = json;
    void this.plugin.savePluginData({ detailUi });
  }

  private async refreshVisibleSections(): Promise<void> {
    const seq = this.reloadSeq;
    if (this.activeTab === "basic") {
      this.basicPane?.setSessionFile(this.settingsSessionFile);
      await Promise.all([
        this.basicPane?.refreshLists() ?? Promise.resolve(),
        this.refreshActiveSettings(),
      ]);
    } else if (this.activeTab === "scenario") {
      if (!this.scenarioSection) {
        this.renderTabContent();
        return;
      }
      await this.scenarioSection.refreshSession();
    } else if (this.activeTab === "branch") {
      if (!this.branchSection) {
        this.renderTabContent();
        return;
      }
      await this.branchSection.refresh();
    } else if (this.activeTab === "expand") {
      if (!this.remoteSection) {
        this.renderTabContent();
        return;
      }
      await this.remoteSection.refreshSettings();
    }
    this.scheduleRestoreScroll(this.activeTab, seq);
  }

  private scheduleRestoreScroll(tab: DetailTab, seq: number): void {
    const top = this.tabScrollTop[tab] ?? 0;
    window.requestAnimationFrame(() => {
      if (this.activeTab !== tab || this.reloadSeq !== seq) return;
      this.tabContentEl.scrollTop = top;
      window.requestAnimationFrame(() => {
        if (this.activeTab !== tab || this.reloadSeq !== seq) return;
        this.tabContentEl.scrollTop = top;
      });
    });
  }

  private captureActiveSessionFile(): string | null {
    return this.plugin.getActiveOrLastSessionFile();
  }
}

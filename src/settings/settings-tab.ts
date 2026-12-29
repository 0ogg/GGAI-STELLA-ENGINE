import { DISPLAY_ROWS } from "../views/view-style-popover";
import { SESSION_VIEW_STYLE_LIMITS } from "../util/view-style";
import {
  AbstractInputSuggest,
  App,
  Notice,
  Platform,
  PluginSettingTab,
  Setting,
  TFolder,
  ToggleComponent,
  setIcon,
  type EventRef,
} from "obsidian";
import { VIEW_TYPE_DASHBOARD } from "../constants";
import {
  canVibrate,
  getOsNotificationStatus,
  playNotifySound,
  playNotifyVibration,
  requestAndTestOsNotification,
  sendTestWebhookPush,
  type OsNotificationStatus,
} from "../extensions/notification-extension";
import type StellaEnginePlugin from "../main";
import type { SettingsPanel } from "../services/settings-panel-registry";
import type { SessionChangeDetail } from "../state/store";
import type { DashboardNsfwProtection } from "../util/dashboard-content-safety";
import { nearestScroller, placeDropLine, renderDragGrip, trackGripDrag } from "../util/grip-drag";
import { unavailableRemoteItemLabel } from "../util/remote-item-ids";
import { visibleSettingPins } from "../util/settings-pins";
import { DashboardView } from "../views/dashboard-view";
import { BASIC_OPTIONS_CHANGED } from "../views/detail/basic-options";
import { BasicPane, type BasicPaneUiState } from "../views/detail/basic-pane";
import { SettingsPanelHost } from "../views/detail/settings-panel-host";
import { MEDIA_PROMPTS_CHANGED } from "../views/detail/media-prompt-panel";
import { PARAM_SPECS } from "../views/detail/params-section";
import { PANEL_DATA_CHANGED, PanelRowSource } from "../views/detail/panel-rows";
import {
  REMOTE_CHANGED,
  panelRemoteItemId,
  readRemoteItemIds,
  rememberRemoteItemLabels,
  saveRemoteItemIds,
} from "../views/detail/remote-config";
import { resolveRemoteItems, type RemoteItem } from "../views/detail/remote-items";
import { renderRemoteStar } from "../views/detail/remote-star";
import { withSaveNotice } from "../views/detail/save-notice";
import { SessionBarEditor } from "../views/session-bar-editor";
import { OPEN_SESSIONS_CHANGED } from "../views/session-host";
import { SESSION_BAR_CHANGED, activeBarButtonSpecs } from "../views/session-bottom-bar";

export type StellaSettingsTabId =
  | "general"
  | "basic"
  | "extensions"
  | "remote"
  | "display"
  | "security";

/** 설정 창을 열 때 갈 탭과 확장 상세. */
export interface StellaSettingsTarget {
  tab?: StellaSettingsTabId;
  panelId?: string;
}

const TABS: ReadonlyArray<{ id: StellaSettingsTabId; label: string }> = [
  { id: "general", label: "일반" },
  { id: "basic", label: "기본" },
  { id: "extensions", label: "확장 기능" },
  { id: "remote", label: "리모컨" },
  { id: "display", label: "화면" },
  { id: "security", label: "보안" },
];

/** 외부 패널에는 스텔라의 켜기 스위치가 없다. */
interface ExtensionRow {
  id: string;
  name: string;
  icon: string;
  desc?: string;
  enabled?: boolean;
  panel?: SettingsPanel;
  hasSettings: boolean;
}

interface DrawnExtension {
  row: ExtensionRow;
  el: HTMLElement;
  button: HTMLButtonElement;
  detail?: HTMLElement;
}

/**
 * 스텔라 설정 창 (설정 스펙.md).
 *
 * 탭마다 맡은 것이 하나다 — 일반(앱 전체 동작), 기본(프리셋·모델·파라미터·프롬프트 — 우측 패널의
 * 기본 탭과 같은 묶음 `BasicPane`), 확장 기능(켜고 끄기와 확장별 설정),
 * 리모컨(세션 옆에 둘 것과 세션 하단 버튼 줄), 화면(보이는 모양), 보안(가리기).
 * 확장별 설정은 `plugin.registerSettingsPanel()` 로 등록된 패널을 그대로 꽂는다.
 */
export class StellaSettingTab extends PluginSettingTab {
  private activeTab: StellaSettingsTabId = "general";
  private selectedExtension: string | null = null;
  private showExtensionDetail = false;
  private panelHosts = new Map<string, SettingsPanelHost>();
  /** 한 탭 안에서 열어 본 상세만 보존한다. 탭 종료·세션 전환·등록 해제 때 함께 놓는다. */
  private extensionList: {
    root: HTMLElement;
    index: HTMLElement;
    otherHeading: HTMLElement;
    details: HTMLElement;
    back: HTMLButtonElement;
    empty: HTMLElement;
    drawn: Map<string, DrawnExtension>;
  } | null = null;
  /** 기본 탭이 떠 있을 때의 묶음. */
  private basicPane: BasicPane | null = null;
  private barEditor: SessionBarEditor | null = null;
  private eventRefs: EventRef[] = [];
  private bodyEl: HTMLElement | null = null;
  /** 지금 화면이 보여 주고 고치는 세션. null = 공통값(열린 세션창이 없다). 그릴 때 정하고, 달라지면 다시 그린다. */
  private sessionFile: string | null = null;
  /** 리모컨 탭의 목록을 다시 그리는 함수(탭이 떠 있을 때만). */
  private refreshRemoteLists: (() => void) | null = null;
  private remoteDragging = false;

  constructor(app: App, private plugin: StellaEnginePlugin) {
    super(app, plugin);
  }

  /** 다음에 그릴 때 갈 곳을 정한다. 이미 떠 있으면 바로 옮긴다. */
  focus(target: StellaSettingsTarget | undefined): void {
    if (!target) return;
    if (target.tab) this.activeTab = target.tab;
    if (target.panelId) {
      this.activeTab = "extensions";
      this.selectedExtension = target.panelId;
      this.showExtensionDetail = true;
    }
    if (this.bodyEl?.isConnected) this.display();
  }

  display(): void {
    this.teardown();
    this.sessionFile = this.plugin.getSettingsSessionFile();
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("ggai-settings");
    const shell = containerEl.createDiv({ cls: "ggai-settings-shell" });
    shell.toggleClass("has-extensions", this.activeTab === "extensions");
    const title = shell.createEl("h2", { cls: "ggai-settings-title" });
    setIcon(title.createSpan(), "sparkles");
    title.createSpan({ text: "스텔라 설정" });
    this.renderTabBar(shell);
    const body = shell.createDiv({ cls: "ggai-settings-tab-body" });
    this.bodyEl = body;
    if (this.activeTab === "basic") this.renderBasicTab(body);
    else if (this.activeTab === "extensions") this.renderExtensionsTab(body);
    else if (this.activeTab === "remote") this.renderRemoteTab(body);
    else if (this.activeTab === "display") this.renderDisplayTab(body);
    else if (this.activeTab === "security") this.renderSecurityTab(body);
    else this.renderGeneralTab(body);
    this.subscribe();
  }

  hide(): void {
    this.teardown();
    this.bodyEl = null;
  }

  private teardown(): void {
    for (const ref of this.eventRefs.splice(0)) this.plugin.store.offref(ref);
    this.barEditor?.close();
    this.barEditor = null;
    // 끄는 중이던 슬라이더·프롬프트 편집을 내보낸 뒤 놓는다.
    void this.basicPane?.flush();
    this.basicPane = null;
    this.panelHosts.clear();
    this.extensionList = null;
    this.refreshRemoteLists = null;
  }

  /** 지금 탭을 다시 그리되 스크롤 자리는 지킨다. */
  private rerender(): void {
    const top = this.containerEl.scrollTop;
    this.display();
    this.containerEl.scrollTop = top;
  }

  private subscribe(): void {
    const store = this.plugin.store;
    const on = (name: string, fn: (...args: any[]) => void) =>
      this.eventRefs.push(store.on(name, fn));
    on(REMOTE_CHANGED, () => this.refreshRemoteLists?.());
    const refreshSettings = () => {
      for (const host of this.panelHosts.values()) void host.refreshSettings();
      void this.basicPane?.refreshActiveSettings();
      this.refreshRemoteLists?.();
    };
    on("session-changed", (file: string, detail?: SessionChangeDetail) => {
      if (file !== this.sessionFile) return;
      if (!detail?.kinds?.every((k) => k === "settings")) return;
      refreshSettings();
    });
    // 세션 없이 공통값을 고치는 중이면 session-changed 가 오지 않는다.
    on("common-settings-changed", () => {
      if (!this.sessionFile) refreshSettings();
    });
    // 확장 설정이 플러그인 데이터에 바로 저장하는 값(반복 표현)을 리모컨에서 바꿨다.
    on(PANEL_DATA_CHANGED, (panelId: string, origin: unknown) => {
      const host = this.panelHosts.get(panelId);
      if (host && !host.drew(origin)) void host.refresh();
    });
    on(MEDIA_PROMPTS_CHANGED, () => {
      for (const host of this.panelHosts.values()) void host.refresh();
    });
    // 설정 창이 떠 있는 동안 세션이 열리거나 닫혔다 — 값과 저장할 곳을 함께 바꾼다.
    on(OPEN_SESSIONS_CHANGED, () => {
      const next = this.plugin.getSettingsSessionFile();
      if (next === this.sessionFile) return;
      if (this.activeTab === "extensions" || this.activeTab === "remote" || this.activeTab === "basic") this.rerender();
      else this.sessionFile = next;
    });
    on("presets-changed", () => void this.basicPane?.refreshPresets());
    on(BASIC_OPTIONS_CHANGED, () => this.basicPane?.refreshOptions());
    on("settings-panels-changed", () => {
      if (this.activeTab === "extensions") this.syncExtensionRows();
      else this.refreshRemoteLists?.();
    });
    on("prompt-presets-changed", () => {
      void this.basicPane?.refreshPrompts();
      this.refreshRemoteLists?.();
    });
    on("session-summaries-changed", (file: string) => {
      if (file !== this.sessionFile) return;
      void this.panelHosts.get("stella:summary")?.refresh();
    });
    // Core 프로필 목록 변경 — 모델 알약이 든 패널을 다시 그린다.
    this.eventRefs.push(
      this.plugin.ai.on("profiles-changed", () => {
        for (const host of this.panelHosts.values()) void host.refresh();
        this.basicPane?.refreshModels();
        this.refreshRemoteLists?.();
      })
    );
    on(SESSION_BAR_CHANGED, () => this.barEditor?.refresh());
  }

  private renderTabBar(containerEl: HTMLElement): void {
    const bar = containerEl.createDiv({ cls: "ggai-settings-tabbar" });
    for (const t of TABS) {
      const btn = bar.createEl("button", { cls: "clickable-icon ggai-settings-tab", text: t.label });
      btn.toggleClass("is-active", this.activeTab === t.id);
      btn.setAttr("aria-pressed", String(this.activeTab === t.id));
      btn.addEventListener("click", () => {
        if (this.activeTab === t.id) return;
        this.activeTab = t.id;
        this.display();
        this.containerEl.scrollTop = 0;
        this.containerEl.querySelector<HTMLElement>(".ggai-settings-tab.is-active")?.focus({ preventScroll: true });
      });
    }
  }

  private async saveSettings(
    patch: Partial<NonNullable<StellaEnginePlugin["data"]["settings"]>>
  ): Promise<void> {
    await withSaveNotice(
      this.plugin.savePluginData({
        settings: { ...(this.plugin.data.settings ?? {}), ...patch },
      })
    );
  }

  // ─── 일반 ────────────────────────────────────────────────

  private renderGeneralTab(el: HTMLElement): void {
    new Setting(el)
      .setName("세션 제목 자동 짓기")
      .setDesc("소설 세션의 첫 응답이 끝나면 내용에 맞는 제목으로 한 번 바꿉니다.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.data.settings?.autoGenerateSessionTitle === true)
          .onChange((value) => this.saveSettings({ autoGenerateSessionTitle: value }))
      );

    new Setting(el)
      .setName("내보내기 폴더")
      .setDesc(
        "세션을 읽기용 문서(.md)로 내보낼 때 저장할 폴더입니다. 비우면 볼트 맨 위에 만듭니다."
      )
      .addText((text) => {
        text
          .setPlaceholder("(볼트 맨 위)")
          .setValue(this.plugin.data.settings?.exportFolder ?? "")
          .onChange((value) => this.saveSettings({ exportFolder: value.trim() }));
        new FolderSuggest(this.app, text.inputEl);
      });

  }

  private renderProactiveSettings(el: HTMLElement): void {
    new Setting(el)
      .setName("선채팅 빈도")
      .setDesc(
        "마지막 대화 뒤 캐릭터가 먼저 말을 거는 간격입니다. 가끔 3~8시간 · 보통 1~3시간 · 자주 15~45분."
      )
      .addDropdown((drop) =>
        drop
          .addOption("low", "가끔")
          .addOption("mid", "보통")
          .addOption("high", "자주")
          .setValue(this.plugin.data.settings?.proactiveFrequency ?? "mid")
          .onChange((value) =>
            this.saveSettings({ proactiveFrequency: value as "low" | "mid" | "high" })
          )
      );
    new Setting(el)
      .setName("선채팅 멈춤 기준")
      .setDesc(
        "안 읽은 응답이 이만큼 쌓이면 그 세션은 선채팅을 멈춥니다. 읽으면 다시 시작합니다. 0 = 제한 없음."
      )
      .addSlider((slider) =>
        slider
          .setLimits(0, 10, 1)
          .setValue(this.plugin.data.settings?.proactiveMaxUnread ?? 2)
          .setDynamicTooltip()
          .onChange((value) => this.saveSettings({ proactiveMaxUnread: value }))
      );
  }

  // ─── 기본 ────────────────────────────────────────────────

  /** 우측 패널의 기본 탭과 같은 묶음. 접힘은 우측 패널에서 해 둔 대로 시작한다(여기서 바꾼 접힘은 저장하지 않는다). */
  private renderBasicTab(el: HTMLElement): void {
    const uiState = (this.plugin.data.detailUi?.basic as BasicPaneUiState | undefined) ?? {};
    this.basicPane = new BasicPane(el, this.plugin, this.sessionFile, uiState);
    void this.basicPane.load();
  }

  // ─── 확장 기능 ─────────────────────────────────────────────

  private renderExtensionsTab(el: HTMLElement): void {
    const root = el.createDiv({ cls: "ggai-settings-extensions" });
    const index = root.createDiv({ cls: "ggai-settings-index" });
    const otherHeading = index.createDiv({ cls: "ggai-settings-others", text: "그 밖의 설정" });
    const details = root.createDiv({ cls: "ggai-settings-details" });
    const back = details.createEl("button", { cls: "clickable-icon ggai-settings-back" });
    setIcon(back, "arrow-left");
    back.createSpan({ text: "확장 목록" });
    back.addEventListener("click", () => {
      this.showExtensionDetail = false;
      root.removeClass("is-detail");
      this.extensionList?.drawn.get(this.selectedExtension ?? "")?.button.focus();
    });
    const empty = details.createDiv({
      cls: "setting-item-description ggai-settings-empty",
      text: "확장을 켜고 이름을 누르면 여기에서 설정을 고칠 수 있습니다.",
    });
    this.extensionList = { root, index, otherHeading, details, back, empty, drawn: new Map() };
    this.syncExtensionRows();
    const current = this.extensionList.drawn.get(this.selectedExtension ?? "");
    if (current && this.showExtensionDetail) {
      index.scrollTop = current.el.getBoundingClientRect().top - index.getBoundingClientRect().top - index.clientHeight / 2;
    }
  }

  /** 등록된 패널이 바뀌어도 다른 확장의 입력칸·스크롤은 그대로 둔다. */
  private syncExtensionRows(): void {
    const list = this.extensionList;
    if (!list) return;
    const indexTop = list.index.scrollTop;
    const panels = this.plugin.settingsPanels.list();
    const builtins = this.plugin.builtinExtensions;
    const rows: ExtensionRow[] = builtins.map((ext) => {
      const enabled = this.plugin.isExtensionEnabled(ext.id);
      const panel = panels.find((p) => p.id === ext.id);
      const hasSettings = enabled && (!!panel || ext.id === "stella:notification" || ext.id === "stella:proactive");
      return { ...ext, enabled, panel, hasSettings };
    });
    // 내장 확장만 켠 것부터 표시한다. 같은 상태끼리는 등록 순서를 유지한다.
    rows.sort((a, b) => Number(b.enabled) - Number(a.enabled));
    for (const panel of panels) {
      if (!builtins.some((ext) => ext.id === panel.id)) {
        rows.push({ id: panel.id, name: panel.title, icon: "puzzle", panel, hasSettings: true });
      }
    }

    const wanted = new Set(rows.map((r) => r.id));
    for (const [id, drawn] of list.drawn) {
      if (wanted.has(id)) continue;
      drawn.el.remove();
      drawn.detail?.remove();
      list.drawn.delete(id);
      this.panelHosts.delete(id);
    }
    list.otherHeading.toggleClass("is-hidden", rows.length === builtins.length);
    let last: HTMLElement | null = null;
    for (const [position, row] of rows.entries()) {
      if (position === builtins.length) last = list.otherHeading;
      let drawn = list.drawn.get(row.id);
      if (!drawn || drawn.row.enabled !== row.enabled || drawn.row.panel !== row.panel) {
        drawn?.detail?.remove();
        drawn?.el.remove();
        this.panelHosts.delete(row.id);
        drawn = this.renderExtensionRow(row);
        list.drawn.set(row.id, drawn);
      }
      const next: Element | null = last ? last.nextElementSibling : list.index.firstElementChild;
      if (drawn.el !== next) list.index.insertBefore(drawn.el, next);
      last = drawn.el;
    }
    list.index.scrollTop = indexTop;
    if (!list.drawn.get(this.selectedExtension ?? "")?.row.hasSettings) {
      this.selectedExtension = rows.find((r) => r.hasSettings)?.id ?? null;
      this.showExtensionDetail = false;
    }
    this.syncExtensionSelection();
  }

  private renderExtensionRow(row: ExtensionRow): DrawnExtension {
    const el = createDiv({ cls: "ggai-settings-ext" });
    const button = el.createEl("button", { cls: "clickable-icon ggai-settings-ext-name" });
    setIcon(button, row.icon);
    button.createSpan({ text: row.name });
    button.disabled = !row.hasSettings;
    if (row.desc) el.setAttr("title", row.desc);
    button.addEventListener("click", () => this.selectExtension(row.id));

    if (row.enabled !== undefined) {
      const toggle = new ToggleComponent(el).setValue(row.enabled);
      toggle.toggleEl.setAttr("aria-label", row.name);
      if (row.desc) toggle.toggleEl.setAttr("aria-description", row.desc);
      toggle.onChange(async (value) => {
        if (toggle.disabled) return;
        const list = this.extensionList;
        const selected = this.selectedExtension;
        toggle.setDisabled(true);
        try {
          await withSaveNotice(this.plugin.setExtensionEnabled(row.id, value));
        } catch {
          toggle.setValue(this.plugin.isExtensionEnabled(row.id));
          return;
        } finally {
          toggle.setDisabled(false);
        }
        if (!list || list !== this.extensionList) return;
        this.syncExtensionRows();
        if (value && (selected === this.selectedExtension || this.selectedExtension === row.id)) {
          this.selectExtension(row.id);
        }
      });
    }
    // 설정이 없는 기능도 켜기 전에 무엇이 실행되는지 확인할 수 있어야 한다.
    if (!row.hasSettings && row.desc) {
      const hint = el.createDiv({ cls: "setting-item-description ggai-settings-ext-hint", text: row.desc });
      hint.toggleClass("is-warning", row.id === "stella:helper-runtime");
    }
    return { row, el, button };
  }

  private selectExtension(id: string): void {
    const list = this.extensionList;
    if (!list?.drawn.get(id)?.row.hasSettings) return;
    this.selectedExtension = id;
    this.showExtensionDetail = true;
    this.syncExtensionSelection();
    if (list.back.getClientRects().length) list.back.focus({ preventScroll: true });
  }

  private syncExtensionSelection(): void {
    const list = this.extensionList;
    if (!list) return;
    list.root.toggleClass("is-detail", this.showExtensionDetail);
    list.empty.toggleClass("is-hidden", !!this.selectedExtension);
    for (const [id, drawn] of list.drawn) {
      const active = this.selectedExtension === id;
      drawn.el.toggleClass("is-active", active);
      drawn.button.setAttr("aria-pressed", String(active));
      if (active && !drawn.detail) {
        const { row } = drawn;
        const box = list.details.createDiv({ cls: "ggai-settings-ext-body" });
        drawn.detail = box;
        box.dataset.panelId = id;
        const head = box.createDiv({ cls: "ggai-settings-ext-head" });
        head.createEl("strong", { text: row.name });
        if (row.panel) renderRemoteStar(head, this.plugin, panelRemoteItemId(id), row.name + " 설정 바로가기");
        if (row.desc) head.createDiv({ cls: "setting-item-description", text: row.desc });
        if (id === "stella:notification") this.renderNotificationSettings(box);
        if (id === "stella:proactive") this.renderProactiveSettings(box);
        if (row.panel) this.mountPanel(box, id, this.sessionFile);
      }
      drawn.detail?.toggleClass("is-active", active);
    }
  }

  private mountPanel(box: HTMLElement, panelId: string, sessionFile: string | null): void {
    const host = new SettingsPanelHost(box, this.plugin, sessionFile, panelId);
    this.panelHosts.set(panelId, host);
    void host.load();
  }

  /** 응답 알림 확장의 설정 — 알림음·진동·PC 알림·휴대폰 푸시 알림. */
  private renderNotificationSettings(el: HTMLElement): void {
    new Setting(el)
      .setName("알림음")
      .setDesc(
        "보고 있지 않은 세션에 응답이 오면 짧은 소리를 냅니다. 켜면 미리 들려줍니다. " +
          "알림 권한이 없어도 되고, PC는 창이 가려져 있어도, 모바일은 앱이 실행 중일 때 울립니다."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.data.settings?.notifySound !== false)
          .onChange(async (value) => {
            await this.saveSettings({ notifySound: value });
            if (value) playNotifySound();
          })
      );

    // 진동 — 지원 환경(모바일 안드로이드 등)에서만 항목 노출.
    if (canVibrate()) {
      new Setting(el)
        .setName("진동")
        .setDesc(
          "보고 있지 않은 세션에 응답이 오면 짧게 진동합니다. 무음 모드에서도 알 수 있습니다. 켜면 미리 진동합니다."
        )
        .addToggle((toggle) =>
          toggle
            .setValue(this.plugin.data.settings?.notifyVibrate !== false)
            .onChange(async (value) => {
              await this.saveSettings({ notifyVibrate: value });
              if (value) playNotifyVibration();
            })
        );
    }

    // 데스크톱 OS 알림 — 권한을 미리 확보하고 테스트 토스트로 표시 여부까지 확인.
    if (Platform.isDesktopApp) {
      const purpose = "옵시디언 창을 보고 있지 않을 때 PC 화면에 알림을 띄웁니다. ";
      const osLabel = (status: OsNotificationStatus): string => {
        switch (status) {
          case "granted":
            return `${purpose}권한 허용됨 — [테스트 알림]으로 뜨는지 확인하세요.`;
          case "denied":
            return `${purpose}권한 거부됨 — PC 설정(Windows: 설정 > 시스템 > 알림)에서 Obsidian을 허용해 주세요.`;
          case "default":
            return `${purpose}권한 미정 — [권한 요청 + 테스트]를 눌러 주세요.`;
          default:
            return "이 환경에서는 PC 알림을 쓸 수 없습니다.";
        }
      };
      const osSetting = new Setting(el)
        .setName("PC 알림")
        .setDesc(osLabel(getOsNotificationStatus()));
      osSetting.addButton((btn) =>
        btn
          .setButtonText(
            getOsNotificationStatus() === "granted" ? "테스트 알림" : "권한 요청 + 테스트"
          )
          .onClick(async () => {
            const status = await requestAndTestOsNotification();
            osSetting.setDesc(osLabel(status));
            btn.setButtonText(status === "granted" ? "테스트 알림" : "권한 요청 + 테스트");
            if (status === "granted") {
              new Notice(
                "테스트 알림을 보냈습니다. 화면 구석(알림 센터)에 뜨는지 확인하세요. 안 보이면 PC의 집중 지원/알림 설정을 확인해 주세요."
              );
            } else if (status === "denied") {
              new Notice(
                "알림 권한이 거부되어 있습니다. PC 설정에서 Obsidian 알림을 허용해 주세요."
              );
            }
          })
      );
    }

    new Setting(el)
      .setName("휴대폰 푸시 알림")
      .setDesc(
        "보고 있지 않은 세션에 응답이 오면 이 주소로 알림을 보냅니다. " +
          "휴대폰의 ntfy 앱에서 주제(예: my-stella-abc123)를 하나 구독한 뒤 https://ntfy.sh/주제이름 을 적으세요. 비우면 쓰지 않습니다."
      )
      .addText((text) =>
        text
          .setPlaceholder("https://ntfy.sh/…")
          .setValue(this.plugin.data.settings?.notifyWebhookUrl ?? "")
          .onChange((value) => this.saveSettings({ notifyWebhookUrl: value.trim() }))
      )
      .addButton((btn) =>
        btn.setButtonText("테스트 전송").onClick(async () => {
          btn.setDisabled(true);
          try {
            const fail = await sendTestWebhookPush(this.plugin);
            new Notice(
              fail
                ? `푸시 알림 테스트 실패: ${fail}`
                : "테스트 알림을 보냈습니다. 휴대폰(ntfy 앱)에 도착했는지 확인하세요."
            );
          } finally {
            btn.setDisabled(false);
          }
        })
      );
  }

  // ─── 리모컨 ───────────────────────────────────────────────

  private renderRemoteTab(el: HTMLElement): void {
    el.createEl("p", {
      cls: "setting-item-description",
      text: "자주 바꾸는 설정에 별을 찍으면 세션 옆 리모컨에 올라갑니다. 여기서는 손잡이를 끌어 순서를 바꾸고, 별을 눌러 뺍니다.",
    });

    new Setting(el).setName("리모컨에 올린 것").setHeading();
    const starredEl = el.createDiv({ cls: "ggai-remote-edit-list" });

    new Setting(el).setName("이 세션에 고정한 것").setHeading();
    const pinsEl = el.createDiv({ cls: "ggai-remote-edit-list" });

    let seq = 0;
    const refresh = async () => {
      const mine = ++seq;
      const sessionFile = this.sessionFile;
      const settings = await this.plugin.resolveActiveSettings(sessionFile);
      // 이름을 읽으려고만 확장 설정을 화면 밖에서 그린다 — 여기서 그린 줄은 화면에 쓰지 않는다.
      const rows = new PanelRowSource({
        plugin: this.plugin,
        sessionFile,
        settings,
        afterPatch: async () => settings,
        rerender: () => {},
      });
      const items = await resolveRemoteItems(this.plugin, settings, readRemoteItemIds(this.plugin), rows);
      const session = sessionFile ? await this.plugin.store.getSession(sessionFile) : null;
      if (mine !== seq || !starredEl.isConnected) return;
      rememberRemoteItemLabels(this.plugin, items.values());
      this.renderStarredList(starredEl, items);
      this.renderPinnedList(pinsEl, sessionFile, visibleSettingPins(session?.meta.pinnedSettings));
    };
    this.refreshRemoteLists = () => void refresh();
    void refresh();

    new Setting(el)
      .setName("세션 하단 버튼 줄")
      .setHeading()
      .setDesc("세션창에서 펼치기 버튼을 꾹 눌러 여는 편집과 같습니다.");
    this.renderBarEditor(el.createDiv({ cls: "ggai-settings-bar-editor" }));
  }

  private renderStarredList(el: HTMLElement, byId: Map<string, RemoteItem>): void {
    el.empty();
    const ids = readRemoteItemIds(this.plugin);
    if (ids.length === 0) {
      el.createDiv({
        cls: "setting-item-description",
        text: "올린 것이 없습니다. 설정 이름 옆의 별을 누르면 여기에 올라옵니다.",
      });
      return;
    }
    for (const id of ids) {
      const item = byId.get(id);
      const label = item?.label ?? this.unavailableItemLabel(id);
      const row = el.createDiv({ cls: "ggai-remote-edit-row", attr: { "data-remote-id": id } });
      const grip = renderDragGrip(row, setIcon);
      grip.addEventListener("pointerdown", (ev) => this.startRemoteDrag(ev, el, id, row, grip));
      const name = row.createDiv({ cls: "ggai-remote-edit-name" });
      name.createSpan({ text: label });
      name.createSpan({
        cls: "ggai-remote-edit-group",
        text: item ? item.group : "지금은 쓸 수 없음",
      });
      renderRemoteStar(row, this.plugin, id, label);
    }
  }

  /** 지금 쓸 수 없는 항목(다른 프롬프트 세트의 항목, 꺼진 확장, 이 모델에 없는 파라미터)의 이름. */
  private unavailableItemLabel(id: string): string {
    return unavailableRemoteItemLabel(id, {
      remembered: this.plugin.data.remote?.labels,
      param: (key) => PARAM_SPECS.find((spec) => spec.key === key)?.label,
      extension: (extId) => this.plugin.builtinExtensions.find((ext) => ext.id === extId)?.name,
      setting: settingPathLabel,
      row: (panelId, key) => ROW_KEY_LABELS[panelId]?.[key],
    });
  }

  /**
   * 올린 것의 순서 바꾸기 — 세션 하단 버튼 줄 편집과 같은 손잡이 끌기(`trackGripDrag`).
   * 놓을 자리는 "어느 항목 앞"(null = 맨 끝). 끄는 동안 목록이 다시 그려져도 맞도록 줄은 그때그때 화면에서 찾는다.
   */
  private startRemoteDrag(ev: PointerEvent, list: HTMLElement, id: string, row: HTMLElement, grip: HTMLElement): void {
    if (this.remoteDragging) return;
    const rows = () =>
      Array.from(list.querySelectorAll<HTMLElement>(".ggai-remote-edit-row")).filter(
        (el) => el.dataset.remoteId !== id
      );
    let line: HTMLElement | null = null;
    this.remoteDragging = trackGripDrag<{ beforeId: string | null }>({
      ev,
      grip,
      row,
      scroller: nearestScroller(list),
      slotAt: (y) => {
        for (const other of rows()) {
          const rect = other.getBoundingClientRect();
          if (y < rect.top + rect.height / 2) return { beforeId: other.dataset.remoteId ?? null };
        }
        return { beforeId: null };
      },
      showSlot: (slot) => {
        const others = rows();
        const before = slot.beforeId == null ? null : others.find((el) => el.dataset.remoteId === slot.beforeId);
        const last = others[others.length - 1];
        const y = before
          ? before.getBoundingClientRect().top
          : last
            ? last.getBoundingClientRect().bottom
            : list.getBoundingClientRect().top;
        line = placeDropLine(list, line, y);
      },
      finish: (slot) => {
        this.remoteDragging = false;
        line?.remove();
        const current = readRemoteItemIds(this.plugin);
        if (!slot || !current.includes(id)) return;
        const next = current.filter((other) => other !== id);
        const at = slot.beforeId == null ? -1 : next.indexOf(slot.beforeId);
        if (at < 0) next.push(id);
        else next.splice(at, 0, id);
        if (next.some((other, index) => other !== current[index])) void saveRemoteItemIds(this.plugin, next);
      },
    });
  }

  private renderPinnedList(el: HTMLElement, sessionFile: string | null, pins: string[]): void {
    el.empty();
    if (!sessionFile) {
      el.createDiv({
        cls: "setting-item-description",
        text: "세션을 열면 그 세션에 고정한 설정이 여기 보입니다.",
      });
      return;
    }
    if (pins.length === 0) {
      el.createDiv({
        cls: "setting-item-description",
        text: "고정한 설정이 없습니다. 리모컨에서 이름을 꾹 누르면 그 설정이 이 세션에만 고정됩니다.",
      });
      return;
    }
    el.createDiv({
      cls: "setting-item-description",
      text: "고정한 설정은 공통값이 바뀌어도 이 세션에서 그대로입니다. 풀면 공통값을 따라갑니다.",
    });
    for (const pin of pins) {
      const row = el.createDiv({ cls: "ggai-remote-edit-row" });
      row.createDiv({ cls: "ggai-remote-edit-name", text: settingPathLabel(pin) });
      const btn = row.createEl("button", { cls: "ggai-btn", text: "풀기" });
      btn.addEventListener("click", () => this.unpin(sessionFile, [pin]));
    }
    const all = el.createEl("button", { cls: "ggai-btn mod-warning", text: "모두 풀기" });
    all.addEventListener("click", () => this.unpin(sessionFile, pins));
  }

  private unpin(sessionFile: string, pins: string[]): void {
    void withSaveNotice(
      this.plugin.setSettingPinned(sessionFile, pins, false),
      "고정 상태를 저장하지 못했습니다."
    );
  }

  /** 세션창의 하단 버튼 줄 편집기를 그대로 여기에 연다(같은 편집기·같은 저장). */
  private renderBarEditor(el: HTMLElement): void {
    const specs = activeBarButtonSpecs();
    if (!specs) {
      el.createDiv({
        cls: "setting-item-description",
        text: "세션을 열어 둔 상태에서 고칠 수 있습니다. 세션을 연 뒤 이 탭을 다시 열어 주세요.",
      });
      return;
    }
    this.barEditor = new SessionBarEditor(this.plugin, el, () => activeBarButtonSpecs() ?? specs);
    this.barEditor.open(el);
  }

  // ─── 화면 ────────────────────────────────────────────────

  private renderDisplayTab(el: HTMLElement): void {
    new Setting(el).setName("본문").setHeading();
    const style = this.plugin.getViewStyle();
    for (const { key, label, format } of DISPLAY_ROWS) {
      const { min, max, step } = SESSION_VIEW_STYLE_LIMITS[key];
      const name = key === "maxWidth" ? "소설 본문 폭" : key === "chatAvatarSize" ? "챗 아이콘 크기" : label;
      const setting = new Setting(el).setName(name).setDesc(format(style[key]));
      setting.addSlider(slider => slider.setLimits(min, max, step).setValue(style[key])
        .onChange(async value => {
          setting.setDesc(format(value));
          await withSaveNotice(this.plugin.saveViewStyle({ [key]: value }).then(() => undefined));
        }));
    }
    new Setting(el).setName("사이드바").setHeading();
    new Setting(el).setName("카드 모양").addDropdown(drop => drop
      .addOption("compact", "목록형").addOption("cover", "표지형")
      .setValue(this.plugin.data.sidebarCardLayout ?? "compact")
      .onChange(value => withSaveNotice(this.plugin.saveSidebarLayout(value === "cover" ? "cover" : "compact"))));
    new Setting(el).setName("모바일").setHeading();
    new Setting(el)
      .setName("하단 막대 아래 여백")
      .setDesc(
        "하단 막대가 홈 버튼·제스처 바와 겹치면 이만큼 위로 띄웁니다. 폰·태블릿에만 적용됩니다."
      )
      .addSlider((slider) =>
        slider
          .setLimits(0, 100, 2)
          .setValue(this.plugin.data.settings?.toolbarBottomGap ?? 0)
          .setDynamicTooltip()
          .onChange(async (value) => {
            await this.saveSettings({ toolbarBottomGap: value });
            this.plugin.applyToolbarBottomGap();
          })
      );
  }

  // ─── 보안 ────────────────────────────────────────────────

  private async saveDashboardNsfwProtection(patch: Partial<DashboardNsfwProtection>): Promise<void> {
    const settings = this.plugin.data.settings ?? {};
    await this.saveSettings({
      dashboardNsfwProtection: { ...(settings.dashboardNsfwProtection ?? {}), ...patch },
    });
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_DASHBOARD)) {
      if (leaf.view instanceof DashboardView) void leaf.view.refreshDashboardSafety();
    }
  }

  private renderSecurityTab(el: HTMLElement): void {
    new Setting(el).setName("민감한 그림 숨기기").setHeading();
    el.createEl("p", {
      cls: "setting-item-description",
      text: "고른 조건 중 하나라도 맞으면 대시보드에서 nsfw 태그가 붙은 삽화를 숨기고, 대표 그림을 가장 최근의 안전한 것으로 바꿉니다.",
    });
    const safety = this.plugin.data.settings?.dashboardNsfwProtection ?? {};
    const addSafetyToggle = (
      name: string,
      desc: string,
      key: "always" | "mobile" | "schedule" | "unfocused"
    ): void => {
      new Setting(el)
        .setName(name)
        .setDesc(desc)
        .addToggle((toggle) =>
          toggle.setValue(safety[key] === true).onChange(async (value) => {
            await this.saveDashboardNsfwProtection({ [key]: value });
            if (key === "schedule") this.rerender();
          })
        );
    };
    addSafetyToggle("항상 숨기기", "언제나", "always");
    addSafetyToggle("스마트폰에서 숨기기", "옵시디언 모바일 앱에서", "mobile");
    addSafetyToggle("지정 시간에 숨기기", "아래 시간대에", "schedule");

    const hourSetting = new Setting(el)
      .setName("숨김 시간대")
      .setDesc("자정을 넘겨도 됩니다. 시작과 끝이 같으면 하루 종일입니다. 끝나는 시각은 포함하지 않습니다.");
    const legacyTime = (hour: number | undefined, fallback: string): string =>
      hour === undefined ? fallback : `${String(hour).padStart(2, "0")}:00`;
    hourSetting.addText((text) => {
      text.inputEl.type = "time";
      text.inputEl.setAttr("aria-label", "숨김 시작 시각");
      text
        .setValue(safety.scheduleStartTime ?? legacyTime(safety.scheduleStartHour, "09:00"))
        .onChange((value) => this.saveDashboardNsfwProtection({ scheduleStartTime: value }));
    });
    hourSetting.addText((text) => {
      text.inputEl.type = "time";
      text.inputEl.setAttr("aria-label", "숨김 종료 시각");
      text
        .setValue(safety.scheduleEndTime ?? legacyTime(safety.scheduleEndHour, "18:00"))
        .onChange((value) => this.saveDashboardNsfwProtection({ scheduleEndTime: value }));
    });
    addSafetyToggle(
      "다른 창으로 가면 숨기기",
      "앱을 바꾸거나 다른 창을 누르면 숨깁니다.",
      "unfocused"
    );
  }
}

/** 이름이 바뀐 뒤에도 옛 이름을 열쇠로 쓰는 줄(`rowKey`)의 지금 이름 — 확장이 꺼져 있으면 패널에서 읽을 수 없다. */
const ROW_KEY_LABELS: Record<string, Record<string, string>> = {
  "stella:repetition": {
    "감시 범위 (최근 노드)": "살펴볼 범위",
    "집계 단위": "세는 단위",
    "목록 최대 개수": "알릴 표현 수",
    "흔한 표현 무시 강도 (%)": "흔한 말 거르기",
  },
};

const GROUP_LABELS: Record<string, string> = {
  params: "파라미터",
  translation: "번역",
  illustration: "삽화",
  summarize: "요약",
  lorebookPlus: "로어북",
  quickReply: "빠른 답장",
  bidirectional: "양방향 번역",
};

const TOP_LABELS: Record<string, string> = {
  modelProfileId: "글 모델",
  naiFormat: "NAI 형식으로 보내기",
  promptSetId: "프롬프트 세트",
  continueAnchor: "이어쓰기 이음새 보정",
  trimIncomplete: "미완성 문장 자르기",
};

/** 묶음 안 항목의 이름 — 각 확장 설정 화면에 보이는 이름과 맞춘다. */
const LEAF_LABELS: Record<string, Record<string, string>> = {
  translation: {
    auto: "자동 번역",
    output: "보여 주는 방식",
    modelProfileId: "번역 모델",
    promptId: "번역 프롬프트",
    lorebookIds: "참고할 로어북",
    retryOnFormatError: "실패하면 다시 시도",
    contextSets: "앞 내용 참고",
    bidirectional: "양방향 번역",
  },
  illustration: {
    auto: "자동 삽화",
    output: "그림 위치",
    imageProfileId: "그림 모델",
    size: "그림 크기",
    promptGenModelProfileId: "지시문 작성 모델",
    promptGenPromptId: "지시문 작성 프롬프트",
    contextChars: "참고할 본문 길이",
    lorebookIds: "참고할 로어북",
    autoMinParagraphs: "자동 삽화 간격",
  },
  summarize: {
    modelProfileId: "요약 모델",
    promptId: "요약 프롬프트",
    threshold: "요약 주기",
    maxTokens: "요약 길이 상한",
    keepRecent: "그대로 둘 요약 수",
    splitPlacement: "지난 이야기를 앞쪽에 두기",
    skipVisibleBody: "본문과 겹치는 요약 빼기",
  },
  lorebookPlus: {
    keywordMatching: "키워드로 넣기",
    aiMatching: "AI가 골라 넣기",
    modelProfileId: "고르는 모델",
    promptId: "고르는 프롬프트",
    contextChars: "참고할 본문 길이",
    reuseOnRegen: "고르는 때",
    applyToExtensions: "번역·삽화에도 쓰기",
    taskPromptId: "번역·삽화용 고르는 프롬프트",
    autoGenInterval: "기록 주기",
    autoGenModelProfileId: "기록 모델",
    autoGenPromptId: "기록 프롬프트",
    autoGenMaxChars: "살펴볼 본문 길이",
  },
  quickReply: { setIds: "켜 둔 세트" },
  bidirectional: {
    modelProfileId: "변환 모델",
    promptId: "변환 프롬프트",
    styleTailChars: "문체 참고 길이",
    stylePairs: "문체 참고 쌍",
    glossaryEnabled: "용어집 자동 수집",
    glossaryInterval: "용어집 수집 주기",
    glossaryModelProfileId: "용어집 모델",
    glossaryPromptId: "용어집 프롬프트",
  },
};

/** 고정한 설정 경로를 사람이 읽는 이름으로. */
export function settingPathLabel(path: string): string {
  const dot = path.indexOf(".");
  if (dot < 0) return TOP_LABELS[path] ?? (GROUP_LABELS[path] ? `${GROUP_LABELS[path]} 전체` : path);
  const group = path.slice(0, dot);
  const sub = path.slice(dot + 1);
  const leaf =
    group === "params"
      ? PARAM_SPECS.find((spec) => spec.key === sub)?.label
      : LEAF_LABELS[group]?.[sub];
  // 자동 기록은 값만 로어북 묶음에 있고 화면은 제 확장이다.
  const title = path.startsWith("lorebookPlus.autoGen") ? "로어북 자동 기록" : GROUP_LABELS[group] ?? group;
  return `${title} · ${leaf ?? sub}`;
}

/** 볼트 안 기존 폴더를 타이핑 없이 고를 수 있는 자동완성 (내보내기 폴더용). */
class FolderSuggest extends AbstractInputSuggest<TFolder> {
  constructor(app: App, private inputEl: HTMLInputElement) {
    super(app, inputEl);
  }

  getSuggestions(query: string): TFolder[] {
    const q = query.toLowerCase();
    const folders: TFolder[] = [];
    const collect = (folder: TFolder) => {
      folders.push(folder);
      for (const child of folder.children) {
        if (child instanceof TFolder) collect(child);
      }
    };
    collect(this.app.vault.getRoot());
    return folders.filter((f) => f.path.toLowerCase().includes(q)).slice(0, 200);
  }

  renderSuggestion(folder: TFolder, el: HTMLElement): void {
    el.setText(folder.path || "/");
  }

  selectSuggestion(folder: TFolder): void {
    const value = folder.path === "/" ? "" : folder.path;
    this.setValue(value);
    this.inputEl.value = value;
    this.inputEl.trigger("input");
    this.close();
  }
}

import {
  AbstractInputSuggest,
  App,
  Notice,
  Platform,
  PluginSettingTab,
  Setting,
  TFolder,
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
import type { SessionChangeDetail } from "../state/store";
import type { DashboardNsfwProtection } from "../util/dashboard-content-safety";
import { nearestScroller, placeDropLine, renderDragGrip, trackGripDrag } from "../util/grip-drag";
import { normalizeSettingPins } from "../util/settings-pins";
import { DashboardView } from "../views/dashboard-view";
import { BASIC_OPTIONS_CHANGED } from "../views/detail/basic-options";
import { BasicPane, type BasicPaneUiState } from "../views/detail/basic-pane";
import { SettingsPanelHost } from "../views/detail/settings-panel-host";
import { PARAM_SPECS } from "../views/detail/params-section";
import { PanelRowSource } from "../views/detail/panel-rows";
import {
  REMOTE_CHANGED,
  panelRemoteItemId,
  readRemoteItemIds,
  saveRemoteItemIds,
} from "../views/detail/remote-config";
import { resolveRemoteItems, type RemoteItem } from "../views/detail/remote-items";
import { renderRemoteStar } from "../views/detail/remote-star";
import { SessionBarEditor } from "../views/session-bar-editor";
import { SESSION_BAR_CHANGED, activeBarButtonSpecs } from "../views/session-bottom-bar";

export type StellaSettingsTabId =
  | "general"
  | "basic"
  | "extensions"
  | "remote"
  | "display"
  | "security";

/** 설정 창을 열 때 갈 곳 — 탭, 그리고 확장 기능 탭이면 펼쳐 둘 확장 설정. */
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
  /** 확장 기능 탭에서 설정을 펼쳐 둔 확장 id. */
  private openExtensions = new Set<string>();
  private panelHosts = new Map<string, SettingsPanelHost>();
  /** 기본 탭이 떠 있을 때의 묶음. */
  private basicPane: BasicPane | null = null;
  private barEditor: SessionBarEditor | null = null;
  private eventRefs: EventRef[] = [];
  private bodyEl: HTMLElement | null = null;
  /** 리모컨 탭의 목록을 다시 그리는 함수(탭이 떠 있을 때만). */
  private refreshRemoteLists: (() => void) | null = null;
  private remoteDragging = false;
  private scrollToPanel: string | null = null;

  constructor(app: App, private plugin: StellaEnginePlugin) {
    super(app, plugin);
  }

  /** 다음에 그릴 때 갈 곳을 정한다. 이미 떠 있으면 바로 옮긴다. */
  focus(target: StellaSettingsTarget | undefined): void {
    if (!target) return;
    if (target.tab) this.activeTab = target.tab;
    if (target.panelId) {
      this.activeTab = "extensions";
      this.openExtensions.add(target.panelId);
      this.scrollToPanel = target.panelId;
    }
    if (this.bodyEl?.isConnected) this.display();
  }

  display(): void {
    this.teardown();
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("ggai-settings");
    containerEl.createEl("h2", { text: "GGAI Stella Engine" });
    this.renderTabBar(containerEl);
    const body = containerEl.createDiv({ cls: "ggai-settings-tab-body" });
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
    this.refreshRemoteLists = null;
  }

  /** 지금 탭을 다시 그리되 스크롤 자리는 지킨다. */
  private rerender(): void {
    const top = this.containerEl.scrollTop;
    this.display();
    this.containerEl.scrollTop = top;
  }

  private sessionFile(): string | null {
    return this.plugin.getActiveOrLastSessionFile();
  }

  private subscribe(): void {
    const store = this.plugin.store;
    const on = (name: string, fn: (...args: any[]) => void) =>
      this.eventRefs.push(store.on(name, fn));
    on(REMOTE_CHANGED, () => this.refreshRemoteLists?.());
    on("session-changed", (file: string, detail?: SessionChangeDetail) => {
      if (file !== this.sessionFile()) return;
      if (!detail?.kinds?.every((k) => k === "settings")) return;
      for (const host of this.panelHosts.values()) void host.refresh();
      void this.basicPane?.refreshActiveSettings();
      this.refreshRemoteLists?.();
    });
    on("active-session-changed", () => {
      if (this.activeTab !== "extensions" && this.activeTab !== "remote" && this.activeTab !== "basic") return;
      this.rerender();
    });
    on("presets-changed", () => void this.basicPane?.refreshPresets());
    on(BASIC_OPTIONS_CHANGED, () => this.basicPane?.refreshOptions());
    on("settings-panels-changed", () => {
      if (this.activeTab === "extensions") this.rerender();
      else this.refreshRemoteLists?.();
    });
    on("prompt-presets-changed", () => {
      void this.basicPane?.refreshPrompts();
      this.refreshRemoteLists?.();
    });
    on("session-summaries-changed", (file: string) => {
      if (file !== this.sessionFile()) return;
      void this.panelHosts.get("stella:summary")?.refresh();
    });
    // Core 프로필 목록 변경 — 모델 알약이 든 패널을 다시 그린다.
    this.eventRefs.push(
      this.plugin.ai.on("profiles-changed", () => {
        for (const host of this.panelHosts.values()) void host.refresh();
        this.basicPane?.refreshModels();
      })
    );
    on(SESSION_BAR_CHANGED, () => this.barEditor?.refresh());
  }

  private renderTabBar(containerEl: HTMLElement): void {
    const bar = containerEl.createDiv({ cls: "ggai-settings-tabbar" });
    for (const t of TABS) {
      const btn = bar.createEl("button", { cls: "ggai-settings-tab", text: t.label });
      btn.toggleClass("is-active", this.activeTab === t.id);
      btn.addEventListener("click", () => {
        if (this.activeTab === t.id) return;
        this.activeTab = t.id;
        this.display();
        this.containerEl.scrollTop = 0;
      });
    }
  }

  private async saveSettings(
    patch: Partial<NonNullable<StellaEnginePlugin["data"]["settings"]>>
  ): Promise<void> {
    await this.plugin.savePluginData({
      settings: { ...(this.plugin.data.settings ?? {}), ...patch },
    });
  }

  // ─── 일반 ────────────────────────────────────────────────

  private renderGeneralTab(el: HTMLElement): void {
    new Setting(el)
      .setName("새 세션 제목 자동 생성")
      .setDesc("첫 AI 전개가 끝나면 본문 초반부를 반영한 제목으로 세션 이름을 한 번 자동 변경합니다.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.data.settings?.autoGenerateSessionTitle === true)
          .onChange((value) => this.saveSettings({ autoGenerateSessionTitle: value }))
      );

    new Setting(el)
      .setName("읽기 모드 내보내기 폴더")
      .setDesc(
        "세션을 읽기 모드(.md)로 내보낼 때 저장할 폴더입니다. 비워두면 볼트 최상위에 만듭니다. 예: Exports"
      )
      .addText((text) => {
        text
          .setPlaceholder("(볼트 최상위)")
          .setValue(this.plugin.data.settings?.exportFolder ?? "")
          .onChange((value) => this.saveSettings({ exportFolder: value.trim() }));
        new FolderSuggest(this.app, text.inputEl);
      });

    // ── 선채팅 (세션별 켜기는 채팅 세션 하단 막대의 종 버튼) ──
    new Setting(el)
      .setName("선채팅 빈도")
      .setDesc(
        "캐릭터가 먼저 말을 거는 평균 빈도입니다 (가끔 = 3~8시간, 보통 = 1~3시간, 자주 = 15~45분 간격에서 매번 랜덤). 마지막 대화 시점부터 계산합니다."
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
      .setName("선채팅 미확인 누적 상한")
      .setDesc(
        "안 읽은 선채팅이 이 개수만큼 쌓이면 그 세션은 선채팅을 멈춥니다 (세션을 열어 읽으면 다시 시작). 관심 없는 세션이 계속 생성 요청을 쓰지 않게 합니다. 0 = 제한 없음."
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
    this.basicPane = new BasicPane(el, this.plugin, this.sessionFile(), uiState);
    void this.basicPane.load();
  }

  // ─── 확장 기능 ─────────────────────────────────────────────

  /**
   * 확장을 켜고 끄고, 켜진 확장의 설정을 그 자리에서 펼친다. 끄면 그 기능의 자동 동작·설정·
   * 세션 화면의 관련 버튼이 모두 사라진다. 언제든 다시 켤 수 있다.
   */
  private renderExtensionsTab(el: HTMLElement): void {
    el.createEl("p", {
      cls: "setting-item-description",
      text: "끄면 그 기능의 버튼·설정·자동 동작이 함께 사라집니다. 언제든 다시 켤 수 있습니다. 화살표로 설정을 펼치고, 이름 옆 별로 리모컨에 올립니다.",
    });
    const sessionFile = this.sessionFile();
    const panels = this.plugin.settingsPanels.list();
    const builtinIds = new Set(this.plugin.builtinExtensions.map((ext) => ext.id));

    for (const ext of this.plugin.builtinExtensions) {
      const enabled = this.plugin.isExtensionEnabled(ext.id);
      const hasPanel = panels.some((panel) => panel.id === ext.id);
      const hasSettings = enabled && (hasPanel || ext.id === "stella:notification");
      const open = hasSettings && this.openExtensions.has(ext.id);
      const setting = new Setting(el).setName(ext.name).setDesc(ext.desc);
      setting.settingEl.addClass("ggai-settings-ext");
      setting.settingEl.toggleClass("is-off", !enabled);
      setIcon(setting.settingEl.createSpan({ cls: "ggai-settings-ext-icon", prepend: true }), ext.icon);
      if (enabled && hasPanel) this.renderShortcutStar(setting, ext.id, ext.name);
      if (hasSettings) {
        setting.addExtraButton((btn) =>
          btn
            .setIcon(open ? "chevron-up" : "chevron-down")
            .setTooltip(open ? "설정 접기" : "설정 펼치기")
            .onClick(() => {
              if (open) this.openExtensions.delete(ext.id);
              else this.openExtensions.add(ext.id);
              this.rerender();
            })
        );
      }
      setting.addToggle((toggle) =>
        toggle.setValue(enabled).onChange(async (value) => {
          await this.plugin.setExtensionEnabled(ext.id, value);
          this.rerender();
        })
      );
      if (!open) continue;
      const box = el.createDiv({ cls: "ggai-settings-ext-body" });
      box.dataset.panelId = ext.id;
      if (ext.id === "stella:notification") this.renderNotificationSettings(box);
      if (hasPanel) this.mountPanel(box, ext.id, sessionFile);
    }

    // 목록에 없는 확장(다른 플러그인 등)이 꽂은 설정.
    const others = panels.filter((panel) => !builtinIds.has(panel.id));
    if (others.length > 0) {
      new Setting(el).setName("그 밖의 설정").setHeading();
      for (const panel of others) {
        const open = this.openExtensions.has(panel.id);
        const setting = new Setting(el).setName(panel.title);
        setting.settingEl.addClass("ggai-settings-ext");
        this.renderShortcutStar(setting, panel.id, panel.title);
        setting.addExtraButton((btn) =>
          btn
            .setIcon(open ? "chevron-up" : "chevron-down")
            .setTooltip(open ? "설정 접기" : "설정 펼치기")
            .onClick(() => {
              if (open) this.openExtensions.delete(panel.id);
              else this.openExtensions.add(panel.id);
              this.rerender();
            })
        );
        if (!open) continue;
        const box = el.createDiv({ cls: "ggai-settings-ext-body" });
        box.dataset.panelId = panel.id;
        this.mountPanel(box, panel.id, sessionFile);
      }
    }

    if (this.scrollToPanel) {
      const target = Array.from(el.querySelectorAll<HTMLElement>(".ggai-settings-ext-body")).find(
        (box) => box.dataset.panelId === this.scrollToPanel
      );
      this.scrollToPanel = null;
      // 펼친 설정의 머리(확장 이름 줄)가 보이게 한다. 폰은 창 머리가 위를 덮으므로 가운데로 맞춘다.
      const row = target?.previousElementSibling ?? target;
      window.requestAnimationFrame(() => row?.scrollIntoView({ block: "center" }));
    }
  }

  /** 확장 줄의 별 — 그 확장의 설정을 여는 바로가기를 리모컨에 올린다(줄 하나하나의 별은 펼친 설정 안에 있다). */
  private renderShortcutStar(setting: Setting, panelId: string, name: string): void {
    const star = renderRemoteStar(
      setting.controlEl,
      this.plugin,
      panelRemoteItemId(panelId),
      `${name} 설정 바로가기`
    );
    star.setAttr("title", "이 설정을 여는 바로가기를 리모컨에 올리기");
  }

  private mountPanel(box: HTMLElement, panelId: string, sessionFile: string | null): void {
    const host = new SettingsPanelHost(box, this.plugin, sessionFile, panelId);
    this.panelHosts.set(panelId, host);
    void host.load();
  }

  /** 응답 알림 확장의 설정 — 알림음·진동·데스크톱 알림·푸시 웹훅. */
  private renderNotificationSettings(el: HTMLElement): void {
    new Setting(el)
      .setName("응답 도착 알림음")
      .setDesc(
        "안 보고 있는 세션의 AI 응답이 도착하면 짧은 알림음을 냅니다. " +
          "OS 알림 권한과 무관하며, PC는 창이 백그라운드여도 소리가 나고 모바일은 앱 실행 중에 동작합니다. 켜는 순간 미리 들려줍니다."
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
        .setName("응답 도착 진동")
        .setDesc(
          "안 보고 있는 세션의 AI 응답이 도착하면 짧게 진동합니다. 무음 모드에서도 도착을 알 수 있습니다. 켜는 순간 미리 진동합니다."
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
      const osLabel = (status: OsNotificationStatus): string => {
        switch (status) {
          case "granted":
            return "권한 상태: 허용됨 — [테스트 알림]으로 실제 표시되는지 확인하세요.";
          case "denied":
            return "권한 상태: 거부됨 — OS 설정(Windows: 설정 > 시스템 > 알림)에서 Obsidian을 허용해야 합니다.";
          case "default":
            return "권한 상태: 미정 — [권한 요청 + 테스트]를 누르면 권한을 받고 테스트 알림을 띄웁니다.";
          default:
            return "이 환경에서는 OS 알림을 지원하지 않습니다.";
        }
      };
      const osSetting = new Setting(el)
        .setName("데스크톱 알림 (자리 비움 시)")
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
                "테스트 알림을 보냈습니다. 화면 구석(알림 센터)에 뜨는지 확인하세요. 안 보이면 OS의 집중 지원/알림 설정을 확인해 주세요."
              );
            } else if (status === "denied") {
              new Notice(
                "알림 권한이 거부되어 있습니다. OS 설정에서 Obsidian 알림을 허용해 주세요."
              );
            }
          })
      );
    }

    new Setting(el)
      .setName("응답 도착 푸시 알림 웹훅 URL")
      .setDesc(
        "안 보고 있는 세션의 AI 응답이 도착하면 이 주소로 알림을 보냅니다. " +
          "휴대폰으로 받으려면: ntfy 앱 설치 → 앱에서 아무 주제(예: my-stella-abc123)를 구독 → " +
          "여기에 https://ntfy.sh/그주제 를 입력하고 [테스트 전송]으로 확인. 비워두면 사용 안 함."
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
                ? `웹훅 테스트 실패: ${fail}`
                : "웹훅 테스트를 보냈습니다. 휴대폰(ntfy 앱)에 도착했는지 확인하세요."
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
      text: "설정 이름 옆의 별을 누르면 그 설정이 세션 옆(우측 패널의 리모컨 탭)에 올라갑니다. 별은 우측 패널의 기본 탭과 확장 기능 탭의 각 설정에 있습니다. 여기서는 손잡이를 끌어 순서를 바꾸고, 별을 눌러 뺍니다.",
    });

    new Setting(el).setName("리모컨에 올린 것").setHeading();
    const starredEl = el.createDiv({ cls: "ggai-remote-edit-list" });

    new Setting(el).setName("이 세션에 고정한 것").setHeading();
    const pinsEl = el.createDiv({ cls: "ggai-remote-edit-list" });

    let seq = 0;
    const refresh = async () => {
      const mine = ++seq;
      const sessionFile = this.sessionFile();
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
      this.renderStarredList(starredEl, items);
      this.renderPinnedList(pinsEl, sessionFile, normalizeSettingPins(session?.meta.pinnedSettings));
    };
    this.refreshRemoteLists = () => void refresh();
    void refresh();

    new Setting(el)
      .setName("세션 하단 버튼 줄")
      .setHeading()
      .setDesc("세션창에서 펼치기 버튼을 꾹 눌러 여는 편집과 같은 것입니다. 어느 쪽에서 고쳐도 같이 바뀝니다.");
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
      const row = el.createDiv({ cls: "ggai-remote-edit-row", attr: { "data-remote-id": id } });
      const grip = renderDragGrip(row, setIcon);
      grip.addEventListener("pointerdown", (ev) => this.startRemoteDrag(ev, el, id, row, grip));
      const name = row.createDiv({ cls: "ggai-remote-edit-name" });
      name.createSpan({ text: item?.label ?? fallbackItemLabel(id) });
      name.createSpan({
        cls: "ggai-remote-edit-group",
        text: item ? item.group : "지금은 쓸 수 없음",
      });
      renderRemoteStar(row, this.plugin, id, item?.label ?? fallbackItemLabel(id));
    }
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
        text: "고정한 설정이 없습니다. 이 세션은 모든 설정에서 공통값을 따라갑니다. 리모컨에서 이름을 꾹 누르면 고정됩니다.",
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
      btn.addEventListener("click", () => void this.plugin.setSettingPinned(sessionFile, [pin], false));
    }
    const all = el.createEl("button", { cls: "ggai-btn mod-warning", text: "모두 풀기" });
    all.addEventListener("click", () => void this.plugin.setSettingPinned(sessionFile, pins, false));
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
    new Setting(el)
      .setName("조작 패널 하단 여백 (모바일)")
      .setDesc(
        "세션 하단 조작 패널이 안드로이드 홈버튼/제스처 바와 겹칠 때 이 값만큼 위로 띄웁니다. PC에는 적용되지 않습니다."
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
    new Setting(el).setName("대시보드 안전 표시").setHeading();
    el.createEl("p", {
      cls: "setting-item-description",
      text: "보호가 필요한 조건을 자유롭게 고르세요. 여러 조건을 고르면 하나라도 맞을 때 nsfw 태그 삽화를 숨기고, 대표 이미지는 최신 안전 삽화로 바꿉니다.",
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
    addSafetyToggle("항상 숨기기", "대시보드를 여는 모든 환경에서 숨깁니다.", "always");
    addSafetyToggle("스마트폰에서 숨기기", "Obsidian 모바일 앱에서 대시보드를 볼 때 숨깁니다.", "mobile");
    addSafetyToggle("지정 시간에 숨기기", "아래 현지 시간 구간에 대시보드를 볼 때 숨깁니다.", "schedule");

    const hourSetting = new Setting(el)
      .setName("숨김 시간대")
      .setDesc("시작 시각은 포함하고 종료 시각은 포함하지 않습니다. 자정을 넘길 수 있으며, 같은 시각이면 하루 종일입니다.");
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
      "창이 포커스를 잃으면 숨기기",
      "앱 전환, 화면 공유 중 다른 창 클릭 등으로 Obsidian이 비활성화되면 숨깁니다.",
      "unfocused"
    );
  }
}

/** 지금은 목록에 없는 항목(다른 프롬프트 세트의 항목, 꺼진 확장)의 이름. */
function fallbackItemLabel(id: string): string {
  if (id.startsWith("row:") && id.includes("::")) {
    // 확장 설정의 줄 — 열쇠가 설정 경로면 그 이름으로, 아니면 줄 이름 그대로.
    const key = id.slice(id.indexOf("::") + 2).replace(/#\d+$/, "");
    return /^[A-Za-z]+\.[A-Za-z]+$/.test(key) ? settingPathLabel(key) : key;
  }
  const colon = id.indexOf(":");
  return colon < 0 ? id : id.slice(colon + 1);
}

const GROUP_LABELS: Record<string, string> = {
  params: "파라미터",
  translation: "번역",
  illustration: "삽화",
  summarize: "요약",
  lorebookPlus: "로어북 확장",
  quickReply: "빠른 답장",
  pro: "집필 프로",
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
    enabled: "번역 사용",
    auto: "자동 번역",
    output: "출력 방식",
    modelProfileId: "모델",
    promptId: "프롬프트",
    lorebookIds: "로어북",
    retryOnFormatError: "오류시 번역 자동 재시도",
    contextSets: "앞 문맥 첨부",
    bidirectional: "양방향 번역",
  },
  illustration: {
    enabled: "삽화 사용",
    auto: "자동 삽화",
    output: "출력 위치",
    imageProfileId: "모델",
    size: "크기",
    promptGenModelProfileId: "삽화프롬프트 생성 모델",
    promptGenPromptId: "삽화 프롬프트 생성용 프롬프트",
    contextChars: "본문 첨부량",
    lorebookIds: "로어북",
    autoMinParagraphs: "자동 생성 주기",
  },
  summarize: {
    enabled: "요약 사용",
    modelProfileId: "모델",
    promptId: "프롬프트",
    threshold: "요약 주기",
    maxTokens: "요약 최대 토큰",
    keepRecent: "원본 유지 개수",
    splitPlacement: "지난 이야기는 앞쪽에 따로 배치",
    skipVisibleBody: "본문에 남아 있는 구간은 요약에서 빼기",
  },
  lorebookPlus: {
    keywordMatching: "키워드 매칭",
    aiMatching: "AI 매칭",
    modelProfileId: "선별 모델",
    promptId: "선별 프롬프트",
    contextChars: "본문 첨부량",
    reuseOnRegen: "선별 시점",
    applyToExtensions: "다른 확장에도 적용",
    taskPromptId: "확장 선별 프롬프트",
    autoGen: "자동 생성",
    autoGenInterval: "생성 주기",
    autoGenModelProfileId: "생성 모델",
    autoGenPromptId: "생성 프롬프트",
    autoGenMaxChars: "스캔 본문 상한",
  },
  quickReply: { setIds: "켜 둔 세트" },
  pro: {
    modelProfileId: "변환 모델",
    promptId: "변환 프롬프트",
    styleTailChars: "문체 참고 길이",
    stylePairs: "문체 참고 쌍",
    glossaryEnabled: "용어집 사용",
    glossaryInterval: "용어집 주기",
    glossaryModelProfileId: "용어집 모델",
    glossaryPromptId: "용어집 프롬프트",
  },
};

/** 고정한 설정 경로를 사람이 읽는 이름으로. */
function settingPathLabel(path: string): string {
  const dot = path.indexOf(".");
  if (dot < 0) return TOP_LABELS[path] ?? (GROUP_LABELS[path] ? `${GROUP_LABELS[path]} 전체` : path);
  const group = path.slice(0, dot);
  const sub = path.slice(dot + 1);
  const leaf =
    group === "params"
      ? PARAM_SPECS.find((spec) => spec.key === sub)?.label
      : LEAF_LABELS[group]?.[sub];
  return `${GROUP_LABELS[group] ?? group} · ${leaf ?? sub}`;
}

/** 볼트 안 기존 폴더를 타이핑 없이 고를 수 있는 자동완성 (읽기 모드 내보내기 폴더용). */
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

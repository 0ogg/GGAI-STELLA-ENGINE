import type StellaEnginePlugin from "../../main";
import type { SettingsPanel } from "../../services/settings-panel-registry";
import type { ActiveSettings } from "../../types/preset";
import { isSettingPinned } from "../../util/settings-pins";
import { EditGuard } from "../edit-guard";
import { createPanelContext, listPanelRows, needsSettingsRepaint, settingsPaintKey } from "./panel-rows";
import { syncPinMark } from "./pin-mark";
import { rowRemoteItemId } from "./remote-config";
import { panelRowLabel } from "./remote-items";
import { renderRemoteStar } from "./remote-star";

/**
 * SettingsPanelHost — 등록된 확장 설정 패널 하나를 그리는 호스트.
 * 설정 창의 확장 기능 탭에서 처음 선택한 패널마다 하나씩 만든다 (설정 스펙.md).
 *
 * 요약 설정 같은 개별 UI 를 직접 그리지 않는다 — 새 확장 설정을 추가하려면 여기를 고치지 말고
 * `SettingsPanel` 을 하나 만들어 `plugin.registerSettingsPanel()` 로 등록한다
 * (내장 패널 예시: `panels/summary-panel.ts`). 외부 플러그인도 같은 방식으로 자기 패널을 꽂는다
 * — `확장 패널 스펙.md` 참고.
 *
 * 세션이 있으면 그 세션의 활성 설정을, 없으면 공통값을 고친다. 세션에 고정된 줄에는 핀을 표시한다.
 *
 * 패널이 공용 컨트롤 킷으로 그린 줄마다 이름 옆에 별을 붙인다 — 누르면 그 줄이 리모컨에 올라간다.
 * 패널은 별을 모른다(킷이 남긴 줄 표식만 본다 — `panel-rows.ts`).
 *
 * 다시 그리기는 모두 `EditGuard.repaint` 를 거친다 — 이 패널에서 쓰는 중·누르는 중이면 끝난 뒤에 그린다.
 */
export class SettingsPanelHost {
  private body: HTMLElement;
  private settings: ActiveSettings = {};
  /** 이 세션에 고정된 설정 경로 — 줄 이름 옆 핀 표시에 쓴다. */
  private pins: readonly string[] = [];
  /** 지금 화면을 그릴 때 패널에 넘긴 컨텍스트. */
  private ctx: unknown = null;
  private guard = new EditGuard();
  private drawnKey: string | null = null;
  private stale = true;
  private seq = 0;

  constructor(
    container: HTMLElement,
    private plugin: StellaEnginePlugin,
    private activeSessionFile: string | null,
    private panelId: string
  ) {
    this.body = container.createDiv({ cls: "ggai-expand-pane" }).createDiv({ cls: "ggai-media-body" });
    this.guard.attachRepaint(this.body);
  }

  async load(): Promise<void> {
    await this.refresh();
  }

  /** 설정 말고 다른 재료(프롬프트·모델 목록 등)가 바뀌었다 — 값이 그대로여도 다시 그린다. */
  async refresh(): Promise<void> {
    this.stale = true;
    await this.refreshSettings();
  }

  /** 활성 설정이 바뀌었다 — 그려 둔 값과 다를 때만 다시 그린다. */
  async refreshSettings(): Promise<ActiveSettings> {
    const seq = ++this.seq;
    const file = this.activeSessionFile;
    const settings = await this.plugin.resolveActiveSettings(file);
    const session = file ? await this.plugin.store.getSession(file) : null;
    if (seq !== this.seq) return settings;
    this.settings = settings;
    this.pins = session?.meta.pinnedSettings ?? [];
    this.guard.repaint(() => this.paint());
    return settings;
  }

  private paint(): void {
    if (needsSettingsRepaint(this.drawnKey, this.settings, this.stale)) this.render();
    else this.syncPins();
  }

  private syncPins(): void {
    for (const row of listPanelRows(this.body)) {
      if (row.labelEl && row.setting) syncPinMark(row.el, row.labelEl, isSettingPinned(this.pins, row.setting));
    }
  }

  private rerender(): void {
    this.stale = true;
    this.guard.repaint(() => this.paint());
  }

  /** 지금 화면이 그 컨텍스트로 그려졌는가(`PANEL_DATA_CHANGED` 의 자기 에코 구분). */
  drew(ctx: unknown): boolean {
    return ctx === this.ctx;
  }

  private render(): void {
    const panel = this.plugin.settingsPanels.list().find((p) => p.id === this.panelId);
    if (!this.body.isConnected) return;
    this.stale = false;
    this.drawnKey = settingsPaintKey(this.settings);
    this.body.empty();
    if (!panel) return;
    const ctx = createPanelContext({
      plugin: this.plugin,
      panel,
      sessionFile: this.activeSessionFile,
      settings: this.settings,
      afterPatch: (saved) => {
        if (!saved) this.stale = true;
        return this.refreshSettings();
      },
      rerender: () => this.rerender(),
    });
    this.ctx = ctx;
    const pending = panel.render(this.body, ctx);
    this.decorate(panel);
    // 파일을 읽은 뒤에 그려지는 줄. 그 사이 다시 그렸으면 새 화면 쪽이 맡는다.
    if (pending) {
      void pending
        .then(() => {
          if (this.ctx === ctx) this.decorate(panel);
        })
        .catch((err) => console.warn(`[GGAI Stella] 확장 설정(${panel.id})을 그리지 못했습니다:`, err));
    }
  }

  /** 아직 별이 없는 줄에 별을 붙이고 핀 표시를 맞춘다. */
  private decorate(panel: SettingsPanel): void {
    for (const row of listPanelRows(this.body)) {
      if (!row.labelEl || row.labelEl.querySelector(":scope > .ggai-star-btn")) continue;
      renderRemoteStar(
        row.labelEl,
        this.plugin,
        rowRemoteItemId(panel.id, row.key),
        panelRowLabel(panel.title, row.label)
      );
    }
    this.syncPins();
  }
}

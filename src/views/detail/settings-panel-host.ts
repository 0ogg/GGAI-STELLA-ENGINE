import type StellaEnginePlugin from "../../main";
import type { ActiveSettings } from "../../types/preset";
import { createPanelContext, listPanelRows } from "./panel-rows";
import { rowRemoteItemId } from "./remote-config";
import { panelRowLabel } from "./remote-items";
import { renderRemoteStar } from "./remote-star";

/**
 * SettingsPanelHost — 등록된 확장 설정 패널 하나를 그리는 호스트.
 * 설정 창의 확장 기능 탭이 펼친 확장마다 하나씩 만든다 (설정 스펙.md).
 *
 * 요약 설정 같은 개별 UI 를 직접 그리지 않는다 — 새 확장 설정을 추가하려면 여기를 고치지 말고
 * `SettingsPanel` 을 하나 만들어 `plugin.registerSettingsPanel()` 로 등록한다
 * (내장 패널 예시: `panels/summary-panel.ts`). 외부 플러그인도 같은 방식으로 자기 패널을 꽂는다
 * — `확장 패널 스펙.md` 참고.
 *
 * 세션이 있으면 그 세션의 활성 설정을, 없으면 공통값을 고친다.
 *
 * 패널이 공용 컨트롤 킷으로 그린 줄마다 이름 옆에 별을 붙인다 — 누르면 그 줄이 리모컨에 올라간다.
 * 패널은 별을 모른다(킷이 남긴 줄 표식만 본다 — `panel-rows.ts`).
 */
export class SettingsPanelHost {
  private body: HTMLElement;
  private settings: ActiveSettings = {};

  constructor(
    container: HTMLElement,
    private plugin: StellaEnginePlugin,
    private activeSessionFile: string | null,
    private panelId: string
  ) {
    this.body = container.createDiv({ cls: "ggai-expand-pane" }).createDiv({ cls: "ggai-media-body" });
  }

  async load(): Promise<void> {
    await this.refresh();
  }

  /** 활성 설정을 다시 읽고 패널을 다시 그린다. */
  async refresh(): Promise<void> {
    this.settings = await this.plugin.resolveActiveSettings(this.activeSessionFile);
    this.render();
  }

  private render(): void {
    const panel = this.plugin.settingsPanels.list().find((p) => p.id === this.panelId);
    if (!this.body.isConnected) return;
    this.body.empty();
    if (!panel) return;
    panel.render(
      this.body,
      createPanelContext({
        plugin: this.plugin,
        panel,
        sessionFile: this.activeSessionFile,
        settings: this.settings,
        afterPatch: async () => {
          await this.refresh();
          return this.settings;
        },
        rerender: () => this.render(),
      })
    );
    for (const row of listPanelRows(this.body)) {
      if (!row.labelEl) continue;
      renderRemoteStar(
        row.labelEl,
        this.plugin,
        rowRemoteItemId(panel.id, row.key),
        panelRowLabel(panel.title, row.label)
      );
    }
  }
}

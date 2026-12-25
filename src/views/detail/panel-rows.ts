import type StellaEnginePlugin from "../../main";
import type { SettingsPanel, SettingsPanelContext } from "../../services/settings-panel-registry";
import type { StellaPluginData } from "../../main";
import type { ActiveSettings } from "../../types/preset";
import { withSaveNotice } from "./save-notice";

/**
 * 확장 설정 패널의 "줄" (설정 스펙.md).
 *
 * 패널은 공용 컨트롤 킷으로 줄을 그리고, 킷은 줄마다 표식(`markSettingRow`)을 남긴다.
 * 여기서는 그 표식으로 줄을 찾는다 — 설정 창은 줄 옆에 별을 붙이고(`SettingsPanelHost`),
 * 리모컨은 별을 찍은 줄만 가져다 그대로 쓴다(`PanelRowSource`). 줄을 따로 다시 만들지 않는다.
 */

export interface PanelRow {
  /** 패널 안에서 이 줄을 가리키는 열쇠 — 바꾸는 설정 경로, 없으면 고정 열쇠(`rowKey`)나 줄 이름(같은 것이 여럿이면 #2, #3 …). */
  key: string;
  el: HTMLElement;
  labelEl: HTMLElement | null;
  /** 화면에 보이는 줄 이름. 열쇠와 다를 수 있다. */
  label: string;
  /** 이 줄이 바꾸는 활성 설정 경로. 있으면 리모컨에서 이 세션에 고정할 수 있다. */
  setting?: string;
}

/** 패널 본문에 그려진 설정 줄 전부, 화면 순서대로. */
export function listPanelRows(body: HTMLElement): PanelRow[] {
  const seen = new Map<string, number>();
  const rows: PanelRow[] = [];
  body.querySelectorAll<HTMLElement>("[data-ggai-row]").forEach((el) => {
    const rowKey = el.dataset.ggaiRow ?? "";
    const setting = el.dataset.ggaiSetting || undefined;
    const base = setting ?? rowKey;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    rows.push({
      key: count > 1 ? `${base}#${count}` : base,
      el,
      labelEl: el.querySelector<HTMLElement>(".ggai-setting-row-label"),
      label: el.dataset.ggaiRowLabel ?? rowKey,
      setting,
    });
  });
  return rows;
}

/** 패널 하나가 받는 컨텍스트 — 설정 창의 호스트와 리모컨이 같은 것을 쓴다. */
export function createPanelContext(opts: {
  plugin: StellaEnginePlugin;
  panel: SettingsPanel;
  sessionFile: string | null;
  settings: ActiveSettings;
  /**
   * 활성 설정을 저장한 뒤 — 화면을 맞추고 새 활성 설정을 돌려준다.
   * saved 가 false 면 저장되지 않은 것이라, 값이 그대로여도 컨트롤을 되돌려 그려야 한다.
   */
  afterPatch: (saved: boolean) => Promise<ActiveSettings>;
  rerender: () => void;
}): SettingsPanelContext {
  const { plugin, panel, sessionFile } = opts;
  const bucketKey = sessionFile ?? "_global";
  return {
    plugin,
    activeSessionFile: sessionFile,
    settings: opts.settings,
    patchSettings: async (patch, patchOpts) => {
      const saved = await withSaveNotice(plugin.patchActiveSettings(patch, sessionFile, patchOpts));
      return opts.afterPatch(saved);
    },
    getPanelData: <T>() => plugin.data.extensionPanelData?.[panel.id]?.[bucketKey] as T | undefined,
    setPanelData: async (patch) => {
      const root = { ...(plugin.data.extensionPanelData ?? {}) };
      const forPanel = { ...(root[panel.id] ?? {}) };
      forPanel[bucketKey] = { ...(forPanel[bucketKey] as any), ...patch };
      root[panel.id] = forPanel;
      await withSaveNotice(plugin.savePluginData({ extensionPanelData: root }));
      opts.rerender();
    },
    rerender: opts.rerender,
  };
}

/**
 * 설정 화면을 다시 그려야 하는가. 저장 한 번에 알림이 여러 번 와도(메모리 반영, 파일 저장 뒤) 한 번만 그린다.
 * stale = 설정 말고 다른 것(프롬프트 목록·모델 목록 등)이 바뀌었다.
 */
export function needsSettingsRepaint(
  drawnKey: string | null,
  settings: ActiveSettings,
  stale: boolean
): boolean {
  return stale || drawnKey !== settingsPaintKey(settings);
}

export function settingsPaintKey(settings: ActiveSettings): string {
  return JSON.stringify(settings);
}

/**
 * 패널이 활성 설정이 아니라 플러그인 데이터에 바로 저장하는 값(반복 표현)이 바뀌었다.
 * 인자는 패널 id 와, 저장한 화면이 받았던 컨텍스트 — 받는 쪽은 제가 그린 것이면 건너뛴다
 * (저장한 화면은 이미 그 값이고, 다시 그리면 다음 칸에 옮겨 간 입력이 끊긴다).
 */
export const PANEL_DATA_CHANGED = "panel-data-changed";

/** 패널의 값을 플러그인 데이터에 저장하고, 같은 줄을 띄운 다른 화면에 알린다. */
export async function savePanelPluginData(
  ctx: SettingsPanelContext,
  panelId: string,
  patch: Partial<StellaPluginData>
): Promise<void> {
  await withSaveNotice(ctx.plugin.savePluginData(patch));
  notifyPanelDataChanged(ctx, panelId);
}

/** 플러그인 데이터가 아닌 곳(시나리오 카드·변수)에 저장한 패널이, 저장을 마친 뒤 다른 화면에 알린다. */
export function notifyPanelDataChanged(ctx: SettingsPanelContext, panelId: string): void {
  ctx.plugin.store.trigger(PANEL_DATA_CHANGED, panelId, ctx);
}

/** 화면 밖에 그려 둔 패널. pending 은 아직 그리는 중인 줄이 있을 때만. */
interface DrawnPanel {
  body: HTMLElement;
  rows: Map<string, PanelRow>;
  pending: Promise<void> | null;
}

/**
 * 리모컨이 쓰는 줄 공급원 — 필요한 패널만 화면 밖에서 한 번 그려 두고 줄을 열쇠로 꺼낸다.
 * 한 번 화면을 맞출 때마다 새로 만든다(줄은 꺼내 쓰면 그 자리로 옮겨지므로 다시 쓰지 않는다).
 */
export class PanelRowSource {
  private byPanel = new Map<string, DrawnPanel>();
  private contexts = new Set<unknown>();

  constructor(
    private opts: {
      plugin: StellaEnginePlugin;
      sessionFile: string | null;
      settings: ActiveSettings;
      afterPatch: (saved: boolean) => Promise<ActiveSettings>;
      rerender: () => void;
    }
  ) {}

  get sessionFile(): string | null {
    return this.opts.sessionFile;
  }

  /** 줄을 찾는다. 바로 없으면 그 패널이 나중에 그리는 줄(세션·시나리오를 읽은 뒤)까지 기다려 본다. */
  async find(panelId: string, key: string): Promise<PanelRow | null> {
    const drawn = this.draw(panelId);
    if (!drawn.rows.has(key) && drawn.pending) {
      await drawn.pending;
      drawn.pending = null;
      drawn.rows = rowsByKey(drawn.body);
    }
    return drawn.rows.get(key) ?? null;
  }

  /** 이 공급원이 그린 패널의 컨텍스트인가(`PANEL_DATA_CHANGED` 의 자기 에코 구분). */
  drew(ctx: unknown): boolean {
    return this.contexts.has(ctx);
  }

  private draw(panelId: string): DrawnPanel {
    const cached = this.byPanel.get(panelId);
    if (cached) return cached;
    const body = createDiv({ cls: "ggai-media-body" });
    const drawn: DrawnPanel = { body, rows: new Map(), pending: null };
    this.byPanel.set(panelId, drawn);
    const panel = this.opts.plugin.settingsPanels.list().find((p) => p.id === panelId);
    if (!panel) return drawn;
    const ctx = createPanelContext({ ...this.opts, panel });
    this.contexts.add(ctx);
    const failed = (err: unknown): void =>
      console.warn(`[GGAI Stella] 확장 설정(${panelId})을 그리지 못했습니다:`, err);
    try {
      drawn.pending = panel.render(body, ctx)?.catch(failed) ?? null;
    } catch (err) {
      failed(err);
      return drawn;
    }
    drawn.rows = rowsByKey(body);
    return drawn;
  }
}

function rowsByKey(body: HTMLElement): Map<string, PanelRow> {
  return new Map(listPanelRows(body).map((row) => [row.key, row]));
}

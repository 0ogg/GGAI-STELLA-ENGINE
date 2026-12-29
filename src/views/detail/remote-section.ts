import { Notice, setIcon } from "obsidian";
import type StellaEnginePlugin from "../../main";
import type { ActiveSettings } from "../../types/preset";
import type { StellaSession } from "../../types/session";
import { attachLongPress } from "../../util/long-press";
import { isSettingPinned } from "../../util/settings-pins";
import { EditGuard } from "../edit-guard";
import { syncPinMark } from "./pin-mark";
import { PanelRowSource, needsSettingsRepaint, settingsPaintKey } from "./panel-rows";
import { VARIABLES_PANEL_ID } from "./panels/variables-panel";
import { readRemoteItemIds, rememberRemoteItemLabels, rowRemoteItemId } from "./remote-config";
import {
  resolveRemoteItems,
  type RemoteItem,
  type RemoteItemContext,
  type RemoteItemHandle,
} from "./remote-items";

interface RemoteEntry {
  item: RemoteItem;
  el: HTMLElement;
  bodyEl: HTMLElement;
  /** 이름표 — 핀 표시를 맞출 대상. block 항목은 컨트롤이 그린 이름이 여기 들어온다. */
  tags: HTMLElement[];
  handle: RemoteItemHandle | null;
  /** 그릴 때 알게 된 고정 경로(확장 설정의 줄). 없으면 항목 정의의 것을 쓴다. */
  pinPaths?: readonly string[];
}

/**
 * RemoteSection — 우측 패널 [리모컨] 탭 (설정 스펙.md).
 *
 * 사용자가 설정 옆의 별을 눌러 올린 설정만 순서대로 보여 준다. 항목 자체는 `remote-items.ts` 가 그린다.
 * 이름표를 꾹 누르면(PC 는 우클릭도) 그 항목이 이 세션에 고정되고, 다시 누르면 풀린다.
 *
 * 값이 바뀌었을 때는 항목을 부수지 않고 제자리에서 맞춘다(슬라이더를 끄는 중에 다시 그리지 않는다).
 * 올린 항목·순서·이름이 달라졌을 때만 목록을 다시 만든다.
 * 리모컨에서 쓰는 중·누르는 중이면 `EditGuard.repaint` 가 끝난 뒤로 미룬다.
 */
export class RemoteSection {
  private root: HTMLElement;
  private listEl!: HTMLElement;
  private settings: ActiveSettings = {};
  private pins: string[] = [];
  private entries: RemoteEntry[] = [];
  /** 지금 목록을 만든 재료 — 같으면 다시 만들지 않고 값만 맞춘다. */
  private builtKey = "";
  private seq = 0;
  private guard = new EditGuard();
  private drawnKey: string | null = null;
  /** 그려 둔 변수 줄의 재료(`variablesKey`). */
  private drawnVariables = "";
  /** 설정 말고 다른 재료(프롬프트·모델 목록, 올린 항목 등)가 바뀌어 다시 그려야 한다. */
  private stale = true;
  /** 지금 화면의 줄을 그린 공급원 — 화면을 맞출 때마다 새 것으로 바꾼다. */
  private rows: PanelRowSource | null = null;

  constructor(
    container: HTMLElement,
    private plugin: StellaEnginePlugin,
    private activeSessionFile: string | null
  ) {
    this.root = container.createDiv({ cls: "ggai-remote" });
    this.listEl = this.root.createDiv({ cls: "ggai-remote-list" });
    this.renderFooter();
    this.guard.attachRepaint(this.root);
  }

  async load(): Promise<void> {
    await this.refresh();
  }

  setActiveSessionFile(file: string | null): void {
    this.flush();
    this.activeSessionFile = file;
    void this.refresh();
  }

  /**
   * 화면을 지금 상태에 맞춘다. 올린 항목·순서·이름이 그대로면 값만 제자리에서 맞추고
   * (슬라이더는 부수지 않는다), 달라졌으면 목록을 다시 만든다.
   */
  async refresh(): Promise<void> {
    this.stale = true;
    await this.refreshSettings();
  }

  /** 활성 설정·고정만 바뀌었을 수 있다 — 값이 그려 둔 것과 같으면 고정 표시만 맞춘다. */
  async refreshSettings(): Promise<void> {
    const seq = ++this.seq;
    const sessionFile = this.activeSessionFile;
    const settings = await this.plugin.resolveActiveSettings(sessionFile);
    const session = sessionFile ? await this.plugin.store.getSession(sessionFile) : null;
    if (seq !== this.seq) return;
    const ids = readRemoteItemIds(this.plugin);
    const variables = this.variablesKey(ids, session);
    if (variables !== this.drawnVariables) this.stale = true;
    this.pins = session?.meta.pinnedSettings ? [...session.meta.pinnedSettings] : [];
    if (!needsSettingsRepaint(this.drawnKey, settings, this.stale)) {
      this.guard.repaint(() => this.entries.forEach((entry) => this.syncPin(entry)));
      return;
    }
    const rows = this.createRowSource(settings);
    const byId = await resolveRemoteItems(this.plugin, settings, ids, rows);
    if (seq !== this.seq) return;
    const items = ids.map((id) => byId.get(id)).filter((item): item is RemoteItem => !!item);
    rememberRemoteItemLabels(this.plugin, items);
    const apply = (): void => {
      // 미뤄진 사이 더 새로운 갱신이 시작됐으면 그쪽이 그린다.
      if (seq !== this.seq) return;
      this.drawnVariables = variables;
      this.apply(settings, rows, items);
    };
    // 세션이 바뀌면 기다리지 않는다 — 옛 세션의 줄을 남겨 두지 않는다.
    if (this.rows?.sessionFile === sessionFile) this.guard.repaint(apply);
    else apply();
  }

  private apply(settings: ActiveSettings, rows: PanelRowSource, items: RemoteItem[]): void {
    this.settings = settings;
    this.rows = rows;
    this.stale = false;
    this.drawnKey = settingsPaintKey(settings);
    if (this.keyOf(items) !== this.builtKey) {
      this.build(items);
      return;
    }
    this.entries.forEach((entry, index) => {
      // 항목 정의는 매번 새로 받는다(프롬프트 항목의 켜짐 상태가 여기 들어 있다).
      entry.item = items[index];
      const ctx = this.context(entry);
      if (entry.handle?.update) entry.handle.update(ctx);
      else this.renderEntryBody(entry, ctx);
      this.syncPin(entry);
    });
  }

  /** 확장 설정 패널이 플러그인 데이터를 바꿨다 — 이 리모컨에서 바꾼 것이면 이미 맞으므로 다시 그리지 않는다. */
  onPanelDataChanged(origin: unknown): void {
    if (!this.rows?.drew(origin)) void this.refresh();
  }

  flush(): void {
    for (const entry of this.entries) entry.handle?.flush?.();
  }

  // ─── 내부 ────────────────────────────────────────────────

  private createRowSource(settings: ActiveSettings): PanelRowSource {
    const sessionFile = this.activeSessionFile;
    return new PanelRowSource({
      plugin: this.plugin,
      sessionFile,
      settings,
      afterPatch: async (saved) => {
        await (saved ? this.refreshSettings() : this.refresh());
        return this.plugin.resolveActiveSettings(sessionFile);
      },
      rerender: () => void this.refresh(),
    });
  }

  /**
   * 올려 둔 변수의 값은 활성 설정이 아니라 카드·빠른 답장·생성·분기 이동이 바꾼다 — 그 재료가 달라졌는지 본다.
   * 올려 둔 변수가 없으면 빈 글이다.
   */
  private variablesKey(ids: readonly string[], session: StellaSession | null): string {
    const prefix = rowRemoteItemId(VARIABLES_PANEL_ID, "");
    if (!ids.some((id) => id.startsWith(prefix))) return "";
    return JSON.stringify([
      session?.meta.activeLeafId,
      session?.meta.variables,
      this.plugin.variables.getGlobals(),
    ]);
  }

  private keyOf(items: RemoteItem[]): string {
    return `${this.activeSessionFile ?? ""}|${this.settings.promptSetId ?? ""}|${items
      .map((item) => `${item.id}=${item.label}`)
      .join("|")}`;
  }

  private context(entry: RemoteEntry): RemoteItemContext {
    const sessionFile = this.activeSessionFile;
    return {
      // block 항목은 컨트롤이 제 이름을 그린다 — 그 이름을 이름표로 삼아 꾹 누르기와 핀 표시를 붙인다.
      bindLabel: (el, pinPaths) => {
        entry.tags = [el];
        entry.pinPaths = pinPaths;
        el.addClass("ggai-remote-tag");
        this.bindTag(entry, el, false);
        this.syncPin(entry);
      },
      plugin: this.plugin,
      sessionFile,
      settings: this.settings,
      openSettings: (panelId) =>
        this.plugin.openStellaSettings(panelId ? { tab: "extensions", panelId } : undefined),
    };
  }

  private build(items: RemoteItem[]): void {
    this.flush();
    this.listEl.empty();
    this.entries = [];
    this.builtKey = this.keyOf(items);
    if (items.length === 0) {
      this.listEl.createDiv({
        cls: "ggai-detail-empty",
        text: "리모컨에 올린 설정이 없습니다. 설정 옆의 별을 누르면 여기에 올라옵니다.",
      });
      return;
    }
    for (const item of items) {
      const el = this.listEl.createDiv({ cls: `ggai-remote-item is-${item.layout}` });
      const entry: RemoteEntry = { item, el, bodyEl: el, tags: [], handle: null };
      const ctx = this.context(entry);
      if (item.layout !== "block") {
        const tag = el.createSpan({ cls: "ggai-remote-tag" });
        tag.createSpan({ cls: "ggai-remote-tag-text", text: item.label });
        this.bindTag(entry, tag);
      }
      entry.bodyEl = el.createDiv({ cls: "ggai-remote-body" });
      this.renderEntryBody(entry, ctx);
      this.entries.push(entry);
      this.syncPin(entry);
    }
  }

  private renderEntryBody(entry: RemoteEntry, ctx: RemoteItemContext): void {
    entry.handle?.flush?.();
    entry.bodyEl.empty();
    entry.pinPaths = undefined;
    entry.handle = entry.item.render(entry.bodyEl, ctx) ?? null;
  }

  private bindTag(entry: RemoteEntry, tag: HTMLElement, track = true): void {
    if (track) entry.tags.push(tag);
    if (!this.pinPathsOf(entry).length) return;
    tag.addClass("is-pinnable");
    // 폰에서는 꾹 누르기 한 번이 꾹 누르기와 우클릭(contextmenu) 두 신호로 온다 — 한 번만 받는다.
    let lastAt = 0;
    const fire = () => {
      const now = Date.now();
      if (now - lastAt < 1000) return;
      lastAt = now;
      void this.togglePin(entry);
    };
    attachLongPress(tag, { onLongPress: fire });
    tag.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      fire();
    });
  }

  private pinPathsOf(entry: RemoteEntry): readonly string[] {
    return entry.pinPaths ?? entry.item.pinPaths ?? [];
  }

  private isPinned(entry: RemoteEntry): boolean {
    const paths = this.pinPathsOf(entry);
    return paths.length > 0 && paths.every((path) => isSettingPinned(this.pins, path));
  }

  private syncPin(entry: RemoteEntry): void {
    const pinned = this.isPinned(entry);
    entry.el.toggleClass("is-pinned", pinned);
    for (const tag of entry.tags) {
      syncPinMark(entry.el, tag, pinned);
      if (this.pinPathsOf(entry).length) {
        tag.setAttr(
          "aria-label",
          pinned
            ? "이 세션에 고정됨 — 꾹 누르면 풀립니다"
            : "모든 세션 공통 — 꾹 누르면 이 세션에 고정합니다"
        );
      }
    }
  }

  private async togglePin(entry: RemoteEntry): Promise<void> {
    const paths = this.pinPathsOf(entry);
    if (!paths.length) return;
    if (!this.activeSessionFile) {
      new Notice("세션을 연 뒤에 고정할 수 있습니다.");
      return;
    }
    const pinned = this.isPinned(entry);
    // 저장 대기 중인 값(슬라이더 등)을 먼저 확정한 뒤 고정 상태를 바꾼다.
    this.flush();
    try {
      if (!(await this.plugin.setSettingPinned(this.activeSessionFile, paths, !pinned))) return;
    } catch (err) {
      console.warn("[GGAI Stella] 설정 고정 저장 실패:", err);
      new Notice("고정 상태를 저장하지 못했습니다.");
      return;
    }
    new Notice(
      pinned
        ? `${entry.item.label}: 고정을 풀었습니다. 공통 설정을 따라갑니다.`
        : `${entry.item.label}: 이 세션에 고정했습니다. 이제 이 세션에서만 바뀝니다.`
    );
    await this.refreshSettings();
  }

  private renderFooter(): void {
    this.root.createDiv({
      cls: "ggai-remote-hint",
      text: "세션을 연 뒤 이름을 꾹 누르거나 우클릭하면 고정하거나 풀 수 있습니다.",
    });
    const foot = this.root.createDiv({ cls: "ggai-remote-foot" });
    const editBtn = foot.createEl("button", { cls: "ggai-btn" });
    setIcon(editBtn.createSpan({ cls: "ggai-remote-foot-icon" }), "star");
    editBtn.createSpan({ text: "리모컨 고치기" });
    editBtn.addEventListener("click", () => this.plugin.openStellaSettings({ tab: "remote" }));
    const allBtn = foot.createEl("button", { cls: "ggai-btn" });
    setIcon(allBtn.createSpan({ cls: "ggai-remote-foot-icon" }), "settings");
    allBtn.createSpan({ text: "전체 설정" });
    allBtn.addEventListener("click", () => this.plugin.openStellaSettings());
  }
}

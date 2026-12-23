import { Notice, setIcon } from "obsidian";
import { dropDeletedPromptItem, dropDeletedPromptItems, promptRemoteItemId } from "./remote-config";
import { promptItemLabel } from "./remote-items";
import { renderRemoteStar } from "./remote-star";
import { withSaveNotice } from "./save-notice";
import type StellaEnginePlugin from "../../main";
import type {
  PromptChoiceBlock,
  PromptRole,
  StellaPromptItem,
  StellaPromptTextItem,
} from "../../types/prompt";
import { MARKER_MACRO } from "../../types/prompt";
import {
  buildDefaultPromptPreset,
  NEW_PRESET_BASE_NAME,
} from "../../util/default-prompt-preset";
import type { PromptListItem } from "../../util/scan-prompts";
import { uuidv4 } from "../../util/uuid";
import { exportPromptPreset } from "../entity-actions";
import { isSettingPinned } from "../../util/settings-pins";
import { EditGuard } from "../edit-guard";
import { syncHeadPin, syncPinMark } from "./pin-mark";
import { ConfirmModal } from "../modals";
import { renderSectionHead, renderSwitchRow } from "./setting-controls";

type SwitchHandle = ReturnType<typeof renderSwitchRow>;

export interface PromptsSectionUiState {
  collapsed: boolean;
  expandedItemIds: string[];
}

/**
 * PromptsSection — 활성 프롬프트 세트 편집기.
 *
 * 사용자 스펙:
 *   ├── (드롭다운)(가져오기)(내보내기)(+)        ← 세트 선택 + 세트 단위
 *   ├── (+항목 추가)(접기/펼치기)(새탭에서 편집)
 *   └── prompts[] 리스트 — 드래그 정렬, 항목명+토글, 클릭 시 편집창 드롭다운.
 *
 * 동작:
 *   - row 전체 draggable. 핸들 따로 없음.
 *   - row 클릭 → 편집창 펼침/접힘. 토글/삭제는 stopPropagation.
 *   - 이름 편집은 펼친 편집창 내부에서만.
 *   - 토글 = 스위치 (체크박스 X).
 *   - 펼친 항목 row 의 이름은 굵게.
 *   - 삭제 버튼은 편집창 안. 빈 항목 외에는 ConfirmModal.
 */
export class PromptsSection {
  private root: HTMLElement;
  private contentEl!: HTMLElement;
  private selectorEl!: HTMLSelectElement;
  private foldBtnEl!: HTMLElement;
  private bodyEl!: HTMLElement;

  private promptList: PromptListItem[] = [];
  private activePresetFile: string | null = null;
  private activePreset: import("../../types/prompt").StellaPromptPreset | null =
    null;
  private activeSessionFile: string | null;
  private choiceValues: Record<string, string[]> = {};

  private dragSourceIdx: number | null = null;
  private expandedItemIds = new Set<string>();
  private collapsed = false;
  private headerEl: HTMLElement | null = null;
  private naiFormat = false;
  private naiSwitch: SwitchHandle | null = null;
  private trimIncomplete = false;
  private trimIncompleteSwitch: SwitchHandle | null = null;
  private continueAnchor = false;
  private continueAnchorSwitch: SwitchHandle | null = null;
  private guard = new EditGuard();
  /** 밖에서 바뀐 목록·값 — 항목을 쓰는 중이면 여기 두었다가 끝난 뒤에 받아들인다(`adopt`). */
  private incoming: {
    promptSetId: string | undefined;
    list?: PromptListItem[];
    choiceValues?: Record<string, string[]>;
  } | null = null;
  /** 지금 그려진 항목 목록의 내용. 같으면 다시 그리지 않는다. */
  private drawnKey = "";
  private bodyStale = false;
  /** 이름/내용/가공 텍스트에 blur 전 미저장 편집이 있는지 — flush() 대상. */
  private promptDirty = false;

  constructor(
    container: HTMLElement,
    private plugin: StellaEnginePlugin,
    activeSessionFile: string | null,
    uiState?: Partial<PromptsSectionUiState>
  ) {
    this.root = container.createDiv({ cls: "ggai-prompts-section" });
    this.activeSessionFile = activeSessionFile;
    if (uiState?.collapsed !== undefined) this.collapsed = uiState.collapsed;
    if (uiState?.expandedItemIds) {
      this.expandedItemIds = new Set(uiState.expandedItemIds);
    }
    this.renderShell();
  }

  getUiState(): PromptsSectionUiState {
    return {
      collapsed: this.collapsed,
      expandedItemIds: Array.from(this.expandedItemIds),
    };
  }

  setCollapsed(v: boolean): void {
    if (v === this.collapsed) return;
    this.collapsed = v;
    this.contentEl.toggleClass("is-collapsed", v);
    this.headerEl?.setAttr("aria-expanded", String(!v));
  }

  async load(): Promise<void> {
    this.promptList = await this.plugin.store.getPromptPresets();
    // PROMPTS/ 가 비었으면 Default 자동 생성 — "세트 없음" 상태를 만들지 않는다.
    if (this.promptList.length === 0) {
      await this.plugin.ensureDefaultPromptPreset();
      this.promptList = await this.plugin.store.getPromptPresets();
    }
    const settings = await this.plugin.resolveActiveSettings(
      this.activeSessionFile
    );
    this.setTrimIncomplete(settings.trimIncomplete ?? false);
    this.setNaiFormat(await this.resolveEffectiveNai(settings.naiFormat));
    this.setContinueAnchor(settings.continueAnchor ?? false);
    this.resolveActive(settings.promptSetId);
    // 활성 세트가 아예 지정된 적 없으면(=신규) 첫 항목을 자동 활성화.
    // 지정돼 있는데 목록에서 못 찾은 경우(세트 삭제/이름변경/레거시 필드)는 절대
    // 덮어쓰지 않는다 — 사용자가 고른 프롬프트가 조용히 다른 세트로 바뀌던 원인.
    if (!settings.promptSetId && this.promptList.length > 0) {
      const first = this.promptList[0];
      this.activePresetFile = first.presetFile;
      this.activePreset = first.preset;
      try {
        await this.plugin.patchActiveSettings(
          { promptSetId: first.preset.meta.id },
          this.activeSessionFile
        );
      } catch {
        // 활성 설정 저장 실패는 무시 — 다음 명시적 액션에서 재시도.
      }
    }
    this.choiceValues = await this.loadChoiceValues();
    this.renderSelector();
    this.renderBody();
    this.refreshFoldBtn();
  }

  setActiveSessionFile(file: string | null): void {
    this.activeSessionFile = file;
  }

  /** 이 세션에 고정된 설정 경로 — 고정된 스위치 줄과, 프롬프트 세트가 고정됐으면 머리에 핀을 표시한다. */
  setPins(pins: readonly string[]): void {
    if (this.headerEl) syncHeadPin(this.headerEl, isSettingPinned(pins, "promptSetId"));
    const switches: Array<[string, SwitchHandle | null]> = [
      ["trimIncomplete", this.trimIncompleteSwitch],
      ["naiFormat", this.naiSwitch],
      ["continueAnchor", this.continueAnchorSwitch],
    ];
    for (const [path, handle] of switches) {
      if (handle) syncPinMark(handle.row, handle.labelEl, isSettingPinned(pins, path));
    }
  }

  async refresh(): Promise<void> {
    const list = await this.plugin.store.getPromptPresets();
    const settings = await this.plugin.resolveActiveSettings(
      this.activeSessionFile
    );
    this.setTrimIncomplete(settings.trimIncomplete ?? false);
    this.setNaiFormat(await this.resolveEffectiveNai(settings.naiFormat));
    this.setContinueAnchor(settings.continueAnchor ?? false);
    const choiceValues = await this.loadChoiceValues();
    this.receive({ promptSetId: settings.promptSetId, list, choiceValues });
  }

  async syncActiveSettings(
    promptSetId: string | undefined,
    naiFormatRaw?: boolean,
    continueAnchorRaw?: boolean,
    trimIncompleteRaw?: boolean
  ): Promise<void> {
    this.setTrimIncomplete(trimIncompleteRaw ?? false);
    this.setNaiFormat(await this.resolveEffectiveNai(naiFormatRaw));
    this.setContinueAnchor(continueAnchorRaw ?? false);
    this.receive({ promptSetId });
  }

  private receive(next: NonNullable<typeof this.incoming>): void {
    this.incoming = { ...this.incoming, ...next };
    this.guard.repaint(() => this.adopt());
  }

  /**
   * 받아 둔 목록·값으로 바꾸고 화면을 맞춘다. 항목의 편집은 순번으로 저장되므로
   * 데이터와 화면을 반드시 같은 순간에 바꾼다.
   */
  private adopt(): void {
    const next = this.incoming;
    this.incoming = null;
    if (next) {
      if (next.list) this.promptList = next.list;
      if (next.choiceValues) this.choiceValues = next.choiceValues;
      this.resolveActive(next.promptSetId);
      this.renderSelector();
    }
    if (this.bodyStale || this.bodyKey() !== this.drawnKey) this.renderBody();
    this.refreshFoldBtn();
  }

  /** 항목 줄의 표시(이름·역할·켜짐)만 바뀌었다 — 쓰는 중·누르는 중이면 끝난 뒤에 다시 그린다. */
  private requestBody(): void {
    this.bodyStale = true;
    this.guard.repaint(() => this.adopt());
  }

  private bodyKey(): string {
    return JSON.stringify([
      this.activeSessionFile,
      this.activePresetFile,
      this.activePreset,
      this.choiceValues,
    ]);
  }

  /** 방금 고친 값은 그 칸에 이미 보인다 — 그 저장의 알림으로 다시 그리지 않게 한다. */
  private markShown(): void {
    this.drawnKey = this.bodyKey();
  }

  /** 미설정이면 텍스트 모델일 때 ON 이 기본값 — 전송 로직과 동일하게 맞춘다. */
  private async resolveEffectiveNai(raw: boolean | undefined): Promise<boolean> {
    if (raw !== undefined) return raw;
    return this.activeModelIsText();
  }

  /** 미완성 문장 자르기 상태 갱신 + 체크박스 반영. */
  private setTrimIncomplete(value: boolean): void {
    this.trimIncomplete = value;
    this.trimIncompleteSwitch?.setValue(value);
  }

  private async handleTrimIncompleteToggle(checked: boolean): Promise<void> {
    this.trimIncomplete = checked;
    await this.plugin.patchActiveSettings(
      { trimIncomplete: checked },
      this.activeSessionFile
    );
  }

  /** NAI 형식 상태 갱신 + 체크박스 반영. */
  private setNaiFormat(value: boolean): void {
    this.naiFormat = value;
    this.naiSwitch?.setValue(value);
  }

  private async handleNaiFormatToggle(checked: boolean): Promise<void> {
    this.naiFormat = checked;
    await this.plugin.patchActiveSettings(
      { naiFormat: checked },
      this.activeSessionFile
    );
  }

  /** 이어쓰기 이음새 보정 상태 갱신 + 체크박스 반영. */
  private setContinueAnchor(value: boolean): void {
    this.continueAnchor = value;
    this.continueAnchorSwitch?.setValue(value);
  }

  private async handleContinueAnchorToggle(checked: boolean): Promise<void> {
    this.continueAnchor = checked;
    await this.plugin.patchActiveSettings(
      { continueAnchor: checked },
      this.activeSessionFile
    );
  }

  // ─── private helpers ─────────────────────────────────────────────

  private resolveActive(id: string | undefined): void {
    if (!id) {
      this.activePresetFile = null;
      this.activePreset = null;
      return;
    }
    const item = this.promptList.find((p) => p.preset.meta.id === id);
    if (item) {
      this.activePresetFile = item.presetFile;
      this.activePreset = item.preset;
    } else {
      this.activePresetFile = null;
      this.activePreset = null;
    }
  }

  private async loadChoiceValues(): Promise<Record<string, string[]>> {
    if (!this.activeSessionFile) return {};
    const session = await this.plugin.store.getSession(this.activeSessionFile);
    return { ...(session?.meta.choiceValues ?? {}) };
  }

  // ─── render shell (once) ─────────────────────────────────────────

  private renderShell(): void {
    const header = this.root.createDiv({
      cls: "ggai-section-header is-clickable",
    });
    this.headerEl = header;
    renderSectionHead(header, "프롬프트", "message-square");

    // Toolbar 1: (드롭다운)(가져오기)(내보내기)(+)
    header.setAttr("role", "button");
    header.setAttr("tabindex", "0");
    header.setAttr("aria-expanded", String(!this.collapsed));
    const toggleCollapsed = () => {
      this.collapsed = !this.collapsed;
      this.contentEl.toggleClass("is-collapsed", this.collapsed);
      header.setAttr("aria-expanded", String(!this.collapsed));
    };
    header.addEventListener("click", toggleCollapsed);
    header.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      toggleCollapsed();
    });

    this.contentEl = this.root.createDiv({ cls: "ggai-prompts-content" });
    this.contentEl.toggleClass("is-collapsed", this.collapsed);

    const tb1 = this.contentEl.createDiv({ cls: "ggai-prompts-toolbar" });
    this.selectorEl = tb1.createEl("select", { cls: "ggai-prompts-select" });
    this.selectorEl.addEventListener("change", () =>
      void this.handleSelectorChange()
    );
    this.makeIconBtn(tb1, "download", "가져오기", () => this.handleImport());
    this.makeIconBtn(tb1, "upload", "내보내기", () => void this.handleExport());
    this.makeIconBtn(tb1, "plus", "새 세트", () => void this.handleAddSet());
    this.makeIconBtn(tb1, "trash-2", "이 세트 삭제", () =>
      void this.handleDeleteSet()
    );

    // Toolbar 2: (+ 항목 추가)(접기/펼치기 통합)(새탭에서 편집)
    const tb2 = this.contentEl.createDiv({ cls: "ggai-prompts-toolbar" });
    this.makeTextBtn(tb2, "plus", "항목 추가", () => void this.handleAddItem());
    this.foldBtnEl = this.makeIconBtn(
      tb2,
      "chevrons-down-up",
      "전부 접기",
      () => this.toggleFoldAll()
    );
    this.makeIconBtn(tb2, "external-link", "프롬프트 탭에서 편집", () =>
      void this.handleOpenInTab()
    );

    // 미완성 문장 자르기 — 응답 끝에서 끊긴 문장·닫히지 않은 대사를 잘라낸다.
    this.trimIncompleteSwitch = renderSwitchRow({
      parent: this.contentEl,
      cls: "ggai-prompts-option-row",
      label: "미완성 문장 자르기",
      desc: "문장 중간에 끊긴 응답의 꼬리를 잘라 냅니다",
      title:
        "생성이 문장 한복판에서 끊겼을 때, 마지막으로 완결된 문장까지만 남깁니다. 완결된 자리가 없으면 그대로 둡니다.",
      checked: this.trimIncomplete,
      onChange: (checked) => void withSaveNotice(this.handleTrimIncompleteToggle(checked)),
    });

    // NAI 형식으로 보내기 — 텍스트 컴플리션 전송 시 역할 토큰으로 감싸기.
    this.naiSwitch = renderSwitchRow({
      parent: this.contentEl,
      cls: "ggai-prompts-option-row",
      label: "NAI 형식으로 보내기",
      desc: "NovelAI 텍스트 모델용 — 역할 표시(<|system|> 등)로 감싸 보냅니다. 챗 모델에는 적용되지 않습니다",
      checked: this.naiFormat,
      onChange: (checked) => void withSaveNotice(this.handleNaiFormatToggle(checked)),
    });

    // 이어쓰기 이음새 보정 (챗 모델) — 마지막 문장 반복 유도 후 응답에서 제거.
    // 챗 세션이 열려 있으면 기본 탭 묶음(`BasicPane`)이 루트 클래스로 숨긴다 (소설 전용, 챗은 전송 게이트로 무시됨).
    this.continueAnchorSwitch = renderSwitchRow({
      parent: this.contentEl,
      cls: "ggai-prompts-option-row ggai-prompts-anchor-row",
      label: "이어쓰기 이음새 보정",
      desc: "챗 모델이 끊긴 자리에서 그대로 이어 쓰게 합니다",
      title:
        "챗 모델 전용. 본문 마지막 문장을 그대로 받아쓰며 시작하라고 지시하고, 응답 앞의 반복된 문장은 자동으로 제거합니다.",
      checked: this.continueAnchor,
      onChange: (checked) => void withSaveNotice(this.handleContinueAnchorToggle(checked)),
    });

    this.bodyEl = this.contentEl.createDiv({ cls: "ggai-prompts-body" });
    this.guard.attachRepaint(this.contentEl);
  }

  private makeIconBtn(
    parent: HTMLElement,
    icon: string,
    aria: string,
    onClick: () => void
  ): HTMLElement {
    const btn = parent.createEl("button", {
      cls: "ggai-prompts-tb-btn",
      attr: { "aria-label": aria, title: aria },
    });
    setIcon(btn, icon);
    btn.addEventListener("click", onClick);
    return btn;
  }

  private makeTextBtn(
    parent: HTMLElement,
    icon: string,
    text: string,
    onClick: () => void
  ): HTMLElement {
    const btn = parent.createEl("button", {
      cls: "ggai-prompts-tb-btn ggai-prompts-tb-text",
    });
    setIcon(btn, icon);
    btn.createSpan({ text });
    btn.addEventListener("click", onClick);
    return btn;
  }

  // ─── selector ────────────────────────────────────────────────────

  private renderSelector(): void {
    this.selectorEl.empty();
    for (const item of this.promptList) {
      const opt = this.selectorEl.createEl("option", {
        value: item.presetFile,
        text: item.folderName,
      });
      if (item.presetFile === this.activePresetFile) opt.selected = true;
    }
  }

  // ─── body (prompt list) ──────────────────────────────────────────

  private renderBody(): void {
    this.bodyStale = false;
    this.drawnKey = this.bodyKey();
    this.bodyEl.empty();

    if (!this.activePreset) {
      this.bodyEl.createDiv({
        cls: "ggai-detail-empty",
        text: "프롬프트 세트를 고르거나 가져오세요.",
      });
      return;
    }

    const list = this.bodyEl.createDiv({ cls: "ggai-prompts-list" });
    const items = this.activePreset.prompts;
    for (let i = 0; i < items.length; i++) {
      this.renderItem(list, items[i], i);
    }
    this.renderChoiceBlocks();
  }

  /** 모두 펼쳐져 있는지 여부에 따라 fold 버튼 아이콘/aria 갱신. */
  private refreshFoldBtn(): void {
    if (!this.foldBtnEl) return;
    const items = this.activePreset?.prompts ?? [];
    const allExpanded =
      items.length > 0 && items.every((item) => this.expandedItemIds.has(item.id));
    setIcon(
      this.foldBtnEl,
      allExpanded ? "chevrons-down-up" : "chevrons-up-down"
    );
    const label = allExpanded ? "전부 접기" : "전부 펼치기";
    this.foldBtnEl.setAttribute("aria-label", label);
    this.foldBtnEl.setAttribute("title", label);
  }

  private toggleFoldAll(): void {
    if (!this.activePreset) return;
    const items = this.activePreset.prompts;
    const allExpanded =
      items.length > 0 && items.every((item) => this.expandedItemIds.has(item.id));
    if (allExpanded) {
      for (const item of items) this.expandedItemIds.delete(item.id);
    } else {
      for (const item of items) this.expandedItemIds.add(item.id);
    }
    this.renderBody();
    this.refreshFoldBtn();
  }

  private renderItem(
    list: HTMLElement,
    item: StellaPromptItem,
    idx: number
  ): void {
    const expanded = this.expandedItemIds.has(item.id);

    const wrapper = list.createDiv({ cls: "ggai-prompt-item" });
    if (!item.enabled) wrapper.addClass("is-disabled");
    if (expanded) wrapper.addClass("is-expanded");

    // ── Row (클릭 = 펼침/접힘, 드래그 핸들) ──
    // 드래그는 제목 바(row) 에서만 시작한다. 펼친 편집 영역에서는 드래그로 이동하지 않는다.
    const row = wrapper.createDiv({ cls: "ggai-prompt-row" });
    row.draggable = true;
    this.bindDrag(wrapper, row, idx);
    row.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest(".ggai-prompt-toggle")) return;
      if (this.expandedItemIds.has(item.id)) this.expandedItemIds.delete(item.id);
      else this.expandedItemIds.add(item.id);
      this.renderBody();
      this.refreshFoldBtn();
    });

    // Toggle switch
    this.appendToggleSwitch(row, item.enabled, (v) =>
      void this.handleToggleEnabled(idx, v)
    );

    // Name (display only)
    row.createDiv({
      cls: "ggai-prompt-name",
      text:
        item.name ||
        (item.kind === "marker" ? item.identifier : "이름 없음"),
    });

    // 별 — 누르면 이 항목의 켜고 끄기가 리모컨에 올라간다.
    renderRemoteStar(row, this.plugin, promptRemoteItemId(item.identifier), promptItemLabel(item));

    // Kind/role badge
    const badge = row.createDiv({ cls: "ggai-prompt-badge" });
    if (item.kind === "marker") {
      badge.addClass("is-marker");
      badge.textContent = "M";
      badge.title = item.identifier;
    } else {
      const role = (item as StellaPromptTextItem).role ?? "system";
      badge.addClass(`is-${role}`);
      badge.textContent =
        role === "system" ? "SYS" : role === "user" ? "USR" : "AST";
    }

    // Caret indicator
    const caret = row.createDiv({ cls: "ggai-prompt-caret" });
    setIcon(caret, expanded ? "chevron-up" : "chevron-down");

    // ── Expanded edit panel ──
    if (expanded) this.renderEditPanel(wrapper, item, idx);
  }

  /** 토글 스위치(체크박스 + 시각 스위치). 클릭 이벤트는 row 펼침에 영향 X. */
  private appendToggleSwitch(
    row: HTMLElement,
    checked: boolean,
    onChange: (v: boolean) => void
  ): void {
    const label = row.createEl("label", { cls: "ggai-prompt-toggle" });
    label.addEventListener("click", (e) => e.stopPropagation());
    const input = label.createEl("input", {
      attr: { type: "checkbox" },
    }) as HTMLInputElement;
    input.checked = checked;
    input.addEventListener("change", () => onChange(input.checked));
    label.createSpan({ cls: "ggai-prompt-toggle-track" });
  }

  private renderEditPanel(
    wrapper: HTMLElement,
    item: StellaPromptItem,
    idx: number
  ): void {
    const panel = wrapper.createDiv({ cls: "ggai-prompt-edit-panel" });
    panel.addEventListener("click", (e) => e.stopPropagation());

    if (item.kind === "marker") {
      const info = panel.createDiv({ cls: "ggai-prompt-edit-info" });
      info.createSpan({ text: "자동으로 채워지는 자리 — " });
      info.createEl("code", { text: item.identifier });
      if (item.identifier === "chatHistory") {
        this.appendHistoryRoleField(panel, item, idx);
      }
      this.appendMarkerWrapField(panel, item, idx);
      return;
    }

    // text item
    this.appendNameField(panel, item.name, idx);

    const roleRow = panel.createDiv({ cls: "ggai-prompt-edit-row" });
    roleRow.createSpan({ cls: "ggai-prompt-edit-label", text: "역할" });
    const roleSel = roleRow.createEl("select", {
      cls: "ggai-prompt-edit-select",
    });
    for (const r of ["system", "user", "assistant"] as PromptRole[]) {
      const opt = roleSel.createEl("option", { value: r, text: r });
      if (item.role === r) opt.selected = true;
    }
    roleSel.addEventListener("change", () =>
      void this.handleRoleEdit(idx, roleSel.value as PromptRole)
    );

    const taRow = panel.createDiv({ cls: "ggai-prompt-edit-row" });
    taRow.createSpan({ cls: "ggai-prompt-edit-label", text: "내용" });
    const ta = taRow.createEl("textarea", {
      cls: "ggai-prompt-content-ta",
    });
    ta.value = item.content ?? "";
    ta.rows = 6;
    ta.placeholder = "프롬프트 내용...";
    ta.addEventListener("input", () => this.handleContentLive(idx, ta.value));
    ta.addEventListener("blur", () => void this.flush());

    this.appendDeleteRow(panel, item, idx);
  }

  private renderChoiceBlocks(): void {
    const choices = this.activePreset?.choices ?? [];
    if (choices.length === 0) return;

    const wrap = this.bodyEl.createDiv({ cls: "ggai-prompt-choices" });
    const header = wrap.createDiv({ cls: "ggai-section-header" });
    header.createSpan({ cls: "ggai-section-title", text: "선택 변수" });

    if (!this.activeSessionFile) {
      wrap.createDiv({
        cls: "ggai-detail-empty",
        text: "선택 변수는 열린 세션에 저장됩니다.",
      });
      return;
    }

    for (const block of choices) {
      this.renderChoiceBlock(wrap, block);
    }
  }

  private renderChoiceBlock(parent: HTMLElement, block: PromptChoiceBlock): void {
    const box = parent.createDiv({ cls: "ggai-prompt-choice-block" });
    const title = box.createDiv({ cls: "ggai-prompt-choice-title" });
    title.createSpan({ text: block.name || block.id });
    if (block.random) title.createSpan({ cls: "ggai-prompt-badge", text: "RND" });

    if (block.random) {
      box.createDiv({
        cls: "ggai-prompt-choice-hint",
        text: "생성할 때마다 가중치로 자동 선택됩니다.",
      });
      return;
    }

    const selected =
      this.choiceValues[block.id] ??
      (block.options[0] ? [block.options[0].id] : []);
    const groupName = `choice-${block.id}`;

    for (const option of block.options) {
      const label = box.createEl("label", { cls: "ggai-prompt-choice-option" });
      const input = label.createEl("input", {
        attr: { type: block.multiSelect ? "checkbox" : "radio", name: groupName },
      }) as HTMLInputElement;
      input.value = option.id;
      input.checked = selected.includes(option.id);
      input.addEventListener("change", () => {
        const next = block.multiSelect
          ? this.readMultiChoice(box, block)
          : [option.id];
        void this.handleChoiceChange(block.id, next);
      });
      label.createSpan({ text: option.label || option.id });
    }
  }

  private readMultiChoice(
    box: HTMLElement,
    block: PromptChoiceBlock
  ): string[] {
    const checked = Array.from(
      box.querySelectorAll<HTMLInputElement>("input:checked")
    );
    return checked.map((input) => input.value);
  }

  private appendNameField(
    panel: HTMLElement,
    name: string,
    idx: number
  ): void {
    const row = panel.createDiv({ cls: "ggai-prompt-edit-row" });
    row.createSpan({ cls: "ggai-prompt-edit-label", text: "이름" });
    const input = row.createEl("input", {
      cls: "ggai-prompt-edit-input",
    }) as HTMLInputElement;
    input.type = "text";
    input.value = name;
    // 글자마다 모델 반영, 저장은 blur/flush 에서 (타이핑 중 저장하면 detail-view
    // refresh 가 입력칸을 재렌더로 날림). blur 미발생 화면 이탈은 flush() 가 방어.
    input.addEventListener("input", () => this.handleNameLive(idx, input.value));
    input.addEventListener("blur", () => {
      // 줄의 이름 표시도 바뀐다. 여기서 바로 그리면 방금 누른 다음 칸이 사라진다.
      if (this.bodyKey() !== this.drawnKey) this.requestBody();
      void this.flush();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      }
    });
  }

  /**
   * chatHistory 마커 — 소설모드에서 지난 본문을 어느 롤로 보낼지 선택. 기본 assistant.
   */
  private appendHistoryRoleField(
    panel: HTMLElement,
    item: import("../../types/prompt").StellaPromptMarkerItem,
    idx: number
  ): void {
    const row = panel.createDiv({ cls: "ggai-prompt-edit-row" });
    row.createSpan({ cls: "ggai-prompt-edit-label", text: "본문을 보낼 역할" });
    const sel = row.createEl("select", { cls: "ggai-prompt-edit-select" });
    const current = item.historyRole ?? "assistant";
    for (const [value, label] of [
      ["assistant", "assistant (기본)"],
      ["user", "user"],
    ] as const) {
      const opt = sel.createEl("option", { value, text: label });
      if (current === value) opt.selected = true;
    }
    sel.addEventListener("change", () =>
      void this.handleHistoryRoleEdit(idx, sel.value as "user" | "assistant")
    );
    panel.createDiv({
      cls: "ggai-prompt-wrap-hint",
      text: "소설 세션에서 지금까지의 본문을 어느 역할로 보낼지 정합니다. 챗 세션에는 영향이 없습니다.",
    });
  }

  /**
   * 마커 본문 가공 — 체크 시 매크로가 들어간 입력란이 뜨고 앞뒤 가공을 할 수 있다.
   * 기본은 체크 해제(가공 안 함). 매크로를 지워도 내용은 순서 맨 뒤에 들어간다.
   */
  private appendMarkerWrapField(
    panel: HTMLElement,
    item: import("../../types/prompt").StellaPromptMarkerItem,
    idx: number
  ): void {
    const macro = MARKER_MACRO[item.identifier];
    if (!macro) return;

    const row = panel.createDiv({ cls: "ggai-prompt-edit-row" });
    const head = row.createEl("label", { cls: "ggai-prompt-wrap-head" });
    const cb = head.createEl("input", { attr: { type: "checkbox" } });
    cb.checked = item.wrap !== undefined;
    head.createSpan({ text: "앞뒤에 글 덧붙이기" });

    const taWrap = row.createDiv({ cls: "ggai-prompt-wrap-body" });
    if (item.wrap === undefined) taWrap.addClass("is-hidden");
    const ta = taWrap.createEl("textarea", { cls: "ggai-prompt-content-ta" });
    ta.rows = 3;
    ta.value = item.wrap ?? "";
    ta.placeholder = `예: (관련 설정: ${macro})`;
    ta.addEventListener("input", () => this.handleMarkerWrapLive(idx, ta.value));
    ta.addEventListener("blur", () => void this.flush());
    taWrap.createDiv({
      cls: "ggai-prompt-wrap-hint",
      text:
        `${macro} 자리에 이 항목의 내용이 들어가고, 지우면 맨 뒤에 붙습니다. 줄바꿈은 적은 대로만 들어갑니다.`,
    });

    cb.addEventListener("change", () => {
      // 켜면 그 마커의 해당 매크로가 채워진 템플릿, 끄면 가공 해제. (입력란 표시 위해 재렌더)
      void this.handleMarkerWrapEdit(idx, cb.checked ? macro : undefined, true);
    });
  }

  /** 편집 패널 하단 — 삭제 버튼. 빈 항목이 아니면 ConfirmModal. */
  private appendDeleteRow(
    panel: HTMLElement,
    item: StellaPromptItem,
    idx: number
  ): void {
    const row = panel.createDiv({ cls: "ggai-prompt-edit-actions" });
    const del = row.createEl("button", {
      cls: "ggai-prompt-edit-del",
    });
    setIcon(del, "trash-2");
    del.createSpan({ text: "삭제" });
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.handleDelete(idx, item);
    });
  }

  // ─── drag-and-drop ───────────────────────────────────────────────

  // 드래그 시작은 제목 바(row)에서만. 드롭 대상/하이라이트는 항목 전체(wrapper).
  private bindDrag(wrapper: HTMLElement, row: HTMLElement, idx: number): void {
    row.addEventListener("dragstart", (e) => {
      this.dragSourceIdx = idx;
      wrapper.addClass("is-dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(idx));
      }
    });

    row.addEventListener("dragend", () => {
      wrapper.removeClass("is-dragging");
      this.dragSourceIdx = null;
      this.bodyEl.querySelectorAll(".drag-over").forEach((el) => {
        (el as HTMLElement).removeClass("drag-over");
      });
    });

    wrapper.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      if (this.dragSourceIdx !== null && this.dragSourceIdx !== idx) {
        wrapper.addClass("drag-over");
      }
    });

    wrapper.addEventListener("dragleave", () => {
      wrapper.removeClass("drag-over");
    });

    wrapper.addEventListener("drop", (e) => {
      e.preventDefault();
      wrapper.removeClass("drag-over");
      if (this.dragSourceIdx === null || this.dragSourceIdx === idx) return;
      void this.handleReorder(this.dragSourceIdx, idx);
    });
  }

  // ─── handlers ────────────────────────────────────────────────────

  private async handleSelectorChange(): Promise<void> {
    const val = this.selectorEl.value;
    const item = this.promptList.find((p) => p.presetFile === val);
    if (!item) return;
    try {
      const applied = await this.plugin.patchActiveSettings(
        { promptSetId: item.preset.meta.id },
        this.activeSessionFile
      );
      if (!applied) {
        this.renderSelector();
        return;
      }
    } catch (err) {
      new Notice(
        `프롬프트 세트 변경 실패: ${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }
    this.activePresetFile = item.presetFile;
    this.activePreset = item.preset;
    // 사용자가 프롬프트 세트를 직접 골랐다 — 프리셋 선택 해제 + 다음 1회 순환 skip.
    await this.plugin.noteManualSettingChange();
    this.renderBody();
    this.refreshFoldBtn();
  }

  private handleImport(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.style.display = "none";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const result = await this.plugin.store.importFile(bytes, file.name);
        if (result.kind !== "prompt") {
          new Notice(
            `여기서는 프롬프트 세트만 가져올 수 있습니다 (고른 파일: ${result.kind}).`
          );
          return;
        }
        if (!result.write.ok) {
          new Notice(`가져오기 실패: ${result.write.reason}`);
          return;
        }
        const filePath = result.write.file;
        new Notice(`프롬프트 가져오기: ${filePath.split("/").pop()}`);
        this.promptList = await this.plugin.store.getPromptPresets();
        const newItem = this.promptList.find(
          (p) => p.presetFile === filePath
        );
        if (newItem) {
          await this.plugin.patchActiveSettings(
            { promptSetId: newItem.preset.meta.id },
            this.activeSessionFile
          );
          this.activePresetFile = newItem.presetFile;
          this.activePreset = newItem.preset;
        }
        this.renderSelector();
        this.renderBody();
        this.refreshFoldBtn();
      } catch (err) {
        console.error("[GGAI Stella] 가져오기 실패:", err);
        new Notice(
          `가져오기 실패: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    });
    document.body.appendChild(input);
    input.click();
  }

  /**
   * 새 세트 = 항상 Default 구조 박제 (모델 종류 무관).
   * NovelAI 구분자/역할 토큰은 세트가 아니라 "NAI 형식으로 보내기" 옵션이 담당.
   */
  private async handleAddSet(): Promise<void> {
    try {
      const baseName = NEW_PRESET_BASE_NAME;
      const init = buildDefaultPromptPreset(baseName);
      const result = await this.plugin.store.createPromptPreset(baseName, init);
      this.promptList = await this.plugin.store.getPromptPresets();
      this.activePresetFile = result.presetFile;
      this.activePreset = result.preset;
      await this.plugin.patchActiveSettings(
        { promptSetId: result.preset.meta.id },
        this.activeSessionFile
      );
      this.renderSelector();
      this.renderBody();
      this.refreshFoldBtn();
      new Notice(`프롬프트 세트 생성: ${result.presetFile.split("/").pop()}`);
    } catch (err) {
      new Notice(
        `세트 생성 실패: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /** 현재 활성 프롬프트 세트 파일을 삭제 (확인 후). 다른 세트로 자동 전환. */
  private async handleDeleteSet(): Promise<void> {
    if (!this.activePreset || !this.activePresetFile) {
      new Notice("삭제할 프롬프트 세트가 없습니다.");
      return;
    }
    const file = this.activePresetFile;
    const identifiers = this.activePreset.prompts.map((prompt) => prompt.identifier);
    const name = this.activePreset.meta.name || file.split("/").pop() || "세트";
    const confirmed = await new Promise<boolean>((resolve) => {
      new ConfirmModal(
        this.plugin.app,
        "프롬프트 세트 삭제",
        `"${name}" 세트를 삭제할까요? (되돌릴 수 없습니다)`,
        "삭제",
        (v) => resolve(v)
      ).open();
    });
    if (!confirmed) return;
    try {
      await this.plugin.store.deletePromptPreset(file);
      this.promptList = await this.plugin.store.getPromptPresets();
      const next = this.promptList[0] ?? null;
      if (next) {
        this.activePresetFile = next.presetFile;
        this.activePreset = next.preset;
        await this.plugin.patchActiveSettings(
          { promptSetId: next.preset.meta.id },
          this.activeSessionFile
        );
      } else {
        this.activePresetFile = null;
        this.activePreset = null;
      }
      this.renderSelector();
      this.renderBody();
      this.refreshFoldBtn();
      new Notice(`프롬프트 세트 삭제: ${name}`);
      await dropDeletedPromptItems(this.plugin, identifiers);
    } catch (err) {
      new Notice(
        `삭제 실패: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /** 현재 활성 모델이 텍스트 컴플리션인지. */
  private async activeModelIsText(): Promise<boolean> {
    const settings = await this.plugin.resolveActiveSettings(
      this.activeSessionFile
    );
    const profile = settings.modelProfileId
      ? this.plugin.ai.getProfileById(settings.modelProfileId)
      : this.plugin.ai.getDefaultGenerationProfile();
    return profile?.kind === "text";
  }

  private async handleOpenInTab(): Promise<void> {
    await this.plugin.openStellaDashboardTab("prompt");
  }

  private async handleExport(): Promise<void> {
    if (!this.activePresetFile) {
      new Notice("내보낼 프롬프트 세트가 없습니다.");
      return;
    }
    await exportPromptPreset(this.plugin, this.activePresetFile);
  }

  private async handleToggleEnabled(
    idx: number,
    enabled: boolean
  ): Promise<void> {
    if (!this.activePreset || !this.activePresetFile) return;
    this.activePreset.prompts[idx] = {
      ...this.activePreset.prompts[idx],
      enabled,
    };
    this.requestBody();
    await this.save();
  }

  /** 항목 이름 라이브 반영 — 모델만 갱신 + dirty 표시. 저장/재렌더는 안 함. */
  private handleNameLive(idx: number, rawName: string): void {
    if (!this.activePreset) return;
    const name = rawName.trim();
    if (!name || name === this.activePreset.prompts[idx].name) return;
    this.activePreset.prompts[idx] = {
      ...this.activePreset.prompts[idx],
      name,
    };
    this.promptDirty = true;
  }

  /** 항목 내용 라이브 반영 — 모델만 갱신 + dirty 표시. */
  private handleContentLive(idx: number, content: string): void {
    if (!this.activePreset) return;
    const item = this.activePreset.prompts[idx];
    if (item.kind !== "text" || content === item.content) return;
    this.activePreset.prompts[idx] = { ...item, content };
    this.promptDirty = true;
  }

  /** 마커 본문 가공 텍스트 라이브 반영 — 모델만 갱신 + dirty 표시. */
  private handleMarkerWrapLive(idx: number, wrap: string): void {
    if (!this.activePreset) return;
    const item = this.activePreset.prompts[idx];
    if (item.kind !== "marker" || item.wrap === wrap) return;
    this.activePreset.prompts[idx] = { ...item, wrap };
    this.promptDirty = true;
  }

  /**
   * 대기 중인 텍스트 편집(이름/내용/가공)을 확정 저장한다. blur 와 함께,
   * detail-view 가 탭 전환/세션 전환/뷰 종료/앱 백그라운드에서 호출한다 —
   * blur 가 오지 않는 모바일 화면 이탈에도 유실되지 않게 하는 방어선.
   */
  async flush(): Promise<void> {
    if (!this.promptDirty || !this.activePreset || !this.activePresetFile) return;
    this.promptDirty = false;
    this.markShown();
    await this.save();
  }

  private async handleMarkerWrapEdit(
    idx: number,
    wrap: string | undefined,
    rerender: boolean
  ): Promise<void> {
    if (!this.activePreset || !this.activePresetFile) return;
    const item = this.activePreset.prompts[idx];
    if (item.kind !== "marker") return;
    if (item.wrap === wrap) return;
    const next = { ...item };
    if (wrap === undefined) delete next.wrap;
    else next.wrap = wrap;
    this.activePreset.prompts[idx] = next;
    // 체크박스 토글일 때만 입력란 표시가 바뀌어 재렌더. blur 저장은 값만 바뀌니 포커스 보존.
    if (rerender) this.requestBody();
    await this.save();
  }

  private async handleHistoryRoleEdit(
    idx: number,
    role: "user" | "assistant"
  ): Promise<void> {
    if (!this.activePreset || !this.activePresetFile) return;
    const item = this.activePreset.prompts[idx];
    if (item.kind !== "marker" || (item.historyRole ?? "assistant") === role) {
      return;
    }
    const next = { ...item };
    // 기본값(assistant)은 필드를 아예 두지 않아 파일을 깨끗하게 유지.
    if (role === "assistant") delete next.historyRole;
    else next.historyRole = role;
    this.activePreset.prompts[idx] = next;
    this.markShown();
    await this.save();
  }

  private async handleRoleEdit(idx: number, role: PromptRole): Promise<void> {
    if (!this.activePreset || !this.activePresetFile) return;
    const item = this.activePreset.prompts[idx];
    if (item.kind !== "text" || item.role === role) return;
    this.activePreset.prompts[idx] = { ...item, role };
    this.requestBody();
    await this.save();
  }

  private async handleChoiceChange(
    blockId: string,
    selectedIds: string[]
  ): Promise<void> {
    if (!this.activeSessionFile) {
      new Notice("선택 변수는 열린 세션에 저장됩니다.");
      return;
    }
    const session = await this.plugin.store.getSession(this.activeSessionFile);
    if (!session) return;
    this.plugin.store.patchSessionMetadata(session, { choiceValues: {
      ...(session.meta.choiceValues ?? {}),
      [blockId]: selectedIds,
    } });
    this.choiceValues = { ...session.meta.choiceValues };
    this.markShown();
    await this.plugin.store.saveSession(this.activeSessionFile, session);
  }

  private async handleReorder(from: number, to: number): Promise<void> {
    if (!this.activePreset || !this.activePresetFile) return;
    const arr = [...this.activePreset.prompts];
    const [moved] = arr.splice(from, 1);
    arr.splice(to, 0, moved);
    // 순번이 바뀌는 변경은 저장을 기다리지 않고 바로 그린다 — 그 사이의 편집이 옛 순번으로 들어가지 않게.
    this.activePreset.prompts = arr;
    this.renderBody();
    await this.save();
  }

  private async handleAddItem(): Promise<void> {
    if (!this.activePreset || !this.activePresetFile) {
      new Notice("프롬프트 세트를 먼저 선택하거나 만드세요.");
      return;
    }
    const newItem: StellaPromptTextItem = {
      id: uuidv4(),
      kind: "text",
      identifier: uuidv4(),
      name: "새 프롬프트",
      role: "system",
      content: "",
      enabled: true,
    };
    this.activePreset.prompts = [...this.activePreset.prompts, newItem];
    this.expandedItemIds.add(newItem.id);
    this.renderBody();
    this.refreshFoldBtn();
    await this.save();
  }

  private async handleDelete(idx: number, item: StellaPromptItem): Promise<void> {
    if (!this.activePreset || !this.activePresetFile) return;
    if (!isEmptyItem(item)) {
      const confirmed = await new Promise<boolean>((resolve) => {
        new ConfirmModal(
          this.plugin.app,
          "프롬프트 항목 삭제",
          `"${item.name || item.identifier}" 항목을 삭제할까요?`,
          "삭제",
          (v) => resolve(v)
        ).open();
      });
      if (!confirmed) return;
    }
    const arr = [...this.activePreset.prompts];
    arr.splice(idx, 1);
    this.expandedItemIds.delete(item.id);
    this.activePreset.prompts = arr;
    this.renderBody();
    this.refreshFoldBtn();
    const saved = await this.save();
    if (saved) await dropDeletedPromptItem(this.plugin, item.identifier);
  }

  /** 저장하지 못했으면 알리고 false. */
  private async save(): Promise<boolean> {
    if (!this.activePreset || !this.activePresetFile) return false;
    try {
      await this.plugin.store.savePromptPreset(
        this.activePresetFile,
        this.activePreset
      );
      return true;
    } catch (err) {
      new Notice(
        `프롬프트 저장 실패: ${err instanceof Error ? err.message : String(err)}`
      );
      return false;
    }
  }
}

/** 빈 항목 = marker 는 항상 false (마커는 잃기 쉬워 항상 확인). text 는 이름 비고 content 도 비면 빈 항목. */
function isEmptyItem(item: StellaPromptItem): boolean {
  if (item.kind === "marker") return false;
  const t = item as StellaPromptTextItem;
  return (!t.name || t.name === "새 프롬프트") && !t.content?.trim();
}

/** 배열 재정렬 후 expanded index set 을 일관되게 이동. */

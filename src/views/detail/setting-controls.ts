import { Notice, ToggleComponent, setIcon } from "obsidian";
import type {
  GenerationProfileLite,
  ImageProfileLite,
} from "../../services/ai-service";
import { attachLongPress } from "../../util/long-press";
import { parseNumberInput, resolveNumberInput } from "../../util/number-input";

/**
 * 스텔라 설정 컨트롤 킷.
 *
 * 기본 탭·확장 탭·미디어 설정 등 모든 설정 화면이 같은 모양·같은 동작을 갖도록
 * 접이식 패널, 모델 선택, 옵션 그리드, 숫자 입력, 슬라이더, 온오프 토글을 한 곳에 모은다.
 * CSS 클래스는 기존 것을 그대로 써 화면이 바뀌지 않는다 — 여기서 규칙만 통일한다.
 *
 * 새 확장 설정 항목을 추가할 때는 이 함수들을 재사용해 UI 일관성을 유지한다.
 */

export type SettingModelProfile = GenerationProfileLite | ImageProfileLite;

/**
 * 설정 줄 표식 — 줄마다 제 이름과(있으면) 바꾸는 활성 설정 경로를 남긴다.
 * 이 표식으로 설정 창은 줄 옆에 별(리모컨에 올리기)을 붙이고, 리모컨은 같은 줄을 찾아 그대로 가져다 쓴다
 * (`panel-rows.ts`). 킷은 리모컨을 모른다 — 표식만 남긴다.
 *
 * 줄을 가리키는 열쇠와 화면에 보이는 이름은 따로 남긴다. `rowKey` 를 주면 이름을 바꿔도 열쇠가 그대로라
 * 사용자가 이미 찍어 둔 별이 이어진다.
 */
export function markSettingRow(
  row: HTMLElement,
  labelEl: HTMLElement,
  label: string,
  setting?: string,
  rowKey?: string
): void {
  row.dataset.ggaiRow = rowKey ?? label;
  row.dataset.ggaiRowLabel = label;
  if (setting) row.dataset.ggaiSetting = setting;
  labelEl.addClass("ggai-setting-row-label");
}

/** 줄 이름(또는 이름 옆 도움말 버튼) 바로 아래의 한 줄 설명. 리모컨으로 올라간 줄에서는 CSS 가 숨긴다. */
export function renderRowDesc(labelEl: HTMLElement, desc: string | undefined): void {
  if (!desc) return;
  labelEl.insertAdjacentElement("afterend", createDiv({ cls: "ggai-setting-desc", text: desc }));
}

/**
 * 이름과 컨트롤이 나란한 줄의 이름 칸. 설명·도움말이 있으면 이름과 함께 한 칸으로 묶어
 * 설명이 컨트롤 옆이 아니라 이름 아래에 오게 한다. 이름 엘리먼트를 돌려준다.
 */
function renderInlineLabel(
  row: HTMLElement,
  opts: { label: string; desc?: string; help?: string }
): HTMLElement {
  const parent = opts.desc || opts.help ? row.createDiv({ cls: "ggai-setting-text" }) : row;
  const labelEl = parent.createSpan({ cls: "ggai-media-label", text: opts.label });
  const helpBtn = opts.help ? renderHelpButton(parent, opts.help) : null;
  renderRowDesc(helpBtn ?? labelEl, opts.desc);
  return labelEl;
}

/**
 * 구획 머리의 내용 — 아이콘 칸 + 제목. 접기·별 같은 동작은 호출부가 머리에 붙인다.
 * 우측 패널과 설정 창의 구획이 모두 이 함수로 머리를 그린다(같은 모양).
 */
export function renderSectionHead(header: HTMLElement, title: string, icon?: string): void {
  if (!icon) {
    header.createSpan({ cls: "ggai-section-title", text: title });
    return;
  }
  header.addClass("ggai-section-head");
  setIcon(header.createSpan({ cls: "ggai-section-icon" }), icon);
  header.createSpan({ cls: "ggai-section-name", text: title });
}

/**
 * 켜고 끄는 스위치 줄 — 이름(+ 설명) 왼쪽, 옵시디언 스위치 오른쪽. 줄 아무 곳이나 눌러도 바뀐다.
 * `setValue` 는 화면만 맞춘다(`onChange` 를 부르지 않는다) — 밖에서 값이 바뀌었을 때 쓴다.
 */
export function renderSwitchRow(opts: {
  parent: HTMLElement;
  label: string;
  desc?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  help?: string;
  /** 줄에 더 붙일 클래스. */
  cls?: string;
  /** 줄 툴팁. */
  title?: string;
  /** 이 줄이 바꾸는 활성 설정 경로(`묶음.항목`). 있으면 리모컨에서 이 세션에 고정할 수 있다. */
  setting?: string;
  /** 줄 이름 대신 쓰는 고정 열쇠 — 이름이 바뀌어도 리모컨의 별이 이어지게 한다. `setting` 이 없는 줄에만 뜻이 있다. */
  rowKey?: string;
}): { row: HTMLElement; labelEl: HTMLElement; setValue: (checked: boolean) => void } {
  const row = opts.parent.createDiv({
    cls: `ggai-media-block ggai-media-enable${opts.cls ? ` ${opts.cls}` : ""}`,
  });
  if (opts.title) row.setAttr("title", opts.title);
  const text = row.createDiv({ cls: "ggai-setting-text" });
  const labelEl = text.createSpan({ cls: "ggai-media-label", text: opts.label });
  markSettingRow(row, labelEl, opts.label, opts.setting, opts.rowKey);
  const helpBtn = opts.help ? renderHelpButton(text, opts.help) : null;
  renderRowDesc(helpBtn ?? labelEl, opts.desc);
  let silent = false;
  const toggle = new ToggleComponent(row);
  toggle.setValue(opts.checked);
  toggle.onChange((value) => {
    if (!silent) opts.onChange(value);
  });
  row.addEventListener("click", (e) => {
    if (!(e.target instanceof HTMLElement)) return;
    // 스위치 자신·도움말·별(이름 옆 버튼)은 제 일을 한다.
    if (toggle.toggleEl.contains(e.target) || e.target.closest("button, .clickable-icon")) return;
    toggle.setValue(!toggle.getValue());
  });
  return {
    row,
    labelEl,
    setValue: (checked) => {
      silent = true;
      toggle.setValue(checked);
      silent = false;
    },
  };
}

/**
 * 접이식 패널 껍데기 — 헤더(클릭/Enter/Space 토글, aria-expanded) + 본문.
 * `container` 는 호출부가 만든 패널 루트(보통 `ggai-collapsible` 포함). 본문 엘리먼트를 반환한다.
 * 접힘 상태는 호출부가 소유하며 `onToggle` 로 전달받는다.
 */
export function renderCollapsibleShell(opts: {
  container: HTMLElement;
  title: string;
  /** 제목 앞 아이콘(옵시디언 아이콘 이름). */
  icon?: string;
  bodyCls: string;
  collapsed: boolean;
  onToggle: (collapsed: boolean) => void;
}): {
  header: HTMLElement;
  body: HTMLElement;
  /** 외부에서 접힘 상태를 특정 값으로 강제 (전체 접기/펼치기용). onToggle 도 함께 발화. */
  setCollapsed: (collapsed: boolean) => void;
} {
  let collapsed = opts.collapsed;
  const header = opts.container.createDiv({
    cls: "ggai-section-header is-clickable",
  });
  renderSectionHead(header, opts.title, opts.icon);
  header.setAttr("role", "button");
  header.setAttr("tabindex", "0");
  header.setAttr("aria-expanded", String(!collapsed));

  const body = opts.container.createDiv({ cls: opts.bodyCls });
  body.toggleClass("is-collapsed", collapsed);

  const apply = (next: boolean) => {
    collapsed = next;
    body.toggleClass("is-collapsed", collapsed);
    header.setAttr("aria-expanded", String(!collapsed));
    opts.onToggle(collapsed);
  };
  const toggle = () => apply(!collapsed);
  header.addEventListener("click", toggle);
  header.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    toggle();
  });

  return {
    header,
    body,
    setCollapsed: (v: boolean) => {
      if (v !== collapsed) apply(v);
    },
  };
}

/**
 * 모델 선택 버튼줄 — 프로필 버튼(이름 + TEXT/IMG 태그 + 기본/활성 표시) + ⚙ Core 설정 버튼.
 * `onLongPressEdit` 를 주면 버튼을 꾹 눌러 Core 의 해당 프로필 편집으로 바로 이동한다.
 * (텍스트/이미지/요약 등 어느 설정에서 써도 같은 동작.)
 */
export function renderModelPicker(opts: {
  parent: HTMLElement;
  profiles: SettingModelProfile[];
  activeId: string | undefined;
  emptyText: string;
  onSelect: (profile: SettingModelProfile) => void;
  onOpenSettings: () => void;
  onLongPressEdit?: (profile: SettingModelProfile) => void;
}): void {
  const row = opts.parent.createDiv({ cls: "ggai-model-row" });

  if (opts.profiles.length === 0) {
    row.createDiv({ cls: "ggai-detail-empty", text: opts.emptyText });
  } else {
    for (const p of opts.profiles) {
      const btn = row.createEl("button", {
        cls: "ggai-model-btn",
        attr: { title: modelBtnTitle(p, !!opts.onLongPressEdit) },
      });
      btn.createSpan({ cls: "ggai-model-name", text: p.name });
      if (p.kind === "text") {
        btn.createSpan({ cls: "ggai-model-kind-tag", text: "TEXT" });
      } else if (p.kind === "image") {
        btn.createSpan({ cls: "ggai-model-kind-tag", text: "IMG" });
      }
      if (p.isDefault) btn.addClass("is-default");
      if (p.id === opts.activeId) btn.addClass("is-active");
      if (opts.onLongPressEdit) {
        attachLongPress(btn, {
          onLongPress: () => opts.onLongPressEdit!(p),
          onTap: () => opts.onSelect(p),
        });
      } else {
        btn.addEventListener("click", () => opts.onSelect(p));
      }
    }
  }

  const settingsBtn = row.createEl("button", {
    cls: "ggai-model-btn ggai-model-settings",
    attr: { "aria-label": "GGAI Core 설정 열기" },
  });
  setIcon(settingsBtn, "settings");
  settingsBtn.addEventListener("click", () => opts.onOpenSettings());
}

function modelBtnTitle(p: SettingModelProfile, longPress: boolean): string {
  const prefix = p.kind === "text" ? "Text · " : "";
  const base = `${prefix}${p.provider} · ${p.model}`;
  return longPress ? `${base} · 길게 눌러 편집` : base;
}

/**
 * 다중 택일 옵션 그리드 (예: 번역 "보여 주는 방식", 삽화 "그림 위치").
 * 프리셋 버튼 스타일 한 줄. 비활성 옵션은 disabled + 안내 title.
 * `icon` 을 주면 글자 대신 아이콘만 그리고 이름은 툴팁으로 간다(`hint` 가 있으면 그 문구).
 */
export function renderOptionGrid<T extends string>(opts: {
  parent: HTMLElement;
  label: string;
  options: Array<{
    id: T;
    label: string;
    /** 옵시디언 아이콘 이름. 있으면 버튼에 아이콘만 보인다. */
    icon?: string;
    /** 툴팁 문구. 생략하면 아이콘 버튼은 label, 글자 버튼은 툴팁 없음. */
    hint?: string;
    disabled?: boolean;
    disabledTitle?: string;
  }>;
  activeId: T;
  onSelect: (id: T) => void;
  /** 이름 아래 한 줄 설명. */
  desc?: string;
  /** 이 줄이 바꾸는 활성 설정 경로(`묶음.항목`). 있으면 리모컨에서 이 세션에 고정할 수 있다. */
  setting?: string;
  /** 줄 이름 대신 쓰는 고정 열쇠 — 이름이 바뀌어도 리모컨의 별이 이어지게 한다. `setting` 이 없는 줄에만 뜻이 있다. */
  rowKey?: string;
}): void {
  const block = opts.parent.createDiv({ cls: "ggai-media-block" });
  const labelEl = block.createDiv({ cls: "ggai-media-label", text: opts.label });
  markSettingRow(block, labelEl, opts.label, opts.setting, opts.rowKey);
  renderRowDesc(labelEl, opts.desc);
  const row = block.createDiv({ cls: "ggai-preset-grid ggai-media-prompt-grid" });
  for (const opt of opts.options) {
    const btn = row.createEl("button", { cls: "ggai-preset-btn" });
    if (opt.icon) {
      btn.addClass("is-icon");
      setIcon(btn, opt.icon);
    } else {
      btn.setText(opt.label);
    }
    const hint = opt.hint ?? (opt.icon ? opt.label : "");
    if (hint) btn.setAttr("aria-label", hint);
    if (opt.id === opts.activeId) btn.addClass("is-active");
    if (opt.disabled) {
      btn.disabled = true;
      if (opt.disabledTitle) btn.setAttr("title", opt.disabledTitle);
    } else {
      btn.addEventListener("click", () => opts.onSelect(opt.id));
    }
  }
}

/**
 * 라벨 + 숫자 입력 한 줄. change 시 최솟값/정수 클램프 후 콜백. 빈 칸은 `fallback`(그 줄의 기본값)이 된다.
 * 입력 엘리먼트를 반환하므로 외부 동기화가 필요하면 호출부가 참조를 보관한다.
 */
export function renderNumberRow(opts: {
  parent: HTMLElement;
  label: string;
  /** 이름 아래 한 줄 설명. */
  desc?: string;
  /** 이름 옆 물음표 버튼으로 보여 줄 자세한 설명. */
  help?: string;
  value: number;
  fallback: number;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  onChange: (value: number) => void;
  /** 이 줄이 바꾸는 활성 설정 경로(`묶음.항목`). 있으면 리모컨에서 이 세션에 고정할 수 있다. */
  setting?: string;
  /** 줄 이름 대신 쓰는 고정 열쇠 — 이름이 바뀌어도 리모컨의 별이 이어지게 한다. `setting` 이 없는 줄에만 뜻이 있다. */
  rowKey?: string;
}): HTMLInputElement {
  const row = opts.parent.createDiv({ cls: "ggai-media-number-row" });
  const labelEl = renderInlineLabel(row, opts);
  markSettingRow(row, labelEl, opts.label, opts.setting, opts.rowKey);
  const attr: Record<string, string> = {};
  if (opts.min != null) attr.min = String(opts.min);
  if (opts.max != null) attr.max = String(opts.max);
  if (opts.step != null) attr.step = String(opts.step);
  const input = row.createEl("input", {
    cls: "ggai-media-number-input",
    type: "number",
    attr,
  });
  input.value = String(opts.value);
  input.addEventListener("change", () => {
    const v = resolveNumberInput(input.value, opts);
    input.value = String(v);
    opts.onChange(v);
  });
  return input;
}

/**
 * 라벨 + 한 줄 텍스트 입력 (change 시점 커밋 — 타이핑 중 재렌더를 유발하지 않는다).
 * 설명이 있으면 입력칸을 이름·설명 아래로 내린다 — 옆에 두면 설명에 밀려 입력칸이 좁아진다.
 */
export function renderTextRow(opts: {
  parent: HTMLElement;
  label: string;
  /** 이름 아래 한 줄 설명. */
  desc?: string;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
  /** 이 줄이 바꾸는 활성 설정 경로(`묶음.항목`). 있으면 리모컨에서 이 세션에 고정할 수 있다. */
  setting?: string;
  /** 줄 이름 대신 쓰는 고정 열쇠 — 이름이 바뀌어도 리모컨의 별이 이어지게 한다. `setting` 이 없는 줄에만 뜻이 있다. */
  rowKey?: string;
}): HTMLInputElement {
  const row = opts.parent.createDiv({
    cls: opts.desc ? "ggai-media-block" : "ggai-media-number-row",
  });
  const labelEl = row.createSpan({ cls: "ggai-media-label", text: opts.label });
  markSettingRow(row, labelEl, opts.label, opts.setting, opts.rowKey);
  renderRowDesc(labelEl, opts.desc);
  const input = row.createEl("input", {
    cls: "ggai-media-text-input",
    type: "text",
    attr: opts.placeholder ? { placeholder: opts.placeholder } : {},
  });
  input.value = opts.value;
  input.addEventListener("change", () => opts.onChange(input.value.trim()));
  return input;
}

/**
 * 라벨 + 여러 줄 텍스트 입력 (change 시점 커밋 — renderTextRow 와 같은 규칙).
 * 라벨/입력/안내가 세로로 쌓이므로 값이 길거나 안내가 긴 항목에 쓴다.
 */
export function renderTextAreaRow(opts: {
  parent: HTMLElement;
  label: string;
  /** 이름 아래 한 줄 설명. */
  desc?: string;
  value: string;
  placeholder?: string;
  /** 입력창 높이 (줄 수). 기본 3. */
  rows?: number;
  /** 입력창 아래 안내 문구 (기본값 목록 등). */
  hint?: string;
  onChange: (value: string) => void;
  /** 이 줄이 바꾸는 활성 설정 경로(`묶음.항목`). 있으면 리모컨에서 이 세션에 고정할 수 있다. */
  setting?: string;
  /** 줄 이름 대신 쓰는 고정 열쇠 — 이름이 바뀌어도 리모컨의 별이 이어지게 한다. `setting` 이 없는 줄에만 뜻이 있다. */
  rowKey?: string;
}): HTMLTextAreaElement {
  const block = opts.parent.createDiv({ cls: "ggai-media-block" });
  const labelEl = block.createSpan({ cls: "ggai-media-label", text: opts.label });
  markSettingRow(block, labelEl, opts.label, opts.setting, opts.rowKey);
  renderRowDesc(labelEl, opts.desc);
  const input = block.createEl("textarea", {
    cls: "ggai-media-textarea",
    attr: {
      rows: String(opts.rows ?? 3),
      ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
    },
  });
  input.value = opts.value;
  input.addEventListener("change", () => opts.onChange(input.value.trim()));
  if (opts.hint) block.createDiv({ cls: "ggai-media-hint", text: opts.hint });
  return input;
}

/**
 * 온오프 토글 — 이름(+ 설명) + 스위치 한 줄(`renderSwitchRow`). 줄 아무 곳이나 눌러도 토글.
 * `help` 를 주면 라벨 옆에 동그란 물음표 버튼이 붙고, 누르면 토스트(Notice)로 설명이 뜬다.
 */
export function renderEnableToggle(opts: {
  parent: HTMLElement;
  label: string;
  /** 이름 아래 한 줄 설명. */
  desc?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  help?: string;
  /** 이 줄이 바꾸는 활성 설정 경로(`묶음.항목`). 있으면 리모컨에서 이 세션에 고정할 수 있다. */
  setting?: string;
  /** 줄 이름 대신 쓰는 고정 열쇠 — 이름이 바뀌어도 리모컨의 별이 이어지게 한다. `setting` 이 없는 줄에만 뜻이 있다. */
  rowKey?: string;
}): void {
  renderSwitchRow(opts);
}

/**
 * 프롬프트 **세트** 선택 — 드롭다운 + 편집 버튼. (미디어 프롬프트 그리드와 다른 물건이다:
 * 저 쪽은 지시문 한 덩어리, 이 쪽은 프롬프트 세트 전체다.)
 *
 * 세부 항목(순서·마커·역할)은 여기서 다루지 않는다 — 편집 버튼이 전용 편집기를 연다.
 * 목록 조회는 호출부가 미리 해서 넘긴다(이 킷은 store 를 모른다).
 */
export function renderPromptSetPicker(opts: {
  parent: HTMLElement;
  label: string;
  /** 이름 아래 한 줄 설명. */
  desc?: string;
  sets: Array<{ id: string; name: string }>;
  activeId: string | undefined;
  placeholder: string;
  emptyText: string;
  onSelect: (id: string) => void;
  /** 편집 버튼 — 지정된 세트가 있을 때만 그린다. */
  onEdit?: (id: string) => void;
  /** 이 줄이 바꾸는 활성 설정 경로(`묶음.항목`). 있으면 리모컨에서 이 세션에 고정할 수 있다. */
  setting?: string;
  /** 줄 이름 대신 쓰는 고정 열쇠 — 이름이 바뀌어도 리모컨의 별이 이어지게 한다. `setting` 이 없는 줄에만 뜻이 있다. */
  rowKey?: string;
}): void {
  const block = opts.parent.createDiv({ cls: "ggai-media-block" });
  const labelEl = block.createDiv({ cls: "ggai-media-label", text: opts.label });
  markSettingRow(block, labelEl, opts.label, opts.setting, opts.rowKey);
  renderRowDesc(labelEl, opts.desc);
  if (opts.sets.length === 0) {
    block.createDiv({ cls: "ggai-detail-empty", text: opts.emptyText });
    return;
  }

  const row = block.createDiv({ cls: "ggai-prompts-toolbar" });
  const select = row.createEl("select", { cls: "ggai-prompts-select" });
  // 미지정 자리 — 고르기 전에는 이 확장이 동작하지 않는다는 뜻이라 항상 남겨 둔다.
  const none = select.createEl("option", { value: "", text: opts.placeholder });
  if (!opts.activeId) none.selected = true;
  for (const set of opts.sets) {
    const option = select.createEl("option", { value: set.id, text: set.name });
    if (set.id === opts.activeId) option.selected = true;
  }
  select.addEventListener("change", () => opts.onSelect(select.value));

  if (opts.onEdit && opts.activeId) {
    const editBtn = row.createEl("button", {
      cls: "ggai-icon-btn",
      attr: { type: "button", "aria-label": "이 세트 편집", title: "이 세트 편집" },
    });
    setIcon(editBtn, "pencil");
    editBtn.addEventListener("click", () => opts.onEdit!(opts.activeId!));
  }
}

/**
 * 동그란 물음표 도움말 버튼 — 누르면 토스트(Notice)로 설명. 설정 항목 어디든 재사용.
 */
export function renderHelpButton(parent: HTMLElement, help: string): HTMLElement {
  const btn = parent.createEl("button", {
    cls: "ggai-help-btn",
    text: "?",
    attr: { type: "button", "aria-label": "설명 보기" },
  });
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    new Notice(help, 12000);
  });
  return btn;
}

/**
 * 라벨 + 숫자 입력 + 슬라이더 한 줄. 슬라이더와 숫자 입력이 서로 동기화된다.
 * 값 정규화/표시는 호출부가 `normalize`/`format` 으로 넘긴다.
 *
 *  - `onChange(v)` — 슬라이더 드래그/입력 중 (라이브 저장 예약).
 *  - `onCommit()`  — release/blur (즉시 저장 flush).
 *  - `unset` — 미설정 값이면 숫자 칸이 비고 "모델 기본값"이라고 적힌다(`is-unset`). 만지면 `markSet()` 이
 *    해제하고 숫자가 들어간다. 이름은 흐리게 하지 않는다 — 잠긴 것처럼 보이기 때문이다.
 *  - `onUnset()` — 값이 있던 숫자 칸을 비우고 나갔다. 칸은 미설정 모습으로, 슬라이더는 `unsetValue` 자리로 돌아간다.
 */
export function renderSliderRow(opts: {
  parent: HTMLElement;
  label: string;
  /** 이름 아래 한 줄 설명. */
  desc?: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unset: boolean;
  /** 미설정일 때 슬라이더가 서 있을 자리. */
  unsetValue: number;
  format: (v: number) => string;
  normalize: (raw: number) => number;
  onChange: (v: number) => void;
  onUnset: () => void;
  onCommit: () => void;
}): { markSet: () => void; labelEl: HTMLElement } {
  const row = opts.parent.createDiv({ cls: "ggai-param-row" });

  const labelRow = row.createDiv({ cls: "ggai-param-label-row" });
  const labelEl = labelRow.createSpan({ cls: "ggai-param-label", text: opts.label });

  const valueInput = labelRow.createEl("input", {
    cls: "ggai-param-value",
    attr: {
      type: "number",
      min: String(opts.min),
      max: String(opts.max),
      step: String(opts.step),
      placeholder: "모델 기본값",
      value: opts.unset ? "" : opts.format(opts.value),
    },
  }) as HTMLInputElement;
  if (opts.unset) valueInput.addClass("is-unset");
  renderRowDesc(labelRow, opts.desc);

  const slider = row.createEl("input", {
    cls: "ggai-param-slider",
    attr: {
      type: "range",
      min: String(opts.min),
      max: String(opts.max),
      step: String(opts.step),
      value: String(opts.value),
    },
  }) as HTMLInputElement;
  if (opts.unset) slider.addClass("is-unset");

  const markSet = () => {
    valueInput.removeClass("is-unset");
    slider.removeClass("is-unset");
  };

  slider.addEventListener("input", () => {
    const v = opts.normalize(Number(slider.value));
    valueInput.value = opts.format(v);
    markSet();
    opts.onChange(v);
  });
  // 슬라이더 release / blur 즉시 저장 — debounce 가 후속 클릭에 못 따라가는 race 방지.
  slider.addEventListener("change", () => opts.onCommit());

  // 빈 칸에 썼다가 도로 지우면 브라우저는 "바뀌지 않았다"고 보아 change 를 내지 않는다 — 그때만 바로 되돌린다.
  let blankAtFocus = false;
  valueInput.addEventListener("focus", () => (blankAtFocus = valueInput.value === ""));
  valueInput.addEventListener("input", () => {
    const raw = parseNumberInput(valueInput.value);
    // 고쳐 쓰느라 잠깐 비운 칸은 0 이 아니다 — 비운 채로 나갈 때(change) 정한다.
    if (raw === null) {
      if (blankAtFocus) commitBlank();
      return;
    }
    if (raw < opts.min || raw > opts.max) return;
    const v = opts.normalize(raw);
    slider.value = String(v);
    markSet();
    opts.onChange(v);
  });
  /** 빈 칸이면 미설정으로 되돌리고 true. 이미 미설정이면 저장할 것이 없다. */
  const commitBlank = (): boolean => {
    if (parseNumberInput(valueInput.value) !== null) return false;
    if (valueInput.hasClass("is-unset")) return true;
    valueInput.value = "";
    valueInput.addClass("is-unset");
    slider.addClass("is-unset");
    slider.value = String(opts.unsetValue);
    opts.onUnset();
    opts.onCommit();
    return true;
  };
  valueInput.addEventListener("change", () => {
    if (commitBlank()) return;
    const v = opts.normalize(Number(valueInput.value));
    valueInput.value = opts.format(v);
    slider.value = String(v);
    markSet();
    opts.onChange(v);
    opts.onCommit();
  });

  return { markSet, labelEl };
}

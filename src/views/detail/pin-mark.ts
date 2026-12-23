import { setIcon } from "obsidian";

/**
 * "이 세션에 고정됨" 표시 — 고정됐으면 이름 앞에 핀 아이콘을 두고 줄에 `is-pinned` 를 붙인다.
 * 리모컨과 설정 화면(기본 묶음·확장 설정)이 같이 쓴다. 표시만 하고 누르는 동작은 없다.
 */
export function syncPinMark(rowEl: HTMLElement, labelEl: HTMLElement, pinned: boolean): void {
  rowEl.toggleClass("is-pinned", pinned);
  const existing = labelEl.querySelector(":scope > .ggai-remote-pin");
  if (pinned && !existing) {
    const icon = createSpan({ cls: "ggai-remote-pin" });
    setIcon(icon, "pin");
    labelEl.prepend(icon);
  } else if (!pinned && existing) existing.remove();
}

/** 구획 머리(`renderSectionHead`)의 핀 표시. */
export function syncHeadPin(headerEl: HTMLElement, pinned: boolean): void {
  const nameEl = headerEl.querySelector<HTMLElement>(".ggai-section-name");
  if (nameEl) syncPinMark(headerEl, nameEl, pinned);
}

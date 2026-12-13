/**
 * 손잡이를 끌어 목록의 줄을 옮기는 공통 포인터 흐름(터치·마우스 같은 길).
 * 놓을 자리를 어떻게 정하고 보여 줄지는 목록마다 달라 호출자가 정한다.
 * 쓰는 곳: 세션 하단 버튼 줄 편집(`SessionBarEditor`), 설정 › 리모컨의 올린 것 목록.
 */

export interface GripDragOptions<Slot> {
  /** 손잡이의 pointerdown. */
  ev: PointerEvent;
  grip: HTMLElement;
  /** 끄는 동안 `is-dragging` 을 붙일 줄. */
  row: HTMLElement;
  /** 손가락이 위아래 끝에 가까우면 굴릴 상자. */
  scroller: HTMLElement;
  /** 손가락 높이(clientY)로 놓을 자리를 정한다. */
  slotAt(y: number): Slot;
  showSlot(slot: Slot): void;
  /** 끝났다 — 놓았으면 그 자리, 취소했거나 한 번도 움직이지 않았으면 null. */
  finish(slot: Slot | null): void;
}

/** 끌기를 시작했으면 true. 마우스의 왼쪽 버튼이 아니면 시작하지 않는다. */
export function trackGripDrag<Slot>(options: GripDragOptions<Slot>): boolean {
  const { ev, grip, row, scroller } = options;
  if (ev.pointerType === "mouse" && ev.button !== 0) return false;
  ev.preventDefault();
  let slot: Slot | null = null;
  row.addClass("is-dragging");
  try {
    grip.setPointerCapture(ev.pointerId);
  } catch {
    /* 캡처가 안 되는 환경에서도 문서 리스너로 계속 따라간다 */
  }
  const doc = grip.ownerDocument;

  const onMove = (move: PointerEvent) => {
    if (move.pointerId !== ev.pointerId) return;
    const box = scroller.getBoundingClientRect();
    if (move.clientY < box.top + 24) scroller.scrollTop -= 8;
    else if (move.clientY > box.bottom - 24) scroller.scrollTop += 8;
    slot = options.slotAt(move.clientY);
    options.showSlot(slot);
  };
  const end = (commit: boolean) => {
    doc.removeEventListener("pointermove", onMove, true);
    doc.removeEventListener("pointerup", onUp, true);
    doc.removeEventListener("pointercancel", onCancel, true);
    row.removeClass("is-dragging");
    options.finish(commit ? slot : null);
  };
  const onUp = (up: PointerEvent) => {
    if (up.pointerId === ev.pointerId) end(true);
  };
  const onCancel = (cancel: PointerEvent) => {
    if (cancel.pointerId === ev.pointerId) end(false);
  };
  doc.addEventListener("pointermove", onMove, true);
  doc.addEventListener("pointerup", onUp, true);
  doc.addEventListener("pointercancel", onCancel, true);
  return true;
}

/** 손잡이 — 모양은 `.ggai-bar-editor-grip`(styles.css) 하나를 같이 쓴다. */
export function renderDragGrip(row: HTMLElement, setIcon: (el: HTMLElement, icon: string) => void): HTMLElement {
  const grip = row.createSpan({
    cls: "ggai-bar-editor-grip",
    attr: { "aria-label": "끌어서 옮기기" },
  });
  setIcon(grip, "grip-vertical");
  // 손잡이에서 시작한 터치는 끌기의 것이다. 폰의 설정 창은 아래로 쓸면 창 전체가 내려가며 닫히는데,
  // 그 몸짓이 touchstart 를 받아 시작한다 — 여기서 넘기지 않으면 줄을 아래로 끄는 동안 창이 같이 내려간다.
  grip.addEventListener("touchstart", (ev) => ev.stopPropagation(), { passive: true });
  return grip;
}

/**
 * 놓을 자리를 알리는 선을 목록 안에 둔다(목록은 `position: relative`). 선이 없으면 만들어 돌려준다.
 * `clientY` = 선을 둘 화면 높이(보통 어느 줄의 위·아래 끝).
 */
export function placeDropLine(list: HTMLElement, line: HTMLElement | null, clientY: number): HTMLElement {
  const el = line && line.isConnected ? line : list.createDiv({ cls: "ggai-bar-editor-line" });
  const listTop = list.getBoundingClientRect().top - list.scrollTop;
  el.style.display = "";
  el.style.top = `${Math.round(clientY - listTop) - 1}px`;
  return el;
}

/** 이 요소를 굴리는 가장 가까운 상자. 없으면 자기 자신(굴릴 일이 없다). */
export function nearestScroller(el: HTMLElement): HTMLElement {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return el;
}

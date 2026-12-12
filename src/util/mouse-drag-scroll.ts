/**
 * 가로로 넘치는 버튼 줄을 PC 에서 마우스로 끌어 미는 공용 헬퍼.
 *
 * 터치는 브라우저가 스스로 밀어 주므로 마우스만 다룬다. 끌고 난 뒤 손을 뗀 자리의
 * 버튼이 눌리지 않게 그 클릭 한 번을 삼킨다. 하단 막대의 펼친 줄과 PC 상단 버튼 줄이 쓴다.
 */

/** 이만큼 넘게 움직이면 누르기가 아니라 밀기다. */
const DRAG_CLICK_SLOP_PX = 5;

export function attachMouseDragScroll(
  row: HTMLElement,
  /** false 를 돌려주면 끌기를 시작하지 않는다(예: 줄이 접혀 있을 때). */
  enabled: () => boolean = () => true
): void {
  let drag: { x: number; left: number; moved: boolean } | null = null;
  let swallowClick = false;
  row.addEventListener("pointerdown", (ev) => {
    swallowClick = false;
    if (ev.pointerType !== "mouse" || ev.button !== 0 || !enabled()) return;
    drag = { x: ev.clientX, left: row.scrollLeft, moved: false };
  });
  row.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const dx = ev.clientX - drag.x;
    if (Math.abs(dx) > DRAG_CLICK_SLOP_PX) drag.moved = true;
    if (drag.moved) row.scrollLeft = drag.left - dx;
  });
  const end = () => {
    if (drag?.moved) swallowClick = true;
    drag = null;
  };
  row.addEventListener("pointerup", end);
  row.addEventListener("pointerleave", end);
  row.addEventListener("pointercancel", end);
  row.addEventListener(
    "click",
    (ev) => {
      if (!swallowClick) return;
      swallowClick = false;
      ev.preventDefault();
      ev.stopPropagation();
    },
    true
  );
}

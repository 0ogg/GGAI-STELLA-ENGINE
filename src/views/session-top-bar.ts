/**
 * 세션창 상단 버튼 줄 — 소설·챗 공통.
 *
 * 버튼 정의(`TopBarButtonSpec`)는 뷰마다 한 벌이고, 붙이는 자리만 기기에 따라 다르다.
 *  - 폰·태블릿: 옵시디언 뷰 헤더의 액션. 옵시디언이 본문 위에 떠 있는 바로 그린다.
 *  - PC: 본문 위 같은 자리에 같은 모양의 떠 있는 바를 스텔라가 그린다.
 *    탭 제목줄 안에 넣지 않는다 — 제목줄을 꺼도 보여야 하고, 폰처럼 떠 있어야 한다.
 * 가로가 모자라면 버튼을 줄이거나 빼지 않고 바가 옆으로 밀린다(styles.css).
 *
 * 기기 분기는 이 파일 안에만 둔다. 뷰는 `mountInHeader`(열 때 한 번)와
 * `renderOver`(그릴 때마다)를 둘 다 부르고, 해당하지 않는 쪽은 아무 일도 하지 않는다.
 */

import { Platform, setIcon, type ItemView } from "obsidian";
import { attachLongPress } from "../util/long-press";
import { attachMouseDragScroll } from "../util/mouse-drag-scroll";

export interface TopBarButtonSpec {
  id: string;
  icon: string;
  label: string;
  /** 상태 CSS 와 갱신 로직이 잡는 표식 클래스. */
  cls?: string;
  onClick?: () => void;
  /** 주면 탭·꾹을 이것이 전담한다(`onClick` 은 쓰지 않는다). */
  longPress?: { onTap: () => void; onLongPress: () => void };
  /** 누를 때 본문 드래그 선택을 지우지 않는다(선택 영역에 작용하는 버튼). */
  keepSelection?: boolean;
}

export class SessionTopBar {
  private els = new Map<string, HTMLElement>();
  private headerMounted = false;

  constructor(
    private view: ItemView,
    /** 왼쪽 → 오른쪽 표시 순서. */
    private specs: () => TopBarButtonSpec[]
  ) {}

  /** id 로 버튼 엘리먼트를 찾는다(아직 붙이지 않았으면 null). */
  get(id: string): HTMLElement | null {
    return this.els.get(id) ?? null;
  }

  /** 폰·태블릿: 뷰 헤더 액션으로 한 번만 등록한다. PC 에서는 아무 일도 하지 않는다. */
  mountInHeader(): void {
    if (!Platform.isMobile || this.headerMounted) return;
    this.headerMounted = true;
    // 뷰 헤더 액션은 등록 역순으로 표시된다 — 표시 순서를 내려면 거꾸로 등록한다.
    for (const spec of [...this.specs()].reverse()) {
      // 꾹 누르기 버튼은 클릭 콜백을 비우고 attachLongPress 가 탭·꾹을 전담한다
      // (콜백을 채우면 클릭마다 그것도 같이 실행된다).
      const el = this.view.addAction(
        spec.icon,
        spec.label,
        spec.longPress ? () => {} : () => spec.onClick?.()
      );
      this.finish(el, spec, false);
    }
  }

  /** PC: 본문 위에 떠 있는 바를 root 에 그린다. 폰·태블릿에서는 아무 일도 하지 않는다. */
  renderOver(root: HTMLElement): void {
    if (Platform.isMobile) return;
    this.els.clear();
    // 0높이 층이라 본문을 밀지 않는다.
    const layer = root.createDiv({ cls: "ggai-topbar-layer" });
    const bar = layer.createDiv({ cls: "ggai-topbar" });
    // 창이 좁아 버튼이 다 안 들어가면 바가 옆으로 밀린다 — 마우스로는 끌어서 민다.
    attachMouseDragScroll(bar);
    for (const spec of this.specs()) {
      const el = bar.createEl("button", { cls: "clickable-icon" });
      setIcon(el, spec.icon);
      el.setAttr("aria-label", spec.label);
      this.finish(el, spec, true);
    }
  }

  private finish(el: HTMLElement, spec: TopBarButtonSpec, bindClick: boolean): void {
    if (spec.cls) el.addClass(spec.cls);
    if (spec.keepSelection) {
      // mousedown 의 기본 동작(포커스 이동)이 본문 선택을 지우지 않게 막는다.
      el.addEventListener("mousedown", (e) => e.preventDefault());
    }
    if (spec.longPress) attachLongPress(el, spec.longPress);
    else if (bindClick) el.addEventListener("click", () => spec.onClick?.());
    this.els.set(spec.id, el);
  }
}

/** 상단 버튼 비활성 — 버튼이면 disabled, 아니면(옛 뷰 헤더 액션) 클래스로 막는다. */
export function setTopBarButtonDisabled(
  el: HTMLElement | null,
  disabled: boolean
): void {
  if (!el) return;
  if (el instanceof HTMLButtonElement) el.disabled = disabled;
  else el.toggleClass("ggai-action-disabled", disabled);
}

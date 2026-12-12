/**
 * 세션창 하단 막대의 아랫줄 — 소설·챗 세션창이 함께 쓴다 (하단 막대 스펙.md).
 *
 *  - 평소: 순서의 앞 다섯 개(왼쪽 셋 + 펼치기 + 오른쪽 둘)만 보인다.
 *  - 펼치면: 전부가 옆으로 미는 한 줄이 되고, 펼치기는 줄 맨 끝의 닫기가 된다.
 *  - 폴더: 누르면 그 자리 위에 잠깐 뜨는 패널(아이콘 그리드).
 *  - 펼치기·닫기를 꾹 누르면 편집 패널(`session-bar-editor.ts`).
 *
 * 구성(순서·폴더·펼침)은 플러그인 설정 `sessionBar` 한 곳에 저장한다. 계산은
 * `util/session-bar-layout.ts` 의 순수 함수가 맡고, 여기는 화면만 그린다.
 * 버튼이 무엇을 하는지는 뷰가 `BarButtonSpec` 으로 넘긴다 — 뷰별로 줄을 따로 만들지 않는다.
 */

import { Notice, setIcon } from "obsidian";
import type StellaEnginePlugin from "../main";
import { attachLongPress } from "../util/long-press";
import {
  BAR_AUTHOR_NOTE,
  BAR_PINNED_COUNT,
  BAR_PINNED_LEFT,
  isBarFolder,
  normalizeBarLayout,
  visibleBarEntries,
  type SessionBarEntry,
  type SessionBarFolder,
  type SessionBarLayout,
} from "../util/session-bar-layout";
import { openAuthorNoteQuickInput } from "./session-command-bar";
import { SessionBarEditor } from "./session-bar-editor";

/** 아랫줄 구성이 바뀌었을 때 store 가 내는 신호 — 열린 세션창이 줄을 다시 그린다. */
export const SESSION_BAR_CHANGED = "session-bar-changed";

/** 아랫줄 버튼 하나. 뷰가 만들어 넘긴다. */
export interface BarButtonSpec {
  id: string;
  /** lucide 아이콘 이름. */
  icon: string;
  /** 짧은 이름 — 툴팁 기본값, 폴더 패널·편집 패널의 이름. */
  label: string;
  /** 버튼에 더 붙일 클래스(상태 표시 CSS 용). */
  cls?: string;
  onTap: () => void;
  onLongPress?: () => void;
  /** 비활성·켜짐 표시·툴팁을 지금 상태로 맞춘다. 막대의 버튼과 폴더 패널의 버튼 둘 다에 불린다. */
  sync?: (btn: HTMLButtonElement) => void;
}

export interface SessionBottomBarHost {
  /** 이 화면에서 지금 쓸 수 있는 버튼 전부(꺼진 확장의 버튼은 빼고). */
  buttons(): BarButtonSpec[];
}

export function readBarLayout(plugin: StellaEnginePlugin): SessionBarLayout {
  return normalizeBarLayout(plugin.data.sessionBar);
}

/** 구성을 저장하고 열린 세션창에 알린다. 메모리는 바로 바뀌고, 디스크 저장 실패는 알림으로 알린다. */
export function commitBarLayout(plugin: StellaEnginePlugin, layout: SessionBarLayout): void {
  void saveBarLayout(plugin, layout);
  plugin.store.trigger(SESSION_BAR_CHANGED);
}

function saveBarLayout(plugin: StellaEnginePlugin, layout: SessionBarLayout): Promise<void> {
  return plugin.savePluginData({ sessionBar: layout }).catch((err) => {
    console.warn("[GGAI Stella] 버튼 줄 구성 저장 실패:", err);
    new Notice("버튼 줄 구성을 저장하지 못했습니다.");
  });
}

/** 작가노트 빠른 입력 — 소설·챗 공통 기본 버튼. */
export function authorNoteBarButton(
  plugin: StellaEnginePlugin,
  sessionFile: () => string | null
): BarButtonSpec {
  return {
    id: BAR_AUTHOR_NOTE,
    icon: "notebook-pen",
    label: "작가노트",
    onTap: () => {
      const file = sessionFile();
      if (file) openAuthorNoteQuickInput(plugin, file);
    },
  };
}

/** 켜진 확장이 등록한 세션 조작(`sessionActions`) — 넣을 수 있는 버튼이 된다. */
export function extensionBarButtons(
  plugin: StellaEnginePlugin,
  sessionFile: () => string | null
): BarButtonSpec[] {
  return plugin.extensions.listSessionActions().map((action) => ({
    id: action.id,
    icon: action.icon ?? "puzzle",
    label: action.title,
    onTap: () => {
      const file = sessionFile();
      if (!file) return;
      void Promise.resolve()
        .then(() => action.run({ plugin, sessionFile: file }))
        .catch((err) => {
          console.warn(`[GGAI Stella] 확장 조작 실패 (${action.id}):`, err);
          new Notice(`확장 조작 실패: ${action.title}`);
        });
    },
  }));
}

interface RowItem {
  entry: SessionBarEntry;
  el: HTMLButtonElement;
  spec: BarButtonSpec | null;
}

interface OpenTray {
  folderId: string;
  el: HTMLElement;
  buttons: { el: HTMLButtonElement; spec: BarButtonSpec }[];
  close(): void;
}

/** 마우스로 줄을 끌 때 이만큼 넘게 움직이면 누르기가 아니라 밀기다. */
const DRAG_CLICK_SLOP_PX = 5;

export class SessionBottomBar {
  private row: HTMLElement;
  private spacer: HTMLElement;
  private toggleBtn: HTMLButtonElement;
  private items: RowItem[] = [];
  private specs = new Map<string, BarButtonSpec>();
  private open = false;
  private tray: OpenTray | null = null;
  private editor: SessionBarEditor | null = null;
  private destroyed = false;

  /**
   * @param container 막대 전체(윗줄 포함). 펼침 상태 클래스 `is-bar-open` 이 여기에 붙는다
   *                  (소설의 이어쓰기 버튼이 이 클래스로 자리를 옮긴다).
   */
  constructor(
    private plugin: StellaEnginePlugin,
    private container: HTMLElement,
    private host: SessionBottomBarHost
  ) {
    this.row = container.createDiv({ cls: "ggai-bar-row" });
    this.spacer = createDiv({ cls: "ggai-bar-spacer" });
    this.toggleBtn = createEl("button", {
      cls: "ggai-btn ggai-icon-btn ggai-bar-btn ggai-bar-toggle",
    });
    this.toggleBtn.setAttr("data-tooltip-position", "top");
    attachLongPress(this.toggleBtn, {
      onTap: () => this.setOpen(!this.open),
      onLongPress: () => this.openEditor(),
    });
    this.row.addEventListener("scroll", () => this.closeTray(), { passive: true });
    this.installMouseDragScroll();
    this.render();
  }

  /** 구성·쓸 수 있는 버튼이 바뀌었을 때 줄을 다시 그린다. 가로로 밀어 둔 위치는 지킨다. */
  render(): void {
    if (this.destroyed) return;
    this.closeTray();
    const layout = readBarLayout(this.plugin);
    this.open = layout.open === true;
    this.specs = new Map(this.host.buttons().map((spec) => [spec.id, spec]));
    const scrollLeft = this.row.scrollLeft;
    this.items = visibleBarEntries(layout, new Set(this.specs.keys())).map((entry) =>
      isBarFolder(entry)
        ? { entry, el: this.makeFolderButton(entry), spec: null }
        : { entry, el: this.makeButton(this.specs.get(entry)!), spec: this.specs.get(entry)! }
    );
    this.arrange();
    this.row.scrollLeft = scrollLeft;
    this.sync();
    this.editor?.refresh();
  }

  /** 상태(비활성·켜짐 표시·툴팁)만 다시 맞춘다 — 뷰의 `updateToolbar` 가 부른다. */
  sync(): void {
    for (const item of this.items) item.spec?.sync?.(item.el);
    for (const item of this.tray?.buttons ?? []) item.spec.sync?.(item.el);
  }

  destroy(): void {
    this.destroyed = true;
    this.closeTray();
    this.editor?.close();
    this.editor = null;
  }

  private makeButton(spec: BarButtonSpec): HTMLButtonElement {
    const btn = createEl("button", {
      cls: "ggai-btn ggai-icon-btn ggai-bar-btn" + (spec.cls ? " " + spec.cls : ""),
    });
    setIcon(btn, spec.icon);
    btn.setAttr("aria-label", spec.label);
    btn.setAttr("data-tooltip-position", "top");
    if (spec.onLongPress) {
      attachLongPress(btn, { onTap: spec.onTap, onLongPress: spec.onLongPress });
    } else {
      btn.addEventListener("click", () => spec.onTap());
    }
    return btn;
  }

  private makeFolderButton(folder: SessionBarFolder): HTMLButtonElement {
    const btn = createEl("button", {
      cls: "ggai-btn ggai-icon-btn ggai-bar-btn ggai-bar-folder",
    });
    setIcon(btn, folder.icon);
    btn.setAttr("aria-label", `폴더: ${folder.name}`);
    btn.setAttr("data-tooltip-position", "top");
    btn.addEventListener("click", () => this.toggleTray(folder, btn));
    return btn;
  }

  /**
   * 줄의 자리를 지금 펼침 상태에 맞춘다.
   * 평소: [앞 셋] [빈칸] [펼치기] [넷째·다섯째] — 나머지는 숨김.
   * 펼침: [전부] [빈칸] [닫기].
   */
  private arrange(animate = false): void {
    const before = animate ? this.items.map((item) => item.el.getBoundingClientRect()) : [];
    const els = this.items.map((item) => item.el);
    this.items.forEach((item, i) =>
      item.el.toggleClass("is-bar-extra", !this.open && i >= BAR_PINNED_COUNT)
    );
    const order = this.open
      ? [...els, this.spacer, this.toggleBtn]
      : [...els.slice(0, BAR_PINNED_LEFT), this.spacer, this.toggleBtn, ...els.slice(BAR_PINNED_LEFT)];
    this.row.replaceChildren(...order);
    this.container.toggleClass("is-bar-open", this.open);
    this.toggleBtn.empty();
    setIcon(this.toggleBtn, this.open ? "x" : "puzzle");
    this.toggleBtn.setAttr(
      "aria-label",
      this.open ? "버튼 줄 닫기 (꾹: 버튼 줄 편집)" : "버튼 줄 펼치기 (꾹: 버튼 줄 편집)"
    );
    this.toggleBtn.setAttr("aria-pressed", String(this.open));
    if (animate) this.slideFrom(before);
  }

  /** 자리가 바뀐 버튼을 옛 자리에서 새 자리로 미끄러뜨린다(움직임 줄이기 설정이면 생략). */
  private slideFrom(before: DOMRect[]): void {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const moved: HTMLElement[] = [];
    this.items.forEach((item, i) => {
      const from = before[i];
      if (!from || !from.width) return;
      const dx = from.left - item.el.getBoundingClientRect().left;
      if (!dx) return;
      item.el.style.transition = "none";
      item.el.style.transform = `translateX(${Math.round(dx)}px)`;
      moved.push(item.el);
    });
    if (!moved.length) return;
    void this.row.offsetWidth; // 옛 자리를 한 번 그리게 한 뒤 풀어 준다.
    for (const el of moved) {
      el.style.transition = "transform 0.3s ease";
      el.style.transform = "";
      el.addEventListener(
        "transitionend",
        () => {
          el.style.transition = "";
        },
        { once: true }
      );
    }
  }

  private setOpen(open: boolean): void {
    if (this.open === open) return;
    this.closeTray();
    this.open = open;
    this.row.scrollLeft = 0;
    this.arrange(true);
    // 펼침 상태는 QR 바와 같이 전역으로 기억한다. 다른 세션창은 다음에 그릴 때 따라온다.
    void saveBarLayout(this.plugin, { ...readBarLayout(this.plugin), open });
  }

  private openEditor(): void {
    if (this.editor?.isOpen()) return;
    this.setOpen(true);
    this.editor = new SessionBarEditor(this.plugin, this.container, () => [...this.specs.values()]);
    this.editor.open();
  }

  // ── 폴더 패널 ─────────────────────────────────────────────

  private toggleTray(folder: SessionBarFolder, anchor: HTMLElement): void {
    if (this.tray?.folderId === folder.folder) {
      this.closeTray();
      return;
    }
    this.closeTray();
    const doc = anchor.ownerDocument;
    const pop = doc.body.createDiv({ cls: "ggai-ext-tray ggai-bar-tray" });
    const grid = pop.createDiv({ cls: "ggai-ext-tray-grid" });
    const buttons: OpenTray["buttons"] = [];
    for (const id of folder.items) {
      const spec = this.specs.get(id);
      if (!spec) continue;
      const item = grid.createEl("button", {
        cls: "ggai-ext-tray-item" + (spec.cls ? " " + spec.cls : ""),
      });
      const icon = item.createDiv({ cls: "ggai-ext-tray-icon" });
      setIcon(icon, spec.icon);
      item.createDiv({ cls: "ggai-ext-tray-label", text: spec.label });
      item.setAttr("aria-label", spec.label);
      item.setAttr("data-tooltip-position", "top");
      const tap = () => {
        this.closeTray();
        spec.onTap();
      };
      if (spec.onLongPress) {
        // 꾹 누르기(자동 켜기/끄기 등)는 패널을 닫지 않는다 — 바뀐 표시를 바로 본다.
        attachLongPress(item, { onTap: tap, onLongPress: spec.onLongPress });
      } else {
        item.addEventListener("click", tap);
      }
      buttons.push({ el: item, spec });
    }

    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node;
      if (!pop.contains(target) && !anchor.contains(target)) this.closeTray();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") this.closeTray();
    };
    const timer = window.setTimeout(() => {
      doc.addEventListener("pointerdown", onPointerDown, true);
      doc.addEventListener("keydown", onKeyDown, true);
    }, 0);
    this.tray = {
      folderId: folder.folder,
      el: pop,
      buttons,
      close: () => {
        window.clearTimeout(timer);
        doc.removeEventListener("pointerdown", onPointerDown, true);
        doc.removeEventListener("keydown", onKeyDown, true);
        pop.remove();
      },
    };
    for (const item of buttons) item.spec.sync?.(item.el);

    // 누른 폴더 바로 위에 띄우고 화면 밖으로 나가지 않게 한다.
    const margin = 8;
    const a = anchor.getBoundingClientRect();
    const rect = pop.getBoundingClientRect();
    const left = a.left + a.width / 2 - rect.width / 2;
    pop.style.left = `${Math.round(
      Math.max(margin, Math.min(left, window.innerWidth - rect.width - margin))
    )}px`;
    pop.style.top = `${Math.round(Math.max(margin, a.top - rect.height - 6))}px`;
    anchor.addClass("is-tray-open");
  }

  private closeTray(): void {
    if (!this.tray) return;
    this.tray.close();
    this.tray = null;
    for (const item of this.items) item.el.removeClass("is-tray-open");
  }

  // ── PC: 펼친 줄을 마우스로 끌어서 민다 ─────────────────────

  private installMouseDragScroll(): void {
    let drag: { x: number; left: number; moved: boolean } | null = null;
    let swallowClick = false;
    this.row.addEventListener("pointerdown", (ev) => {
      swallowClick = false;
      if (ev.pointerType !== "mouse" || ev.button !== 0 || !this.open) return;
      drag = { x: ev.clientX, left: this.row.scrollLeft, moved: false };
    });
    this.row.addEventListener("pointermove", (ev) => {
      if (!drag) return;
      const dx = ev.clientX - drag.x;
      if (Math.abs(dx) > DRAG_CLICK_SLOP_PX) drag.moved = true;
      if (drag.moved) this.row.scrollLeft = drag.left - dx;
    });
    const end = () => {
      if (drag?.moved) swallowClick = true;
      drag = null;
    };
    this.row.addEventListener("pointerup", end);
    this.row.addEventListener("pointerleave", end);
    this.row.addEventListener("pointercancel", end);
    // 끌고 난 뒤 손을 뗀 자리의 버튼이 눌리지 않게 한다.
    this.row.addEventListener(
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
}

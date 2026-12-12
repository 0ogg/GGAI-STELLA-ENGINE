/**
 * 하단 막대 버튼 줄 편집 패널 — 펼치기·닫기를 꾹 누르면 막대 바로 위에 뜬다 (하단 막대 스펙.md).
 *
 * 순서 바꾸기(손잡이를 끌어서, 폴더 위에 놓으면 폴더 안으로), 빼기, 넣기, 폴더 만들기,
 * 폴더 이름·아이콘 바꾸기를 한곳에서 한다. 바꿀 때마다 바로 저장되고 열린 세션창의 줄이 따라온다.
 *
 * 이 화면에서 쓸 수 없는 버튼(다른 화면 전용, 꺼진 확장)은 목록에 보이지 않지만 구성에서 지우지 않는다.
 */

import { setIcon } from "obsidian";
import type StellaEnginePlugin from "../main";
import {
  BAR_PINNED_COUNT,
  FOLDER_ICONS,
  addBarButton,
  addBarFolder,
  barPool,
  findBarEntry,
  isBarFolder,
  moveBarEntry,
  patchBarFolder,
  removeBarEntry,
  visibleBarEntries,
  type SessionBarFolder,
  type SessionBarLayout,
} from "../util/session-bar-layout";
import { EditGuard } from "./edit-guard";
import { commitBarLayout, readBarLayout, type BarButtonSpec } from "./session-bottom-bar";

interface EditorRow {
  el: HTMLElement;
  id: string;
  /** null = 막대 줄, 아니면 그 폴더 안. */
  parent: string | null;
  isFolder: boolean;
}

/** 놓을 자리. beforeId 가 null 이면 그 목록의 끝. */
interface DropSlot {
  parent: string | null;
  beforeId: string | null;
  /** 폴더 줄 위에 놓음(폴더 안 끝에 넣기) — 선 대신 그 폴더 줄을 강조한다. */
  into?: boolean;
}

export class SessionBarEditor {
  private el: HTMLElement | null = null;
  private listEl: HTMLElement | null = null;
  private poolEl: HTMLElement | null = null;
  private poolBtn: HTMLButtonElement | null = null;
  private lineEl: HTMLElement | null = null;
  private rows: EditorRow[] = [];
  private collapsed = new Set<string>();
  private iconPickerFor: string | null = null;
  private poolOpen = false;
  private dragging = false;
  private pendingRefresh = false;
  private guard = new EditGuard();
  private cleanup: (() => void)[] = [];

  constructor(
    private plugin: StellaEnginePlugin,
    /** 막대 전체 — 패널을 이 바로 위에 붙인다. */
    private anchor: HTMLElement,
    /** 이 화면에서 지금 쓸 수 있는 버튼. */
    private specs: () => BarButtonSpec[]
  ) {}

  isOpen(): boolean {
    return this.el != null;
  }

  open(): void {
    if (this.el) return;
    const doc = this.anchor.ownerDocument;
    const el = doc.body.createDiv({ cls: "ggai-bar-editor" });
    this.el = el;

    const head = el.createDiv({ cls: "ggai-bar-editor-head" });
    head.createSpan({ cls: "ggai-bar-editor-title", text: "버튼 줄 편집" });
    const closeBtn = head.createEl("button", {
      cls: "clickable-icon",
      attr: { "aria-label": "닫기" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => this.close());

    el.createDiv({
      cls: "ggai-bar-editor-hint",
      text: "손잡이를 끌어 순서를 바꿉니다. 폴더 위에 놓으면 폴더에 들어갑니다.",
    });

    this.listEl = el.createDiv({ cls: "ggai-bar-editor-list" });
    this.guard.attach(this.listEl);
    this.listEl.addEventListener("focusout", () => {
      // 이름을 고치는 동안 미뤄 둔 갱신을 입력이 끝난 뒤에 한다.
      window.setTimeout(() => {
        if (this.pendingRefresh) this.refresh();
      }, 0);
    });

    const foot = el.createDiv({ cls: "ggai-bar-editor-foot" });
    this.poolBtn = foot.createEl("button", { cls: "ggai-btn ggai-bar-editor-action" });
    this.poolBtn.addEventListener("click", () => {
      this.poolOpen = !this.poolOpen;
      this.renderPool();
    });
    const folderBtn = foot.createEl("button", { cls: "ggai-btn ggai-bar-editor-action" });
    setIcon(folderBtn.createSpan({ cls: "ggai-bar-editor-action-icon" }), "folder-plus");
    folderBtn.createSpan({ text: "폴더 만들기" });
    folderBtn.addEventListener("click", () =>
      this.apply((layout) => addBarFolder(layout, `folder:${Date.now().toString(36)}`))
    );
    this.poolEl = el.createDiv({ cls: "ggai-bar-editor-pool" });

    this.renderAll();
    this.place();

    const onPointerDown = (ev: PointerEvent) => {
      if (!el.contains(ev.target as Node)) this.close();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !this.dragging) this.close();
    };
    const onResize = () => this.place();
    // 여는 누르기가 곧바로 바깥 누르기로 잡혀 닫히지 않게 다음 틱에 단다.
    const timer = window.setTimeout(() => {
      doc.addEventListener("pointerdown", onPointerDown, true);
      doc.addEventListener("keydown", onKeyDown, true);
    }, 0);
    window.addEventListener("resize", onResize);
    this.cleanup.push(() => {
      window.clearTimeout(timer);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    });
  }

  close(): void {
    for (const fn of this.cleanup.splice(0)) fn();
    this.el?.remove();
    this.el = null;
    this.listEl = null;
    this.poolEl = null;
    this.poolBtn = null;
    this.lineEl = null;
    this.rows = [];
  }

  /** 밖에서 구성·쓸 수 있는 버튼이 바뀌었을 때. 끄는 중이거나 이름을 고치는 중이면 끝난 뒤로 미룬다. */
  refresh(): void {
    if (!this.el) return;
    if (this.dragging || this.guard.isEditing()) {
      this.pendingRefresh = true;
      return;
    }
    this.renderAll();
  }

  /** 막대가 사라졌으면(세션창을 닫음) 같이 닫고, 아니면 막대 바로 위에 붙인다. */
  private place(): void {
    const el = this.el;
    if (!el) return;
    if (!this.anchor.isConnected) {
      this.close();
      return;
    }
    const margin = 8;
    const a = this.anchor.getBoundingClientRect();
    const width = Math.min(380, a.width - margin * 2, window.innerWidth - margin * 2);
    el.style.width = `${Math.round(width)}px`;
    el.style.left = `${Math.round(a.left + (a.width - width) / 2)}px`;
    el.style.bottom = `${Math.round(window.innerHeight - a.top + 6)}px`;
    el.style.maxHeight = `${Math.round(Math.max(180, a.top - margin * 2))}px`;
  }

  private apply(change: (layout: SessionBarLayout) => SessionBarLayout): void {
    const before = readBarLayout(this.plugin);
    const after = change(before);
    if (after !== before) commitBarLayout(this.plugin, after);
    // 내가 누른 변경은 미루지 않고 바로 그린다(알림으로 오는 갱신은 입력 중이면 미뤄진다).
    this.renderAll();
  }

  private renderAll(): void {
    this.pendingRefresh = false;
    this.renderList();
    this.renderPool();
  }

  private specMap(): Map<string, BarButtonSpec> {
    return new Map(this.specs().map((spec) => [spec.id, spec]));
  }

  private renderList(): void {
    const list = this.listEl;
    if (!list) return;
    const scrollTop = list.scrollTop;
    list.empty();
    this.rows = [];
    this.lineEl = null;
    const specs = this.specMap();
    const layout = readBarLayout(this.plugin);
    // 평소에 보이는 것 = 실제로 그려지는 줄의 앞 다섯 개.
    const visible = visibleBarEntries(layout, new Set(specs.keys()));
    const pinned = new Set(
      visible.slice(0, BAR_PINNED_COUNT).map((entry) => (isBarFolder(entry) ? entry.folder : entry))
    );
    let pinnedShown = 0;
    let pinnedNoteDone = false;
    let shown = 0;

    for (const entry of layout.entries) {
      if (isBarFolder(entry)) {
        const items = entry.items.filter((id) => specs.has(id));
        const open = !this.collapsed.has(entry.folder);
        const row = this.addRow(list, { id: entry.folder, parent: null, isFolder: true });
        setIcon(row.createSpan({ cls: "ggai-bar-editor-icon" }), entry.icon);
        const name = row.createEl("input", {
          cls: "ggai-bar-editor-name-input",
          type: "text",
          attr: { "aria-label": "폴더 이름" },
        });
        name.value = entry.name;
        name.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" && !ev.isComposing) name.blur();
        });
        name.addEventListener("change", () =>
          this.apply((l) => patchBarFolder(l, entry.folder, { name: name.value }))
        );
        row.createSpan({ cls: "ggai-bar-editor-count", text: `${items.length}개` });
        const iconBtn = row.createEl("button", { cls: "ggai-bar-editor-chip", text: "아이콘" });
        iconBtn.addEventListener("click", () => {
          this.iconPickerFor = this.iconPickerFor === entry.folder ? null : entry.folder;
          this.renderList();
        });
        this.addRemoveButton(row, entry.folder, "폴더 없애기 (안의 버튼은 줄로 나옵니다)");
        const fold = row.createEl("button", {
          cls: "clickable-icon ggai-bar-editor-fold",
          attr: { "aria-label": open ? "접기" : "펼치기", "aria-expanded": String(open) },
        });
        setIcon(fold, open ? "chevron-down" : "chevron-right");
        fold.addEventListener("click", () => {
          if (open) this.collapsed.add(entry.folder);
          else this.collapsed.delete(entry.folder);
          this.renderList();
        });

        if (this.iconPickerFor === entry.folder) {
          const picker = list.createDiv({ cls: "ggai-bar-editor-icons" });
          for (const icon of FOLDER_ICONS) {
            const pick = picker.createEl("button", {
              cls: "clickable-icon" + (icon === entry.icon ? " is-active" : ""),
              attr: { "aria-label": icon },
            });
            setIcon(pick, icon);
            pick.addEventListener("click", () => {
              this.iconPickerFor = null;
              this.apply((l) => patchBarFolder(l, entry.folder, { icon }));
            });
          }
        }
        if (open) {
          for (const id of items) {
            const child = this.addRow(list, { id, parent: entry.folder, isFolder: false });
            this.fillButtonRow(child, specs.get(id)!);
          }
          if (!items.length) {
            list.createDiv({
              cls: "ggai-bar-editor-empty is-child",
              text: "비어 있음 — 버튼을 끌어다 이 폴더 위에 놓으세요",
            });
          }
        }
        // 그릴 버튼이 없는 폴더는 막대에 보이지 않으므로 평소에 보이는 개수에 세지 않는다.
        if (!items.length) continue;
      } else {
        const spec = specs.get(entry);
        if (!spec) continue;
        const row = this.addRow(list, { id: entry, parent: null, isFolder: false });
        this.fillButtonRow(row, spec);
      }
      shown++;
      const id = isBarFolder(entry) ? entry.folder : entry;
      if (pinned.has(id)) pinnedShown++;
      if (!pinnedNoteDone && pinnedShown === BAR_PINNED_COUNT && visible.length > BAR_PINNED_COUNT) {
        pinnedNoteDone = true;
        list.createDiv({ cls: "ggai-bar-editor-divider", text: "여기까지 평소에 보입니다" });
      }
    }
    if (!shown && !this.rows.length) {
      list.createDiv({ cls: "ggai-bar-editor-empty", text: "버튼이 없습니다. 아래에서 넣어 보세요." });
    }
    list.scrollTop = scrollTop;
  }

  private addRow(list: HTMLElement, info: Omit<EditorRow, "el">): HTMLElement {
    const row = list.createDiv({
      cls:
        "ggai-bar-editor-row" +
        (info.isFolder ? " is-folder" : "") +
        (info.parent ? " is-child" : ""),
    });
    const grip = row.createSpan({
      cls: "ggai-bar-editor-grip",
      attr: { "aria-label": "끌어서 옮기기" },
    });
    setIcon(grip, "grip-vertical");
    grip.addEventListener("pointerdown", (ev) => this.startDrag(ev, info.id, row, grip));
    this.rows.push({ el: row, ...info });
    return row;
  }

  private fillButtonRow(row: HTMLElement, spec: BarButtonSpec): void {
    setIcon(row.createSpan({ cls: "ggai-bar-editor-icon" }), spec.icon);
    row.createSpan({ cls: "ggai-bar-editor-name", text: spec.label });
    this.addRemoveButton(row, spec.id, "줄에서 빼기");
  }

  private addRemoveButton(row: HTMLElement, id: string, label: string): void {
    const btn = row.createEl("button", {
      cls: "clickable-icon ggai-bar-editor-remove",
      attr: { "aria-label": label },
    });
    setIcon(btn, "minus");
    btn.addEventListener("click", () => this.apply((l) => removeBarEntry(l, id)));
  }

  private renderPool(): void {
    const pool = this.poolEl;
    const btn = this.poolBtn;
    if (!pool || !btn) return;
    const specs = this.specs();
    const ids = barPool(readBarLayout(this.plugin), specs.map((spec) => spec.id));
    btn.empty();
    setIcon(btn.createSpan({ cls: "ggai-bar-editor-action-icon" }), "plus");
    btn.createSpan({ text: ids.length ? `버튼 넣기 (${ids.length})` : "버튼 넣기" });
    btn.setAttr("aria-expanded", String(this.poolOpen));
    pool.empty();
    pool.toggleClass("is-open", this.poolOpen);
    if (!this.poolOpen) return;
    if (!ids.length) {
      pool.createDiv({ cls: "ggai-bar-editor-empty", text: "넣을 수 있는 버튼이 없습니다." });
      return;
    }
    const byId = new Map(specs.map((spec) => [spec.id, spec]));
    for (const id of ids) {
      const spec = byId.get(id)!;
      const row = pool.createDiv({ cls: "ggai-bar-editor-row is-pool" });
      setIcon(row.createSpan({ cls: "ggai-bar-editor-icon" }), spec.icon);
      row.createSpan({ cls: "ggai-bar-editor-name", text: spec.label });
      const add = row.createEl("button", {
        cls: "clickable-icon ggai-bar-editor-add",
        attr: { "aria-label": "줄에 넣기" },
      });
      setIcon(add, "plus");
      add.addEventListener("click", () => this.apply((l) => addBarButton(l, id)));
    }
  }

  // ── 손잡이를 끌어서 옮기기 ─────────────────────────────────

  private startDrag(ev: PointerEvent, id: string, row: HTMLElement, grip: HTMLElement): void {
    const list = this.listEl;
    if (!list || this.dragging || (ev.pointerType === "mouse" && ev.button !== 0)) return;
    ev.preventDefault();
    this.dragging = true;
    const draggingFolder = this.rows.find((r) => r.id === id)?.isFolder === true;
    let slot: DropSlot | null = null;
    row.addClass("is-dragging");
    try {
      grip.setPointerCapture(ev.pointerId);
    } catch {
      /* 캡처가 안 되는 환경에서도 문서 리스너로 계속 따라간다 */
    }

    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== ev.pointerId) return;
      // 목록 위아래 끝에 가까우면 목록을 굴린다.
      const box = list.getBoundingClientRect();
      if (move.clientY < box.top + 24) list.scrollTop -= 8;
      else if (move.clientY > box.bottom - 24) list.scrollTop += 8;
      slot = this.slotAt(move.clientY, id, draggingFolder);
      this.showSlot(slot);
    };
    const finish = (commit: boolean) => {
      doc.removeEventListener("pointermove", onMove, true);
      doc.removeEventListener("pointerup", onUp, true);
      doc.removeEventListener("pointercancel", onCancel, true);
      this.dragging = false;
      const target = commit ? slot : null;
      if (!target) {
        this.renderAll();
        return;
      }
      this.apply((layout) => {
        const folder = layout.entries.find(
          (e): e is SessionBarFolder => isBarFolder(e) && e.folder === target.parent
        );
        if (target.parent != null && !folder) return layout;
        const end = folder ? folder.items.length : layout.entries.length;
        const index = target.beforeId ? findBarEntry(layout, target.beforeId)?.index ?? end : end;
        return moveBarEntry(layout, id, { parent: target.parent, index });
      });
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId === ev.pointerId) finish(true);
    };
    const onCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId === ev.pointerId) finish(false);
    };
    const doc = list.ownerDocument;
    doc.addEventListener("pointermove", onMove, true);
    doc.addEventListener("pointerup", onUp, true);
    doc.addEventListener("pointercancel", onCancel, true);
  }

  /**
   * 손가락 높이로 놓을 자리를 정한다. 줄의 위 절반 = 그 줄 앞. 폴더 줄은 가운데 절반이 "폴더 안으로".
   * 폴더는 폴더 안에 넣을 수 없으므로 폴더를 끌 때는 막대 줄의 자리만 본다.
   */
  private slotAt(y: number, draggedId: string, draggingFolder: boolean): DropSlot {
    for (const row of this.rows) {
      if (row.id === draggedId) continue;
      if (draggingFolder && row.parent != null) continue;
      if (row.parent === draggedId) continue;
      const rect = row.el.getBoundingClientRect();
      if (row.isFolder && !draggingFolder) {
        if (y < rect.top + rect.height * 0.25) return { parent: null, beforeId: row.id };
        if (y < rect.bottom - rect.height * 0.25) return { parent: row.id, beforeId: null, into: true };
        continue;
      }
      if (y < rect.top + rect.height / 2) return { parent: row.parent, beforeId: row.id };
    }
    return { parent: null, beforeId: null };
  }

  private showSlot(slot: DropSlot): void {
    const list = this.listEl;
    if (!list) return;
    for (const row of this.rows) row.el.toggleClass("is-drop-into", slot.into === true && row.id === slot.parent);
    if (!this.lineEl || !this.lineEl.isConnected) {
      this.lineEl = list.createDiv({ cls: "ggai-bar-editor-line" });
    }
    const line = this.lineEl;
    if (slot.into) {
      line.style.display = "none";
      return;
    }
    const listTop = list.getBoundingClientRect().top - list.scrollTop;
    let top: number;
    if (slot.beforeId) {
      const row = this.rows.find((r) => r.id === slot.beforeId);
      if (!row) return;
      top = row.el.getBoundingClientRect().top - listTop;
    } else {
      const last = this.rows[this.rows.length - 1];
      top = last ? last.el.getBoundingClientRect().bottom - listTop : 0;
    }
    line.style.display = "";
    line.style.top = `${Math.round(top) - 1}px`;
    line.toggleClass("is-child", slot.parent != null);
  }
}

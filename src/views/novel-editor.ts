import { ChangeSet, Compartment, EditorState, StateEffect, StateField, Text, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, keymap, ViewPlugin, WidgetType } from "@codemirror/view";
import { standardKeymap, insertNewline, moveLineUp, moveLineDown, copyLineUp, copyLineDown,
  selectLine, indentLess, indentMore, deleteLine, simplifySelection } from "@codemirror/commands";
import type { TextDiff } from "../util/session-diff";
import { planSessionRender } from "../session/render-plan";
import { inlineMarkdownClass, inlineMarkdownMatches } from "../util/markdown-inline";

export interface NovelMark { from: number; to: number; cls: string }
export interface NovelWidget { at: number; el: HTMLElement; replaceTo?: number }
// Prose Enter must not inherit code indentation or bracket expansion.
// Consume the key while read-only too, so the fallback keymap cannot edit.
const proseNewline = (view: EditorView): boolean => {
  if (!view.state.readOnly) insertNewline(view);
  return true;
};
const paint = StateEffect.define<DecorationSet>();
const streaming = StateEffect.define<number | null>();
const streamStart = StateField.define<number | null>({
  create: () => null,
  update(value, tr) { for (const effect of tr.effects) if (effect.is(streaming)) value = effect.value; return value; },
});
// Streaming syntax is painted only inside the viewport, not over every accumulated token.
const streamPaint = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.paint(view); }
  update(update: import("@codemirror/view").ViewUpdate) {
    if (update.docChanged || update.viewportChanged || update.startState.field(streamStart) !== update.state.field(streamStart)) this.decorations = this.paint(update.view);
  }
  paint(view: EditorView) {
    const start = view.state.field(streamStart);
    if (start == null) return Decoration.none;
    const ranges = [];
    for (const visible of view.visibleRanges) {
      const from = Math.max(start, visible.from), to = visible.to;
      if (from >= to) continue;
      ranges.push(Decoration.mark({ class: "ggai-span-ai" }).range(from, to));
      const text = view.state.sliceDoc(from, to);
      // 확정 본문과 같은 규칙(util/markdown-inline.ts).
      for (const m of inlineMarkdownMatches(text)) {
        const a = from + m.from, b = from + m.to, width = m.markerLength;
        ranges.push(Decoration.mark({ class: "ggai-md-marker" }).range(a, a + width));
        ranges.push(Decoration.mark({ class: inlineMarkdownClass(m.kind) }).range(a + width, b - width));
        ranges.push(Decoration.mark({ class: "ggai-md-marker" }).range(b - width, b));
      }
    }
    return Decoration.set(ranges, true);
  }
}, { decorations: value => value.decorations });
const decorations = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const effect of tr.effects) if (effect.is(paint)) value = effect.value;
    return value;
  },
  provide: field => [EditorView.decorations.from(field), EditorView.atomicRanges.of(view =>
    view.state.field(field).update({ filter: (_from, _to, value) => value.spec.assetReplacement === true }))],
});
/** 앞뒤 공통 줄 조각을 건너뛴 최소 변경. 렌더된 DOM 이 아니라 문서 모델끼리 비교한다. */
function changeBetween(old: Text, next: Text): ChangeSet {
  let from = 0, endOld = old.length, endNew = next.length;
  const a = old.iter(), b = next.iter();
  while (!a.next().done && !b.next().done && a.value === b.value) from += a.value.length;
  const x = old.iterRange(old.length, from), y = next.iterRange(next.length, from);
  while (!x.next().done && !y.next().done && x.value === y.value) { endOld -= x.value.length; endNew -= y.value.length; }
  endOld = Math.max(from, endOld); endNew = Math.max(from, endNew);
  return ChangeSet.of({ from, to: endOld, insert: next.slice(from, endNew) }, old.length);
}
/**
 * 편집 엔진은 블록 위젯의 테두리 상자 높이만 세로 좌표에 넣는다. 호스트가 준 엘리먼트를 그대로 꽂으면
 * 바깥 여백(margin)이나 줄 안 배치(inline-block)의 줄 높이가 좌표에서 빠져, 그 아래 모든 줄의 클릭이
 * 다른 줄로 밀린다. 그래서 항상 여백 없는 틀에 담는다 — 틀은 자식의 여백까지 자기 높이에 포함한다.
 * 같은 엘리먼트는 같은 틀을 다시 쓴다(위젯 DOM 이 떼였다 붙으며 이미지가 다시 로드되지 않게).
 */
const widgetFrames = new WeakMap<HTMLElement, HTMLElement>();
function widgetFrame(el: HTMLElement): HTMLElement {
  let frame = widgetFrames.get(el);
  if (!frame) {
    frame = el.ownerDocument.createElement("div");
    frame.className = "ggai-novel-widget";
    widgetFrames.set(el, frame);
  }
  if (el.parentNode !== frame) frame.replaceChildren(el);
  return frame;
}
class MediaWidget extends WidgetType {
  constructor(readonly el: HTMLElement) { super(); }
  eq(other: MediaWidget) { return this.el === other.el; }
  toDOM() { return widgetFrame(this.el); }
  ignoreEvent() { return true; }
}

/** The editor owns only a presentation document. Store commands still own persisted nodes. */
export class NovelEditor {
  readonly view: EditorView;
  private edits: ChangeSet;
  private baseline: Text;
  private writable = new Compartment();
  private highlights: NovelMark[] = [];
  private marks: NovelMark[] = [];
  private widgets = new Map<string, NovelWidget[]>();
  private widgetRenderState = new Map<string, Map<string, NovelWidget>>();
  private external = false;
  /**
   * 호스트가 마지막으로 기준값으로 준 문자열. accept() 뒤에는 편집기 문서가 기준이 되어
   * 호스트의 표시 기준(매크로 치환 등)과 다를 수 있으므로 null 로 둔다.
   */
  private source: string | null;
  constructor(parent: HTMLElement, text: string, changed: () => void) {
    this.source = text;
    this.baseline = Text.of(text.split("\n"));
    this.edits = ChangeSet.empty(text.length);
    this.view = new EditorView({ parent, state: EditorState.create({ doc: this.baseline, extensions: [
      decorations, streamStart, streamPaint, EditorView.lineWrapping,
      // Platform text editing comes from the engine; prose helpers are opt-in.
      // Do not import defaultKeymap: it also installs code-only commands.
      keymap.of([
        ...standardKeymap.filter(binding => binding.key !== "Enter"),
        { key: "Enter", run: proseNewline, shift: proseNewline },
        { key: "Alt-ArrowUp", run: moveLineUp },
        { key: "Alt-ArrowDown", run: moveLineDown },
        { key: "Shift-Alt-ArrowUp", run: copyLineUp },
        { key: "Shift-Alt-ArrowDown", run: copyLineDown },
        { key: "Alt-l", mac: "Ctrl-l", run: selectLine },
        { key: "Mod-[", run: indentLess },
        { key: "Mod-]", run: indentMore },
        { key: "Shift-Mod-k", run: deleteLine },
        { key: "Escape", run: simplifySelection },
      ]),
      this.writable.of(EditorState.readOnly.of(false)),
      EditorView.contentAttributes.of({ "aria-label": "소설 본문", spellcheck: "false" }),
      EditorView.theme({
        "&": { fontSize: "inherit", minHeight: "100%", backgroundColor: "transparent" },
        "&.cm-focused": { outline: "none" },
        ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overflow: "visible" },
        ".cm-content": { padding: "0", minHeight: "100%", caretColor: "var(--text-normal)" },
        ".cm-line": { padding: "0", textIndent: "var(--ggai-view-indent, 0em)", paddingBottom: "var(--ggai-view-para-gap, 0px)" },
        // 위젯 틀: 자식 여백이 밖으로 새지 않는 흐름 루트. 틀 자체에는 세로 여백을 주지 않는다.
        ".ggai-novel-widget": { display: "flow-root", margin: "0" },
      }),
      EditorView.updateListener.of(update => {
        if (update.docChanged) this.widgetRenderState.clear();
        if (update.docChanged && !this.external) {
          this.edits = this.edits.compose(update.changes);
          changed();
        }
      }),
    ] }) });
  }
  get content() { return this.view.contentDOM; }
  get dirty() { return !this.edits.empty; }
  get selection() { return this.view.state.selection.main; }
  get length() { return this.view.state.doc.length; }
  /** Only changed ranges are inspected, never DOM textContent or a full-document string diff. */
  pending(): TextDiff | null {
    if (this.edits.empty) return null;
    let from = Infinity, to = 0, newFrom = Infinity, newTo = 0;
    this.edits.iterChangedRanges((a, b, c, d) => { from = Math.min(from, a); to = Math.max(to, b); newFrom = Math.min(newFrom, c); newTo = Math.max(newTo, d); });
    const inserted = this.view.state.sliceDoc(newFrom, newTo);
    if (this.baseline.sliceString(from, to) === inserted) { this.edits = ChangeSet.empty(this.length); return null; }
    return { from, to, inserted };
  }
  accept() { this.baseline = this.view.state.doc; this.edits = ChangeSet.empty(this.length); this.source = null; }
  /** 편집기의 기준이 호스트가 준 이 문자열과 같은지. 초안 좌표를 해석하기 전에 확인한다. */
  hasBaseline(text: string) { return this.source === text; }
  /**
   * External updates are model-to-model; unchanged prefixes/suffixes stay connected.
   * 초안이 있으면 버리지도, 옛 기준에 남겨 두지도 않는다 — 외부 변경과 초안을 서로에 대해
   * 옮겨 초안을 새 기준 위에 다시 얹는다. 그래야 초안 좌표가 호스트의 새 기준과 맞는다.
   */
  setDocument(text: string) {
    const next = Text.of(text.split("\n"));
    if (this.dirty) { this.rebase(next); this.source = text; return; }
    const old = this.view.state.doc;
    if (old.eq(next)) {
      if (this.view.state.field(streamStart) != null) this.view.dispatch({ effects: streaming.of(null) });
      this.accept(); this.source = text; return;
    }
    this.external = true;
    try { this.view.dispatch({ changes: changeBetween(old, next), effects: streaming.of(null), annotations: Transaction.addToHistory.of(false) }); }
    finally { this.external = false; }
    this.accept(); this.source = text;
  }
  private rebase(next: Text) {
    if (this.baseline.eq(next)) return;
    const external = changeBetween(this.baseline, next);
    // a.map(b) 와 b.map(a, true) 는 같은 문서로 수렴한다. 같은 위치 삽입은 초안을 앞에 둔다.
    const onDraft = external.map(this.edits);
    const draftOnNext = this.edits.map(external, true);
    this.external = true;
    try { this.view.dispatch({ changes: onDraft, effects: streaming.of(null), annotations: Transaction.addToHistory.of(false) }); }
    finally { this.external = false; }
    this.baseline = next;
    this.edits = draftOnNext;
  }
  setTail(baseLength: number, text: string) {
    const old = this.view.state.doc.sliceString(baseLength);
    const from = text.startsWith(old) ? baseLength + old.length : baseLength;
    this.external = true;
    try { this.view.dispatch({ changes: { from, to: this.length, insert: text.slice(from - baseLength) }, effects: streaming.of(baseLength) }); }
    finally { this.external = false; }
  }
  setMarks(marks: NovelMark[]) { this.marks = marks; this.repaint(); }
  highlight(ranges: { from: number; to: number }[]) {
    this.highlights = ranges.map(range => ({ ...range, cls: "ggai-novel-removal" })); this.repaint();
  }
  setWidgets(group: string, widgets: NovelWidget[]) {
    const plan = planSessionRender(this.widgetRenderState.get(group) ?? new Map<string, NovelWidget>(),
      widgets.map((w, i) => ({ key: String(i), value: { at: w.at, el: w.el, replaceTo: w.replaceTo } })),
      (a, b) => a.at === b.at && a.el === b.el && a.replaceTo === b.replaceTo);
    if (this.widgetRenderState.has(group) && !plan.changed.size && !plan.removed.size) return;
    this.widgets.set(group, [...plan.snapshot.values()]);
    this.repaint();
    this.widgetRenderState.set(group, plan.snapshot);
  }
  private repaint() {
    // 호스트가 준 표시·위젯 위치는 기준(baseline) 좌표다. 아직 확정 안 된 입력이 있으면 그만큼 옮겨
    // 그린다 — 안 옮기면 글자 색·굵게가 밀리고, 에셋 치환 구간이 방금 친 글을 가리거나 지운다.
    const base = this.edits.length;
    const map = (pos: number, assoc: -1 | 1) => this.edits.mapPos(Math.max(0, Math.min(pos, base)), assoc);
    const ranges = [...this.marks, ...this.highlights].filter(m => m.to > m.from && m.to <= base)
      .map(m => ({ from: map(m.from, 1), to: map(m.to, -1), cls: m.cls }))
      .filter(m => m.to > m.from)
      .map(m => Decoration.mark({ class: m.cls }).range(m.from, m.to));
    for (const widgets of this.widgets.values()) for (const widget of widgets) {
      const at = map(widget.at, -1);
      const replaceTo = widget.replaceTo != null && widget.replaceTo <= base ? map(widget.replaceTo, -1) : null;
      // 치환 구간 안에서 글이 고쳐지면(구간이 원래 길이가 아니면) 숨기지 않는다 — 친 글이 사라지지 않게.
      const intact = replaceTo != null && widget.replaceTo != null && replaceTo - map(widget.at, 1) === widget.replaceTo - widget.at;
      if (replaceTo != null && replaceTo > at && intact) {
        ranges.push(Decoration.replace({ widget: new MediaWidget(widget.el), block: true,
          inclusive: false, assetReplacement: true }).range(at, replaceTo));
      } else {
        ranges.push(Decoration.widget({ widget: new MediaWidget(widget.el), block: true, side: -1 }).range(at));
      }
    }
    this.view.dispatch({ effects: paint.of(Decoration.set(ranges, true)) });
  }
  setEditable(value: boolean) { this.view.dispatch({ effects: this.writable.reconfigure(EditorState.readOnly.of(!value)) }); }
  offset(node: Node, offset: number) { return this.view.posAtDOM(node, offset); }
  point(x: number, y: number) { return this.view.posAtCoords({ x, y }, false); }
  rect(at: number): DOMRect | null {
    const rect = this.view.coordsAtPos(Math.max(0, Math.min(at, this.length)));
    return rect ? new DOMRect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top) : null;
  }
  dom(at: number) { return this.view.domAtPos(Math.max(0, Math.min(at, this.length))); }
  select(at: number) { this.view.dispatch({ selection: { anchor: Math.max(0, Math.min(at, this.length)) } }); }
  scroll(at: number) { this.view.dispatch({ effects: EditorView.scrollIntoView(Math.max(0, Math.min(at, this.length)), { y: "center" }) }); }
  destroy() { this.view.destroy(); this.widgets.clear(); this.widgetRenderState.clear(); }
}

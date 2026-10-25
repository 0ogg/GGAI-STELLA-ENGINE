import { ChangeSet, Compartment, EditorState, StateEffect, StateField, Text, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, keymap, ViewPlugin, WidgetType } from "@codemirror/view";
import { standardKeymap, insertNewline, moveLineUp, moveLineDown, copyLineUp, copyLineDown,
  selectLine, indentLess, indentMore, deleteLine, simplifySelection } from "@codemirror/commands";
import type { TextDiff } from "../util/session-diff";
import { planSessionRender } from "../session/render-plan";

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
      for (const match of text.matchAll(/\*\*((?:[^*]|\*(?!\*))+?)\*\*|__((?:[^_]|_(?!_))+?)__|\*([^*\n]+?)\*|_([^_\n]+?)_|`([^`\n]+?)`/g)) {
        const bold = match[0].startsWith("**") || match[0].startsWith("__"), width = bold ? 2 : 1;
        const a = from + match.index!, b = a + match[0].length;
        ranges.push(Decoration.mark({ class: "ggai-md-marker" }).range(a, a + width));
        ranges.push(Decoration.mark({ class: bold ? "ggai-md-bold" : match[0][0] === "`" ? "ggai-md-code" : "ggai-md-italic" }).range(a + width, b - width));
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
class MediaWidget extends WidgetType {
  constructor(readonly el: HTMLElement) { super(); }
  eq(other: MediaWidget) { return this.el === other.el; }
  toDOM() { return this.el; }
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
  constructor(parent: HTMLElement, text: string, changed: () => void) {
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
  accept() { this.baseline = this.view.state.doc; this.edits = ChangeSet.empty(this.length); }
  /** External updates are model-to-model; unchanged prefixes/suffixes stay connected. */
  setDocument(text: string) {
    if (this.dirty) return; // A rejected command must never discard the draft.
    const next = Text.of(text.split("\n")), old = this.view.state.doc;
    if (old.eq(next)) {
      if (this.view.state.field(streamStart) != null) this.view.dispatch({ effects: streaming.of(null) });
      this.accept(); return;
    }
    let from = 0, endOld = old.length, endNew = next.length;
    // Compare line chunks rather than reading or diffing rendered DOM.
    const a = old.iter(), b = next.iter();
    while (!a.next().done && !b.next().done && a.value === b.value) from += a.value.length;
    const x = old.iterRange(old.length, from), y = next.iterRange(next.length, from);
    while (!x.next().done && !y.next().done && x.value === y.value) { endOld -= x.value.length; endNew -= y.value.length; }
    this.external = true;
    try { this.view.dispatch({ changes: { from, to: endOld, insert: next.slice(from, endNew) }, effects: streaming.of(null), annotations: Transaction.addToHistory.of(false) }); }
    finally { this.external = false; }
    this.accept();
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
    const ranges = [...this.marks, ...this.highlights].filter(m => m.to > m.from && m.to <= this.length)
      .map(m => Decoration.mark({ class: m.cls }).range(m.from, m.to));
    for (const widgets of this.widgets.values()) for (const widget of widgets) {
      const at = Math.max(0, Math.min(widget.at, this.length));
      if (widget.replaceTo != null && widget.replaceTo > at && widget.replaceTo <= this.length) {
        ranges.push(Decoration.replace({ widget: new MediaWidget(widget.el), block: true,
          inclusive: false, assetReplacement: true }).range(at, widget.replaceTo));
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

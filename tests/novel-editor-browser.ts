import { NovelEditor } from "../src/views/novel-editor";
import { keymap } from "@codemirror/view";

const assert = (ok: unknown, message: string) => { if (!ok) throw new Error("novel editor: " + message); };
const frame = () => new Promise(resolve => setTimeout(resolve, 80));
export async function testNovelEditor() {
  const host = document.createElement("div");
  host.style.cssText = "height:360px;width:640px;overflow:auto;position:relative;font:16px/1.75 sans-serif";
  document.body.append(host);
  const text = Array.from({ length: 30000 }, (_, i) => `${i}: 긴 소설의 본문입니다. A long story paragraph. 😀`).join("\n");
  let calls = 0;
  const editor = new NovelEditor(host, text, () => calls++);
  await frame();
  assert(host.querySelectorAll(".cm-line").length < 200, "30k paragraphs must not become 30k DOM lines");
  assert(editor.length === text.length, "virtualization preserves the complete document");
  editor.view.dispatch({ changes: { from: 4, to: 5, insert: "한글😀\n붙여넣기" } });
  const first = editor.pending()!;
  assert(first.from === 4 && first.to === 5 && first.inserted === "한글😀\n붙여넣기", "precise UTF-16 input transaction");
  const external = "external replacement";
  editor.setDocument(external);
  const rebased = editor.pending()!;
  const rebasedDoc = editor.view.state.doc.toString();
  assert(rebasedDoc.includes(first.inserted), "unaccepted draft survives external redraw");
  assert(external.slice(0, rebased.from) + rebased.inserted + external.slice(rebased.to) === rebasedDoc, "draft is rebased onto the new baseline, not left on the old one");
  assert(editor.hasBaseline(external), "editor reports the host baseline it now holds");
  editor.view.dispatch({ changes: { from: 5, to: 6, insert: "수정" } });
  const merged = editor.pending()!;
  assert(external.slice(0, merged.from) + merged.inserted + external.slice(merged.to) === editor.view.state.doc.toString(), "composed local edits reproduce the document");
  editor.accept(); assert(editor.pending() === null, "accepted command clears only committed draft");
  editor.setDocument(text); assert(editor.length === text.length && !editor.dirty, "clean editor adopts a long external document");
  editor.scroll(editor.length - 10); await frame();
  assert(host.scrollTop > 1000, "offscreen document position scrolls into view");
  assert(host.querySelectorAll(".cm-line").length < 250, "scroll keeps DOM bounded");
  editor.view.dispatch({ selection: { anchor: 0, head: editor.length } });
  assert(editor.selection.to === editor.length && editor.view.state.sliceDoc(editor.selection.from, editor.selection.to).length === editor.length, "whole-document selection includes unmounted text");
  editor.view.dispatch({ changes: { from: 0, to: editor.length, insert: "first\nsecond\nthird" }, selection: { anchor: 5 } });
  assert(editor.pending()?.to === text.length, "select-all replacement covers the full model");
  editor.accept(); editor.scroll(0); await frame();
  const widget = document.createElement("div"); widget.style.height = "35px"; widget.contentEditable = "false";
  widget.textContent = "media label must never become story text";
  editor.setWidgets("media", [{ at: 6, el: widget }]); await frame();
  assert(widget.isConnected, "media widget is mounted");
  const observer = new MutationObserver(() => {}); observer.observe(widget.parentNode!, { childList: true });
  editor.setWidgets("media", [{ at: 6, el: widget }]);
  const painted = editor.view.state;
  editor.setWidgets("media", [{ at: 6, el: widget }]);
  assert(editor.view.state === painted, "common render contract skips unchanged widget transactions");
  assert(observer.takeRecords().length === 0, "unchanged widget remains connected"); observer.disconnect();
  assert(editor.view.state.doc.toString() === "first\nsecond\nthird", "widget text never contaminates document");
  editor.setTail(editor.length, "\nstream");
  const base = "first\nsecond\nthird".length;
  editor.setTail(base, "\nstream continued");
  assert(editor.view.state.doc.toString() === "first\nsecond\nthird\nstream continued" && !editor.dirty, "stream is incremental and not a user edit");
  editor.setDocument("new branch\nlast");
  assert(editor.view.state.doc.toString() === "new branch\nlast", "branch replacement reaches model");
  editor.setDocument("new branch\nlast\n");
  editor.setDocument("new branch\nlast");
  assert(editor.view.state.doc.toString() === "new branch\nlast", "append and shrink retain exact newline semantics");
  editor.setWidgets("media", []);
  editor.setDocument("word ".repeat(40000)); await frame();
  assert(editor.length === 200000, "long unbroken paragraph survives");
  assert(host.textContent!.length < 50000, "long wrapped paragraph DOM is virtualized too");
  assert(calls === 3, "programmatic paint/stream must not become user commands");
  editor.setDocument("input test"); editor.view.focus(); editor.select(5);
  document.execCommand("insertText", false, "한글😀"); await frame();
  assert(editor.pending()?.inserted === "한글😀", "native browser editing reaches a precise change transaction");
  editor.accept();
  // 실제 사고 재현: 가운데에서 쓰는 중에 다른 곳(다른 탭 생성·동기화)이 본문 뒤에 글을 붙인다.
  // 초안은 그 자리에 남고, 새 기준으로 계산한 좌표가 그대로 저장 가능한 패치여야 한다.
  editor.setDocument("앞 문단\n뒤 문단"); editor.select(5);
  editor.view.dispatch({ changes: { from: 5, insert: "새 글" } });
  const grown = "앞 문단\n뒤 문단\n다른 탭이 붙인 문단";
  editor.setDocument(grown);
  const afterGrow = editor.pending()!;
  assert(editor.view.state.doc.toString() === "앞 문단\n새 글뒤 문단\n다른 탭이 붙인 문단", "external append and local typing both survive");
  assert(afterGrow.from === 5 && afterGrow.to === 5 && afterGrow.inserted === "새 글", "draft coordinates follow the new baseline");
  // 외부에서 초안 앞쪽 글이 지워져도 초안이 옛 좌표로 밀려 엉뚱한 곳에 들어가지 않는다.
  editor.setDocument("뒤 문단\n다른 탭이 붙인 문단");
  assert(editor.view.state.doc.toString() === "새 글뒤 문단\n다른 탭이 붙인 문단" && editor.pending()?.from === 0, "draft moves with an external deletion before it");
  editor.accept();
  editor.view.dispatch({ selection: { anchor: 0, head: editor.length } });
  const clipboard = new DataTransfer();
  editor.content.dispatchEvent(new ClipboardEvent("copy", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  assert(clipboard.getData("text/plain") === editor.view.state.doc.toString(), "copy serializes the model, not widget/viewport DOM");
  editor.setDocument("same");
  editor.view.dispatch({ changes: { from: 1, insert: "x" } });
  editor.view.dispatch({ changes: { from: 1, to: 2 } });
  assert(editor.pending() === null && !editor.dirty, "reverted input does not block future external updates");
  let seed = 81;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0);
  for (let i = 0; i < 100; i++) {
    const next = Array.from({ length: rnd() % 15 }, () => ["one", "", "한글😀", "repeat"][rnd() % 4]).join("\n");
    editor.setDocument(next);
    assert(editor.view.state.doc.toString() === next, "model synchronization parity " + i);
  }
  // Exercise the installed keymap through DOM events, not just the command helper.
  for (const shiftKey of [false, true]) {
    for (const sample of [
      { text: "  문장", at: 4, expected: "  문장\n" },
      { text: "()", at: 1, expected: "(\n)" },
      { text: "앞뒤", at: 1, expected: "앞\n뒤" },
    ]) {
      editor.accept(); editor.setDocument(sample.text); editor.select(sample.at); editor.view.focus();
      const key = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", shiftKey, bubbles: true, cancelable: true });
      editor.content.dispatchEvent(key);
      assert(key.defaultPrevented && editor.view.state.doc.toString() === sample.expected, "Enter inserts one literal newline without code indentation or bracket expansion");
      assert(editor.pending()?.inserted === "\n", "newline reaches normal pending edit path");
    }
  }
  editor.accept(); editor.setDocument("앞선택뒤");
  editor.view.dispatch({ selection: { anchor: 1, head: 3 } });
  editor.content.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  assert(editor.view.state.doc.toString() === "앞\n뒤", "Enter replaces only selected prose");
  editor.accept(); editor.setEditable(false);
  for (const shiftKey of [false, true]) editor.content.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", shiftKey, bubbles: true, cancelable: true }));
  assert(editor.view.state.doc.toString() === "앞\n뒤" && !editor.dirty, "Enter cannot mutate a read-only document");
  editor.setEditable(true); editor.accept(); editor.setDocument("첫줄\n둘째줄\n셋째줄"); editor.select(4); editor.view.focus();
  const press = (key: string, modifiers: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
    editor.content.dispatchEvent(event);
    return event;
  };
  press("ArrowUp", { altKey: true });
  assert(editor.view.state.doc.toString() === "둘째줄\n첫줄\n셋째줄", "prose line move remains available");
  press("ArrowDown", { altKey: true, shiftKey: true });
  assert(editor.view.state.doc.toString() === "둘째줄\n둘째줄\n첫줄\n셋째줄", "prose line copy remains available");
  editor.accept(); editor.setDocument("본문"); editor.select(1);
  const bindings = editor.view.state.facet(keymap).flat();
  for (const removed of ["Mod-Enter", "Alt-ArrowLeft", "Alt-ArrowRight", "Mod-Alt-ArrowUp", "Mod-Alt-ArrowDown",
    "Mod-i", "Mod-Alt-\\", "Shift-Mod-\\", "Mod-/", "Alt-A", "Ctrl-m"]) {
    assert(!bindings.some(binding => binding.key === removed), "code-only binding removed: " + removed);
  }
  for (const [key, modifiers] of [
    ["Enter", { ctrlKey: true }], ["i", { ctrlKey: true }], ["ArrowLeft", { altKey: true }],
    ["z", { ctrlKey: true }], ["y", { ctrlKey: true }],
  ] as [string, KeyboardEventInit][]) {
    const event = press(key, modifiers);
    assert(!event.defaultPrevented && editor.view.state.doc.toString() === "본문" && editor.selection.head === 1,
      "unbound keys and session Undo/Redo pass through without editor mutation: " + key);
  }
  press("a", { ctrlKey: true });
  assert(editor.selection.from === 0 && editor.selection.to === 2, "standard select-all retained");
  press("Escape");
  assert(editor.selection.empty, "selection escape retained");
  editor.accept(); editor.setDocument("앞\n{{img::photo.png}}\n뒤");
  const asset = document.createElement("div"); asset.style.height = "100px";
  const tagFrom = 2, tagTo = 20;
  editor.setWidgets("images", [{ at: tagFrom, replaceTo: tagTo, el: asset }]);
  await frame();
  assert(!editor.content.textContent?.includes("{{img::") && asset.isConnected, "asset replaces visible tag with an image widget");
  assert(editor.view.state.doc.toString() === "앞\n{{img::photo.png}}\n뒤" && !editor.dirty, "asset presentation preserves source and does not create edits");
  editor.select(tagFrom); press("ArrowRight");
  assert(editor.selection.head >= tagTo, "cursor skips hidden asset token atomically");
  editor.view.dispatch({ selection: { anchor: 0, head: editor.length } });
  const assetClipboard = new DataTransfer();
  editor.content.dispatchEvent(new ClipboardEvent("copy", { clipboardData: assetClipboard, bubbles: true, cancelable: true }));
  assert(assetClipboard.getData("text/plain") === editor.view.state.doc.toString(), "copy retains portable asset source tag");
  editor.setWidgets("images", []);
  assert(editor.content.textContent?.includes("{{img::photo.png}}"), "disabling replacement restores editable tag");
  await testClickTargets(editor, host);
  editor.destroy(); host.remove();
}

/**
 * 클릭한 줄에 커서가 놓여야 한다. 본문 사이 위젯(삽화·노트·화자 이름표·AI 시작 표시)은
 * 실제 제품 CSS 그대로 붙인다 — 위젯의 바깥 여백이나 줄 안 배치가 편집 엔진의 세로 좌표에서
 * 빠지면 그 아래 모든 줄의 클릭이 다른 줄로 밀린다.
 */
async function testClickTargets(editor: NovelEditor, host: HTMLElement) {
  const paragraphs = Array.from({ length: 12 }, (_, i) => `문단 ${i} — 클릭한 자리에 커서가 놓여야 합니다.`);
  editor.accept(); editor.setDocument(paragraphs.join("\n")); editor.accept();
  host.scrollTop = 0;
  const starts: number[] = []; let at = 0;
  for (const p of paragraphs) { starts.push(at); at += p.length + 1; }
  const make = (tag: string, cls: string, height = 0) => {
    const el = document.createElement(tag); el.className = cls; el.contentEditable = "false";
    if (height) { const fill = document.createElement("div"); fill.style.height = height + "px"; el.append(fill); }
    return el;
  };
  const marker = make("span", "ggai-ai-start-marker");
  const speaker = make("span", "ggai-speaker-label"); speaker.dataset.name = "화자";
  const widgets = [
    { at: starts[1], el: make("div", "ggai-inline-illustration", 40) },
    { at: starts[2], el: speaker },
    { at: starts[3], el: make("div", "ggai-note-block", 24) },
    { at: starts[4], el: marker },
    { at: starts[5], el: make("div", "ggai-session-images ggai-session-asset", 30) },
  ];
  editor.setWidgets("click", widgets);
  await frame(); await frame();
  assert(getComputedStyle(widgets[0].el).marginBottom !== "0px", "click test must run against the real widget styles");
  const view = editor.view, doc = view.state.doc, box = host.getBoundingClientRect();
  let checked = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (const lineEl of Array.from(host.querySelectorAll<HTMLElement>(".cm-line"))) {
      const rect = lineEl.getBoundingClientRect();
      const y = rect.top + Math.min(rect.height / 2, 10);
      if (y < box.top + 2 || y > box.bottom - 2) continue;
      const line = doc.lineAt(view.posAtDOM(lineEl, 0));
      const x = rect.left + 60;
      const hit = editor.point(x, y);
      assert(hit != null && hit >= line.from && hit <= line.to,
        `coordinate lookup lands on the clicked paragraph (line ${line.number}, got ${hit})`);
      const target = document.elementFromPoint(x, y) ?? lineEl;
      target.dispatchEvent(new MouseEvent("mousedown", { clientX: x, clientY: y, button: 0, detail: 1, bubbles: true, cancelable: true }));
      document.dispatchEvent(new MouseEvent("mouseup", { clientX: x, clientY: y, button: 0, detail: 1, bubbles: true }));
      const head = editor.selection.head;
      assert(head >= line.from && head <= line.to, `a real click puts the caret in the clicked paragraph (line ${line.number}, got ${head})`);
      checked++;
    }
    // 스크롤한 뒤에도(위젯이 화면 위로 지나간 뒤) 같은 줄이 잡혀야 한다.
    host.scrollTop = host.scrollHeight; await frame(); await frame();
  }
  assert(checked >= 8, "click test covered paragraphs below every widget kind: " + checked);
  // 삽화가 늦게 로드되거나 노트를 펼쳐 위젯 높이가 바뀐 직후의 첫 클릭도 맞아야 한다.
  host.scrollTop = 0; await frame(); await frame();
  const twoFrames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  editor.select(0); await twoFrames();
  (widgets[0].el.firstElementChild as HTMLElement).style.height = "150px";
  await twoFrames();
  const grownLine = Array.from(host.querySelectorAll<HTMLElement>(".cm-line"))
    .find(el => doc.lineAt(view.posAtDOM(el, 0)).number === 2)!;
  const grownRect = grownLine.getBoundingClientRect();
  const grownHit = editor.point(grownRect.left + 60, grownRect.top + 10);
  assert(grownHit != null && grownHit >= starts[1] && grownHit < starts[2],
    "a widget that changes height after mounting keeps clicks on the clicked paragraph, got " + grownHit);
  assert(!editor.dirty && view.state.doc.toString() === paragraphs.join("\n"), "clicking never edits the document");
  editor.setWidgets("click", []);
}

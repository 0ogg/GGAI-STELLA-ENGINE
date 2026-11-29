import { planSessionRender } from "../src/session/render-plan";
import { reconcileHelperRows } from "../src/util/helper-rows";
import { buildChatMessages } from "../src/util/chat-messages";
import { notesOfNode } from "../src/types/note";

const assert = (value: unknown, message: string) => { if (!value) throw new Error("Chat renderer: " + message); };
export async function testChatRenderer() {
  // Obsidian DOM conveniences only; reconciliation and the view methods are production code.
  const proto = HTMLElement.prototype as any;
  let created = 0;
  proto.createEl = function(tag: string, options: any = {}) {
    created++;
    const el = document.createElement(tag); if (options.cls) el.className = options.cls;
    if (options.text) el.textContent = options.text;
    for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, String(value));
    this.append(el); return el;
  };
  proto.createDiv = function(options: any = {}) { return this.createEl("div", options); };
  proto.createSpan = function(options: any = {}) { return this.createEl("span", options); };
  proto.setText = function(text: string) { this.textContent = text; };
  proto.setAttr = function(key: string, value: string) { this.setAttribute(key, value); };
  proto.addClass = function(cls: string) { this.classList.add(cls); };
  proto.hasClass = function(cls: string) { return this.classList.contains(cls); };
  proto.toggleClass = function(cls: string, enabled: boolean) { this.classList.toggle(cls, enabled); };
  const host = document.createElement("div"); document.body.append(host);
  host.style.cssText = "height:200px;width:600px;overflow:auto;position:relative";
  const style = document.createElement("style");
  style.textContent = ".ggai-chat-msg {min-height:55px} .ggai-chat-bubble {white-space:pre-wrap}";
  document.head.append(style);
  const session: any = { schemaVersion: 1, meta: { id: "s", rootId: "0", activeLeafId: "0" }, nodes: {} };
  function add(index: number) {
    const id = String(index);
    session.nodes[id] = { id, parent: index ? String(index - 1) : null, kind: index % 2 ? "user-write" : "ai-continue",
      createdAt: 1700000000000, patches: [{ op: "append", spans: [{ author: "ai", text: (index ? "\n\n" : "") + "message " + id }] }] };
    session.meta.activeLeafId = id;
  }
  for (let i = 0; i < 1000; i++) add(i);
  const view: any = (window as any).createChatRenderProbe({
    buildChatMessages, planSessionRender, reconcileHelperRows, notesOfNode,
    nodeSpeakerName: (meta: any, id: string) => meta?.[id]?.name ?? null,
    isNodeHidden: (meta: any, id: string) => !!meta?.[id]?.hidden,
    dayKeyOf: () => "day", formatDateDivider: () => "date",
    renderThumb() {}, setIcon() {},
    isImeComposing: () => false, runWhenImeIdle: (fn: () => void) => fn(),
    updateNoteWidgetEl: (el: HTMLElement, note: any) => { const body = el.querySelector<HTMLTextAreaElement>(".ggai-note-body"); if (body && body.value !== note.body) body.value = note.body; },
    createNoteWidgetEl: (note: any) => {
      const el = document.createElement("div"); el.className = "ggai-note-block"; el.dataset.noteId = note.id;
      el.innerHTML = '<div class="ggai-note-head"></div><span class="ggai-note-title"></span><textarea class="ggai-note-body"></textarea>';
      el.querySelector("textarea")!.value = note.body; return el;
    },
  });
  let built = 0, observed = 0;
  const flags = new Set<string>(["stella:character-assets"]);
  const translations = new Map<string, string>();
  Object.assign(view, {
    session, sessionFile: "one/session.json", messagesEl: host, messages: [], editing: null, generation: null,
    followTail: false, closed: false, translationViewActive: false, paraSelectMode: false, illustrating: false,
    notes: null, illustrations: null, nodeMeta: {}, characterAssetFolders: ["assets"], displayMacroCtx: { user: "User", char: "AI" },
    messageRenderState: new WeakMap(), noteWidgetPool: new Map(), helperRowSignatures: new WeakMap(), helperBubbleSources: new WeakMap(),
    helperRuntime: { sweep() {}, release() {} }, plugin: { isExtensionEnabled: (id: string) => flags.has(id), phone: { isPhoneInUse: () => false } },
    pressMenu: { attachContextMenu() {} }, isBubbleEditing: () => view.editingBlocked === true,
    isGroupChat: () => false, speakerDisplayOf: () => ({ name: "AI", colorIndex: 0 }),
    cancelStreamPaint() {}, renderTailControls() {}, updateToolbar() {}, mountHelperBubble() {}, helperMessages: () => [],
    bubbleDisplayText: (msg: any) => view.translationViewActive ? translations.get(msg.nodeId) ?? msg.text : msg.text,
    renderStaticBubble: (el: HTMLElement, text: string) => { built++; el.textContent = text; },
    renderMessageAttachments: (el: HTMLElement, id: string) => { el.dataset.attachments = JSON.stringify(session.nodes[id]?.attachments); },
    renderBubbleIllustrations: (el: HTMLElement, id: string) => { el.dataset.illustrations = JSON.stringify(view.illustrations?.nodes[id]); },
    renderMessageEditButtons: (el: HTMLElement) => { const button = document.createElement("button"); button.textContent = "edit"; el.append(button); },
    renderRewindBar: (el: HTMLElement) => { el.dataset.rewind = "true"; }, applyRewindDim() {},
    observeCharacterAssetSlots: () => { observed++; },
    restoreScrollTop: (el: HTMLElement, top: number) => { el.scrollTop = top; },
    scrollToBottom: () => { host.scrollTop = host.scrollHeight; },
    openBubbleEditor: (el: HTMLElement) => { el.contentEditable = "true"; el.textContent = "draft"; },
  });
  const row = (id: string) => host.querySelector<HTMLElement>('[data-node-id="' + id + '"]')!;
  const render = () => { built = 0; created = 0; view.renderMessages(); return built; };
  const original = JSON.stringify(session);
  assert(render() === 1000, "initial 1000 rows");
  assert(JSON.stringify(session) === original, "render never changes persisted data");
  const kept = row("20"), detail = document.createElement("details"); detail.open = true; kept.append(detail);
  const input = document.createElement("input"); input.value = "unsaved"; kept.append(input); input.focus();
  add(1000);
  assert(render() === 1, "append creates only one row");
  assert(created < 20, "append does not create a thousand placeholder DOM elements");
  assert(row("20") === kept && detail.open && document.activeElement === input && input.value === "unsaved", "identity, expanded content, focus and local state survive append");
  assert(render() === 0, "unchanged render has zero body factories");
  assert(created === 0, "unchanged rows and date dividers create no DOM");
  assert(observed >= 3, "retained asset slots are re-observed without Helper");
  session.nodes["7"].patches[0].spans[0].text = "\n\nedited";
  assert(render() === 1 && row("20") === kept, "in-place source updates invalidate one row");
  session.nodes["9"].attachments = [{ kind: "image", path: "assets/a.png", caption: "first" }];
  assert(render() === 1, "attachment changes invalidate one row");
  session.nodes["9"].attachments[0].caption = "changed";
  assert(render() === 1, "in-place caption changes cannot hide behind object identity");
  view.nodeMeta["12"] = { hidden: true, name: "Anon" };
  assert(render() === 1 && row("12").classList.contains("is-nosend"), "hidden and speaker metadata invalidate one row");
  view.illustrations = { nodes: { "14": { active: "v", variants: [{ id: "v", path: "a.png" }] } } };
  assert(render() === 1, "illustration variant change is local");
  view.notes = { notes: [{ id: "note", nodeId: "16", title: "title", body: "body" }] };
  assert(render() === 1, "note insertion is local");
  const note = row("16").querySelector<HTMLElement>(".ggai-note-block")!; note.classList.add("is-open");
  view.notes.notes[0].body = "updated";
  assert(render() === 1 && row("16").querySelector(".ggai-note-block") === note &&
    note.classList.contains("is-open") && note.querySelector("textarea")!.value === "updated", "same-ID note edits preserve expanded widget");
  view.notes = null; render();
  assert(!row("16").querySelector(".ggai-note-block"), "removed notes leave no stale pooled DOM");
  view.translationViewActive = true; render();
  translations.set("18", "번역 변경");
  assert(render() === 1 && row("18").textContent!.includes("번역 변경"), "translated text update is local");
  view.translationViewActive = false; render();
  view.editingBlocked = true; session.nodes["19"].patches[0].spans[0].text = "external";
  assert(render() === 0 && view.renderPending, "editing guard defers external paint");
  view.editingBlocked = false; assert(render() === 1, "deferred data paints after editing");
  host.scrollTop = 1600;
  const bounds = host.getBoundingClientRect();
  const reading = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 8)?.closest(".ggai-chat-msg");
  assert(reading, "reading anchor fixture");
  const before = reading!.getBoundingClientRect().top;
  session.nodes["0"].patches[0].spans[0].text = "expanded\n".repeat(30);
  render();
  assert(Math.abs(reading!.getBoundingClientRect().top - before) < 1, "height change above viewport preserves reading row offset");
  view.generation = { nodeId: "1000", accumulatedText: "stream" }; render();
  assert(view.streamBubbleEl?.isConnected, "stream target mounted");
  const stream = view.streamBubbleEl; render();
  assert(view.streamBubbleEl === stream, "unchanged generation reuses live target");
  view.generation.accumulatedText = "stream grows"; render();
  assert(view.streamBubbleEl.textContent === "stream grows", "changed stream target is refreshed");
  view.generation = null; render();
  const branchKept = row("20"); session.meta.activeLeafId = "49";
  assert(render() === 0 && row("20") === branchKept && view.messageRenderState.get(host).size === 50, "branch shrink prunes cache, retains prefix");
  view.sessionFile = "two/session.json"; assert(render() === 50 && row("20") !== branchKept, "session scope invalidates row inputs and live DOM");
  // Multiple append patches on a legacy node must not collide in the presentation plan.
  session.nodes["49"].patches.push({ op: "append", spans: [{ author: "ai", text: "\n\nlegacy second append" }] });
  render();
  assert(host.querySelectorAll('[data-node-id="49"]').length === 2, "repeated legacy node IDs get unique occurrence keys");
  session.nodes = {}; session.meta.activeLeafId = "missing"; render();
  assert(host.querySelector(".ggai-chat-empty") && view.messageRenderState.get(host).size === 0, "empty session releases row plan");
  host.remove(); style.remove();
}


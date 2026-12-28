import { projectTranslationDocument } from "../src/session/translation-document";
import { adoptTranslationBoundaryText } from "../src/views/translation-boundary";
import { openTranslationEdit, buildTranslationEditCommand, acceptTranslationEdits } from "../src/session/translation-editor";
import { prepareTranslationCommand, publishTranslationCommand, translationStamp } from "../src/session/translation-command";
import { createEmptySessionTranslations } from "../src/types/media";
import { tokenizeParagraphs, getActiveTranslation } from "../src/util/translate-paragraphs";

const assert = (ok: unknown, message: string) => { if (!ok) throw new Error("Translation editor: " + message); };
export async function testTranslationEditor() {
  (HTMLElement.prototype as any).empty = function() { this.replaceChildren(); };
  const root = document.createElement("div"); document.body.append(root);
  root.style.cssText = "height:260px;width:640px;overflow:auto;white-space:pre-wrap";
  const doc = createEmptySessionTranslations();
  let source = Array.from({length: 3000}, (_, i) => "문단 " + i).join("\n");
  let saves = 0, composing = false, deferred: (() => void) | null = null;
  const deps = { projectTranslationDocument, openTranslationEdit, buildTranslationEditCommand, acceptTranslationEdits, translationStamp,
    adoptTranslationBoundaryText, isImeComposing: () => composing,
    applyMacros: (text: string) => text, attachTapToEdit() {}, setEditAllowed(el: HTMLElement, value: boolean) { el.contentEditable = value ? "plaintext-only" : "false"; }, beginEdit: (el: HTMLElement) => el.focus({ preventScroll: true }),
    Notice: class {}, IDLE_COMMIT_MS: 1500 };
  const view: any = (window as any).createTranslationProbe(deps);
  Object.assign(view, { translationEl: root, session: { meta: { activeLeafId: "root" } }, sessionFile: "s", translations: doc, outputMode: "split-h",
    translationBlocks: [], translationEditEl: null, pendingDraftEl: null, pendingDraft: "", savedDraft: "", translationCommitTimer: null,
    displayMacroCtx: {}, translationRendering: false, getParagraphTokens: () => tokenizeParagraphs(source),
    plugin: { isExtensionEnabled: () => false },
    bidirectionalWriting: () => false, appendMarkdownRun: (el: HTMLElement, text: string) => { el.append(document.createTextNode(text)); },
    renderInlineWidgets() {}, renderAiStartMarkerTranslation() {}, updateViewToggleBtn() {}, isPendingDraftBlock: () => false,
    restoreMissingPendingDraft() {}, onTranslationDeleteKeydown() {}, onTranslationBeforeInput() {},
    schedulePendingConvert() {}, saveTranslationsSuppressed: async () => { saves++; },
    deferWhileComposing: (_key: string, run: () => void) => { if (!composing) return false; deferred = run; return true; },
    store: { requireTranslationCommand: (_file: string, data: any, command: any) => {
      const result = prepareTranslationCommand(data, command);
      if (!result.ok) throw new Error(result.reason);
      publishTranslationCommand(data, result); return result.value;
    } },
  });
  Object.defineProperty(view, "baselineText", { get: () => source });
  view.renderTranslationBlocks();
  const host = view.translationEditEl as HTMLElement, first = view.translationBlocks[0].el as HTMLElement;
  const middle = view.translationBlocks[100].el as HTMLElement;
  host.focus(); document.getSelection()!.collapse(middle.firstChild, 2);
  root.scrollTop = 1500;
  const keptTop = root.scrollTop;
  source += "\n끝 추가";
  const mutations = new MutationObserver(() => {}); mutations.observe(host, { childList: true });
  view.renderTranslationBlocks();
  const removed = mutations.takeRecords().flatMap(r => Array.from(r.removedNodes));
  assert(view.translationEditEl === host && first.isConnected && view.translationBlocks[0].el === first, "structural append keeps host and unchanged paragraph nodes");
  assert(!removed.includes(first) && !removed.includes(middle), "unchanged paragraphs never detach");
  assert(document.activeElement === host && document.getSelection()!.anchorNode === middle.firstChild, "focus/caret survives structural append");
  assert(root.scrollTop === keptTop, "reading scroll survives");
  middle.firstChild!.textContent = "직접 수정😀";
  document.getSelection()!.collapse(middle.firstChild, 4);
  host.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "😀" }));
  assert(view.translationBlocks[100].edit.text === "직접 수정😀", "input lives in shared edit buffer");
  view.flushTranslationEdits();
  const key = view.translationBlocks[100].hash;
  assert(getActiveTranslation(doc, key)?.text === "직접 수정😀" && saves === 1, "actual novel flush uses common command");
  middle.firstChild!.textContent = "local conflict";
  const external = prepareTranslationCommand(doc, { operations: [{ type: "record", input: { hash: key, source: view.translationBlocks[100].source, text: "외부 수정" } }] });
  if (!external.ok) throw Error("setup");
  publishTranslationCommand(doc, external);
  view.renderTranslationBlocks(); // same layout: dirty node must remain untouched
  assert(middle.textContent === "local conflict", "external repaint does not erase dirty text");
  let rejected = false; try { view.flushTranslationEdits(); } catch { rejected = true; }
  assert(rejected && middle.textContent === "local conflict" && getActiveTranslation(doc, key)?.text === "외부 수정", "conflict preserves both versions");
  // Copy local text elsewhere, then represent the clean accepted state for subsequent lifecycle tests.
  middle.textContent = view.translationBlocks[100].baseline;
  view.renderTranslationBlocks();
  composing = true; source += "\n조합 뒤 추가";
  const count = view.translationBlocks.length;
  view.renderTranslationBlocks();
  assert(view.translationBlocks.length === count && deferred, "IME defers structural work before touching DOM");
  composing = false; (deferred as (() => void) | null)?.();
  assert(view.translationBlocks.length === count + 1, "composition completion resumes latest model");
  mutations.disconnect();
  // Repeated legacy keys must not restore the second occurrence's caret to the first.
  source = "A\nB\nA\nB";
  view.renderTranslationBlocks();
  const repeated = view.translationBlocks[3].el;
  host.focus(); document.getSelection()!.collapse(repeated.firstChild, 1);
  view.renderTranslationBlocks({ force: true });
  assert(document.getSelection()!.anchorNode === repeated.firstChild, "repeated key keeps its own occurrence caret");
  // A click just after the last inline span can put the caret on the host.
  // Exercise Chromium's editing operation, not a synthetic span.textContent edit.
  source = "boundary first\nboundary last";
  view.renderTranslationBlocks();
  const tail = view.translationBlocks[1];
  const run = document.createElement("span"); run.textContent = tail.baseline;
  tail.el.replaceChildren(run); tail.el.style.position = "relative";
  host.focus(); document.getSelection()!.collapse(host, host.childNodes.length);
  document.execCommand("insertText", false, " [tail input]");
  view.flushTranslationEdits();
  assert(getActiveTranslation(doc, tail.hash)?.text === "boundary last [tail input]", "host-boundary input must persist in the adjacent paragraph");
  host.focus(); document.getSelection()!.collapse(host, host.childNodes.length);
  document.execCommand("insertHTML", false, " [pasted tail]");
  const pasted = host.lastChild!;
  const pastedOffset = document.getSelection()!.focusOffset;
  view.flushTranslationEdits();
  assert(getActiveTranslation(doc, tail.hash)?.text === "boundary last [tail input] [pasted tail]", "pasted host-boundary input must persist");
  assert(pasted.parentNode === tail.el && document.getSelection()!.focusNode === pasted && document.getSelection()!.focusOffset === pastedOffset, "adoption preserves pasted node and caret");
  view.renderTranslationBlocks({ force: true });
  assert(view.translationBlocks[1].el.textContent === "boundary last [tail input] [pasted tail]", "rebuild keeps committed boundary input");
  const ime = document.createTextNode("한글😀\n붙여넣기"); host.append(ime);
  composing = true;
  let imeBlocked = false; try { view.flushTranslationEdits(); } catch { imeBlocked = true; }
  assert(imeBlocked && ime.parentNode === host, "IME boundary nodes are not moved during composition");
  composing = false; view.flushTranslationEdits();
  assert(getActiveTranslation(doc, tail.hash)?.text?.endsWith("한글😀\n붙여넣기"), "composition completion captures multiline boundary text");
  const selectedTail = document.createTextNode("selected"); host.append(selectedTail);
  document.getSelection()!.setBaseAndExtent(host, host.childNodes.length, selectedTail, 0);
  view.flushTranslationEdits();
  assert(document.getSelection()!.toString() === "selected", "backward selection from a host boundary survives adoption");
  const before = document.createTextNode("머리 "); host.prepend(before);
  view.flushTranslationEdits();
  assert(getActiveTranslation(doc, view.translationBlocks[0].hash)?.text === "머리 boundary first", "leading boundary input belongs to following paragraph");
  const barrier = document.createElement("span"); barrier.contentEditable = "false"; host.append(barrier);
  const ambiguous = document.createTextNode("unowned"); host.append(ambiguous);
  const savedBefore = JSON.stringify(doc);
  let boundaryBlocked = false; try { view.flushTranslationEdits(); } catch { boundaryBlocked = true; }
  assert(boundaryBlocked && ambiguous.parentNode === host && JSON.stringify(doc) === savedBefore, "unknown boundary refuses save without discarding text or crossing widget");
  ambiguous.remove(); barrier.remove();
  const draftHost = document.createElement("div"), draft = document.createElement("span");
  draft.className = "ggai-tr-pending"; draft.textContent = "초고"; draftHost.append(draft, document.createTextNode(" 뒤"));
  adoptTranslationBoundaryText(draftHost, [draft], false);
  assert(draft.textContent === "초고 뒤", "pending draft tail retains its own ownership");
  source = "앞 {{img::photo_name.png}} 뒤\n{{img::missing.png}}";
  view.plugin.isExtensionEnabled = () => true;
  view.store.resolveCharacterAssetResource = (_folders: string[], name: string) => name === "photo_name.png" ? "image.png" : null;
  view.renderTranslationBlocks();
  const assetParagraph = view.translationBlocks[0].el as HTMLElement;
  assert(assetParagraph.textContent === view.translationBlocks[0].baseline && assetParagraph.querySelector(".ggai-rendered-asset-tag")?.textContent === "{{img::photo_name.png}}",
    "translation hides asset markup without changing its edit baseline");
  assert(getComputedStyle(assetParagraph.querySelector(".ggai-rendered-asset-tag")!).display === "none", "real CSS hides translated asset tag");
  assert(!view.translationBlocks[1].el.querySelector(".ggai-rendered-asset-tag"), "unresolved asset tag remains editable");
  const beforeAssetFlush = JSON.stringify(doc); view.flushTranslationEdits();
  assert(JSON.stringify(doc) === beforeAssetFlush, "asset presentation alone never writes a translation variant");
  view.plugin.isExtensionEnabled = () => false; view.renderTranslationBlocks();
  assert(!view.translationBlocks[0].el.querySelector(".ggai-rendered-asset-tag"), "disabling assets reveals tags without changing text");
  root.remove();
  const chat: any = (window as any).createChatTranslationProbe({ ...deps, tokenizeParagraphs });
  const bubble = document.createElement("div"); document.body.append(bubble);
  let reflections = 0;
  const savesBeforeChatEdit = saves;
  Object.assign(chat, { sessionFile: "s", session: view.session, translations: doc,
    store: { ...view.store, getSessionText: () => source, saveSessionTranslations: async () => { saves++; } },
    bidirectional: () => true, scheduleBidiReflect: () => reflections++ });
  chat.beginTranslationBubbleEdit(bubble, source, "");
  const editBlock = chat.trEdit.blocks[1];
  editBlock.el.textContent = "챗에서도 같은 편집";
  await chat.commitTranslationBubbleEdit();
  assert(getActiveTranslation(doc, editBlock.hash)?.text === "챗에서도 같은 편집" && saves === savesBeforeChatEdit + 1, "chat edit persists the linked translation immediately");
  assert(reflections === 0, "chat edits must not schedule automatic AI conversion");
  const sameKey = doc.pendingReflections?.[editBlock.hash];
  assert(sameKey?.ko === "챗에서도 같은 편집", "chat pending text matches novel command semantics");
  editBlock.el.textContent = "남겨둘 챗 입력";
  const stale = prepareTranslationCommand(doc, { operations: [{ type: "record", input: { hash: editBlock.hash, source: editBlock.source, text: "외부 챗 변경" } }] });
  if (stale.ok) publishTranslationCommand(doc, stale);
  let chatRejected = false;
  try { await chat.commitTranslationBubbleEdit(); } catch { chatRejected = true; }
  assert(chatRejected && editBlock.el.textContent === "남겨둘 챗 입력" && chat.trEdit, "chat conflict retains editor and local text");
  bubble.remove();
  // 실제 조합 입력은 러너가 넣는다(scripts/run-helper-browser.mjs) — 페이지 안에서 만든 이벤트로는
  // 브라우저의 조합 범위 계산이 돌지 않는다. 본문이 빈 줄로 끝나 이어쓰기 칸 바로 앞이
  // 편집 불가 줄바꿈인 배치가 회귀 지점이다.
  (window as any).openDraftImeProbe = () => {
    const stage = document.createElement("div"); document.body.prepend(stage);
    stage.style.cssText = "width:640px;white-space:pre-wrap";
    const draftSource = "문단 하나\n문단 둘\n\n";
    const draftView: any = (window as any).createTranslationProbe(deps);
    Object.assign(draftView, view, { translationEl: stage, translations: createEmptySessionTranslations(),
      translationBlocks: [], translationEditEl: null, pendingDraftEl: null, pendingDraft: "", translationCommitTimer: null,
      getParagraphTokens: () => tokenizeParagraphs(draftSource), bidirectionalWriting: () => true,
      onPendingDraftInput() {}, scheduleTranslationCommit() {} });
    Object.defineProperty(draftView, "baselineText", { get: () => draftSource });
    draftView.renderTranslationBlocks();
    const draftEl = draftView.pendingDraftEl as HTMLElement;
    (draftView.translationEditEl as HTMLElement).focus();
    document.getSelection()!.collapse(draftEl, 0);
    (window as any).readDraftImeProbe = () => ({
      afterSeparator: (draftEl.previousSibling as HTMLElement | null)?.className === "ggai-tr-sep",
      empty: draftEl.childNodes.length === 0,
      draft: draftEl.textContent,
      paragraphs: draftView.translationBlocks.map((b: any) => b.el.textContent),
      parts: (draftView.translationEditEl as HTMLElement).querySelectorAll(".ggai-tr-pending").length,
    });
    return (window as any).readDraftImeProbe();
  };
}

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { setTranslationDraft } from "../src/session/translation-draft-command";
import { prepareTranslationCommand, publishTranslationCommand } from "../src/session/translation-command";
import { buildTranslationEditCommand, acceptTranslationEdits } from "../src/session/translation-editor";
import { createEmptySessionTranslations } from "../src/types/media";

const translations = createEmptySessionTranslations();
(translations as any).future = { keep: [1] };
translations.pendingReflections = { key: { en: "en", ko: "ko", createdAt: 1, updatedAt: 1 } };
const paragraphs = translations.paragraphs, pending = translations.pendingReflections;
assert.deepEqual(setTranslationDraft(translations, { expectedDraft: "", draft: "한글😀\n\n" }), { ok: true, changed: true });
assert.equal(translations.proDraft, "한글😀\n\n", "no trimming of draft whitespace");
const before = JSON.stringify(translations);
assert.deepEqual(setTranslationDraft(translations, { expectedDraft: "", draft: "stale" }), { ok: false, reason: "stale-draft" });
assert.equal(JSON.stringify(translations), before);
assert.deepEqual(setTranslationDraft(translations, { expectedDraft: "", draft: translations.proDraft! }), { ok: true, changed: false });
assert.equal(translations.paragraphs, paragraphs);
assert.equal(translations.pendingReflections, pending);
assert.deepEqual(setTranslationDraft(translations, { expectedDraft: translations.proDraft!, draft: "" }), { ok: true, changed: true });
assert.equal(Object.hasOwnProperty.call(translations, "proDraft"), false);
assert.deepEqual((translations as any).future, { keep: [1] });
assert.equal(setTranslationDraft({ ...translations, schemaVersion: 2 } as any, { expectedDraft: "", draft: "new" }).ok, false);
assert.equal(setTranslationDraft(translations, { expectedDraft: "", draft: 3 } as any).ok, false);

function methods(file: string, names: string[]) {
  const source = fs.readFileSync(file, "utf8"), parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const klass = parsed.statements.find(ts.isClassDeclaration)!;
  return klass.members.filter(m => m.name && names.includes(m.name.getText(parsed))).map(m => m.getText(parsed)).join("\n");
}
class TFile {}
const notices: string[] = [];
const scope: any = { exports: {}, spansToText: () => "", adoptTranslationBoundaryText() {}, isImeComposing: () => false, setTranslationDraft, prepareTranslationCommand, publishTranslationCommand, buildTranslationEditCommand, acceptTranslationEdits, TFile,
  Notice: class { constructor(text: string) { notices.push(text); } }, window: { clearTimeout() {} } };
vm.runInNewContext(ts.transpileModule(`export class StoreProbe {
  ${methods("src/state/store.ts", ["setSessionTranslationDraft", "applyTranslationCommand", "requireTranslationCommand"])}
}
export class ViewProbe {
  ${methods("src/views/session-view.ts", ["commitProDraft", "flushTranslationEdits", "syncBidirectionalDraft", "handleExternalTranslationsChange", "applyProConversionResult"])}
}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, scope);

async function main() {
  const store = new scope.exports.StoreProbe();
  let exists = true;
  Object.assign(store, { translationFiles: new WeakMap(), translationsBySessionFile: new Map(),
    vault: { getAbstractFileByPath: () => exists ? new TFile() : null },
    getSessionTranslations: async () => translations });
  const file = "s/session.json";
  store.translationFiles.set(translations, file); store.translationsBySessionFile.set(file, translations);
  const view = new scope.exports.ViewProbe();
  let saves = 0, paragraphCommits = 0, renders = 0;
  Object.assign(view, { store, sessionFile: file, translations, proPendingDraft: "local\n", proSavedDraft: "",
    proRenderedBidirectional: true, translationViewActive: false, translationCommitTimer: null,
    translationBlocks: [], bidirectionalWriting: () => true, saveTranslationsSuppressed: async () => saves++,
    updateViewToggleBtn() {}, commitTranslationEditSync: () => { paragraphCommits++; return false; },
    isProPendingBlock: () => false, deferWhileComposing: () => false, applyDisplayMode: () => renders++,
    renderTranslationBlocks: () => renders++, readProPendingText: () => view.proPendingDraft,
  });
  view.flushTranslationEdits();
  assert.equal(translations.proDraft, "local\n"); assert.equal(view.proSavedDraft, "local\n"); assert.equal(saves, 1);
  translations.proDraft = "other window";
  view.proPendingDraft = "local continued";
  view.translationBlocks = [{ el: {} }];
  const preserved = JSON.stringify(translations);
  await view.handleExternalTranslationsChange();
  assert.equal(view.proSavedDraft, "local\n", "external dirty update must not silently advance CAS baseline");
  assert.equal(renders, 0, "external dirty update must not rebuild the editor");
  assert.throws(() => view.flushTranslationEdits(), /stale-draft/);
  assert.equal(JSON.stringify(translations), preserved);
  assert.equal(view.proPendingDraft, "local continued");
  assert.equal(paragraphCommits, 0, "draft rejection precedes paragraph mutation");
  assert.equal(saves, 1);
  view.bidirectionalWriting = () => false;
  assert.throws(() => view.syncBidirectionalDraft(), /Translation draft conflict/);
  assert.equal(view.proRenderedBidirectional, true, "failed mode transition does not abandon visible local draft");
  assert.equal(view.proPendingDraft, "local continued");
  view.bidirectionalWriting = () => true;
  view.proPendingDraft = view.proSavedDraft; view.translationBlocks = [];
  view.flushTranslationEdits();
  assert.equal(translations.proDraft, "other window", "clean stale view never writes its old draft back");
  await view.handleExternalTranslationsChange();
  assert.equal(view.proPendingDraft, "other window"); assert.equal(view.proSavedDraft, "other window");
  assert.equal(renders, 2, "clean view adopts external draft and refreshes once through each existing path");
  view.proPendingDraft = "next"; exists = false;
  assert.throws(() => view.flushTranslationEdits(), /detached-document/);
  assert.equal(translations.proDraft, "other window");
  exists = true; store.translationsBySessionFile.set(file, createEmptySessionTranslations());
  assert.throws(() => view.flushTranslationEdits(), /detached-document/);
  store.translationsBySessionFile.set(file, translations);
  store.translationFiles.set(translations, "moved/session.json");
  assert.throws(() => view.flushTranslationEdits(), /detached-document/);
  store.translationsBySessionFile.set("moved/session.json", translations); view.sessionFile = "moved/session.json";
  view.flushTranslationEdits();
  assert.equal(translations.proDraft, "next"); assert.equal(view.proSavedDraft, "next");
  for (const [full, saved, accepted, wanted] of [
    ["초고", "초고", "", ""],
    ["초고", "초고", "다른 창이 덧붙인 꼬리", "다른 창이 덧붙인 꼬리"],
    ["초고로컬 꼬리", "초고", "", "로컬 꼬리"],
    ["수정한 초고", "초고", "", "수정한 초고"],
  ]) {
    translations.proDraft = accepted;
    const pendingEl = { textContent: full };
    Object.assign(view, { session: {}, proInFlightTailPrefix: "초고", proPendingDraft: full, proSavedDraft: saved,
      readProPendingText: () => pendingEl.textContent, proPendingEl: pendingEl,
      translationEditEl: { querySelectorAll: () => [pendingEl], contains: () => false },
      selectionStartWithin: () => false, setProPendingContent: (el: any, text: string) => { el.textContent = text; },
      unlockProOps() {}, refreshDisplayBaseline() {},
      activeScroller: () => null, renderBodySpans() { view.flushTranslationEdits(); }, updateToolbar() {}, translationViewActive: false });
    store.getSessionSpans = () => [];
    view.applyProConversionResult(accepted);
    assert.equal(view.proPendingDraft, wanted);
    assert.equal(pendingEl.textContent, wanted, "accepted draft reaches DOM before render flush rereads it");
    assert.equal(translations.proDraft ?? "", wanted, "accepted prefix never overwrites remote suffix or loses local edits");
  }
  console.log("Translation draft command: CAS, actual store/view ownership, conflict, rename, PRO local/remote suffix adoption passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });


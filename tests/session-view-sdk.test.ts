import { parseSessionDocument } from "../src/session/parse-session-document";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { webcrypto } from "node:crypto";
import { connectSessionView } from "../src/session/view-sdk";
import { SessionSdkEditor } from "../src/session/view-sdk-editor";
import { textDiff, rangePatch } from "../src/util/session-diff";
import { SessionRuntime } from "../src/session/runtime";
import { SessionDocumentCache } from "../src/session/document-cache";
import { SessionNavigation } from "../src/session/navigation";
import { SessionGenerations } from "../src/session/generation";
import { SessionWorkCoordinator } from "../src/session/work-coordinator";
import { SessionRangeSources } from "../src/session/range-anchor";
import * as editing from "../src/session/edit-command";
import * as messages from "../src/session/message-command";
import * as ranges from "../src/session/range-anchor";
import * as translations from "../src/session/translation-command";
import { createBlankSession } from "../src/util/new-session";
import { createEmptySessionTranslations } from "../src/types/media";

Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
class TFile {}
class Events {
  refs = new Set<any>();
  on(name: string, callback: Function) { const ref = { name, callback }; this.refs.add(ref); return ref; }
  offref(ref: any) { this.refs.delete(ref); }
  trigger(name: string, ...args: any[]) { for (const ref of this.refs) if (ref.name === name) ref.callback(...args); }
}
const exported: any = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/state/store.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: exported, console, Date, require: (name: string) => ({
  obsidian: { TFile, Events }, "../session/runtime": { SessionRuntime }, "../session/parse-session-document": { parseSessionDocument },
  "../session/document-cache": { SessionDocumentCache }, "../session/navigation": { SessionNavigation },
  "../session/generation": { SessionGenerations }, "../session/work-coordinator": { SessionWorkCoordinator },
  "../session/range-anchor": { ...ranges }, "../session/edit-command": editing,
  "../session/message-command": messages,
  "../session/translation-command": translations,
}[name] ?? {}) });

async function main() {
  const session = createBlankSession("SDK", "scenario", "hello");
  (session.meta as any).future = { kept: true };
  const store = Object.create(exported.StellaStore.prototype);
  Object.assign(store, {
    refs: new Set(), sessionRuntime: new SessionRuntime(), sessionDocuments: new SessionDocumentCache(),
    sessionNavigation: new SessionNavigation(), sessionGenerations: new SessionGenerations(),
    sessionWork: new SessionWorkCoordinator(), sessionByFile: new Map(), translationFiles: new WeakMap(),
    translationsBySessionFile: new Map(),
  });
  const owner = new TFile();
  let file = "story/session.json", failSave = false, saveGate: Promise<void> | undefined;
  store.vault = { getAbstractFileByPath: (path: string) => path === file ? owner : null };
  store.sessionByFile.set(file, session);
  store.sessionRuntime.attach(session, file, true);
  store.getSession = async (path: string) => path === file ? session : null;
  store.saveSession = async (path: string) => {
    assert.equal(path, file);
    await store.sessionRuntime.write(session, async () => { await saveGate; if (failSave) throw Error("disk"); });
  };
  const tr = createEmptySessionTranslations();
  store.translationFiles.set(tr, file); store.translationsBySessionFile.set(file, tr);
  store.getSessionTranslations = async () => tr;
  store.saveSessionTranslations = async () => { if (failSave) throw Error("translation disk"); };
  let disposed = 0;
  const api = await connectSessionView(store, file, () => disposed++);
  const other = await connectSessionView(store, file);
  const first = new SessionSdkEditor(api), second = new SessionSdkEditor(other);
  // SDK 편집기는 바뀐 구간만 보낸다(원고 전체 교체 금지). 이모지 반쪽에서 자르지 않는다.
  assert.deepEqual(textDiff("가나다라", "가나X라"), { from: 2, to: 3, inserted: "X" });
  assert.deepEqual(textDiff("a😀b", "a😃b"), { from: 1, to: 3, inserted: "😃" });
  assert.equal(textDiff("same", "same"), null);
  assert.deepEqual(rangePatch(4, 4, "!", 4), { op: "append", spans: [{ author: "user", text: "!" }] });
  assert.deepEqual(rangePatch(1, 2, "", 4), { op: "delete", from: 1, to: 2 });
  const snap = api.snapshot(); snap.session.meta.name = "not live";
  assert.equal(session.meta.name, "SDK");
  let notices = 0; const off = api.subscribe(() => notices++);
  first.draft = "edited"; await first.flush();
  assert.equal(api.document().text, "edited");
  second.draft = "conflicting";
  await assert.rejects(second.flush());
  assert.equal(second.draft, "conflicting"); assert.equal(second.refresh(), false);
  assert.equal(api.document().text, "edited");
  assert.ok(notices > 0);
  const before = notices; store.trigger("session-notes-changed", file);
  assert.equal(notices, before + 1);
  off(); const stopped = notices;
  store.trigger("session-notes-changed", file); assert.equal(notices, stopped);
  failSave = true; first.draft = "approved but unsaved";
  await assert.rejects(first.flush(), /disk/);
  assert.equal(first.dirty, false); assert.equal(api.state().persistence, "failed");
  failSave = false; await first.flush(); assert.equal(api.state().persistence, "saved");
  let release!: () => void; saveGate = new Promise<void>(resolve => release = resolve);
  first.draft = "pending"; const pending = first.flush(); first.draft = "new typing";
  release(); await pending; saveGate = undefined;
  assert.equal(first.draft, "new typing"); assert.equal(first.dirty, true);
  await first.flush(); assert.equal(api.document().text, "new typing");
  const mode = session.meta.mode;
  assert.equal((await api.selectPresentation(undefined, "example:plain")).ok, true);
  assert.equal(session.meta.mode, mode);
  assert.equal((await api.selectPresentation(undefined, "example:other")).ok, false);
  (session.meta.presentation as any).future = 7;
  assert.equal((await api.selectPresentation("example:plain", undefined)).ok, true);
  assert.equal((session.meta.presentation as any).future, 7);
  const translation = await api.translations(); translation.document.pendingDraft = "not live";
  assert.equal(tr.pendingDraft, undefined);
  assert.equal((await api.translate(translation.version, { operations: [{ type: "draft", expectedDraft: "", draft: "tail" }] })).ok, true);
  assert.equal((await api.translate(translation.version, { operations: [{ type: "display", mode: "translation" }] })).ok, false);
  const anchor = api.createAnchor(0, 3); assert.ok(anchor);
  assert.equal(api.resolveAnchor(anchor).ok, true);
  const doc = api.document();
  const appended = await api.append({ expectedLeafId: doc.leafId, expectedText: doc.text,
    node: { id: "sdk-append", parent: doc.leafId, kind: "user-write", createdAt: 9,
      patches: [{ op: "append", spans: [{ author: "user", text: " suffix" }] }],
      future: { payload: 1 } } as any });
  assert.equal(appended.ok, true);
  assert.deepEqual((session.nodes["sdk-append"] as any).future, { payload: 1 });
  assert.equal((await api.navigate({ expectedLeafId: "sdk-append", action: "undo" })).ok, true);
  assert.equal(api.document().text, doc.text);
  assert.equal((await api.selectPresentation(undefined, "../invalid")).applied, false);
  const old = file; file = "renamed/session.json";
  store.sessionByFile.delete(old); store.sessionByFile.set(file, session);
  store.sessionRuntime.attach(session, file);
  assert.equal(api.state().file, file); await api.save();
  assert.deepEqual((session.meta as any).future, { kept: true });
  store.sessionRuntime.deleted(session);
  assert.equal((await api.save()).applied, false);
  assert.throws(() => api.document());
  api.dispose(); api.dispose(); other.dispose();
  assert.equal(disposed, 1); assert.equal(store.refs.size, 0);
  assert.throws(() => api.snapshot());
  assert.equal((await api.edit({} as any)).applied, false);
  console.log("Session view SDK: third editor, actual store commands, isolation, conflicts, failed saves, typing, selection, translation, rename/delete/dispose passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

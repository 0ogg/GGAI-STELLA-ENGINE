import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createEmptySessionTranslations } from "../src/types/media";
import { prepareTranslationCommand, publishTranslationCommand, translationStamp, type TranslationCommand } from "../src/session/translation-command";
import { projectTranslationDocument } from "../src/session/translation-document";
import { openTranslationEdit, buildTranslationEditCommand, acceptTranslationEdits } from "../src/session/translation-editor";
import { recordTranslationVariant, getActiveTranslation, tokenizeParagraphs, legacyParagraphKey } from "../src/util/translate-paragraphs";
import { applySessionEdit } from "../src/session/edit-command";

const doc = createEmptySessionTranslations();
(doc as any).future = { preserved: [1, 2] };
const tokens = tokenizeParagraphs("First\nSecond"), ps = projectTranslationDocument(tokens, doc).paragraphs;
const [a, b] = ps;
const legacy = legacyParagraphKey(a.hash);
recordTranslationVariant(doc, { hash: legacy, source: a.source, text: "구형", now: 1 });
const untouched = doc.paragraphs[legacy];
function run(command: TranslationCommand) {
  const plan = prepareTranslationCommand(doc, command);
  assert.equal(plan.ok, true);
  if (!plan.ok) throw Error("unexpected rejection");
  publishTranslationCommand(doc, plan);
  return plan.value;
}
const edit = openTranslationEdit(projectTranslationDocument(tokens, doc).paragraphs[0], doc);
edit.text = "직접 쓴😀\n여러 줄";
const paragraphMap = doc.paragraphs;
const old = JSON.stringify(doc);
const staged = prepareTranslationCommand(doc, buildTranslationEditCommand([edit], true));
assert.equal(JSON.stringify(doc), old, "staging never mutates persisted or shared objects");
assert(staged.ok);
assert.equal(Object.keys(staged.next.paragraphs).length, 1, "staging enumerates only the touched entry");
publishTranslationCommand(doc, staged);
assert.equal(doc.paragraphs, paragraphMap, "publishing preserves the long-lived paragraph index");
acceptTranslationEdits([edit], doc);
assert.equal(doc.paragraphs[legacy], untouched, "legacy record and its future payload retain identity");
assert.equal(getActiveTranslation(doc, a.hash)?.text, edit.text);
assert.equal(doc.pendingReflections?.[a.hash]?.ko, edit.text);
(doc.pendingReflections![a.hash] as any).extension = { note: "keep" };
edit.stamp = translationStamp(doc, a.hash);
edit.text = "두 번째 수정";
run(buildTranslationEditCommand([edit], true));
assert.deepEqual((doc.pendingReflections![a.hash] as any).extension, { note: "keep" });
const conflict = openTranslationEdit(projectTranslationDocument(tokens, doc).paragraphs[0], doc);
const second = openTranslationEdit(b, doc);
conflict.text = "old window"; second.text = "second local";
run({ operations: [{ type: "record", input: { hash: a.hash, source: a.source, text: "other window" } }] });
const beforeConflict = JSON.stringify(doc);
assert.equal(prepareTranslationCommand(doc, buildTranslationEditCommand([second, conflict], true)).ok, false);
assert.equal(JSON.stringify(doc), beforeConflict, "late batch conflict cannot partially publish the first record");
assert.equal(second.text, "second local", "rejection retains local edit buffer");
for (const op of [null, { type: "unknown" }, { type: "record", input: { hash: "__proto__", source: "", text: "" } },
  { type: "select", hash: a.hash, variantId: "missing" }, { type: "display", mode: "bad" }, { type: "draft", expectedDraft: "stale", draft: "new" }]) {
  const before = JSON.stringify(doc);
  assert.equal(prepareTranslationCommand(doc, { operations: [{ type: "record", input: { hash: b.hash, source: b.source, text: "staged" } }, op] } as any).ok, false);
  assert.equal(JSON.stringify(doc), before);
}
assert.equal(prepareTranslationCommand(doc, null as any).ok, false);
assert.equal(prepareTranslationCommand({ ...doc, schemaVersion: 2 } as any, { operations: [] }).ok, false);
const previous = doc.paragraphs[a.hash].activeVariantId;
const created = run({ operations: [{ type: "record", input: { hash: a.hash, source: a.source, text: "새 번역" } }] }).variants[0];
run({ operations: [{ type: "push-undo", items: [{ hash: a.hash, prevActiveVariantId: previous, createdVariantIds: [created.id] }] }] });
run({ operations: [{ type: "undo" }] }); assert.equal(doc.paragraphs[a.hash].activeVariantId, previous);
run({ operations: [{ type: "redo" }] }); assert.equal(doc.paragraphs[a.hash].activeVariantId, created.id);
run({ operations: [{ type: "select", hash: a.hash, variantId: previous }] });
assert.equal(doc.paragraphs[a.hash].activeVariantId, previous);
run({ operations: [{ type: "draft", expectedDraft: "", draft: "초고\n추가😀" }, { type: "consume-draft", prefix: "초고" }] });
assert.equal(doc.pendingDraft, "추가😀");
run({ operations: [{ type: "consume-draft", prefix: "다른 초고" }] }); assert.equal(doc.pendingDraft, "추가😀");
const variants = Object.keys(doc.paragraphs[a.hash].variants).length;
run({ operations: [{ type: "discard-pending" }] });
assert.equal(doc.pendingDraft, undefined); assert.equal(doc.pendingReflections, undefined);
assert.equal(Object.keys(doc.paragraphs[a.hash].variants).length, variants);
assert.deepEqual((doc as any).future, { preserved: [1, 2] });
const repeated = openTranslationEdit(a, doc); repeated.text = "one";
const repeat2 = openTranslationEdit(a, doc); repeat2.text = "two";
assert.throws(() => buildTranslationEditCommand([repeated, repeat2], false), /같은 번역 키/);

// Actual store boundary, not a hand-written imitation of its two-document approval.
const source = fs.readFileSync("src/state/store.ts", "utf8");
const ast = ts.createSourceFile("store.ts", source, ts.ScriptTarget.Latest, true);
const klass = ast.statements.find(ts.isClassDeclaration)!;
const method = klass.members.find(m => m.name?.getText(ast) === "applyTranslationCommand")!;
class TFile {}
const scope: any = { exports: {}, TFile, prepareTranslationCommand, publishTranslationCommand };
vm.runInNewContext(ts.transpileModule("export class Probe { " + method.getText(ast) + " }", {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, scope);
for (const failure of ["none", "source", "translation", "detached", "deleted", "editor-source"]) {
  const probe = new scope.exports.Probe(), file = "s/session.json", tr = createEmptySessionTranslations();
  const session: any = { meta: { rootId: "r", activeLeafId: "r" }, nodes: { r: { id: "r", parent: null, kind: "root", patches: [{ op: "append", spans: [{ author: "ai", text: "old" }] }] } } };
  Object.assign(probe, { translationFiles: new WeakMap([[tr, file]]), translationsBySessionFile: new Map([[file, tr]]),
    sessionByFile: new Map([[file, session]]), vault: { getAbstractFileByPath: () => failure === "deleted" ? null : new TFile() },
    // 실제 store 는 세 번째 인자로 번역 잇기 처리를 받는다 — 여기서는 두 문서 승인 경계만 본다.
    applySessionEdit: (s: any, c: any) => applySessionEdit(s, c), carryTranslations: () => {}, getSessionText: () => "old" });
  if (failure === "detached") probe.translationsBySessionFile.clear();
  const before = JSON.stringify([session, tr]);
  const outcome = probe.applyTranslationCommand(file, tr, {
    source: failure === "editor-source" ? { expectedLeafId: "r", expectedText: "stale" } : undefined,
    expected: failure === "translation" ? [{ hash: a.hash, stamp: "stale" }] : [],
    operations: [{ type: "record", input: { hash: a.hash, source: "new", text: "새 짝" } }],
  }, { session, command: { id: "n", expectedLeafId: "r", expectedText: failure === "source" ? "changed" : "old", kind: "user-edit", createdAt: 1,
    patches: [{ op: "replace", from: 0, to: 3, spans: [{ author: "user", text: "new" }] }] } });
  assert.equal(outcome.ok, failure === "none");
  if (!outcome.ok) assert.equal(JSON.stringify([session, tr]), before, "both documents reject atomically: " + failure);
  else { assert.equal(session.meta.activeLeafId, "n"); assert.equal(getActiveTranslation(tr, a.hash)?.text, "새 짝"); }
}
console.log("Translation commands: legacy/unknown payloads, batch conflicts, editor buffers, draft prefix, undo/redo and actual two-document store approval passed");

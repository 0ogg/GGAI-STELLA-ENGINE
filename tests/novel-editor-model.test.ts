import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { applySessionEdit } from "../src/session/edit-command";
import { applyPatch, buildSpans, spansToText } from "../src/util/session-text";
import { renderMacrosWithMap, renderMacrosCompact, compactDisplayToRaw, compactRawToDisplay } from "../src/util/macros";

const pieces = ["abc", "😀한글", "\n", "{{user}}", "{{char}}", "{{unknown}}", "{{summary}}", "{{persona}}"];
let seed = 43;
const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0);
for (let i = 0; i < 300; i++) {
  const input = Array.from({ length: 2 + random() % 30 }, () => pieces[random() % pieces.length]).join("");
  const ctx = { user: "독자😀", char: "{{user}}", summary: "", persona: "one\ntwo" };
  const legacy = renderMacrosWithMap(input, ctx), next = renderMacrosCompact(input, ctx);
  assert.equal(next.text, legacy.text);
  assert.deepEqual(next.macroRanges, legacy.macroRanges);
  for (let at = 0; at <= next.text.length; at++) assert.equal(compactDisplayToRaw(next, at), legacy.displayToRaw[at]);
  for (let at = 0; at <= input.length; at++) {
    const legacyOffset = legacy.displayToRaw.findIndex(value => value >= at);
    assert.equal(compactRawToDisplay(next, at), legacyOffset < 0 ? legacy.text.length : legacyOffset);
  }
}
const long = renderMacrosCompact("한글 story ".repeat(100000), { user: "reader" });
assert.equal(long.runs.length, 1, "ordinary long text needs one inverse-map run, not one entry per character");
const source = fs.readFileSync("src/views/session-view.ts", "utf8");
assert.doesNotMatch(source, /diffText\(this\.displayText,\s*body\.textContent/);
assert.doesNotMatch(source, /private (patchBodyRuns|spliceBody)\(/);
assert.match(source, /new NovelEditor\(/);
assert.match(source, /this\.novelEditor\?\.pending\(\)/);
assert.match(source, /this\.store\.applySessionEdit/);
// Execute the native view's actual commit method, replacing only UI/disk boundaries.
const parsed = ts.createSourceFile("view.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const klass = parsed.statements.find(ts.isClassDeclaration)!;
const names = new Set(["commitPending", "syncPendingDiff"]);
const methods = klass.members.filter(m => m.name && names.has(m.name.getText(parsed))).map(m => m.getText(parsed)).join("\n");
const scope: any = { exports: {}, applyPatch, spansToText, Notice: class {}, uuidv4: () => "edit", Date };
vm.runInNewContext(ts.transpileModule(`export class CommitProbe { ${methods} }`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, scope);
async function commitProbe(reject: boolean) {
  const session: any = { schemaVersion: 1, meta: { id: "s", rootId: "r", activeLeafId: "r" }, nodes: {
    r: { id: "r", parent: null, kind: "root", createdAt: 1, patches: [{ op: "append", spans: [{ author: "ai", text: "original" }] }] },
  } };
  let accept = 0, redraw = 0, refreshed = false, done!: () => void;
  const disk = new Promise<void>(resolve => done = resolve);
  const probe: any = new scope.exports.CommitProbe();
  Object.assign(probe, { session, sessionFile: "session.json", baselineText: "original", baselineSpans: buildSpans(session),
    pendingDiff: { from: 8, to: 8, inserted: " new" }, pendingUserText: "", composing: false,
    novelEditor: { dirty: true, accept: () => { accept++; probe.novelEditor.dirty = false; } },
    store: { applySessionEdit: (s: any, command: any) => reject ? { ok: false, reason: "stale" } : applySessionEdit(s, command) },
    clearIdleTimer() {}, displayDiffToStoredPatch: (diff: any) => ({ op: "append", spans: [{ author: "user", text: diff.inserted }] }),
    refreshDisplayBaseline() { refreshed = true; }, persistSession: () => disk,
    redrawBodyPreservingCaret() { redraw++; }, updateToolbar() {},
  });
  const promise = probe.commitPending();
  if (reject) {
    await assert.rejects(promise);
    assert.equal(accept, 0); assert.equal(probe.pendingDiff.inserted, " new");
    assert.equal(spansToText(buildSpans(session)), "original");
  } else {
    assert.equal(accept, 1); assert.ok(refreshed, "next input baseline must be ready before disk IO");
    assert.equal(spansToText(buildSpans(session)), "original new");
    probe.novelEditor.dirty = true; probe.pendingDiff = { from: 12, to: 12, inserted: " during save" };
    done(); await promise;
    assert.equal(redraw, 0, "save completion must not overwrite a newer input transaction");
    assert.equal(probe.pendingDiff.inserted, " during save");
  }
}
async function main() {
  await commitProbe(false); await commitProbe(true);
  console.log("novel-editor-model: compact macro parity, bounded index, actual commit/race/rejection passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

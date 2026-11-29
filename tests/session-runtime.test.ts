import { parseSessionDocument } from "../src/session/parse-session-document";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { SessionRuntime } from "../src/session/runtime";
import { SessionDocumentCache } from "../src/session/document-cache";
import { SessionRangeSources, createRangeAnchor, resolveRangeAnchor } from "../src/session/range-anchor";
import { createBlankSession } from "../src/util/new-session";
import { SessionNavigation } from "../src/session/navigation";
import { SessionGenerations } from "../src/session/generation";
import { SessionWorkCoordinator } from "../src/session/work-coordinator";
import { WriteQueue } from "../src/state/write-queue";
import * as metadata from "../src/session/metadata-command";
import * as editing from "../src/session/edit-command";
import { buildSpans, spansToText } from "../src/util/session-text";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

// Real store and disk serializer, with only Obsidian/vault boundaries substituted.
class TFile {}
const events: string[] = [];
const obsidian = { TFile, Events: class { trigger(name: string) { events.push(name); } } };
function moduleAt(file: string, deps: Record<string, unknown>): any {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(code, { exports, console, Date, require: (name: string) => deps[name] ?? {} });
  return exports;
}
const disk = moduleAt("src/util/session-ops.ts", { obsidian });
const { StellaStore } = moduleAt("src/state/store.ts", {
  obsidian, "../session/runtime": { SessionRuntime }, "../session/parse-session-document": { parseSessionDocument },
  "../session/document-cache": { SessionDocumentCache },
  "../session/range-anchor": { SessionRangeSources, createRangeAnchor, resolveRangeAnchor },
  "../session/navigation": { SessionNavigation }, "../session/generation": { SessionGenerations },
  "../session/work-coordinator": { SessionWorkCoordinator }, "./write-queue": { WriteQueue },
  "../session/metadata-command": metadata, "../session/edit-command": editing,
  "../util/session-ops": disk,
});

async function main() {
  const runtime = new SessionRuntime();
  const session = createBlankSession("story", "scenario");
  (session.meta as any).future = { nested: [1] };
  const original = JSON.stringify(session);
  assert.equal(runtime.read(session).persistence, "unknown");
  const received: number[] = [];
  const dispose = runtime.subscribe(session, (state) => received.push(state.revision));
  runtime.changed(session); runtime.changed(session);
  assert.equal(runtime.read(session).revision, 2);
  assert.deepEqual(received, []);
  await Promise.resolve();
  assert.deepEqual(received, [2], "synchronous bursts coalesce without copying the tree");
  const snapshot = runtime.snapshot(session);
  (snapshot.session.meta as any).future.nested.push(2);
  assert.equal(JSON.stringify(session), original, "runtime fields never enter JSON v1");
  assert.ok(Object.isFrozen(snapshot.state));
  dispose(); runtime.changed(session);
  await Promise.resolve();
  assert.deepEqual(received, [2]);
  assert.equal(snapshot.state.revision, 2, "previous state values remain stable");
  assert.equal(runtime.read(createBlankSession("other", "scenario")).revision, 0);

  let blockedCalls = 0;
  const cancel = runtime.subscribe(session, () => blockedCalls++);
  runtime.changed(session); cancel();
  await Promise.resolve();
  assert.equal(blockedCalls, 0, "dispose also cancels pending delivery");
  let reported = 0;
  const oldError = console.error;
  console.error = () => { reported++; };
  const bad = runtime.subscribe(session, () => { throw new Error("observer"); });
  let healthy = 0;
  const good = runtime.subscribe(session, () => { healthy++; });
  try { runtime.changed(session); await Promise.resolve(); }
  finally { console.error = oldError; bad(); good(); }
  assert.equal(reported, 1); assert.equal(healthy, 1);

  let exists = true, fail = false, saved = "";
  let gate: ReturnType<typeof deferred> | undefined;
  let entered: ReturnType<typeof deferred> | undefined;
  const vault = {
    getAbstractFileByPath: () => exists ? new TFile() : null,
    modify: async (_file: unknown, text: string) => {
      entered?.resolve();
      if (gate) await gate.promise;
      if (fail) throw new Error("disk full");
      saved = text;
    },
  };
  const store = new StellaStore(vault);
  const live = createBlankSession("live", "scenario");
  store.patchSessionMetadata(live, { memory: "first" });
  assert.equal(store.getSessionRuntimeState(live).revision, 1);
  const before = store.getSessionRuntimeState(live);
  assert.throws(() => store.patchSessionMetadata(live, { activeLeafId: "bad" }));
  const rejected = store.applySessionEdit(live, {
    id: "bad", kind: "user-edit", expectedLeafId: "missing", expectedText: "", patches: [], createdAt: 1,
  });
  assert.equal(rejected.ok, false);
  assert.equal(store.getSessionRuntimeState(live), before, "rejected commands do not notify");
  const document = store.getSessionDocument(live);
  assert.equal(store.getSessionDocument(live), document);
  const accepted = store.applySessionEdit(live, {
    id: "edited", kind: "user-edit", expectedLeafId: live.meta.activeLeafId,
    expectedText: "", patches: [{ op: "append", spans: [{ author: "user", text: "cached" }] }], createdAt: 2,
  });
  assert.equal(accepted.ok, true);
  assert.equal(store.getSessionDocument(live).text, "cached");
  assert.equal(document.text, "", "published previous documents are stable");
  const bodyStats = store.sessionDocuments.inspect(live);
  const detachedSpans = store.getSessionSpans(live);
  detachedSpans[0].text = "caller mutation";
  assert.equal(store.getSessionText(live), "cached");
  gate = deferred(); entered = deferred();
  const writing = store.saveSession("session.json", live);
  await entered.promise;
  assert.equal(store.getSessionRuntimeState(live).persistence, "saving");
  const savingRevision = store.getSessionRuntimeState(live).revision;
  store.patchSessionMetadata(live, { memory: "second" });
  gate.resolve(); await writing;
  assert.equal(JSON.parse(saved).meta.memory, "first");
  assert.equal(store.getSessionRuntimeState(live).savedRevision, savingRevision);
  assert.equal(store.getSessionRuntimeState(live).persistence, "dirty");
  gate = undefined; entered = undefined; fail = true;
  await assert.rejects(store.saveSession("session.json", live), /disk full/);
  assert.equal(store.getSessionRuntimeState(live).persistence, "failed");
  assert.equal(store.hasPendingSessionWrites("session.json"), true);
  assert.equal(live.meta.memory, "second", "failed persistence does not roll back accepted memory");
  store.patchSessionMetadata(live, { memory: "latest" });
  assert.equal(store.getSessionRuntimeState(live).persistence, "failed");
  fail = false;
  await store.retrySessionWrites("session.json");
  assert.equal(JSON.parse(saved).meta.memory, "latest");
  assert.equal(store.getSessionRuntimeState(live).persistence, "saved");
  assert.equal(store.getSessionRuntimeState(live).savedRevision, store.getSessionRuntimeState(live).revision);
  assert.equal(store.hasPendingSessionWrites("session.json"), false);
  assert.equal(store.getSessionText(live), "cached", "saving, failure and retry preserve cached body");
  assert.equal(store.sessionDocuments.inspect(live).replayedNodes, bodyStats.replayedNodes);
  assert.equal(store.sessionDocuments.inspect(live).materializations, bodyStats.materializations + 1, "only explicit span read materializes");
  const parent = live.meta.activeLeafId;
  const finish = { keep: true, tokensIn: 0, tokensOut: 0, variables: undefined, timingStates: undefined };
  const begin = (id: string) => store.beginSessionGeneration(live, {
    expectedLeafId: live.meta.activeLeafId, expectedParentText: store.getSessionText(live),
    node: { id, parent: live.meta.activeLeafId, kind: "ai-continue", createdAt: 3,
      patches: [{ op: "append", spans: [{ author: "ai", text: "" }] }] },
  });
  assert.equal(begin("stream").ok, true);
  const frozenStream = store.getSessionDocument(live);
  const streamStats = store.sessionDocuments.inspect(live);
  let generated = "";
  for (let i = 0; i < 200; i++) {
    generated += "한😀\n";
    assert.equal(store.updateSessionGeneration(live, "stream", generated).ok, true);
    assert.equal(store.getSessionText(live), "cached" + generated);
    assert.deepEqual(JSON.parse(JSON.stringify(store.getSessionSpans(live))), buildSpans(live));
  }
  assert.equal(store.sessionDocuments.inspect(live).replayedNodes, streamStats.replayedNodes, "stream suffixes reuse tree without replaying parent/live node");
  assert.equal(frozenStream.text, "cached");
  assert.equal(store.updateSessionGeneration(live, "stream", "trimmed").ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(store.getSessionSpans(live))), buildSpans(live), "shortened output invalidates live node");
  assert.equal(store.finalizeSessionContinuation(live, "stream", "cached", "cached next").ok, true);
  assert.equal(store.getSessionText(live), spansToText(buildSpans(live)), "seam normalization rebuilds only live node");
  assert.equal(store.finishSessionGeneration(live, "stream", finish).ok, true);
  assert.equal(begin("cancelled").ok, true);
  store.updateSessionGeneration(live, "cancelled", "discard");
  store.getSessionText(live);
  assert.equal(store.finishSessionGeneration(live, "cancelled", { ...finish, keep: false }).ok, true);
  assert.equal(live.meta.activeLeafId, "stream");
  assert.deepEqual(JSON.parse(JSON.stringify(store.getSessionSpans(live))), buildSpans(live), "cancel removes live cached root");
  assert.equal(store.getSessionText(live, parent), "cached", "historical leaf is independently readable");
  assert.ok(events.includes("session-save-failed")); assert.ok(events.includes("session-save-recovered"));
  const detached = store.getSessionSnapshot(live);
  detached.session.meta.memory = "wrong";
  assert.equal(live.meta.memory, "latest");
  exists = false;
  await assert.rejects(store.saveSession("session.json", live));
  await assert.rejects(store.retrySessionWrites("session.json"));
  assert.equal(store.getSessionRuntimeState(live).persistence, "failed");
  assert.equal(live.meta.memory, "latest", "missing file is not recreated");
  const ranged = createBlankSession("anchored", "scenario", "first\nsecond");
  const source = store.captureSessionRangeSource(ranged, "first\nsecond");
  const durable = JSON.parse(JSON.stringify(store.createSessionRangeAnchor(ranged, 6, 12)));
  assert.ok(source);
  assert.equal(store.captureSessionRangeSource(ranged, "outdated"), null);
  store.patchSessionMetadata(ranged, { memory: "settings do not invalidate ranges" });
  assert.equal(store.applySessionEdit(ranged, { id: "prefix", expectedLeafId: ranged.meta.activeLeafId,
    expectedText: "first\nsecond", kind: "user-edit", createdAt: 4,
    patches: [{ op: "replace", from: 0, to: 0, spans: [{ author: "user", text: "new\n" }] }] }).ok, true);
  const shifted = store.resolveSessionRange(ranged, source, 6, 12, "second");
  assert.ok(shifted.ok); assert.equal(shifted.from, 10);
  assert.equal(store.resolveSessionRangeAnchor(ranged, durable).from, 10);
  const reload = JSON.parse(JSON.stringify(ranged));
  assert.equal(new StellaStore(vault).resolveSessionRangeAnchor(reload, durable).from, 10, "new store lifetime restores serialized anchor");
  assert.equal(store.beginSessionGeneration(ranged, {
    expectedLeafId: ranged.meta.activeLeafId, expectedParentText: store.getSessionText(ranged),
    node: { id: "active", parent: ranged.meta.activeLeafId, kind: "ai-continue", createdAt: 5,
      patches: [{ op: "append", spans: [{ author: "ai", text: "" }] }] },
  }).ok, true);
  assert.equal(store.captureSessionRangeSource(ranged, store.getSessionText(ranged)), null);
  assert.equal(store.resolveSessionRange(ranged, source, 6, 12, "second").reason, "busy");
  assert.equal(store.createSessionRangeAnchor(ranged, 0, 1), null);
  assert.equal(store.resolveSessionRangeAnchor(ranged, durable).reason, "busy");
  store.finishSessionGeneration(ranged, "active", { ...finish, keep: false });
  assert.ok(store.resolveSessionRange(ranged, source, 6, 12, "second").ok);
  console.log("session-runtime: revision, coalesced subscription, detached snapshot, real store save/race/retry passed");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });

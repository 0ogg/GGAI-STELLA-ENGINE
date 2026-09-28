import assert from "node:assert/strict";
import { SessionGenerations, type FinishSessionGeneration } from "../src/session/generation";
import type { SessionNode, StellaSession } from "../src/types/session";
import { buildSpans, spansToText } from "../src/util/session-text";

function fixture(): StellaSession {
  return JSON.parse(JSON.stringify({
    schemaVersion: 1, unknown: { payload: ["keep"] },
    meta: { id: "s", name: "s", scenarioId: "c", mode: "chat", rootId: "root",
      activeLeafId: "old", createdAt: 1, modifiedAt: 1, lastPlayedAt: 1, favorite: false,
      variables: { value: "before" }, timingStates: { lore: { lastActivatedAt: 1, stickyRemaining: 2, cooldownRemaining: 3 } } },
    nodes: {
      root: { id: "root", parent: null, kind: "root", patches: [{ op: "append", spans: [{ author: "ai", text: "원문" }] }], createdAt: 1 },
      old: { id: "old", parent: "root", kind: "ai-continue", patches: [{ op: "append", spans: [{ author: "ai", text: "\n\n이전 답" }] }], createdAt: 2,
        attachments: [{ kind: "future", payload: { path: "assets/example" } }] },
    },
  }));
}
function candidate(): SessionNode {
  return { id: "new", parent: "root", kind: "ai-regen", createdAt: 3,
    patches: [{ op: "append", spans: [{ author: "ai", text: "\n\n" }] }],
    gen: { model: "model", profile: "profile", tokensIn: 0, tokensOut: 0 }, speaker: "speaker" };
}
function completion(keep: boolean): FinishSessionGeneration {
  return { keep, tokensIn: 12, tokensOut: 7, variables: { value: "after" },
    timingStates: { lore: { lastActivatedAt: 10, stickyRemaining: 1, cooldownRemaining: 0 } } };
}
const jobs = new SessionGenerations();
function start(session: StellaSession, node = candidate()) {
  return jobs.begin(session, { expectedLeafId: "old", expectedParentText: "원문", node });
}

const session = fixture();
const before = JSON.stringify(session);
assert.equal(start(session).ok, true);
assert.equal(jobs.isActive(session), true);
assert.deepEqual(start(session), { ok: false, reason: "busy" });
assert.equal(jobs.update(session, "other", "잘못된 응답").ok, false);
assert.equal(jobs.update(session, "new", "\n\n부분 응답 🌌").ok, true);
assert.equal(spansToText(buildSpans(session)), "원문\n\n부분 응답 🌌");
assert.equal(jobs.finish(session, "new", completion(false)).ok, true);
assert.equal(JSON.stringify(session), before, "empty/cancelled regeneration restores original branch and all unknown data");
assert.equal(jobs.isActive(session), false);
assert.equal(jobs.update(session, "new", "late").ok, false);
assert.equal(jobs.finish(session, "new", completion(true)).ok, false);

const kept = fixture();
const input = candidate();
assert.equal(start(kept, input).ok, true);
input.patches.length = 0;
assert.equal(kept.nodes.new.patches.length, 1, "caller cannot change the live result through its draft");
assert.equal(jobs.update(kept, "new", "\n\n중단 전 응답").ok, true);
const resultMetadata = completion(true);
assert.equal(jobs.finish(kept, "new", resultMetadata).ok, true);
assert.equal(kept.nodes.new.gen?.tokensOut, 7);
assert.equal(kept.nodes.new.speaker, "speaker");
assert.equal(kept.meta.variables?.value, "after");
resultMetadata.variables!.value = "changed";
resultMetadata.timingStates!.lore.stickyRemaining = 99;
assert.equal(kept.meta.variables?.value, "after");
assert.equal(kept.meta.timingStates?.lore.stickyRemaining, 1);
assert.deepEqual(kept.nodes.old, fixture().nodes.old);
assert.equal(jobs.update(kept, "new", "late").ok, false);

for (const change of [
  (s: StellaSession) => { s.meta.activeLeafId = "root"; },
  (s: StellaSession) => { s.nodes.root.patches = []; },
  (s: StellaSession) => { s.nodes.root.parent = "missing"; },
  (s: StellaSession) => { s.nodes.new = candidate(); },
]) {
  const bad = fixture();
  change(bad);
  const snapshot = JSON.stringify(bad);
  assert.equal(start(bad).ok, false);
  assert.equal(JSON.stringify(bad), snapshot, "begin rejection is atomic");
  assert.equal(jobs.isActive(bad), false);
}
for (const patches of [
  [],
  [{ op: "delete" as const, from: -1, to: 2 }, ...candidate().patches],
  [{ op: "delete" as const, from: 0, to: 200 }, ...candidate().patches],
]) {
  const bad = fixture();
  const snapshot = JSON.stringify(bad);
  assert.equal(start(bad, { ...candidate(), patches }).ok, false);
  assert.equal(JSON.stringify(bad), snapshot);
}
// Edited-message regeneration uses delete + append and preserves all earlier text.
const replaced = fixture();
const replacement: SessionNode = { ...candidate(), parent: "old", patches: [
  { op: "delete", from: 2, to: 8 }, { op: "append", spans: [{ author: "ai", text: "\n\n" }] },
] };
const oldText = spansToText(buildSpans(replaced));
replacement.patches[0] = { op: "delete", from: 2, to: oldText.length };
assert.equal(jobs.begin(replaced, { expectedLeafId: "old", expectedParentText: oldText, node: replacement }).ok, true);
jobs.update(replaced, "new", "\n\n교체된 답");
assert.equal(spansToText(buildSpans(replaced)), "원문\n\n교체된 답");
jobs.finish(replaced, "new", completion(true));

// A stale owner must not overwrite a replacement object or undo another writer's move.
for (const change of [
  (s: StellaSession) => { s.nodes.new = { ...s.nodes.new }; },
  (s: StellaSession) => { s.meta.activeLeafId = "old"; },
  (s: StellaSession) => { delete s.nodes.new; },
]) {
  const changed = fixture();
  start(changed);
  change(changed);
  const snapshot = JSON.stringify(changed);
  assert.equal(jobs.update(changed, "new", "late").ok, false);
  assert.equal(jobs.finish(changed, "new", completion(false)).ok, false);
  assert.equal(JSON.stringify(changed), snapshot);
  assert.equal(jobs.isActive(changed), false);
}
const child = fixture();
start(child);
child.nodes.child = { ...candidate(), id: "child", parent: "new" };
assert.equal(jobs.finish(child, "new", completion(false)).ok, false);
assert.ok(child.nodes.new, "cannot delete a generation node with a dependent child");
const released = fixture();
start(released);
jobs.release(released, "wrong");
assert.equal(jobs.isActive(released), true);
jobs.release(released, "new");
assert.equal(jobs.isActive(released), false);
assert.ok(released.nodes.new, "exceptional release is not destructive");
console.log("session-generation: ownership, rollback, partial results, metadata and branch preservation passed");

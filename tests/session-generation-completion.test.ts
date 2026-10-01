import assert from "node:assert/strict";
import { completeSessionGeneration } from "../src/session/generation-completion";

async function main() {
  // A failed save still allows the existing chat repaint, but never completion effects.
  for (const saved of [false, true]) for (const hasContent of [false, true])
  for (const aborted of [false, true]) for (const emptyResponse of [false, true]) {
    const calls: string[] = [];
    const result = await completeSessionGeneration({
      isCurrent: () => true, hasContent, aborted, emptyResponse,
      save: async () => { calls.push("save"); return saved; },
      afterSave: () => { calls.push("paint"); },
      beforeComplete: async () => { calls.push("title"); },
      complete: async () => { calls.push("extensions"); },
      afterComplete: () => { calls.push("chain"); },
    });
    const eligible = saved && hasContent && !aborted && !emptyResponse;
    assert.deepEqual(calls, eligible
      ? ["save", "paint", "title", "extensions", "chain"] : ["save", "paint"]);
    assert.equal(result.saved, saved);
    assert.equal(result.status, !saved ? "save-failed" : eligible ? "completed" : "skipped");
  }
  const stages = ["save", "paint", "title", "extensions"] as const;
  for (const stop of ["before", ...stages] as const) {
    const calls: string[] = [];
    let current = stop !== "before";
    const stage = (name: string) => { calls.push(name); if (name === stop) current = false; };
    const result = await completeSessionGeneration({
      isCurrent: () => current, hasContent: true, aborted: false,
      save: async () => { stage("save"); return true; },
      afterSave: () => stage("paint"),
      beforeComplete: async () => stage("title"),
      complete: async () => stage("extensions"),
      afterComplete: () => stage("chain"),
    });
    assert.equal(result.status, "stale");
    assert.deepEqual(calls, stop === "before" ? [] : stages.slice(0, stages.indexOf(stop) + 1));
    assert.equal(result.saved, stop !== "before");
  }
  // No implicit retries of saves, title calls, extension callbacks or chaining on error.
  for (const fail of [...stages, "chain"]) {
    const calls: string[] = [];
    const error = new Error(fail);
    const stage = (name: string) => { calls.push(name); if (name === fail) throw error; };
    await assert.rejects(completeSessionGeneration({
      isCurrent: () => true, hasContent: true, aborted: false,
      save: async () => { stage("save"); return true; },
      afterSave: () => stage("paint"),
      beforeComplete: async () => stage("title"),
      complete: async () => stage("extensions"),
      afterComplete: () => stage("chain"),
    }), err => err === error);
    assert.equal(calls.at(-1), fail);
    assert.equal(new Set(calls).size, calls.length);
  }
  let releaseSave!: (saved: boolean) => void;
  let current = true;
  let effects = 0;
  const waiting = completeSessionGeneration({
    isCurrent: () => current, hasContent: true, aborted: false,
    save: () => new Promise<boolean>(resolve => { releaseSave = resolve; }),
    afterSave: () => { effects++; },
    complete: async () => { effects++; },
  });
  assert.equal(effects, 0, "callbacks must not run while persistence is pending");
  current = false;
  releaseSave(true);
  assert.deepEqual(await waiting, { status: "stale", saved: true });
  assert.equal(effects, 0, "late save must not repaint or complete a different session");

  // File rename is allowed if the caller still owns the same session/node.
  let file = "old.json";
  const files: string[] = [];
  const renamed = await completeSessionGeneration({
    isCurrent: () => true, hasContent: true, aborted: false,
    save: async () => true,
    beforeComplete: async () => { file = "new.json"; },
    complete: async () => { files.push(file); },
  });
  assert.equal(renamed.status, "completed");
  assert.deepEqual(files, ["new.json"]);
  console.log("session-generation-completion: gating, stale boundaries, failure and rename passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

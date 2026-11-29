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

  // 탭을 닫아 화면 판정이 거짓이어도 세션이 살아 있으면 받은 글은 저장하고, 화면 효과만 건너뛴다.
  const closedCalls: string[] = [];
  const closed = await completeSessionGeneration({
    isCurrent: () => false, canSave: () => true, hasContent: true, aborted: true,
    save: async () => { closedCalls.push("save"); return true; },
    afterSave: () => { closedCalls.push("paint"); },
    complete: async () => { closedCalls.push("extensions"); },
  });
  assert.deepEqual(closed, { status: "stale", saved: true });
  assert.deepEqual(closedCalls, ["save"], "closed view still persists the kept result");
  const deleted = await completeSessionGeneration({
    isCurrent: () => false, canSave: () => false, hasContent: true, aborted: true,
    save: async () => { throw new Error("deleted session must not be saved"); },
    complete: async () => {},
  });
  assert.deepEqual(deleted, { status: "stale", saved: false });

  // 저장 직후 사용자가 이어 써서 화면 판정이 거짓이 돼도, 결과 노드가 남아 있으면 후처리(확장 훅)는 실행한다.
  let viewCurrent = true;
  const moved: string[] = [];
  const typedAfter = await completeSessionGeneration({
    isCurrent: () => viewCurrent, canComplete: () => true, hasContent: true, aborted: false,
    save: async () => { moved.push("save"); viewCurrent = false; return true; },
    afterSave: () => { moved.push("paint"); },
    beforeComplete: async () => { moved.push("title"); },
    complete: async () => { moved.push("extensions"); },
    afterComplete: () => { moved.push("chain"); },
  });
  assert.deepEqual(moved, ["save", "extensions"], "auto translation/illustration/summary still run for the saved node");
  assert.equal(typedAfter.status, "stale");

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

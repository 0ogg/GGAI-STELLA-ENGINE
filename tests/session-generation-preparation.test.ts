import assert from "node:assert/strict";
import { prepareSessionGeneration } from "../src/session/generation-preparation";
import { SessionWorkCoordinator } from "../src/session/work-coordinator";

async function main() {
  const order: string[] = [];
  const source = { expectedLeafId: "old", expectedParentText: "before" };
  const context = { settings: { trimIncomplete: true } };
  const preset = { id: "rotated" };
  const plan = { payload: { kind: "text", prompt: "정확한 전송본\n" } };
  const ready = await prepareSessionGeneration({
    isCurrent: () => true,
    beforeGeneration: async () => { order.push("qr"); source.expectedParentText = "QR body"; },
    captureDocument: () => { order.push("snapshot"); return source; },
    readContext: async () => { order.push("context"); return context; },
    pickPreset: async () => { order.push("preset"); return preset; },
    plan: async (c, p) => { order.push("plan"); assert.equal(c, context); assert.equal(p, preset); return plan; },
  });
  assert.deepEqual(order, ["qr", "snapshot", "context", "preset", "plan"]);
  assert.equal(ready.ok, true);
  if (!ready.ok) throw new Error("expected ready");
  assert.equal(ready.plan, plan, "no rebuilding, copying or mutating planner output");
  assert.equal(ready.context, context);
  source.expectedParentText = "late change";
  assert.equal(ready.snapshot.expectedParentText, "QR body", "baseline is detached and captured after QR");

  // At every async boundary, a switched session or lost lease stops all following work.
  const stages = ["qr", "context", "preset", "plan"] as const;
  for (let stop = -1; stop < stages.length; stop++) {
    const calls: string[] = [];
    let current = stop !== -1;
    const step = async (stage: typeof stages[number]) => {
      calls.push(stage);
      await Promise.resolve();
      if (stage === stages[stop]) current = false;
    };
    const result = await prepareSessionGeneration({
      isCurrent: () => current,
      beforeGeneration: () => step("qr"),
      captureDocument: () => source,
      readContext: async () => { await step("context"); return context; },
      pickPreset: async () => { await step("preset"); return preset; },
      plan: async () => { await step("plan"); return plan; },
    });
    assert.deepEqual(result, { ok: false, reason: "stale-generation" });
    assert.deepEqual(calls, stages.slice(0, stop + 1));
  }

  for (const failedStage of stages) {
    const calls: string[] = [];
    const failure = new Error(failedStage);
    const step = async (stage: typeof stages[number]) => {
      calls.push(stage);
      if (stage === failedStage) throw failure;
    };
    await assert.rejects(prepareSessionGeneration({
      isCurrent: () => true,
      beforeGeneration: () => step("qr"),
      captureDocument: () => source,
      readContext: async () => { await step("context"); return context; },
      pickPreset: async () => { await step("preset"); return preset; },
      plan: async () => { await step("plan"); return plan; },
    }), err => err === failure);
    assert.deepEqual(calls, stages.slice(0, stages.indexOf(failedStage) + 1));
  }
  const coordinator = new SessionWorkCoordinator();
  const session = {};
  const lease = coordinator.acquire(session)!;
  let planned = false;
  const lost = await prepareSessionGeneration({
    isCurrent: () => coordinator.owns(session, lease),
    beforeGeneration: async () => { assert.equal(coordinator.acquire(session), null); },
    captureDocument: () => source,
    readContext: async () => undefined,
    pickPreset: async () => { lease.release(); return undefined; },
    plan: async () => { planned = true; return plan; },
  });
  assert.equal(lost.ok, false);
  assert.equal(planned, false, "lost reservation cannot start expensive request planning");

  const plannerError = { error: "프로필 없음" };
  const errorResult = await prepareSessionGeneration({
    isCurrent: () => true, beforeGeneration: async () => {},
    captureDocument: () => source, readContext: async () => undefined,
    pickPreset: async () => null, plan: async () => plannerError,
  });
  assert.ok(errorResult.ok);
  if (errorResult.ok) assert.equal(errorResult.plan, plannerError, "existing planner errors are preserved");
  console.log("session-generation-preparation: ordering, QR baseline, stale stages, failure and lease tests passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

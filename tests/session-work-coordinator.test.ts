import assert from "node:assert/strict";
import { SessionWorkCoordinator } from "../src/session/work-coordinator";

async function main() {
  const coordinator = new SessionWorkCoordinator();
  const session = { meta: { name: "old" }, nodes: {} };
  const otherSession = { meta: { name: "other" }, nodes: {} };
  const snapshot = JSON.stringify(session);
  const first = coordinator.acquire(session)!;
  assert.ok(first);
  assert.equal(coordinator.acquire(session), null, "another view cannot prepare the same session");
  assert.equal(coordinator.permits(session), false, "unowned live generation cannot bypass preparation");
  assert.equal(coordinator.permits(session, first), true, "explicit send → generation handoff");
  assert.equal(coordinator.owns(otherSession, first), false, "lease is bound to session identity");
  assert.equal(coordinator.permits(session, { release() {} }), false, "lookalike token is not authority");
  const other = coordinator.acquire(otherSession)!;
  assert.ok(other, "independent sessions can run concurrently");
  assert.equal(JSON.stringify(session), snapshot, "locks never modify persisted data");
  session.meta.name = "renamed";
  assert.equal(coordinator.permits(session, first), true, "rename preserves ownership");

  first.release();
  assert.equal(coordinator.permits(session, first), false, "released token is invalid even when idle");
  const second = coordinator.acquire(session)!;
  first.release();
  assert.equal(coordinator.owns(session, second), true, "late cleanup cannot release a new job");
  second.release();
  other.release();

  // Preparation remains reserved across awaits; early return and failure both release it.
  for (const fail of [false, true]) {
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    const run = async () => {
      const lease = coordinator.acquire(session)!;
      try {
        await pending;
        assert.equal(coordinator.permits(session, lease), true);
        if (fail) throw new Error("preparation failed");
        return "early return";
      } finally { lease.release(); }
    };
    const task = run();
    assert.equal(coordinator.acquire(session), null);
    resume();
    if (fail) await assert.rejects(task, /preparation failed/);
    else assert.equal(await task, "early return");
    assert.equal(coordinator.permits(session), true);
  }
  console.log("session-work-coordinator: preparation exclusion, handoff, stale release and failure cleanup passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

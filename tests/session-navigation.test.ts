import assert from "node:assert/strict";
import type { StellaSession, SessionNode } from "../src/types/session";
import { SessionNavigation, type SessionNavigationCommand } from "../src/session/navigation";
import { getChildren, getDeepestLatestDescendant } from "../src/util/session-tree";

function node(id: string, parent: string | null, createdAt: number): SessionNode {
  return { id, parent, createdAt, kind: parent ? "ai-continue" : "root", patches: [] };
}
function fixture(): StellaSession {
  return { schemaVersion: 1, meta: { id: "s", name: "s", scenarioId: "c", mode: "novel",
    rootId: "r", activeLeafId: "b", createdAt: 1, modifiedAt: 1, lastPlayedAt: 1, favorite: false },
    nodes: { r: node("r", null, 1), a: node("a", "r", 2), b: node("b", "a", 3),
      c: node("c", "r", 4), d: node("d", "c", 5) } };
}
const session = fixture();
const history = new SessionNavigation();
const nodesBefore = JSON.stringify(session.nodes);
function go(command: Omit<SessionNavigationCommand, "expectedLeafId"> & { nodeId?: string; latestDescendant?: boolean }) {
  return history.apply(session, { expectedLeafId: session.meta.activeLeafId, ...command } as SessionNavigationCommand);
}
assert.equal(go({ action: "undo" }).ok, true);
assert.equal(session.meta.activeLeafId, "a");
assert.deepEqual(history.redoCandidates(session), ["b"]);
// A second view uses the same history owner, not a separate redo stack.
assert.equal(go({ action: "undo" }).ok, true);
assert.deepEqual(history.redoCandidates(session), ["b", "a"]);
assert.equal(go({ action: "redo" }).ok, true);
assert.equal(session.meta.activeLeafId, "a");
assert.equal(go({ action: "redo" }).ok, true);
assert.equal(session.meta.activeLeafId, "b");
assert.equal(JSON.stringify(session.nodes), nodesBefore, "navigation never rewrites content/attachments/branches");
assert.equal(go({ action: "undo" }).ok, true);
const copiedStack = history.redoCandidates(session) as string[];
copiedStack.length = 0;
assert.deepEqual(history.redoCandidates(session), ["b"]);
const before = JSON.stringify(session);
assert.deepEqual(history.apply(session, { expectedLeafId: "stale", action: "undo" }), { ok: false, reason: "stale-leaf" });
assert.equal(go({ action: "select", nodeId: "missing" }).ok, false);
assert.equal(JSON.stringify(session), before);
assert.deepEqual(history.redoCandidates(session), ["b"], "rejection does not consume history");
// Legacy writers can still move the shared pointer during migration.
session.meta.activeLeafId = "c";
assert.deepEqual(history.redoCandidates(session), []);
assert.equal(go({ action: "redo" }).ok, true);
assert.equal(session.meta.activeLeafId, "d", "never replay b from a different branch");
assert.equal(go({ action: "select", nodeId: "a", latestDescendant: true }).ok, true);
assert.equal(session.meta.activeLeafId, "b");
assert.equal(go({ action: "select", nodeId: "b" }).ok, true, "same target still permits gallery focus");
assert.equal(go({ action: "select", nodeId: "r" }).ok, true);
assert.equal(go({ action: "undo" }).ok, false);
assert.equal(go({ action: "end" }).ok, true);
assert.equal(session.meta.activeLeafId, "d");
assert.equal(go({ action: "end" }).ok, false);
assert.equal(go({ action: "undo" }).ok, true);
history.clear(session);
assert.deepEqual(history.redoCandidates(session), []);
// Corrupt/disconnected/cyclic paths are not navigable.
session.nodes.orphan = node("orphan", "missing", 6);
session.nodes.cycle = node("cycle", "cycle", 7);
session.nodes.otherRoot = node("otherRoot", null, 8);
for (const nodeId of ["orphan", "cycle", "__proto__"]) {
  const snapshot = JSON.stringify(session);
  assert.equal(go({ action: "select", nodeId }).ok, false);
  assert.equal(JSON.stringify(session), snapshot);
}
// Alternate greetings are sibling roots (parent=null): selectable, and navigable from.
assert.equal(go({ action: "select", nodeId: "r" }).ok, true);
assert.equal(go({ action: "select", nodeId: "otherRoot" }).ok, true, "switch to another first message");
assert.equal(session.meta.activeLeafId, "otherRoot");
assert.equal(go({ action: "select", nodeId: "r" }).ok, true, "and back");
assert.equal(session.meta.rootId, "r", "session identity root is unchanged");
delete session.nodes.orphan; delete session.nodes.cycle; delete session.nodes.otherRoot;
// Deleted or reparented candidates must not be replayed just because their ID existed.
const altered = fixture();
const otherHistory = new SessionNavigation();
otherHistory.apply(altered, { expectedLeafId: "b", action: "undo" });
altered.nodes.b.parent = "c";
assert.equal(otherHistory.apply(altered, { expectedLeafId: "a", action: "redo" }).ok, false);
assert.equal(altered.meta.activeLeafId, "a");
delete altered.nodes.b;
assert.equal(otherHistory.apply(altered, { expectedLeafId: "a", action: "redo" }).ok, false);
assert.equal(altered.meta.activeLeafId, "a");
const independent = fixture();
assert.deepEqual(history.redoCandidates(independent), [], "sessions do not share redo history");
independent.nodes.b.id = "wrong-key";
assert.equal(history.apply(independent, { expectedLeafId: "b", action: "undo" }).ok, false);
// Linear-time end lookup: count node-table enumerations, not timing on a particular CPU.
const large = fixture();
large.nodes = { r: node("r", null, 0) };
for (let i = 1; i <= 10000; i++) large.nodes[`n${i}`] = node(`n${i}`, i === 1 ? "r" : `n${i - 1}`, i);
let enumerations = 0;
large.nodes = new Proxy(large.nodes, { ownKeys(target) { enumerations++; return Reflect.ownKeys(target); } });
assert.equal(getDeepestLatestDescendant(large, "r")?.id, "n10000");
assert.equal(enumerations, 1, "end lookup must not scan the whole tree at every depth");
large.nodes.tie = node("tie", "r", 1);
assert.equal(getDeepestLatestDescendant(large, "r")?.id, "tie", "stable timestamp tie order");
// Preserve the legacy latest-child choice across branches and equal timestamps.
let seed = 314159;
const random = (limit: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % limit; };
for (let run = 0; run < 30; run++) {
  const tree = fixture();
  tree.nodes = { r: node("r", null, 0) };
  const ids = ["r"];
  for (let i = 0; i < 200; i++) {
    const id = `p${i}`;
    tree.nodes[id] = node(id, ids[random(ids.length)], random(8));
    ids.push(id);
  }
  for (const start of ids) {
    let legacy = tree.nodes[start];
    while (true) {
      const children = getChildren(tree, legacy.id);
      if (!children.length) break;
      legacy = children[children.length - 1];
    }
    assert.equal(getDeepestLatestDescendant(tree, start)?.id, legacy.id);
  }
}
console.log("session-navigation: shared history, branch isolation, atomic rejection, linear lookup passed");

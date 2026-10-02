import assert from "node:assert/strict";
import { pruneSessionTree, type PruneSessionTree } from "../src/session/tree-command";
import type { StellaSession } from "../src/types/session";

function fixture(): StellaSession {
  return JSON.parse(JSON.stringify({
    schemaVersion: 1, future: { keep: true },
    meta: { rootId: "r", activeLeafId: "b", future: 1 },
    nodes: Object.fromEntries([["r", null], ["a", "r"], ["b", "a"], ["c", "r"], ["d", "c"]].map(([id, parent]) =>
      [id, { id, parent, kind: id === "r" ? "root" : "user-write", patches: [], createdAt: 1,
        attachments: [{ path: "assets/" + id }], future: { keep: true } }])),
  }));
}
for (const action of ["delete-descendants", "keep-line"] as const) {
  const s = fixture(), meta = s.meta, nodes = s.nodes, root = s.nodes.r, a = s.nodes.a;
  const expected = action === "keep-line" ? ["b", "c", "d"] : ["b"];
  const result = pruneSessionTree(s, { expectedLeafId: "b", nodeId: "a", action, expectedDeleteIds: expected });
  assert.equal(result.ok, true);
  assert.equal(s.meta, meta); assert.equal(s.nodes, nodes); assert.equal(s.nodes.r, root); assert.equal(s.nodes.a, a);
  assert.equal(s.meta.activeLeafId, "a");
  assert.deepEqual(a.attachments, [{ path: "assets/a" }]);
  for (const id of expected) assert.ok(!s.nodes[id]);
}
for (const defect of ["stale-leaf", "added-child", "wrong-set", "duplicate-set", "orphan-target", "cycle", "invalid-root"]) {
  const s = fixture();
  const c: PruneSessionTree = { expectedLeafId: "b", nodeId: "a", action: "delete-descendants", expectedDeleteIds: ["b"] };
  if (defect === "stale-leaf") c.expectedLeafId = "r";
  if (defect === "added-child") s.nodes.e = { ...s.nodes.b, id: "e" };
  if (defect === "wrong-set") c.expectedDeleteIds = ["c"];
  if (defect === "duplicate-set") c.expectedDeleteIds = ["b", "b"];
  if (defect === "orphan-target") s.nodes.a.parent = "missing";
  if (defect === "cycle") s.nodes.a.parent = "b";
  if (defect === "invalid-root") s.nodes.r.parent = "a";
  const before = JSON.stringify(s);
  assert.equal(pruneSessionTree(s, c).ok, false, defect);
  assert.equal(JSON.stringify(s), before, defect + " must be atomic");
}
const long = fixture();
let parent = "b";
const ids = ["b"];
for (let i = 0; i < 10000; i++) {
  const id = "n" + i;
  long.nodes[id] = { id, parent, kind: "user-write", patches: [], createdAt: i };
  parent = id; ids.push(id);
}
assert.equal(pruneSessionTree(long, { expectedLeafId: "b", nodeId: "a", action: "delete-descendants", expectedDeleteIds: ids }).ok, true);
assert.deepEqual(Object.keys(long.nodes).sort(), ["a", "c", "d", "r"]);
console.log("session-tree-command: exact confirmation scope, retained payloads, atomic rejection and long chains passed");

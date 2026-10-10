import assert from "node:assert/strict";
import { planSessionRender } from "../src/session/render-plan";
const items = Array.from({ length: 10000 }, (_, i) => ({ key: String(i), value: "text:" + i }));
const first = planSessionRender(new Map<string, string>(), items);
assert.equal(first.changed.size, 10000);
assert.equal(planSessionRender(first.snapshot, items).changed.size, 0);
items[345] = { key: "345", value: "edited" };
const edit = planSessionRender(first.snapshot, items);
assert.deepEqual([...edit.changed], ["345"]);
assert.equal(first.snapshot.get("345"), "text:345", "previous publication is immutable");
const branch = planSessionRender(edit.snapshot, items.slice(0, 500));
assert.equal(branch.removed.size, 9500);
assert.equal(branch.snapshot.size, 500, "inactive path entries are pruned");
assert.throws(() => planSessionRender(branch.snapshot, [items[0], items[0]]), /Duplicate/);
assert.equal(branch.snapshot.size, 500, "rejected plans leave previous state intact");
const el = {};
const widgets = planSessionRender(new Map(), [{ key: "0", value: { at: 2, el } }]);
assert.equal(planSessionRender(widgets.snapshot, [{ key: "0", value: { at: 2, el } }],
  (a, b) => a.at === b.at && a.el === b.el).changed.size, 0);
assert.equal(planSessionRender(widgets.snapshot, [{ key: "0", value: { at: 3, el } }],
  (a, b) => a.at === b.at && a.el === b.el).changed.size, 1);
console.log("Session render contract: 10k entries, isolated change, branch pruning, duplicate rejection, widget identity passed");


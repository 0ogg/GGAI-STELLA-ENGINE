import assert from "node:assert/strict";
import { SessionRangeSources, mapUnchangedRange } from "../src/session/range-anchor";
import { SessionDocumentCache } from "../src/session/document-cache";
import { applySessionEdit } from "../src/session/edit-command";
import { createBlankSession } from "../src/util/new-session";
import type { Patch } from "../src/types/session";

function fixture() {
  const session = createBlankSession("story", "scenario", "앞\nNo.\nNo.\n끝😀");
  const cache = new SessionDocumentCache(), anchors = new SessionRangeSources();
  let revision = 0;
  const read = (leaf = session.meta.activeLeafId) => cache.read(session, revision, leaf);
  const source = anchors.capture(session, read())!;
  const edit = (patches: Patch[]) => {
    const result = applySessionEdit(session, { id: "edit-" + revision, expectedLeafId: session.meta.activeLeafId,
      expectedText: read().text, kind: "user-edit", createdAt: revision, patches }, read);
    assert.ok(result.ok);
    cache.transition(session, revision, ++revision, "retain");
  };
  const resolve = (from = 6, to = 9, expected = "No.") => anchors.resolve(session, source, from, to, expected, read);
  return { session, cache, anchors, source, read, edit, resolve };
}
const spans = (text: string) => [{ author: "user" as const, text }];
{
  const f = fixture();
  assert.ok(Object.isFrozen(f.source));
  f.edit([{ op: "replace", from: 0, to: 0, spans: spans("prefix😀\n") }]);
  const mapped = f.resolve();
  assert.ok(mapped.ok);
  if (mapped.ok) { assert.equal(mapped.from, 15); assert.equal(mapped.to, 18); }
  assert.equal(f.read().text.slice(6, 9) === "No.", false);
  f.edit([{ op: "replace", from: 9, to: 10, spans: spans("새 앞") }]);
  assert.ok(f.resolve().ok, "edits strictly before selection track shifts");
  f.edit([{ op: "append", spans: spans("\n뒤") }]);
  assert.ok(f.resolve().ok, "append does not enlarge selection");
}
for (const patch of [
  { op: "replace", from: 7, to: 7, spans: spans("X") },
  { op: "delete", from: 6, to: 9 },
  { op: "replace", from: 6, to: 9, spans: spans("No.") },
] as Patch[]) {
  const f = fixture(); f.edit([patch]);
  assert.deepEqual(f.resolve(), { ok: false, reason: "range-changed" }, "even identical replacement changed target identity");
}
{
  const f = fixture();
  f.edit([{ op: "replace", from: 6, to: 6, spans: spans("L") },
    { op: "replace", from: 10, to: 10, spans: spans("R") }]);
  const mapped = f.resolve(); assert.ok(mapped.ok);
  if (mapped.ok) assert.deepEqual([mapped.from, mapped.to, mapped.projection.textRange(mapped.from, mapped.to)], [7, 10, "No."]);
  assert.equal(f.resolve(6, 6, "").ok, false, "point anchors are not nonempty range anchors");
  assert.equal(f.resolve(NaN, 9).ok, false);
  assert.equal(f.resolve(6, 9, "wrong").ok, false);
}
{
  const f = fixture();
  f.edit([{ op: "append", spans: spans("branch A") }]);
  const childSource = f.anchors.capture(f.session, f.read())!;
  f.session.meta.activeLeafId = f.session.meta.rootId;
  f.edit([{ op: "append", spans: spans("branch B") }]);
  assert.deepEqual(f.anchors.resolve(f.session, childSource, 6, 9, "No.", f.read), { ok: false, reason: "different-branch" });
  assert.ok(f.resolve().ok, "anchor at common ancestor can follow either child branch");
}
{
  const f = fixture();
  const clone = JSON.parse(JSON.stringify(f.session));
  assert.equal(f.anchors.resolve(clone, f.source, 6, 9, "No.", f.read).ok, false);
  assert.equal(f.anchors.resolve(f.session, JSON.parse(JSON.stringify(f.source)), 6, 9, "No.", f.read).ok, false);
  f.session.nodes = JSON.parse(JSON.stringify(f.session.nodes));
  assert.deepEqual(f.resolve(), { ok: false, reason: "stale-source" }, "reload cannot silently rebind runtime source");
}
{
  const f = fixture();
  f.session.nodes[f.source.leafId].patches = [{ op: "append", spans: spans("different source") }];
  const freshRead = (leaf: string) => new SessionDocumentCache().read(f.session, 1, leaf);
  assert.deepEqual(f.anchors.resolve(f.session, f.source, 6, 9, "No.", freshRead), { ok: false, reason: "stale-source" });
}
assert.deepEqual(mapUnchangedRange(4, 7, { op: "delete", from: 1, to: 4 }), { from: 1, to: 4 });
assert.deepEqual(mapUnchangedRange(4, 7, { op: "replace", from: 7, to: 9, spans: spans("tail") }), { from: 4, to: 7 });
// Independent character-identity oracle, including duplicate text and UTF-16 splits.
let seed = 0x42abcdef;
const next = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
for (let trial = 0; trial < 40; trial++) {
  const f = fixture();
  let identities = Array.from({ length: f.read().length }, (_, i) => i);
  let valid = true;
  for (let i = 0; i < 25; i++) {
    const from = next(identities.length + 1), to = from + next(identities.length - from + 1);
    const text = ["No.", "😀", "\n", ""][next(4)];
    const patch: Patch = i % 3 === 0 ? { op: "append", spans: spans(text) }
      : i % 3 === 1 ? { op: "replace", from, to, spans: spans(text) } : { op: "delete", from, to };
    const added = Array.from({ length: patch.op === "delete" ? 0 : text.length }, () => -1);
    if (patch.op === "append") identities.push(...added);
    else identities.splice(from, to - from, ...added);
    const position = identities.indexOf(6);
    valid = valid && position >= 0 && identities[position + 1] === 7 && identities[position + 2] === 8;
    f.edit([patch]);
    const result = f.resolve();
    assert.equal(result.ok, valid);
    if (result.ok) assert.deepEqual([result.from, result.to], [position, position + 3]);
  }
}
console.log("session-range-anchor: repeated passages, mapped boundaries, conflicts, branches and runtime ownership passed");

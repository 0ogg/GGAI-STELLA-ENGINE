import assert from "node:assert/strict";
import { SessionDocumentCache } from "../src/session/document-cache";
import { applySessionEdit } from "../src/session/edit-command";
import { createBlankSession } from "../src/util/new-session";
import { applyPatch, normalize, buildSpans, spansToText } from "../src/util/session-text";
import { piecesFromSpans, patchPieces, pieceSpans, pieceText, pieceLineAt, pieceLineStart, type PieceTree } from "../src/session/piece-tree";
import type { Patch, StellaSession } from "../src/types/session";

const cache = new SessionDocumentCache();
const session = createBlankSession("story", "scenario", "한글😀\ntext");
let revision = 0;
const originalNode = session.nodes[session.meta.rootId];
(originalNode as any).future = { preserve: true };
const first = cache.read(session, revision);
assert.equal(cache.read(session, revision), first);
assert.equal(cache.inspect(session).replayedNodes, 1);
assert.ok(Object.isFrozen(first) && Object.isFrozen(first.spans) && Object.isFrozen(first.spans[0]));
assert.throws(() => { (first.spans[0] as any).text = "poison"; });
assert.equal(spansToText(buildSpans(session)), first.text);

let random = 0x123456;
function next(n: number) {
  random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
  return random % n;
}
const alphabet = ["한", "😀", "\n", "", "xy", "\r\n", "あ"];
for (let i = 0; i < 400; i++) {
  const before = cache.read(session, revision);
  const from = next(before.text.length + 1);
  const to = from + next(before.text.length - from + 1);
  const spans = [{ author: i % 2 ? "ai" as const : "user" as const, text: alphabet[next(alphabet.length)] }];
  const patches: Patch[] = i % 3 === 0 ? [{ op: "append", spans }] :
    i % 3 === 1 ? [{ op: "replace", from, to, spans }] : [{ op: "delete", from, to }];
  if (i % 7 === 0) patches.push({ op: "append", spans: [{ author: "user", text: "tail" }] });
  const result = applySessionEdit(session, { id: "edit-" + i, kind: "user-edit",
    expectedLeafId: session.meta.activeLeafId, expectedText: before.text, createdAt: i, patches },
    () => before.spans.map(span => ({ ...span })));
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("unexpected rejection");
  cache.transition(session, revision, ++revision, "retain");
  const after = cache.read(session, revision);
  assert.deepEqual(after.spans, buildSpans(session), "author boundaries and UTF-16 patch semantics match full replay");
  assert.equal(after.text, spansToText(buildSpans(session)));
}
assert.equal(cache.inspect(session).replayedNodes, 401, "400 approved child edits must not replay ancestor patches");
assert.equal(session.nodes[session.meta.rootId], originalNode);
assert.deepEqual((originalNode as any).future, { preserve: true });
assert.equal(first.text, "한글😀\ntext");

const currentLeaf = session.meta.activeLeafId;
session.meta.activeLeafId = session.meta.rootId;
assert.equal(cache.read(session, ++revision).text, first.text, "branch navigation falls back safely");
session.meta.activeLeafId = currentLeaf;
assert.deepEqual(cache.read(session, ++revision).spans, buildSpans(session));
// A revision change with the same leaf must invalidate an in-place generation update.
originalNode.patches = [{ op: "append", spans: [{ author: "ai", text: "changed" }] }];
assert.deepEqual(cache.read(session, ++revision).spans, buildSpans(session));
const beforeSwap = cache.read(session, revision);
session.nodes = JSON.parse(JSON.stringify(session.nodes));
assert.notEqual(cache.read(session, revision), beforeSwap, "replaced node maps cannot reuse a projection");
const other: StellaSession = JSON.parse(JSON.stringify(session));
assert.notEqual(cache.read(other, revision), cache.read(session, revision), "revision is scoped to object lifetime");
const invalidBefore = cache.read(session, revision);
const rejected = applySessionEdit(session, {
  id: "rejected", kind: "user-edit", expectedLeafId: currentLeaf, expectedText: "stale",
  patches: [{ op: "delete", from: 0, to: 1 }], createdAt: 1000,
}, () => invalidBefore.spans.map(span => ({ ...span })));
assert.equal(rejected.ok, false);
assert.equal(cache.read(session, revision), invalidBefore);
cache.transition(session, revision - 1, revision, "retain");
assert.notEqual(cache.read(session, revision), invalidBefore, "missed revision cannot advance an old baseline");
console.log("session-document-cache: 400 differential edits, one history replay, immutable projections and invalidation passed");

// Exercise production cache (no reference replay injection), including large histories.
const history = createBlankSession("long", "scenario", "시작😀\r\n");
history.nodes[history.meta.rootId].patches = [{ op: "append", spans: [{ author: "user", text: "시작😀\r\n" }] }];
for (let i = 0; i < 10000; i++) {
  const id = "history-" + i;
  history.nodes[id] = { id, parent: history.meta.activeLeafId, kind: "user-write", createdAt: i,
    patches: [{ op: "append", spans: [{ author: i % 2 ? "ai" : "user", text: "한😀\n" }] }] };
  history.meta.activeLeafId = id;
}
const production = new SessionDocumentCache();
let rev = 0;
const long = production.read(history, rev);
assert.equal(long.length, 40006);
assert.equal(long.lineCount, 10002);
assert.equal(production.inspect(history).materializations, 0, "length/line count do not flatten");
assert.equal(production.inspect(history).paragraphMaterializations, 0);
assert.equal(long.textRange(0, 7), "시작😀\r\n한");
assert.equal(production.inspect(history).materializations, 0, "range reads do not flatten");
assert.equal(long.paragraphs.length, 10001);
assert.equal(new Set(long.paragraphs.map(p => p.id)).size, 10001);
assert.equal(production.inspect(history).paragraphMaterializations, 1, "paragraph enumeration flattens once on demand");
assert.deepEqual(long.spans, buildSpans(history));
assert.equal(long.text, spansToText(buildSpans(history)));
const initialStats = production.inspect(history);
assert.equal(initialStats.replayedNodes, 10001);
assert.ok(initialStats.cachedRoots <= initialStats.limit);
for (let i = 0; i < 100; i++) {
  production.transition(history, rev, ++rev, "retain");
  assert.equal(production.read(history, rev).text, long.text);
}
assert.equal(production.inspect(history).materializations, initialStats.materializations, "metadata/save retain flattened content");
for (let i = 0; i < 100; i++) {
  const before = production.read(history, rev);
  const result = applySessionEdit(history, { id: "increment-" + i, expectedLeafId: history.meta.activeLeafId,
    expectedText: before.text, kind: "user-edit", createdAt: i,
    patches: [{ op: "replace", from: 123, to: 124, spans: [{ author: "user", text: "x" }] }] }, () => before);
  assert.ok(result.ok);
  production.transition(history, rev, ++rev, "retain");
  assert.equal(production.read(history, rev).length, long.length);
}
assert.equal(production.inspect(history).replayedNodes, 10101, "one new node per edit, no ancestor replay");
assert.deepEqual(production.read(history, rev).spans, buildSpans(history));
const selected = history.meta.activeLeafId;
const parent = history.nodes[selected].parent!;
const replayCount = production.inspect(history).replayedNodes;
assert.deepEqual(production.read(history, rev, parent).spans, buildSpans(history, parent));
assert.deepEqual(production.read(history, rev, selected).spans, buildSpans(history, selected));
assert.equal(production.inspect(history).replayedNodes, replayCount, "cached branch selection reuses roots");
assert.ok(production.inspect(history).cachedRoots <= 16);
assert.throws(() => long.textRange(NaN, 1), RangeError);
assert.equal(long.text, "시작😀\r\n" + "한😀\n".repeat(10000), "old projection remains immutable");

function checkTree(tree: PieceTree): void {
  if (!tree) return;
  assert.ok(Object.isFrozen(tree));
  if ("span" in tree) {
    assert.ok(tree.length > 0 && tree.length <= 1024);
    assert.equal(tree.length, tree.span.text.length);
    assert.equal(tree.breaks, tree.span.text.split("\n").length - 1);
    assert.equal(tree.height, 1);
  } else {
    checkTree(tree.left); checkTree(tree.right);
    assert.ok(Math.abs(tree.left.height - tree.right.height) <= 1, "AVL balance");
    assert.equal(tree.length, tree.left.length + tree.right.length);
    assert.equal(tree.breaks, tree.left.breaks + tree.right.breaks);
    assert.equal(tree.height, 1 + Math.max(tree.left.height, tree.right.height));
  }
}
let reference = [{ author: "user" as const, text: ("한😀\r\n" + "abc").repeat(1000) }] as import("../src/types/session").Span[];
let tree = piecesFromSpans(reference);
const oldTree = tree, oldText = pieceText(tree);
for (let i = 0; i < 1500; i++) {
  const text = spansToText(reference);
  const from = next(text.length + 1), to = from + next(Math.min(100, text.length - from) + 1);
  const spans = [{ author: i % 2 ? "ai" as const : "user" as const, text: alphabet[next(alphabet.length)].repeat(next(30)) }];
  const patch: Patch = i % 3 === 0 ? { op: "append", spans } : i % 3 === 1
    ? { op: "replace", from, to, spans } : { op: "delete", from, to };
  reference = normalize(applyPatch(reference, patch));
  tree = patchPieces(tree, patch);
  checkTree(tree);
  assert.deepEqual(pieceSpans(tree), reference);
  const expected = spansToText(reference);
  assert.equal(pieceText(tree), expected);
  const offset = next(expected.length + 1);
  assert.equal(pieceText(tree, offset, offset + 31), expected.slice(offset, offset + 31));
  assert.equal(pieceLineAt(tree, offset), expected.slice(0, offset).split("\n").length - 1);
  const starts = [0];
  for (let p = 0; p < expected.length; p++) if (expected[p] === "\n") starts.push(p + 1);
  for (let line = 0; line <= starts.length; line++) assert.equal(pieceLineStart(tree, line), starts[line] ?? expected.length);
}
assert.equal(pieceText(oldTree), oldText, "persistent tree keeps previous snapshots");
const shared = patchPieces(oldTree, { op: "replace", from: 4500, to: 4501, spans: [{ author: "ai", text: "Z" }] });
const identities = new Set<PieceTree>();
function collect(t: PieceTree, set: Set<PieceTree>) { if (!t) return; set.add(t); if ("left" in t) { collect(t.left, set); collect(t.right, set); } }
collect(oldTree, identities);
const afterIdentities = new Set<PieceTree>(); collect(shared, afterIdentities);
assert.ok([...identities].filter(t => afterIdentities.has(t)).length > identities.size / 2, "local edit structurally shares unaffected pieces");
for (let i = 0; i < 10000; i++) tree = patchPieces(tree, { op: "append", spans: [{ author: "ai", text: "x" }] });
checkTree(tree);
assert.ok(tree!.height < 24, "long streaming history stays balanced");
console.log("session-document-cache: 10k history, bounded roots, lazy indexes, 1500 differential AVL edits and structural sharing passed");

import assert from "node:assert/strict";
import { SessionDocumentCache } from "../src/session/document-cache";
import { applySessionEdit } from "../src/session/edit-command";
import { createBlankSession } from "../src/util/new-session";
import { buildSpans, spansToText } from "../src/util/session-text";
import type { Patch, StellaSession } from "../src/types/session";

let replays = 0;
const cache = new SessionDocumentCache((session) => { replays++; return buildSpans(session); });
const session = createBlankSession("story", "scenario", "한글😀\ntext");
let revision = 0;
const originalNode = session.nodes[session.meta.rootId];
(originalNode as any).future = { preserve: true };
const first = cache.read(session, revision);
assert.equal(cache.read(session, revision), first);
assert.equal(replays, 1);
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
  cache.advance(session, revision, ++revision, result.node);
  const after = cache.read(session, revision);
  assert.deepEqual(after.spans, buildSpans(session), "author boundaries and UTF-16 patch semantics match full replay");
  assert.equal(after.text, spansToText(buildSpans(session)));
}
assert.equal(replays, 1, "400 approved child edits must not replay ancestor patches");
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
cache.advance(session, revision - 1, revision, session.nodes[currentLeaf]);
assert.notEqual(cache.read(session, revision), invalidBefore, "missed revision cannot advance an old baseline");
console.log("session-document-cache: 400 differential edits, one history replay, immutable projections and invalidation passed");

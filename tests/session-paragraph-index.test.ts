import assert from "node:assert/strict";
import { SessionDocumentCache } from "../src/session/document-cache";
import { createRangeAnchor, resolveRangeAnchor } from "../src/session/range-anchor";
import { applySessionEdit } from "../src/session/edit-command";
import { SessionGenerations } from "../src/session/generation";
import { createBlankSession } from "../src/util/new-session";
import { tokenizeParagraphs } from "../src/util/translate-paragraphs";
import { buildSpans, spansToText } from "../src/util/session-text";
import type { Patch, StellaSession } from "../src/types/session";

const spans = (text: string) => [{ author: "user" as const, text }];
function fixture(text = "Alpha\nBeta\nNo.\nNo.\n😀\r\n終") {
  const session = createBlankSession("story", "scenario", text);
  const cache = new SessionDocumentCache(); let revision = 0, counter = 0;
  const read = (leaf = session.meta.activeLeafId) => cache.read(session, revision, leaf);
  const edit = (patches: Patch[]) => {
    const result = applySessionEdit(session, { id: "n-" + counter++, kind: "user-edit", createdAt: counter,
      expectedLeafId: session.meta.activeLeafId, expectedText: read().text, patches }, read);
    assert.ok(result.ok);
    cache.transition(session, revision, ++revision, "retain");
    return read();
  };
  const verify = () => {
    const projection = read(), json = JSON.stringify(session);
    const clone = JSON.parse(json) as StellaSession;
    const cold = new SessionDocumentCache().read(clone, 0);
    assert.deepEqual(projection.paragraphs, cold.paragraphs, "warm replay and disk reload produce the same IDs");
    assert.equal(projection.checkpoint, cold.checkpoint);
    assert.equal(projection.text, spansToText(buildSpans(session)));
    assert.deepEqual(projection.paragraphs.map(p => ({ kind: "paragraph", hash: p.hash, source: p.source })),
      tokenizeParagraphs(projection.text).filter(t => t.kind === "paragraph"), "legacy translation keys and CR/LF semantics unchanged");
    assert.equal(new Set(projection.paragraphs.map(p => p.id)).size, projection.paragraphs.length);
    for (const p of projection.paragraphs) {
      assert.ok(Object.isFrozen(p));
      assert.equal(projection.textRange(p.from, p.to), p.source);
    }
    assert.equal(JSON.stringify(session), json, "derived identities are never written into JSON v1");
  };
  return { session, cache, read, edit, verify };
}
{
  const f = fixture(); const original = f.read().paragraphs;
  assert.notEqual(original[2].id, original[3].id, "repeated content is not identity");
  f.edit([{ op: "replace", from: 1, to: 3, spans: spans("longer") }]);
  assert.deepEqual(f.read().paragraphs.map(p => p.id), original.map(p => p.id));
  const before = f.read();
  f.edit([{ op: "replace", from: 0, to: 0, spans: spans("Intro\n") }]);
  assert.deepEqual(f.read().paragraphs.slice(1).map(p => p.id), before.paragraphs.map(p => p.id), "prepend new paragraph follows original content");
  const beta = f.read().paragraphs.find(p => p.source === "Beta")!;
  f.edit([{ op: "replace", from: beta.from, to: beta.to, spans: spans("Changed") }]);
  assert.equal(f.read().paragraphs.find(p => p.source === "Changed")!.id, beta.id, "whole paragraph edit preserves identity, not validity");
  f.verify();
}
{
  const f = fixture("paragraph");
  const id = f.read().paragraphs[0].id;
  f.edit([{ op: "replace", from: 0, to: 9, spans: spans("\n\nReplacement\nTail") }]);
  assert.equal(f.read().paragraphs[0].id, id, "leading separators in replacement do not discard first replacement identity");
  assert.notEqual(f.read().paragraphs[1].id, id);
  f.verify();
}
{
  const f = fixture("abcdef\nnext");
  const id = f.read().paragraphs[0].id, nextId = f.read().paragraphs[1].id;
  f.edit([{ op: "replace", from: 3, to: 3, spans: spans("\n") }]);
  const split = f.read(); assert.equal(split.paragraphs[0].id, id);
  assert.notEqual(split.paragraphs[1].id, id);
  assert.equal(split.paragraphs[2].id, nextId);
  f.edit([{ op: "delete", from: 3, to: 4 }]);
  assert.deepEqual(f.read().paragraphs.map(p => p.id), [id, nextId], "merge retains left ID and retires right");
  assert.deepEqual(f.read(split.leafId).paragraphs, split.paragraphs, "undo recovers split identity");
  f.verify();
  f.edit([{ op: "delete", from: 0, to: 7 }]);
  assert.equal(f.read().paragraphs[0].id, nextId, "deleting whole first paragraph does not steal successor ID");
  f.edit([{ op: "delete", from: 0, to: 1 }]);
  assert.equal(f.read().paragraphs[0].id, nextId, "deleting a prefix keeps remaining paragraph identity");
  f.verify();
}
{
  const f = fixture("root");
  const parent = f.session.meta.activeLeafId;
  const a = f.edit([{ op: "append", spans: spans("\nsame") }]);
  f.session.meta.activeLeafId = parent;
  const b = f.edit([{ op: "append", spans: spans("\nsame") }]);
  assert.equal(a.paragraphs[0].id, b.paragraphs[0].id);
  assert.notEqual(a.paragraphs[1].id, b.paragraphs[1].id, "sibling births are distinct");
  f.verify();
}
{
  const f = fixture();
  const p = f.read().paragraphs[3];
  const anchor = createRangeAnchor(f.session, f.read(), p.from, p.to)!;
  const json = JSON.stringify(anchor);
  f.edit([{ op: "replace", from: 0, to: 0, spans: spans("prefix😀\n") }]);
  const cloned = JSON.parse(JSON.stringify(f.session));
  const cache = new SessionDocumentCache();
  const read = (leaf: string) => cache.read(cloned, 0, leaf);
  const result = resolveRangeAnchor(cloned, JSON.parse(json), read);
  assert.ok(result.ok);
  if (result.ok) { assert.equal(result.from, p.from + 9); assert.equal(result.projection.textRange(result.from, result.to), "No."); }
  for (const corrupt of [
    { ...anchor, version: 2 }, { ...anchor, from: -1 }, { ...anchor, to: NaN },
    { ...anchor, paragraphIds: ["wrong"] }, { ...anchor, checkpoint: "wrong" }, { ...anchor, sessionId: "other" }, null,
  ]) assert.equal(resolveRangeAnchor(cloned, corrupt, read).ok, false);
  const root = cloned.nodes[cloned.meta.rootId];
  root.patches[0].spans[0].text = "X" + root.patches[0].spans[0].text.slice(1);
  assert.equal(resolveRangeAnchor(cloned, anchor, leaf => new SessionDocumentCache().read(cloned, 1, leaf)).ok, false);
  f.edit([{ op: "replace", from: p.from + 9, to: p.to + 9, spans: spans("No.") }]);
  assert.equal(resolveRangeAnchor(f.session, anchor, f.read).ok, false, "identical replacement does not restore attachment validity");
}
for (const affinity of ["before", "after"] as const) {
  const f = fixture("abc");
  const point = createRangeAnchor(f.session, f.read(), 3, 3, affinity)!;
  f.edit([{ op: "append", spans: spans("😀") }]);
  const result = resolveRangeAnchor(f.session, JSON.parse(JSON.stringify(point)), f.read);
  assert.ok(result.ok); if (result.ok) assert.equal(result.from, affinity === "before" ? 3 : 5);
}
{
  const f = fixture("abc\ndef");
  const middle = createRangeAnchor(f.session, f.read(), 2, 2)!;
  const anchor = createRangeAnchor(f.session, f.read(), 4, 7)!;
  f.edit([{ op: "delete", from: 1, to: 3 }, { op: "replace", from: 2, to: 2, spans: spans("extra\n") }]);
  assert.equal(resolveRangeAnchor(f.session, middle, f.read).ok, false, "point strictly inside removed text detaches");
  assert.equal(resolveRangeAnchor(f.session, anchor, f.read).ok, true);
  f.verify();
  const branchSource = createRangeAnchor(f.session, f.read(), 0, 1)!;
  f.session.meta.activeLeafId = f.session.meta.rootId;
  f.edit([{ op: "append", spans: spans("sibling") }]);
  assert.equal(resolveRangeAnchor(f.session, JSON.parse(JSON.stringify(branchSource)), f.read).ok, false);
  delete f.session.nodes[branchSource.leafId];
  assert.equal(resolveRangeAnchor(f.session, branchSource, f.read).ok, false, "pruning does not fuzzy-rebind an anchor");
}
let seed = 1234567;
const next = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
const f = fixture();
for (let i = 0; i < 350; i++) {
  const length = f.read().length, from = next(length + 1), to = from + next(length - from + 1);
  const text = ["\n\n", "😀", "No.\nNo.", "\r\n", "", "日本語", "x"][next(7)];
  f.edit([i % 3 === 0 ? { op: "append", spans: spans(text) } : i % 3 === 1
    ? { op: "replace", from, to, spans: spans(text) } : { op: "delete", from, to }]);
  f.verify();
}
{
  const session = createBlankSession("stream", "scenario", "start");
  const cache = new SessionDocumentCache(), generations = new SessionGenerations();
  let revision = 0, text = "";
  const read = () => cache.read(session, revision);
  const parent = session.meta.activeLeafId;
  const before = read().paragraphs[0].id;
  assert.ok(generations.begin(session, { expectedLeafId: parent, expectedParentText: "start",
    node: { id: "stream", parent, kind: "ai-continue", createdAt: 1,
      patches: [{ op: "append", spans: spans("") }] } }).ok === false, "generation author validation");
  assert.ok(generations.begin(session, { expectedLeafId: parent, expectedParentText: "start",
    node: { id: "stream", parent, kind: "ai-continue", createdAt: 1,
      patches: [{ op: "append", spans: [{ author: "ai", text: "" }] }] } }).ok);
  cache.transition(session, revision, ++revision, "retain");
  const old = read();
  const oldCheckpoint = old.checkpoint;
  for (let i = 0; i < 120; i++) {
    text += ["x", "\n", "\nNo.", "😀", "\r", "\n"][i % 6];
    assert.ok(generations.update(session, "stream", text).ok);
    cache.transition(session, revision, ++revision, "node", "stream");
    const warm = read(), cold = new SessionDocumentCache().read(JSON.parse(JSON.stringify(session)), 0);
    assert.deepEqual(warm.paragraphs, cold.paragraphs, "stream chunk boundaries cannot change paragraph IDs");
    assert.equal(warm.checkpoint, cold.checkpoint);
    assert.equal(warm.paragraphs[0].id, before);
  }
  assert.equal(old.checkpoint, oldCheckpoint, "published checkpoint does not observe later patch mutation");
  assert.equal(old.text, "start");
}
console.log("session-paragraph-index: stable IDs, splits/merges, legacy keys, JSON anchors, points and 350 cold/warm replay cases passed");

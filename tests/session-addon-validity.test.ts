import assert from "node:assert/strict";
import { createBlankSession } from "../src/util/new-session";
import { SessionDocumentCache } from "../src/session/document-cache";
import { projectSessionAddons, type SessionAddonSnapshot } from "../src/session/addons";
import { assessSessionAddons } from "../src/session/addon-validity";
import { createRangeAnchor } from "../src/session/range-anchor";
import { applySessionEdit } from "../src/session/edit-command";
import { legacyParagraphKey } from "../src/util/translate-paragraphs";
import type { Patch } from "../src/types/session";

const session = createBlankSession("validity", "scenario", "First\nNo.\nOther\nNo.");
const root = session.meta.rootId;
let revision = 0;
const cache = new SessionDocumentCache();
const read = (leaf = session.meta.activeLeafId) => cache.read(session, revision, leaf);
const ps = read().paragraphs;
const entry = (source: string, text = "번역") => ({ source, activeVariantId: "v", variants: { v: { text }, old: { text: "old" } } });
const key = ps[1].hash, otherKey = ps[3].hash, legacy = legacyParagraphKey(key);
const snapshot = projectSessionAddons(session, revision, {
  "translations.json": { status: "loaded", source: "disk", value: { schemaVersion: 1,
    paragraphs: { [key]: entry("No."), [legacy]: entry("No."), bad: entry("Wrong") },
    pendingReflections: { [key]: { en: "No.", ko: "초고" } }, pendingDraft: "보존할 초고" } },
  "illustrations.json": { status: "loaded", source: "disk", value: { schemaVersion: 1, nodes: {
    [root]: { activeVariantId: "v", variants: { v: { path: "assets/a.png", sourceNodeId: root } } },
    gone: { activeVariantId: "v", variants: { v: { path: "assets/gone.png" } } } } } },
  "summaries.json": { status: "loaded", source: "disk", value: { schemaVersion: 1, anchors: {
    [root]: { nodeId: root, events: "사건", state: "상태" } }, compactions: {
    [root]: { throughNodeId: root, events: "압축", state: "상태" } } } },
});
const original = JSON.stringify(snapshot);
const assess = (input = snapshot) => assessSessionAddons(session, input, read);
const index = (type: string, key?: string) => snapshot.addons.findIndex(a => a.type === type &&
  (key === undefined || (a.target.kind === "legacy-paragraph" && a.target.key === key) || (a.target.kind === "node" && a.target.nodeId === key)));
const tr = index("stella.translation", key), old = index("stella.translation", legacy), ill = index("stella.illustration", root);
const summary = index("stella.summary"), compact = index("stella.summary-compaction");
assert.equal(assess()[tr].status, "valid");
assert.deepEqual(assess()[tr].locations.map(p => p.paragraphId), [ps[1].id]);
assert.deepEqual(assess()[old].locations.map(p => p.paragraphId), [ps[3].id], "direct key shadows legacy fallback only at its own location");
assert.equal(assess()[index("stella.illustration", "gone")].status, "orphaned");
assert.equal(assess()[summary].evidence, "legacy-history");
assert.ok(Object.isFrozen(assess()[tr].locations));
assert.ok(assessSessionAddons(session, snapshot, () => { throw new Error("busy must not read body"); }, true).every(a => a.status === "deferred"));
const edit = (patches: Patch[]) => {
  const result = applySessionEdit(session, { id: "edit" + ++revision, expectedLeafId: session.meta.activeLeafId,
    expectedText: read().text, kind: "user-edit", patches, createdAt: revision });
  assert.ok(result.ok);
  revision++;
};
const anchor = createRangeAnchor(session, read(), ps[1].from, ps[1].to)!;
const ranged = JSON.parse(original) as SessionAddonSnapshot;
ranged.addons[tr].target = { kind: "range", anchor };
edit([{ op: "append", spans: [{ author: "ai", text: "\nNext" }] }]);
assert.equal(assess()[summary].status, "valid", "append does not invalidate historical summary");
assert.equal(assess(ranged)[tr].status, "valid");
edit([{ op: "replace", from: ps[1].from, to: ps[1].to, spans: [{ author: "user", text: "Yes" }] }]);
assert.equal(read().paragraphs[1].id, ps[1].id);
assert.equal(assess()[tr].status, "stale", "stable paragraph ID does not make old translation current");
assert.equal(assess()[summary].status, "stale"); assert.equal(assess()[compact].status, "stale");
assert.equal(assess()[ill].status, "valid", "wording edits do not invalidate node-owned illustration");
assert.equal(assess(ranged)[tr].status, "stale");
assert.equal(assess()[index("stella.pending-reflection")].status, "stale");
assert.equal(assess()[index("stella.translation-pendingDraft")].status, "valid");
session.meta.activeLeafId = root; revision++;
assert.equal(assess()[tr].status, "valid", "Undo restores source/context applicability without writing media");
assert.equal(assess(ranged)[tr].status, "valid");
edit([{ op: "replace", from: ps[1].from, to: ps[1].from, spans: [{ author: "user", text: "\n" }] }]);
assert.equal(assess(ranged)[tr].locations[0].from, ps[1].from + 1);
assert.equal(assess()[tr].status, "valid", "separator insertion preserves legacy context and content");
edit([{ op: "delete", from: 0, to: read().length }]);
assert.equal(assess()[tr].status, "stale");
assert.equal(assess()[ill].status, "valid", "inline placement is separate from illustration validity");
assert.equal(assess(ranged)[tr].status, "stale");
assert.equal(JSON.stringify(snapshot), original, "all assessments preserve variants, drafts and original files");

const siblingSession = createBlankSession("branches", "scenario", "base");
const r = siblingSession.meta.rootId;
for (const id of ["left", "right"]) siblingSession.nodes[id] = { id, parent: r, kind: "user-write", patches: [{ op: "append", spans: [{ author: "user", text: "\nSame" }] }], createdAt: 1 };
siblingSession.meta.activeLeafId = "left";
const branchCache = new SessionDocumentCache();
let rev = 0;
const branchRead = (leaf: string) => branchCache.read(siblingSession, rev, leaf);
const branch = projectSessionAddons(siblingSession, rev, { "notes.json": { status: "loaded", source: "disk", value: {
  schemaVersion: 1, notes: [{ id: "n", nodeId: "left", body: "note" }] } } });
const anchored = JSON.parse(JSON.stringify(branch)) as SessionAddonSnapshot;
anchored.addons[0].target = { kind: "range", anchor: createRangeAnchor(siblingSession, branchRead("left"), 5, 9)! };
const branchAssess = (input = branch) => assessSessionAddons(siblingSession, input, branchRead)[0];
assert.equal(branchAssess().status, "valid");
siblingSession.meta.activeLeafId = "right"; rev++;
assert.equal(branchAssess().status, "detached"); assert.equal(branchAssess(anchored).status, "detached");
delete siblingSession.nodes.left; rev++;
assert.equal(branchAssess().status, "orphaned"); assert.equal(branchAssess(anchored).status, "orphaned");
const copied = JSON.parse(JSON.stringify(siblingSession)); copied.meta.id = "copy";
assert.equal(assessSessionAddons(copied, branch, branchRead)[0].reason, "different-owner");
const malformed = JSON.parse(JSON.stringify(branch)); malformed.addons[0].type = "future.unknown";
assert.equal(branchAssess(malformed).status, "unsupported");
siblingSession.nodes.right.parent = "right"; rev++;
assert.equal(branchAssess().reason, "invalid-session-path");
// Several identical context/content pairs are shared legacy memory, not one guessed stable ID.
const repeated = createBlankSession("repeated", "scenario", "A\nNo.\nA\nNo.");
const repeatedRead = (leaf: string) => new SessionDocumentCache().read(repeated, 0, leaf);
const rp = repeatedRead(repeated.meta.activeLeafId).paragraphs;
const shared = projectSessionAddons(repeated, 0, { "translations.json": { status: "loaded", source: "disk", value: {
  schemaVersion: 1, paragraphs: { [rp[1].hash]: entry("No.") } } } });
assert.equal(assessSessionAddons(repeated, shared, repeatedRead)[0].locations.length, 2);
assert.equal(otherKey === key, false);
const cleared = JSON.parse(original) as SessionAddonSnapshot;
(cleared.addons[tr].payload as any).activeVariantId = "";
session.meta.activeLeafId = root; revision++;
assert.equal(assess(cleared)[tr].reason, "no-active-variant");
assert.equal(assess(cleared)[old].locations.length, 1, "empty direct selection must not resurrect a legacy translation");
const broken = JSON.parse(original) as SessionAddonSnapshot;
(broken.addons[tr].payload as any).activeVariantId = "missing";
assert.equal(assess(broken)[tr].status, "invalid");
const mismatched = JSON.parse(original) as SessionAddonSnapshot;
(mismatched.addons[summary].payload as any).nodeId = "elsewhere";
assert.equal(assess(mismatched)[summary].reason, "node-mismatch");
const reversed = JSON.parse(original) as SessionAddonSnapshot;
reversed.addons[summary].target = { kind: "node-range", fromNodeId: root, throughNodeId: root };
assert.equal(assess(reversed)[summary].reason, "reversed-node-range");
const sourceBeforeExternalChange = JSON.parse(JSON.stringify(ranged));
session.nodes[root].patches = [{ op: "append", spans: [{ author: "ai", text: "Changed\nNo.\nOther\nNo." }] }]; revision++;
assert.equal(assess(sourceBeforeExternalChange)[tr].reason, "stale-source");
assert.equal(JSON.stringify(snapshot), original);
console.log("session-addon-validity: edit/delete/Undo, branches, ranges, legacy fallback and preservation passed");

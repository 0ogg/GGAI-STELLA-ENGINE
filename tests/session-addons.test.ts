import { parseSessionDocument } from "../src/session/parse-session-document";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as addons from "../src/session/addons";
import { assessSessionAddons } from "../src/session/addon-validity";
import { createBlankSession } from "../src/util/new-session";
import { normalizeSessionTranslations, normalizeSessionIllustrations } from "../src/types/media";
import * as legacyNames from "../src/util/legacy-names";
import { normalizeSessionSummaries } from "../src/types/summary";
import { normalizeSessionNotes } from "../src/types/note";
import { normalizeNodeMetaMap, patchNodeMeta } from "../src/types/node-meta";
import { SessionRuntime } from "../src/session/runtime";
import { SessionDocumentCache } from "../src/session/document-cache";
import { SessionRangeSources } from "../src/session/range-anchor";
import { SessionNavigation } from "../src/session/navigation";
import { SessionGenerations } from "../src/session/generation";
import { SessionWorkCoordinator } from "../src/session/work-coordinator";
import { WriteQueue } from "../src/state/write-queue";
import * as episodeMedia from "../src/session/episode-media";
import * as mediaContributions from "../src/session/media-contributions";
import { seedSessionTail } from "../src/session/seed-command";
import * as characterAssets from "../src/util/character-assets";

const session = createBlankSession("addons", "scenario", "No.\nNo.");
const root = session.meta.rootId;
session.nodes.off = { id: "off", parent: root, kind: "user-write", patches: [], createdAt: 0,
  attachments: [{ id: "image", kind: "image", path: "assets/a.png", mediaType: "image/png", caption: "caption", createdAt: 0 }] };
(session.nodes.off as any).custom = { version: 72, nested: [1, { arbitrary: true }] };
const translations = { schemaVersion: 1, future: { x: [1] }, displayMode: "translation", paragraphs: {
  key1: { source: "No.", activeVariantId: "v", variants: { v: { text: "아니", future: true }, old: { text: "아니오" } } },
  key2: { source: "No.", activeVariantId: "v2", variants: { v2: { text: "없어" } } },
}, pendingReflections: { key1: { ko: "내 원고", en: "No." } }, pendingDraft: "초고", undoStack: [1], redoStack: [2] };
const illustrations = { schemaVersion: 1, future: { preserve: true }, nodes: { off: { activeVariantId: "a", variants: { a: { path: "assets/a.png" }, b: { path: "assets/b.png" } } }, gone: { activeVariantId: "", variants: {} } } };
const summaries = { schemaVersion: 1, anchors: { off: { nodeId: "off", fromNodeId: root, events: "events", state: "state" } },
  compactions: { off: { throughNodeId: "off", events: "compact", state: "state" } }, pending: { old: true }, future: [1] };
const docs: Record<string, addons.AddonDocument> = {};
for (const [file, value] of Object.entries({ "translations.json": translations, "illustrations.json": illustrations,
  "summaries.json": summaries, "notes.json": { schemaVersion: 1, extra: true, notes: [{ id: "n", nodeId: "off", body: "note", custom: [1] }, null] },
  "node-meta.json": { schemaVersion: 1, nodes: { off: { hidden: true, speakerName: "actor", custom: 2 } } },
  "future.json": { schemaVersion: 87, data: [1, 2] } })) docs[file] = { status: "loaded", value, source: "disk" };
const original = JSON.stringify({ session, docs });
const snapshot = addons.projectSessionAddons(session, 12, docs);
assert.equal(JSON.stringify({ session, docs }), original);
assert.deepEqual(JSON.parse(JSON.stringify(snapshot.documents)), docs, "complete documents roundtrip without dropping unknown fields");
assert.ok(Object.isFrozen(snapshot.addons));
const tr = snapshot.addons.filter(a => a.type === "stella.translation");
assert.equal(tr.length, 2); assert.notEqual(tr[0].id, tr[1].id);
assert.equal((tr[0].payload as any).variants.old.text, "아니오");
assert.equal(tr[0].sourceRevision, null); assert.equal(tr[0].validity, "unchecked");
assert.throws(() => { (tr[0].payload as any).source = "mutated"; });
assert.equal(translations.paragraphs.key1.source, "No.");
assert.ok(snapshot.addons.some(a => a.type === "stella.attachment" && a.target.kind === "node" && a.target.nodeId === "off"));
assert.ok(snapshot.addons.some(a => a.type === "stella.summary-compaction"));
assert.ok(snapshot.addons.some(a => a.type === "stella.translation-pendingDraft"));
assert.ok(snapshot.addons.some(a => a.type === "legacy.node-extension" && (a.payload as any).version === 72));
assert.ok(snapshot.addons.filter(a => a.validity === "unsupported").every(a => a.contribution.prompt === "none" && a.contribution.display === "none"));
assert.equal(new Set(snapshot.addons.map(a => a.id)).size, snapshot.addons.length);
session.meta.mode = "chat";
assert.deepEqual(addons.projectSessionAddons(session, 12, docs), snapshot, "mode is not addon ownership or storage");
for (const [raw, normalizer] of [[translations, normalizeSessionTranslations], [illustrations, normalizeSessionIllustrations], [summaries, normalizeSessionSummaries]] as const) {
  assert.deepEqual((normalizer(raw) as any).future, raw.future, "legacy save retains top-level extension payload");
}
const unsupported = addons.projectSessionAddons(session, 0, { "translations.json": { status: "loaded", source: "disk", value: { ...translations, schemaVersion: 99 } } });
const note = normalizeSessionNotes({ schemaVersion: 1, future: [1], notes: [{ id: "n", nodeId: root, body: "memo", extra: { keep: true } }] });
assert.deepEqual((note as any).future, [1]);
assert.deepEqual((note.notes[0] as any).extra, { keep: true });
const meta = normalizeNodeMetaMap({ schemaVersion: 1, extra: [2], nodes: { off: { hidden: true, unknown: { keep: true } } } });
const patchedMeta = patchNodeMeta(meta, "off", { hidden: false });
assert.deepEqual((patchedMeta as any).extra, [2]);
assert.deepEqual((patchedMeta.nodes.off as any).unknown, { keep: true });
assert.equal(patchedMeta.nodes.off.hidden, undefined);
assert.equal(normalizeSessionSummaries({ schemaVersion: 1, anchors: {}, compactions: 1 }).compactions, undefined);
assert.equal(unsupported.addons.length, 3, "unsupported file is one opaque record plus embedded attachment and extension");

class TFile { constructor(public path: string) {} get name() { return this.path.split("/").pop()!; } get basename() { return this.name.replace(/\.[^.]+$/, ""); } }
class TFolder { children: (TFile | TFolder)[] = []; constructor(public path: string) {} }
const exportsStore: any = {};
const deps: Record<string, unknown> = {
  obsidian: { TFile, TFolder, normalizePath: (p: string) => p, Events: class { trigger() {} } }, "../session/addons": addons,
  "../session/episode-media": episodeMedia, "../session/media-contributions": mediaContributions,
  "../util/character-assets": characterAssets,
  "../session/addon-validity": { assessSessionAddons },
  "../session/runtime": { SessionRuntime }, "../session/parse-session-document": { parseSessionDocument }, "../session/document-cache": { SessionDocumentCache },
  "../session/range-anchor": { SessionRangeSources }, "../session/navigation": { SessionNavigation },
  "../session/generation": { SessionGenerations }, "../session/work-coordinator": { SessionWorkCoordinator },
  "./write-queue": { WriteQueue }, "../types/media": { normalizeSessionTranslations }, "../util/legacy-names": legacyNames,
};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/state/store.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: exportsStore, console, Date, require: (name: string) => deps[name] ?? {} });

async function main() {
  const folder = "GGAI/SCENARIOS/s/SESSIONS/a", file = folder + "/session.json";
  const files = new Map<string, string>([[file, JSON.stringify(session)]]);
  for (const [name, doc] of Object.entries(docs)) if (doc.status === "loaded") files.set(folder + "/" + name, JSON.stringify(doc.value));
  let onRead: (() => void) | undefined;
  let writes = 0;
  const vault = { getAbstractFileByPath: (path: string) => files.has(path) ? new TFile(path) : null,
    read: async (f: TFile) => { onRead?.(); return files.get(f.path)!; },
    modify: async (f: TFile, text: string) => { writes++; files.set(f.path, text); },
    create: async (path: string, text: string) => { writes++; files.set(path, text); } };
  const store = new exportsStore.StellaStore(vault);
  store.cacheSession(file, session);
  const projected = await store.getSessionAddons(file);
  const state = await store.getSessionAddonState(file);
  assert.equal(state.assessments.find((a: any) => a.id === state.snapshot.addons.find((b: any) => b.type === "stella.attachment").id).status, "detached");
  assert.equal(state.assessments.length, state.snapshot.addons.length);
  const attachmentStatus = (s: any) => s.assessments.find((a: any) => a.id === s.snapshot.addons.find((b: any) => b.type === "stella.attachment").id).status;
  store.navigateSession(session, { action: "select", expectedLeafId: root, nodeId: "off" });
  assert.equal(attachmentStatus(await store.getSessionAddonState(file)), "valid");
  store.navigateSession(session, { action: "undo", expectedLeafId: "off" });
  assert.equal(attachmentStatus(await store.getSessionAddonState(file)), "detached");
  const originalRead = store.getSessionAddons.bind(store);
  store.getSessionAddons = async (path: string) => {
    const value = await originalRead(path);
    store.sessionRuntime.changed(session);
    return value;
  };
  await assert.rejects(store.getSessionAddonState(file), /세션이 변경/);
  store.getSessionAddons = originalRead;
  assert.equal(writes, 0); assert.equal(projected.addons.length, snapshot.addons.length - 1);
  const current = files.get(folder + "/translations.json")!;
  files.set(folder + "/translations.json", current.replace('"pendingDraft"', '"proDraft"'));
  const fromOld = await store.getSessionAddons(file);
  assert.deepEqual(JSON.parse(JSON.stringify(fromOld.addons)), JSON.parse(JSON.stringify(projected.addons)), "디스크의 옛 초고 이름도 지금 이름으로 읽는다");
  files.set(folder + "/translations.json", current);
  const cached = normalizeSessionTranslations(translations);
  cached.pendingDraft = "unsaved"; store.cacheTranslations(file, cached);
  assert.equal((await store.getSessionAddons(file)).documents["translations.json"].value.pendingDraft, "unsaved");
  assert.equal((await store.getSessionAddons(file)).documents["translations.json"].source, "memory");
  files.set(folder + "/translations.json", JSON.stringify({ schemaVersion: 99, payload: { keep: true } }));
  assert.equal((await store.getSessionAddons(file)).documents["translations.json"].value.schemaVersion, 99, "future disk version cannot be downgraded by old cache");
  files.set(folder + "/notes.json", "broken json");
  files.delete(folder + "/illustrations.json");
  const partial = await store.getSessionAddons(file);
  assert.equal(partial.documents["notes.json"].status, "error");
  assert.equal(partial.documents["illustrations.json"].status, "missing");
  assert.ok(partial.addons.some((a: any) => a.type === "stella.summary"), "one unreadable file does not erase other media");
  onRead = () => { onRead = undefined; store.sessionRuntime.changed(session); };
  await assert.rejects(store.getSessionAddons(file), /세션이 변경/);
  onRead = () => { onRead = undefined; store.retargetSession(file, folder + "/moved/session.json"); };
  await assert.rejects(store.getSessionAddons(file), /세션이 변경/);
  store.retargetSession(folder + "/moved/session.json", file);
  onRead = () => { onRead = undefined; store.sessionRuntime.deleted(session); };
  await assert.rejects(store.getSessionAddons(file), /삭제된 세션/);
  assert.equal(writes, 0, "projection, missing files and failures never write");
  const writer = new exportsStore.StellaStore(vault);
  await writer.saveSessionTranslations(file, normalizeSessionTranslations(translations));
  await writer.saveSessionIllustrations(file, normalizeSessionIllustrations(illustrations));
  await writer.saveSessionSummaries(file, normalizeSessionSummaries(summaries));
  await writer.saveSessionNotes(file, note);
  await writer.saveSessionNodeMeta(file, patchedMeta);
  assert.deepEqual(JSON.parse(files.get(folder + "/translations.json")!).future, translations.future);
  assert.deepEqual(JSON.parse(files.get(folder + "/illustrations.json")!).future, illustrations.future);
  assert.deepEqual(JSON.parse(files.get(folder + "/summaries.json")!).future, summaries.future);
  assert.deepEqual(JSON.parse(files.get(folder + "/notes.json")!).notes[0].extra, { keep: true });
  assert.deepEqual(JSON.parse(files.get(folder + "/node-meta.json")!).nodes.off.unknown, { keep: true });
  assert.equal(writes, 5, "existing writers keep extension payloads in original files");

  const fixture = () => {
    const source = createBlankSession("before", "scenario", "body");
    source.nodes[source.meta.rootId].attachments = [{ id: "a", kind: "image", path: "assets/image.png", caption: "caption", mediaType: "image/png", createdAt: 0 }];
    const target = createBlankSession("after", "scenario", "");
    const built = episodeMedia.buildMediaEpisodeTail(source, target.meta.rootId, { tail: "body" }, 1);
    assert.equal(seedSessionTail(target, { expectedRootId: target.meta.rootId, ...built }).ok, true);
    const from = "G/SESSIONS/from", to = "G/SESSIONS/to";
    const disk = new Map<string, string>([[from + "/session.json", JSON.stringify(source)], [to + "/session.json", JSON.stringify(target)],
      [from + "/assets/image.png", "binary"], [from + "/node-meta.json", JSON.stringify({ schemaVersion: 1, nodes: { [source.meta.rootId]: { hidden: true, custom: 8 } } })]]);
    const dirs = new Set<string>();
    let copies = 0, creates = 0, failCopy = false;
    const v = {
      getAbstractFileByPath: (p: string) => disk.has(p) ? new TFile(p) : dirs.has(p) ? new TFolder(p) : null,
      adapter: { exists: async (p: string) => dirs.has(p) || disk.has(p) },
      getResourcePath: (f: TFile) => "local:" + f.path,
      read: async (f: TFile) => disk.get(f.path)!,
      createFolder: async (p: string) => { dirs.add(p); },
      copy: async (f: TFile, p: string) => { if (failCopy) throw new Error("copy failed"); copies++; disk.set(p, disk.get(f.path)!); },
      create: async (p: string, text: string) => { creates++; disk.set(p, text); },
    };
    const actual = new exportsStore.StellaStore(v);
    actual.cacheSession(from + "/session.json", source); actual.cacheSession(to + "/session.json", target);
    const checkpoint = actual.getSessionDocument(source).checkpoint;
    return { actual, source, target, disk, from, to, built, checkpoint,
      run: () => actual.inheritSessionMedia(from + "/session.json", to + "/session.json", built.nodeMap, checkpoint),
      counts: () => [copies, creates], fail: () => { failCopy = true; } };
  };
  const success = fixture();
  const sourceBytes = success.disk.get(success.from + "/session.json");
  await success.run();
  assert.deepEqual(success.counts(), [1, 1]);
  assert.equal(success.disk.get(success.to + "/assets/image.png"), "binary");
  assert.equal(success.disk.get(success.from + "/session.json"), sourceBytes);
  const inheritedMeta = JSON.parse(success.disk.get(success.to + "/node-meta.json")!);
  assert.equal(inheritedMeta.nodes[success.built.nodeMap[success.source.meta.rootId]].custom, 8);
  await assert.rejects(success.run(), /이미 파일/); assert.deepEqual(success.counts(), [1, 1], "retry must not overwrite existing media");
  assert.equal(success.actual.getSessionAssetResource(success.to + "/session.json", "../from/assets/image.png"), null);
  assert.equal(await success.actual.readAssetBytes(success.to, "../secret"), null);
  assert.match(success.actual.resolveCharacterAssetResource([success.to], "assets/image.png"), /^local:/);
  assert.equal(success.actual.resolveCharacterAssetResource([success.to], "../secret"), null);
  const missing = fixture(); missing.disk.delete(missing.from + "/assets/image.png");
  await assert.rejects(missing.run(), /에셋 파일이 없습니다/); assert.deepEqual(missing.counts(), [0, 0]);
  const unsupportedFile = fixture(); unsupportedFile.disk.set(unsupportedFile.from + "/notes.json", '{"schemaVersion":99}');
  await assert.rejects(unsupportedFile.run(), /안전하게 인계/); assert.deepEqual(unsupportedFile.counts(), [0, 0]);
  const failing = fixture(); failing.fail();
  await assert.rejects(failing.run(), /copy failed/); assert.deepEqual(failing.counts(), [0, 0]);
  const changed = fixture(); changed.actual.sessionRuntime.deleted(changed.source);
  await assert.rejects(changed.run()); assert.deepEqual(changed.counts(), [0, 0]);
  console.log("session-addons: legacy payloads, opaque versions, variants/drafts, real store read/races passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

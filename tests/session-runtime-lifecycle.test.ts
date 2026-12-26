import { parseSessionDocument } from "../src/session/parse-session-document";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { SessionRuntime } from "../src/session/runtime";
import { SessionDocumentCache } from "../src/session/document-cache";
import { SessionRangeSources, createRangeAnchor, resolveRangeAnchor } from "../src/session/range-anchor";
import { SessionNavigation } from "../src/session/navigation";
import { SessionGenerations } from "../src/session/generation";
import { SessionWorkCoordinator } from "../src/session/work-coordinator";
import { WriteQueue } from "../src/state/write-queue";
import * as newSession from "../src/util/new-session";
import * as metadata from "../src/session/metadata-command";
import * as editing from "../src/session/edit-command";
import * as media from "../src/types/media";
import * as note from "../src/types/note";
import * as nodeMeta from "../src/types/node-meta";
import * as phone from "../src/types/phone";
import * as translationCommand from "../src/session/translation-command";
import * as settingsPins from "../src/util/settings-pins";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
class TFile {
  constructor(public path: string) {}
  get name() { return this.path.split("/").pop()!; }
}
class TFolder extends TFile {
  children: (TFile | TFolder)[] = [];
}
const notifications: unknown[][] = [];
const obsidian = { TFile, TFolder, normalizePath: (p: string) => p,
  Events: class { trigger(...args: unknown[]) { notifications.push(args); } } };
function moduleAt(file: string, deps: Record<string, unknown>): any {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, console, Date, require: (name: string) => deps[name] ?? {} });
  return exports;
}
class Vault {
  files = new Map<string, TFile | TFolder>();
  texts = new Map<string, string>();
  failWrite = false;
  failRename = false;
  readGate?: ReturnType<typeof deferred>;
  renameGate?: ReturnType<typeof deferred>;
  renameEntered?: ReturnType<typeof deferred>;
  scanGate?: ReturnType<typeof deferred>;
  change = (_path: string, _kind: string) => {};
  adapter = { exists: async (p: string) => this.files.has(p) };
  getAbstractFileByPath(p: string) { return this.files.get(p) ?? null; }
  async createFolder(p: string) { const folder = new TFolder(p); this.files.set(p, folder); return folder; }
  async create(p: string, text: string) { const file = new TFile(p); this.files.set(p, file); this.texts.set(p, text); return file; }
  async copy(f: TFile, p: string) { return this.create(p, this.texts.get(f.path)!); }
  async read(f: TFile) { const text = this.texts.get(f.path)!; if (this.readGate) await this.readGate.promise; return text; }
  async modify(f: TFile, text: string) {
    if (this.failWrite) throw new Error("disk full");
    if (!this.files.has(f.path)) throw new Error("missing");
    this.texts.set(f.path, text); this.change(f.path, "modify");
  }
  async rename(f: TFile, path: string) {
    this.renameEntered?.resolve();
    if (this.renameGate) await this.renameGate.promise;
    if (this.failRename) throw new Error("rename failed");
    const old = f.path;
    const moved: [string, string][] = [];
    for (const [p, obj] of [...this.files]) {
      if (p === old || p.startsWith(old + "/")) {
        const target = path + p.slice(old.length);
        this.files.delete(p); obj.path = target; this.files.set(target, obj);
        if (this.texts.has(p)) { this.texts.set(target, this.texts.get(p)!); this.texts.delete(p); }
        moved.push([p, target]);
      }
    }
    // Obsidian 은 폴더 이름 변경 때 안의 파일마다 rename 알림을 보낸다(store 는 delete+create 로 받는다).
    for (const [from, to] of moved) { this.change(from, "delete"); this.change(to, "create"); }
  }
  async trash(f: TFile) {
    for (const p of [...this.files.keys()]) if (p === f.path || p.startsWith(f.path + "/")) {
      this.files.delete(p); this.texts.delete(p);
    }
    this.change(f.path, "delete");
  }
}
const disk = moduleAt("src/util/session-ops.ts", { obsidian, "./new-session": newSession });
let uid = 0;
const { StellaStore } = moduleAt("src/state/store.ts", {
  obsidian, "../session/runtime": { SessionRuntime }, "../session/parse-session-document": { parseSessionDocument }, "../session/navigation": { SessionNavigation },
  "../session/document-cache": { SessionDocumentCache },
  "../session/range-anchor": { SessionRangeSources, createRangeAnchor, resolveRangeAnchor },
  "../session/generation": { SessionGenerations }, "../session/work-coordinator": { SessionWorkCoordinator },
  "./write-queue": { WriteQueue }, "../session/metadata-command": metadata, "../session/edit-command": editing,
  "../types/media": media, "../types/note": note, "../types/node-meta": nodeMeta,
  "../types/phone": phone, "../constants": { BASE_FOLDER: "GGAI" },
  "../session/translation-command": translationCommand,
  "../util/settings-pins": settingsPins,
  "../util/session-ops": disk, "../util/uuid": { uuidv4: () => "copy-" + ++uid },
  "../util/scenario-ops": {
    saveScenarioJson: async (v: Vault, p: string, value: unknown) => v.modify(v.files.get(p)!, JSON.stringify(value)),
    trashScenario: async (v: Vault, p: string) => v.trash(v.files.get(p)!),
  },
  "../util/scan-sessions": { scanSessions: async (v: Vault, folder: string, opts?: any) => {
    const list = [...v.texts].filter(([p]) => p.startsWith(folder + "/SESSIONS/") && p.endsWith("/session.json"))
      .map(([p, text]) => ({ sessionFile: p, session: opts?.reuse?.(p) ?? JSON.parse(text) }));
    if (v.scanGate) await v.scanGate.promise;
    return list;
  } },
});
const folder = "SCENARIOS/story", path = folder + "/SESSIONS/old/session.json";
async function fixture() {
  const vault = new Vault();
  await vault.createFolder(folder); await vault.createFolder(folder + "/SESSIONS");
  await vault.createFolder(folder + "/SESSIONS/old");
  const initial = newSession.createBlankSession("old", "scenario", "body");
  (initial as any).future = { keep: [1] };
  await vault.create(path, JSON.stringify(initial));
  await vault.create(folder + "/scenario.json", JSON.stringify({ data: { name: "story", extensions: {} } }));
  const store = new StellaStore(vault);
  vault.change = (p, kind) => store.onVaultChange(p, kind);
  return { store, vault };
}
function noGrace(store: any) { store.selfWriteTimes.clear(); }
async function main() {
  const { store, vault } = await fixture();
  const created = await store.createSession(folder, "scenario", "new");
  assert.equal(store.getSessionRuntimeState(created.session).persistence, "saved");
  assert.equal(store.getSessionRuntimeState(created.session).file, created.sessionFile);
  const [session, same] = await Promise.all([store.getSession(path), store.getSession(path)]);
  assert.equal(session, same, "concurrent loads converge on one object");
  assert.equal(store.getSessionRuntimeState(session).persistence, "saved");
  assert.equal(store.getSessionRuntimeState(session).file, path);
  let observed = 0;
  const dispose = store.subscribeSession(session, () => observed++);
  const external = JSON.parse(vault.texts.get(path)!);
  const oldDocument = store.getSessionDocument(session);
  const oldBody = oldDocument.text;
  const oldAnchor = store.createSessionRangeAnchor(session, 0, 0);
  external.nodes[external.meta.activeLeafId].patches.push({ op: "append", spans: [{ author: "ai", text: " external body" }] });
  external.meta.memory = "external"; // Same timestamp still counts for a real modify event.
  external.future.keep.push(2);
  vault.texts.set(path, JSON.stringify(external));
  store.onVaultChange(path, "modify");
  assert.equal(await store.getSession(path), session);
  await Promise.resolve();
  assert.equal(session.meta.memory, "external");
  assert.equal(store.getSessionText(session), oldBody + " external body", "external reload replaces cached trees");
  assert.equal(oldDocument.text, oldBody, "external reload cannot mutate published projection");
  assert.equal(store.resolveSessionRangeAnchor(session, oldAnchor).ok, false, "in-place external history changes invalidate old anchor");
  const movableAnchor = JSON.parse(JSON.stringify(store.createSessionRangeAnchor(session, 0, 0)));
  const stableParagraphs = JSON.stringify(store.getSessionDocument(session).paragraphs);
  const bodyStats = store.sessionDocuments.inspect(session);
  assert.deepEqual(Array.from(session.future.keep), [1, 2]);
  assert.ok(observed > 0);
  const revision = store.getSessionRuntimeState(session).revision;
  await store.refreshSessions(folder);
  assert.equal(store.getSessionRuntimeState(session).revision, revision, "list scans do not mutate revisions");
  const savedText = vault.texts.get(path)!;
  const log = console.error; console.error = () => {};
  try {
    vault.texts.set(path, "{}"); store.invalidatedSessions.add(path);
    assert.equal(await store.refreshSession(path), session);
    assert.equal(session.meta.memory, "external", "invalid external document preserves current memory");
  } finally { console.error = log; vault.texts.set(path, savedText); }
  vault.readGate = deferred();
  const reading = store.refreshSession(path);
  store.patchSessionMetadata(session, { memory: "local" });
  vault.readGate.resolve(); vault.readGate = undefined;
  assert.equal(await reading, session);
  assert.equal(session.meta.memory, "local", "a read started before a command cannot overwrite it");
  await store.saveSession(path, session);
  noGrace(store);
  vault.failWrite = true;
  await assert.rejects(store.renameSession(path, "renamed"), /disk full/);
  assert.equal(store.getSessionRuntimeState(session).file, path);
  assert.equal(store.getSessionRuntimeState(session).persistence, "failed");
  vault.failWrite = false;
  await store.retrySessionWrites(path);
  assert.equal(JSON.parse(vault.texts.get(path)!).meta.name, "renamed");
  vault.failRename = true;
  await assert.rejects(store.renameSession(path, "renamed"), /rename failed/);
  assert.equal(store.getSessionRuntimeState(session).file, path, "failed folder move keeps the real old path");
  vault.failRename = false;
  vault.renameGate = deferred(); vault.renameEntered = deferred();
  const moving = store.renameSession(path, "renamed");
  await vault.renameEntered.promise;
  store.patchSessionMetadata(session, { memory: "during move" });
  const queuedSave = store.saveSession(path, session);
  vault.renameGate.resolve(); vault.renameGate = undefined;
  const renamed = await moving; await queuedSave;
  assert.equal(await store.getSession(renamed.newSessionFile), session);
  assert.equal(store.getSessionRuntimeState(session).file, renamed.newSessionFile);
  assert.equal(store.getSessionRuntimeState(session).deleted, false);
  assert.equal(JSON.parse(vault.texts.get(renamed.newSessionFile)!).meta.memory, "during move");
  assert.equal(vault.files.has(path), false);
  assert.ok(observed > 1, "subscriptions survive successful retargets");
  assert.equal(store.getSessionText(session), oldBody + " external body");
  assert.equal(store.sessionDocuments.inspect(session).replayedNodes, bodyStats.replayedNodes, "save/rename/retarget do not replay body");
  assert.equal(store.sessionDocuments.inspect(session).materializations, bodyStats.materializations);
  assert.equal(store.resolveSessionRangeAnchor(session, movableAnchor).ok, true, "own rename and save failures preserve range identity");
  assert.equal(JSON.stringify(store.getSessionDocument(session).paragraphs), stableParagraphs);
  const copied = await store.copySession(renamed.newSessionFile);
  assert.notEqual(copied.session, session);
  assert.equal(store.getSessionRuntimeState(copied.session).revision, 0);
  assert.equal(store.getSessionRuntimeState(copied.session).persistence, "saved");
  assert.equal(store.resolveSessionRangeAnchor(copied.session, movableAnchor).ok, false, "copy is a different session scope");
  await store.deleteSession(renamed.newFolder);
  assert.equal(store.getSessionRuntimeState(session).deleted, true);
  assert.throws(() => store.getSessionDocument(session), "terminal session cannot publish cached content");
  assert.throws(() => store.resolveSessionRangeAnchor(session, movableAnchor));
  assert.equal(store.getSessionRuntimeState(session).persistence, "failed");
  const deletedJson = JSON.stringify(session);
  assert.throws(() => store.patchSessionMetadata(session, { memory: "lost" }));
  await assert.rejects(store.saveSession(renamed.newSessionFile, session));
  assert.equal(JSON.stringify(session), deletedJson, "terminal objects reject commands before mutation");
  assert.equal(store.getSessionSnapshot(session).session.meta.memory, "during move");
  dispose();

  const cold = await fixture();
  cold.vault.readGate = deferred();
  const lateLoad = cold.store.getSession(path);
  await cold.vault.trash(cold.vault.files.get(path)!);
  cold.vault.readGate.resolve();
  assert.equal(await lateLoad, null, "a deleted file cannot return via a late initial read");
  const scan = await fixture();
  scan.vault.scanGate = deferred();
  const lateList = scan.store.getSessions(folder);
  await scan.vault.trash(scan.vault.files.get(path)!);
  scan.vault.scanGate.resolve();
  assert.equal((await lateList).length, 0, "a late list cannot reattach deleted data");

  const refreshDelete = await fixture();
  const doomed = await refreshDelete.store.getSession(path);
  refreshDelete.vault.readGate = deferred();
  refreshDelete.store.invalidatedSessions.add(path);
  const lateRefresh = refreshDelete.store.refreshSession(path);
  await refreshDelete.vault.trash(refreshDelete.vault.files.get(path)!);
  refreshDelete.vault.readGate.resolve();
  assert.equal(await lateRefresh, null);
  assert.equal(refreshDelete.store.getSessionRuntimeState(doomed).deleted, true);

  const externalDelete = await fixture();
  const old = await externalDelete.store.getSession(path);
  externalDelete.store.patchSessionMetadata(old, { memory: "unsaved" });
  await externalDelete.store.saveSession(path, old);
  // Delete inside self-write grace: still terminal, and a restored path is a new lifetime.
  await externalDelete.vault.trash(externalDelete.vault.files.get(path)!);
  assert.equal(externalDelete.store.getSessionRuntimeState(old).deleted, true);
  await externalDelete.vault.create(path, JSON.stringify(newSession.createBlankSession("restored", "scenario")));
  const restored = await externalDelete.store.getSession(path);
  assert.notEqual(restored, old);
  await assert.rejects(externalDelete.store.saveSession(path, old));
  assert.equal(restored.meta.name, "restored");

  const scenario = await fixture();
  const movingSession = await scenario.store.getSession(path);
  scenario.store.scenariosCache = [{ folder, folderName: "story", scenarioFile: folder + "/scenario.json",
    scenario: JSON.parse(scenario.vault.texts.get(folder + "/scenario.json")!) }];
  const renamedScenario = await scenario.store.renameScenario(folder + "/scenario.json", "other");
  const nextPath = renamedScenario.sessionPathMap[0].newFile;
  assert.equal(await scenario.store.getSession(nextPath), movingSession);
  assert.equal(scenario.store.getSessionRuntimeState(movingSession).file, nextPath);
  scenario.store.scenariosCache = [{ folder: renamedScenario.newFolder, folderName: "other",
    scenarioFile: renamedScenario.newScenarioFile,
    scenario: JSON.parse(scenario.vault.texts.get(renamedScenario.newScenarioFile)!) }];
  scenario.vault.failWrite = true;
  await assert.rejects(scenario.store.copyScenarioForSession(renamedScenario.newScenarioFile, nextPath), /disk full/);
  const movedPath = scenario.store.getSessionRuntimeState(movingSession).file;
  assert.notEqual(movedPath, nextPath, "successful physical move is retained even if subsequent metadata save fails");
  assert.equal(await scenario.store.getSession(movedPath), movingSession);
  scenario.vault.failWrite = false;
  await scenario.store.retrySessionWrites(movedPath);
  assert.equal(scenario.store.getSessionRuntimeState(movingSession).persistence, "saved");
  assert.equal(JSON.parse(scenario.vault.texts.get(movedPath)!).meta.scenarioId, movingSession.meta.scenarioId);
  await scenario.store.deleteScenario(movedPath.split("/SESSIONS/")[0]);
  assert.equal(scenario.store.getSessionRuntimeState(movingSession).deleted, true);
  // 디스크에 더 오래된 버전이 들어오면 메모리를 유지하고 디스크는 건드리지 않은 채 사용자에게 묻는다.
  const replay = await fixture();
  const live = await replay.store.getSession(path);
  const staleCopy = replay.vault.texts.get(path)!;
  replay.store.patchSessionMetadata(live, { memory: "newest" });
  await replay.store.saveSession(path, live);
  noGrace(replay.store);
  notifications.length = 0;
  replay.vault.texts.set(path, staleCopy);
  replay.store.onVaultChange(path, "modify");
  await replay.store.getSession(path);
  assert.equal(live.meta.memory, "newest", "older external copy cannot silently replace newer memory");
  assert.equal(replay.vault.texts.get(path), staleCopy, "older external copy is not auto-overwritten");
  assert.equal(replay.store.invalidatedSessions.has(path), false);
  assert.equal(notifications.filter((n) => n[0] === "session-older-disk-version").length, 1);
  // [지금 내용 유지] → 디스크를 최신으로
  await replay.store.keepSessionVersion(path);
  assert.equal(JSON.parse(replay.vault.texts.get(path)!).meta.memory, "newest");
  // [그 버전 불러오기] → 같은 객체에 옛 버전 반영
  noGrace(replay.store);
  replay.vault.texts.set(path, staleCopy);
  replay.store.onVaultChange(path, "modify");
  await replay.store.getSession(path);
  assert.equal(await replay.store.adoptDiskSessionVersion(path), "adopted");
  assert.equal(await replay.store.getSession(path), live, "adoption keeps shared identity");
  assert.notEqual(live.meta.memory, "newest", "chosen older version is adopted");
  replay.store.patchSessionMetadata(live, { memory: "typing" });
  assert.equal(await replay.store.adoptDiskSessionVersion(path), "busy", "unsaved memory blocks adoption");

  // 손상된 외부 session.json 은 한 번만 알리고 매 조회마다 다시 읽지 않는다.
  const broken = await fixture();
  const kept = await broken.store.getSession(path);
  const silence = console.error; console.error = () => {};
  try {
    noGrace(broken.store);
    notifications.length = 0;
    broken.vault.texts.set(path, "{");
    broken.store.onVaultChange(path, "modify");
    assert.equal(await broken.store.getSession(path), kept);
    assert.equal(await broken.store.getSession(path), kept);
    assert.equal(broken.store.invalidatedSessions.has(path), false);
    assert.equal(notifications.filter((n) => n[0] === "session-file-unreadable").length, 1);
  } finally { console.error = silence; }

  // 손상된 부가 파일: 화면은 빈 문서로 열리지만 어떤 저장도 원본을 덮지 않는다. 파일이 바뀌면 다시 판정한다.
  const addon = await fixture();
  const translationsPath = folder + "/SESSIONS/old/translations.json";
  const illustrationsPath = folder + "/SESSIONS/old/illustrations.json";
  await addon.vault.create(translationsPath, "{broken");
  await addon.vault.create(illustrationsPath, "{broken");
  const warn = console.warn; console.warn = () => {};
  try {
    notifications.length = 0;
    const opened = await addon.store.loadSessionAddonsForView(path);
    await addon.store.loadSessionAddonsForView(path);
    assert.deepEqual(opened.translations.paragraphs, {});
    assert.deepEqual(opened.illustrations.nodes, {});
    assert.equal(notifications.filter((n) => n[0] === "session-file-unreadable").length, 2, "each broken file is reported once");
    await assert.rejects(addon.store.saveSessionTranslations(path, opened.translations), /손상/);
    await assert.rejects(addon.store.saveSessionIllustrations(path, opened.illustrations), /손상/);
    assert.equal(addon.vault.texts.get(translationsPath), "{broken");
    assert.equal(addon.vault.texts.get(illustrationsPath), "{broken");
    noGrace(addon.store);
    addon.vault.texts.set(translationsPath, JSON.stringify({ schemaVersion: 1, paragraphs: {} }));
    addon.store.onVaultChange(translationsPath, "modify");
    const repaired = await addon.store.getSessionTranslations(path);
    await addon.store.saveSessionTranslations(path, repaired);
  } finally { console.warn = warn; }

  // 세션 이름을 바꿔도(하위 파일마다 이동 알림이 와도) 열린 번역 문서와 손상 판정이 새 경로로 따라간다.
  const renameFix = await fixture();
  await renameFix.store.getSession(path);
  const liveTranslations = await renameFix.store.getSessionTranslations(path);
  await renameFix.vault.create(folder + "/SESSIONS/old/notes.json", "{broken");
  const hush = console.warn; console.warn = () => {};
  try { await assert.rejects(renameFix.store.getSessionNotes(path)); } finally { console.warn = hush; }
  const moved = await renameFix.store.renameSession(path, "renamed");
  assert.equal(await renameFix.store.getSessionTranslations(moved.newSessionFile), liveTranslations, "translation document follows the rename");
  assert.equal(renameFix.store.requireTranslationCommand(moved.newSessionFile, liveTranslations, { operations: [{ type: "display", mode: "translation" }] }) !== undefined, true);
  await assert.rejects(renameFix.store.saveSessionNotes(moved.newSessionFile, note.createEmptySessionNotes()), /손상/, "corruption guard follows the rename");
  // 이름을 바꾸기 전에 시작한 자동 요약·삽화가 옛 경로로 저장해도 새 폴더에 쓰인다(옛 폴더를 되살리지 않는다).
  await renameFix.store.saveSessionSummaries(path, { schemaVersion: 1, anchors: {} } as any);
  assert.ok(renameFix.vault.texts.has(moved.newFolder + "/summaries.json"), "late addon write follows the rename");
  assert.equal([...renameFix.vault.texts.keys()].some(p => p.startsWith(folder + "/SESSIONS/old/")), false, "old folder is not revived");
  assert.equal(await renameFix.store.getSessionSummaries(path), await renameFix.store.getSessionSummaries(moved.newSessionFile));

  // 삽화 고치기는 매번 최신 파일 기준이다 — 창을 열 때의 옛 사본이 지운 삽화를 되살리지 않는다.
  const gallery = await fixture();
  const illusPath = folder + "/SESSIONS/old/illustrations.json";
  await gallery.vault.create(illusPath, JSON.stringify({ schemaVersion: 1, nodes: { n1: { activeVariantId: "a", variants: {
    a: { id: "a", path: "assets/a.png", createdAt: 1 }, b: { id: "b", path: "assets/b.png", createdAt: 2 },
  } } } }));
  await gallery.store.updateSessionIllustrations(path, (doc: any) => { delete doc.nodes.n1.variants.a; return true; });
  await gallery.store.updateSessionIllustrations(path, (doc: any) => {
    if (!doc.nodes.n1.variants.b) return false;
    doc.nodes.n1.variants.b.favorite = true; return true;
  });
  const galleryDisk = JSON.parse(gallery.vault.texts.get(illusPath)!);
  assert.equal(galleryDisk.nodes.n1.variants.a, undefined, "deleted illustration stays deleted");
  assert.equal(galleryDisk.nodes.n1.variants.b.favorite, true);
  assert.equal(await gallery.store.updateSessionIllustrations(path, () => false), false, "no-op edits do not write");

  // 폰 문자함이 깨져 있으면 화면은 빈 문자함으로 열되, 새 문자 저장이 원본을 빈 내용으로 덮지 않는다.
  const phoneFix = await fixture();
  const inbox = "GGAI/PHONE/p1/messages.json";
  await phoneFix.vault.createFolder("GGAI"); await phoneFix.vault.createFolder("GGAI/PHONE"); await phoneFix.vault.createFolder("GGAI/PHONE/p1");
  await phoneFix.vault.create(inbox, "{\"threads\": [ broken");
  const quiet = console.warn; console.warn = () => {};
  try {
    notifications.length = 0;
    const shown = await phoneFix.store.getPhoneMessages("p1");
    await assert.rejects(phoneFix.store.savePhoneMessages("p1", shown), /손상/);
    assert.equal(phoneFix.vault.texts.get(inbox), "{\"threads\": [ broken", "corrupt inbox is never replaced by an empty one");
    assert.equal(notifications.filter((n) => n[0] === "session-file-unreadable").length, 1);
  } finally { console.warn = quiet; }

  // 목록 스캔 도중 바뀐 세션은 목록에서 빠지지 않고 최신 파일로 다시 읽힌다.
  const listRace = await fixture();
  listRace.vault.scanGate = deferred();
  const scanning = listRace.store.getSessions(folder);
  await Promise.resolve();
  listRace.vault.readGate = deferred();
  const changed = JSON.parse(listRace.vault.texts.get(path)!);
  changed.meta.memory = "changed during scan";
  listRace.vault.texts.set(path, JSON.stringify(changed));
  listRace.store.onVaultChange(path, "modify");
  listRace.vault.scanGate.resolve();
  await new Promise((done) => setTimeout(done, 0));
  listRace.vault.readGate.resolve(); listRace.vault.readGate = undefined;
  const listed = await scanning;
  assert.equal(listed.length, 1, "a session changed during a scan stays listed");
  assert.equal(listed[0].session.meta.memory, "changed during scan");
  // 목록 스캔으로 처음 들어온 옛 세션도 고정 분류를 받고 공통값을 따라간다(직접 읽기와 같은 결과).
  for (const via of ["scan", "read"] as const) {
    const legacy = await fixture();
    const old = JSON.parse(legacy.vault.texts.get(path)!);
    delete old.meta.pinnedSettings;
    old.meta.modelProfileId = "own-model";
    old.meta.params = { temperature: 0.7, topP: 0.9 };
    legacy.vault.texts.set(path, JSON.stringify(old));
    let common: Record<string, unknown> = { modelProfileId: "common-a", params: { temperature: 1, topP: 0.9 } };
    legacy.store.setSessionSettingsSource(() => ({
      common,
      baseline: { modelProfileId: "own-model", params: { temperature: 1, topP: 0.9 } },
    }));
    const loaded = via === "scan"
      ? (await legacy.store.getSessions(folder))[0].session
      : await legacy.store.getSession(path);
    assert.deepEqual([...loaded.meta.pinnedSettings], ["params.temperature"], `${via}: only the differing leaf is pinned`);
    assert.equal(loaded.meta.modelProfileId, "common-a", `${via}: an unpinned leaf follows the common value`);
    assert.equal(loaded.meta.params.temperature, 0.7, `${via}: a pinned leaf keeps the session value`);
    common = { modelProfileId: "common-b", params: { temperature: 1.2, topP: 0.5 } };
    legacy.store.syncCommonSettings();
    assert.equal(loaded.meta.modelProfileId, "common-b", `${via}: later common changes reach the cached session`);
    assert.equal(loaded.meta.params.topP, 0.5);
    assert.equal(loaded.meta.params.temperature, 0.7);
    assert.equal(JSON.parse(legacy.vault.texts.get(path)!).meta.modelProfileId, "own-model", `${via}: following never writes the file`);
  }
  // 세션이 하나도 없어도 공통값 변경은 구독자에게 닿는다.
  {
    const empty = await fixture();
    empty.store.setSessionSettingsSource(() => ({ common: { modelProfileId: "a" } }));
    notifications.length = 0;
    empty.store.syncCommonSettings({ origin: "me" });
    assert.equal(notifications.length, 1);
    const [name, detail] = notifications[0] as [string, any];
    assert.equal(name, "common-settings-changed");
    assert.equal(detail.origin, "me");
    assert.deepEqual([...detail.kinds], ["settings"]);
  }
  // 옛 저장 이름(pro·proDraft)이 남은 세션 — 읽기만으로는 파일을 쓰지 않고, 다시 읽어도 외부 변경으로 보지 않으며, 저장하면 옛 이름이 사라진다.
  {
    const legacy = await fixture();
    const old = JSON.parse(legacy.vault.texts.get(path)!);
    old.meta.pro = { modelProfileId: "mine" };
    old.meta.pinnedSettings = ["pro.modelProfileId"];
    const text = JSON.stringify(old);
    legacy.vault.texts.set(path, text);
    const draftPath = folder + "/SESSIONS/old/translations.json";
    const draftText = JSON.stringify({ schemaVersion: 1, paragraphs: {}, proDraft: "쓰던 초고", future: 1 });
    await legacy.vault.create(draftPath, draftText);
    legacy.store.setSessionSettingsSource(() => ({ common: { bidirectional: { modelProfileId: "shared" } } }));
    const loaded = await legacy.store.getSession(path);
    assert.equal(loaded.meta.bidirectional.modelProfileId, "mine");
    assert.equal(loaded.meta.pro, undefined);
    assert.deepEqual([...loaded.meta.pinnedSettings], ["bidirectional.modelProfileId"]);
    const revision = legacy.store.getSessionRuntimeState(loaded).revision;
    noGrace(legacy.store);
    legacy.store.onVaultChange(path, "modify");
    await legacy.store.refreshSession(path);
    assert.equal(legacy.store.getSessionRuntimeState(loaded).revision, revision, "옮긴 메모리본과 옛 파일을 다른 내용으로 보지 않는다");
    const draft = await legacy.store.getSessionTranslations(path);
    assert.equal(draft.pendingDraft, "쓰던 초고");
    assert.equal(legacy.vault.texts.get(path), text);
    assert.equal(legacy.vault.texts.get(draftPath), draftText);
    await legacy.store.saveSession(path, loaded);
    await legacy.store.saveSessionTranslations(path, draft);
    const saved = JSON.parse(legacy.vault.texts.get(path)!).meta;
    assert.equal("pro" in saved, false);
    assert.equal(saved.bidirectional.modelProfileId, "mine");
    assert.deepEqual(JSON.parse(legacy.vault.texts.get(draftPath)!), { schemaVersion: 1, paragraphs: {}, pendingDraft: "쓰던 초고", future: 1 });
  }
  console.log("session-runtime-lifecycle: load/refresh races, identity, rename/move failures, retries, copy and terminal deletion passed");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });

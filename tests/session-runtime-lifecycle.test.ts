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
    for (const [p, obj] of [...this.files]) {
      if (p === old || p.startsWith(old + "/")) {
        const target = path + p.slice(old.length);
        this.files.delete(p); obj.path = target; this.files.set(target, obj);
        if (this.texts.has(p)) { this.texts.set(target, this.texts.get(p)!); this.texts.delete(p); }
      }
    }
    this.change(old, "delete"); this.change(path, "create");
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
  obsidian, "../session/runtime": { SessionRuntime }, "../session/navigation": { SessionNavigation },
  "../session/document-cache": { SessionDocumentCache },
  "../session/range-anchor": { SessionRangeSources, createRangeAnchor, resolveRangeAnchor },
  "../session/generation": { SessionGenerations }, "../session/work-coordinator": { SessionWorkCoordinator },
  "./write-queue": { WriteQueue }, "../session/metadata-command": metadata, "../session/edit-command": editing,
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
  console.log("session-runtime-lifecycle: load/refresh races, identity, rename/move failures, retries, copy and terminal deletion passed");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });

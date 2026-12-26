import { parseSessionDocument } from "../src/session/parse-session-document";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { execFileSync, spawnSync } from "node:child_process";
import { createBlankSession } from "../src/util/new-session";
import * as media from "../src/types/media";
import * as summary from "../src/types/summary";
import * as notes from "../src/types/note";
import * as nodeMeta from "../src/types/node-meta";
import * as addons from "../src/session/addons";
import { SessionRuntime } from "../src/session/runtime";
import { SessionDocumentCache } from "../src/session/document-cache";
import { SessionNavigation } from "../src/session/navigation";
import { SessionGenerations } from "../src/session/generation";
import { SessionWorkCoordinator } from "../src/session/work-coordinator";
import { SessionRangeSources } from "../src/session/range-anchor";
import { WriteQueue } from "../src/state/write-queue";
import { buildSpans, spansToText } from "../src/util/session-text";
import { paragraphKey, legacyParagraphKey } from "../src/util/translate-paragraphs";

class TFile { constructor(public path: string) {} }
const obsidian = { TFile, Events: class { trigger() {} } };
function moduleAt(file: string, deps: Record<string, unknown>): any {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, console: { ...console, warn() {}, error() {} }, Date, require: (name: string) => deps[name] ?? {} });
  return exports;
}
const disk = moduleAt("src/util/session-ops.ts", { obsidian });
const { StellaStore } = moduleAt("src/state/store.ts", {
  obsidian, "../session/runtime": { SessionRuntime }, "../session/parse-session-document": { parseSessionDocument }, "../session/document-cache": { SessionDocumentCache },
  "../session/navigation": { SessionNavigation }, "../session/generation": { SessionGenerations },
  "../session/work-coordinator": { SessionWorkCoordinator }, "../session/range-anchor": { SessionRangeSources },
  "./write-queue": { WriteQueue }, "../util/session-ops": disk, "../types/media": media,
  "../types/summary": summary, "../types/note": notes, "../types/node-meta": nodeMeta, "../session/addons": addons,
});
class DiskVault {
  handles = new Map<string, TFile>();
  constructor(readonly root: string) {}
  getAbstractFileByPath(file: string) {
    if (!fs.existsSync(path.join(this.root, file))) return null;
    if (!this.handles.has(file)) this.handles.set(file, new TFile(file));
    return this.handles.get(file)!;
  }
  async read(file: TFile) { return fs.readFileSync(path.join(this.root, file.path), "utf8"); }
  async modify(file: TFile, text: string) { fs.writeFileSync(path.join(this.root, file.path), text); }
  async create(file: string, text: string) { fs.writeFileSync(path.join(this.root, file), text, { flag: "wx" }); }
}
const plain = (value: any) => JSON.parse(JSON.stringify(value));
const loaders = [
  ["translations.json", "getSessionTranslations", "saveSessionTranslations", "paragraphs"],
  ["illustrations.json", "getSessionIllustrations", "saveSessionIllustrations", "nodes"],
  ["summaries.json", "getSessionSummaries", "saveSessionSummaries", "anchors"],
  ["notes.json", "getSessionNotes", "saveSessionNotes", "notes"],
  ["node-meta.json", "getSessionNodeMeta", "saveSessionNodeMeta", "nodes"],
];
function makeDataset(root: string) {
  const paths: string[] = [];
  for (const mode of ["novel", "chat", "textgame", "pro"] as const) {
    const folder = "GGAI/SCENARIOS/한국어/SESSIONS/" + mode, file = folder + "/session.json";
    paths.push(file);
    const session = createBlankSession(mode, "scenario", "No.\r\n한글 😀\nNo.", undefined, mode === "pro" ? "novel" : mode);
    const rootId = session.meta.rootId;
    (session.meta as any).proWriting = mode === "pro";
    session.meta.presentation = { viewId: "missing-extension:timeline" };
    (session.meta as any).future = { preserve: ["nested", 7] };
    (session as any).futureTop = { schemaVersion: 99, opaque: true };
    session.nodes.off = { id: "off", parent: rootId, kind: "user-write", createdAt: 1,
      patches: [{ op: "append", spans: [{ author: "user", text: "inactive branch" }] }],
      attachments: [{ id: "img", kind: "image", path: "assets/image.bin", mediaType: "image/png", caption: "그림", createdAt: 1 }] };
    (session.nodes.off as any).extension = { schemaVersion: 42, values: ["don't remove"] };
    const hash = paragraphKey("No.", ""), legacy = legacyParagraphKey(hash);
    const variant = { id: "v", kind: "user-edit", text: "아니", createdAt: 1, updatedAt: 2, custom: { n: 3 } };
    const entry = { source: "No.", activeVariantId: "v", variants: { v: variant, old: { ...variant, id: "old", kind: "ai-translation" } } };
    const docs: Record<string, unknown> = {
      "session.json": session,
      "translations.json": { schemaVersion: 1, future: { keep: true }, displayMode: "translation",
        paragraphs: { [hash]: entry, [legacy]: entry }, pendingDraft: "  초안\n\n",
        pendingReflections: { [hash]: { hash, ko: "아니", en: "No.", createdAt: 1, updatedAt: 2, extra: 7 } },
        undoStack: [{ id: "u", createdAt: 1, items: [] }], redoStack: [{ id: "r", createdAt: 2, items: [] }] },
      "illustrations.json": { schemaVersion: 1, future: 1, nodes: { off: { activeVariantId: "v", variants: {
        v: { id: "v", path: "assets/image.bin", custom: "image" }, old: { id: "old", path: "assets/missing.png" },
      } } } },
      "summaries.json": { schemaVersion: 1, future: 2, anchors: { off: { nodeId: "off", events: "summary", extra: 4 } },
        compactions: { off: { throughNodeId: "off", events: "compact" } }, pending: { opaque: true } },
      "notes.json": { schemaVersion: 1, future: 3, notes: [{ id: "note", nodeId: "off", body: "노트", createdAt: 1, updatedAt: 1, extra: 5 }] },
      "node-meta.json": { schemaVersion: 1, future: 4, nodes: { off: { hidden: true, speakerName: "이름", extra: 6 } } },
      "unknown-extension.json": { schemaVersion: 800, untouched: [{ foo: "bar" }] },
    };
    fs.mkdirSync(path.join(root, folder, "assets"), { recursive: true });
    fs.mkdirSync(path.join(root, folder, "empty"));
    for (const [name, value] of Object.entries(docs)) fs.writeFileSync(path.join(root, folder, name), JSON.stringify(value, null, 2));
    fs.writeFileSync(path.join(root, folder, "assets/image.bin"), Buffer.from([0, 255, 42, 128, 10]));
  }
  return paths;
}
async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "stella-dataset-"));
  try {
    const source = path.join(temporary, "source"); fs.mkdirSync(source);
    const paths = makeDataset(source);
    const before = new Map<string, Buffer>();
    const capture = (dir: string, rel = "") => {
      for (const name of fs.readdirSync(path.join(dir, rel))) {
        const p = rel ? rel + "/" + name : name;
        if (fs.statSync(path.join(dir, p)).isDirectory()) capture(dir, p);
        else before.set(p, fs.readFileSync(path.join(dir, p)));
      }
    };
    capture(source);
    const script = path.resolve("scripts/session-backup.mjs");
    const run = (...args: string[]) => execFileSync(process.execPath, [script, ...args], { encoding: "utf8" });
    const fail = (...args: string[]) => assert.notEqual(spawnSync(process.execPath, [script, ...args]).status, 0);
    const backup = path.join(temporary, "backup"), restored = path.join(temporary, "restored");
    run("create", source, backup); run("verify", backup); run("restore", backup, restored);
    for (const [name, bytes] of before) {
      assert.deepEqual(fs.readFileSync(path.join(source, name)), bytes, "backup never mutates source");
      assert.deepEqual(fs.readFileSync(path.join(restored, name)), bytes, "restore exact bytes including unknown files");
    }
    assert.ok(fs.statSync(path.join(restored, path.dirname(paths[0]), "empty")).isDirectory());
    fail("restore", backup, source); fail("create", source, source + "/nested");
    assert.ok(!fs.existsSync(source + "/nested"));
    for (const file of paths) {
      const original = JSON.parse(fs.readFileSync(path.join(restored, file), "utf8"));
      const store = new StellaStore(new DiskVault(restored));
      const session = await store.getSession(file);
      assert.deepEqual(plain(session), original);
      assert.equal(store.getSessionText(session), spansToText(buildSpans(original)));
      assert.equal(store.getSessionText(session, "off"), spansToText(buildSpans(original, "off")));
      const observed = await store.getSessionAddons(file);
      assert.ok(observed.addons.some((a: any) => a.type === "legacy.node-extension"));
      await store.saveSession(file, session);
      const serialized = JSON.parse(fs.readFileSync(path.join(restored, file), "utf8"));
      serialized.meta.modifiedAt = original.meta.modifiedAt;
      assert.deepEqual(serialized, original, "only modifiedAt changes on normal source save");
      const reopened = await new StellaStore(new DiskVault(restored)).getSession(file);
      assert.equal(store.getSessionText(session), spansToText(buildSpans(reopened)));
      for (const [name, get, save] of loaders) {
        const target = path.join(restored, path.dirname(file), name);
        const raw = JSON.parse(fs.readFileSync(target, "utf8"));
        const loaded = await store[get](file);
        await store[save](file, loaded);
        // Existing note normalization fills a missing title; this is not byte-identical serialization.
        if (name === "notes.json") raw.notes.forEach((note: any) => { note.title ??= ""; });
        assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), raw, name + " roundtrip preserves payloads");
      }
    }
    // Future versions, malformed documents and failed parses must never become writable empties.
    const file = paths[0];
    for (const [name, get, , collection] of loaders) {
      const target = path.join(restored, path.dirname(file), name);
      for (const body of ["{", "null", "[]", JSON.stringify({ schemaVersion: 99, [collection]: {}, future: 3 }),
          JSON.stringify({ schemaVersion: 1, [collection]: 42 })]) {
        fs.writeFileSync(target, body);
        await assert.rejects(new StellaStore(new DiskVault(restored))[get](file));
        assert.equal(fs.readFileSync(target, "utf8"), body);
      }
      // Missing version is legacy-compatible, not an implicit future version.
      const body = { [collection]: collection === "notes" ? [] : {}, future: "legacy" };
      fs.writeFileSync(target, JSON.stringify(body));
      assert.equal((await new StellaStore(new DiskVault(restored))[get](file)).future, "legacy");
    }
    const brokenSession = path.join(restored, paths[0]);
    for (const body of ["{", JSON.stringify({ schemaVersion: 77, meta: {}, nodes: {} })]) {
      fs.writeFileSync(brokenSession, body);
      assert.equal(await new StellaStore(new DiskVault(restored)).getSession(paths[0]), null);
      assert.equal(fs.readFileSync(brokenSession, "utf8"), body);
    }
    const damaged = path.join(backup, "data", paths[0]);
    fs.appendFileSync(damaged, "corrupted");
    const rejected = path.join(temporary, "rejected");
    fail("restore", backup, rejected); assert.ok(!fs.existsSync(rejected));
    const bad = path.join(temporary, "bad"); fs.mkdirSync(bad); fs.mkdirSync(path.join(bad, "data"));
    fs.writeFileSync(path.join(bad, "stella-backup.json"), JSON.stringify({
      format: "stella-folder-backup", version: 1, entries: [{ path: "../escape", kind: "directory" }],
    }));
    fail("restore", bad, rejected); assert.ok(!fs.existsSync(rejected));
    for (const unsafe of ["/absolute", "C:/escape", "data\\\\escape", "CON", "x.", "a/../b"]) {
      fs.writeFileSync(path.join(bad, "stella-backup.json"), JSON.stringify({
        format: "stella-folder-backup", version: 1, entries: [{ path: unsafe, kind: "directory" }],
      }));
      fail("restore", bad, rejected); assert.ok(!fs.existsSync(rejected));
    }
    fs.writeFileSync(path.join(bad, "stella-backup.json"), JSON.stringify({
      format: "stella-folder-backup", version: 1, entries: [{ path: "A", kind: "directory" }, { path: "a", kind: "directory" }],
    }));
    fail("restore", bad, rejected);
    const partial = path.join(temporary, "partial"); fs.mkdirSync(partial); fs.mkdirSync(path.join(partial, "data"));
    fail("restore", partial, rejected); assert.ok(!fs.existsSync(rejected));
    assert.ok(fs.statSync(path.join(source, path.dirname(paths[0]), "empty")).isDirectory());
    const linked = path.join(temporary, "linked"); fs.mkdirSync(linked);
    try {
      fs.symlinkSync(source, path.join(linked, "junction"), process.platform === "win32" ? "junction" : "dir");
      fail("create", linked, path.join(temporary, "linked-backup"));
      assert.ok(!fs.existsSync(path.join(temporary, "linked-backup")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      console.log("Junction creation unavailable; link rejection not exercised on this host");
    }
    for (const [name, bytes] of before) assert.deepEqual(fs.readFileSync(path.join(source, name)), bytes);
    console.log("Session dataset: 4 legacy mode fixtures, actual load/save/reopen, sidecars/branches/unknown payloads, byte-exact backup/restore, corruption/version/path/overwrite rejection passed");
  } finally {
    const resolved = fs.realpathSync(temporary), parent = fs.realpathSync(os.tmpdir());
    if (path.dirname(resolved) !== parent || !path.basename(resolved).startsWith("stella-dataset-")) throw Error("unsafe test cleanup");
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

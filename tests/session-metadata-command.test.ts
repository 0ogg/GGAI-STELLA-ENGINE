import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { patchSessionMetadata, selectSessionPersona, activeSessionSettingsPatch } from "../src/session/metadata-command";
import { createBlankSession } from "../src/util/new-session";
import { seedSessionTail } from "../src/session/seed-command";
import * as newSession from "../src/util/new-session";
import * as sessionText from "../src/util/session-text";
import * as extensionGates from "../src/util/extension-gates";
import * as summarizeSession from "../src/util/summarize-session";
import * as summaryContribution from "../src/session/summary-contribution";
import * as settingsPins from "../src/util/settings-pins";
import * as episodeMedia from "../src/session/episode-media";
import { SessionDocumentCache } from "../src/session/document-cache";

const session = createBlankSession("s", "scenario", "", undefined, "novel", {
  personaFile: "p", personaIds: ["old"], memory: "memory", authorNote: "note", groupId: "group",
});
const meta = session.meta, nodes = session.nodes;
(meta as any).future = { opaque: [1] };
assert.equal(meta.memory, "memory"); assert.equal(meta.authorNote, "note");
assert.equal(selectSessionPersona(session, "q", "new"), true);
assert.deepEqual(meta.personaIds, ["old", "new"]);
assert.equal(selectSessionPersona(session, "q", "new"), false);
patchSessionMetadata(session, { memory: "", authorNoteTemplateId: "t" });
patchSessionMetadata(session, { authorNoteTemplateId: undefined });
assert.equal(meta.memory, ""); assert.equal(meta.authorNote, "note");
assert.ok(!Object.prototype.hasOwnProperty.call(meta, "authorNoteTemplateId"));
const variables = { score: "1" }, ids = ["book"];
patchSessionMetadata(session, { variables, extraLorebookIds: ids, series: { id: "series", name: "n", index: 2, prevId: "previous" } });
variables.score = "2"; ids.push("other");
assert.equal(meta.variables!.score, "1"); assert.deepEqual(meta.extraLorebookIds, ["book"]);
assert.equal(session.meta, meta); assert.equal(session.nodes, nodes);
assert.deepEqual((meta as any).future, { opaque: [1] });
for (const key of ["id", "name", "rootId", "activeLeafId", "scenarioId", "mode", "modifiedAt", "__proto__"]) {
  const before = JSON.stringify(session);
  const patch = JSON.parse('{"' + key + '":"bad","memory":"changed"}');
  assert.throws(() => patchSessionMetadata(session, patch));
  assert.equal(JSON.stringify(session), before);
}
patchSessionMetadata(session, activeSessionSettingsPatch({ modelProfileId: undefined, params: { temperature: 0 } }));
assert.equal(meta.params!.temperature, 0);
// 빠른 답장 바의 세트 선택은 세션 활성 설정이다(프리셋은 quickReply 를 담지 않으므로 프리셋 적용 범위는 그대로).
assert.deepEqual(activeSessionSettingsPatch({ quickReply: { setIds: ["on"] } }), { quickReply: { setIds: ["on"] } },
  "QR bar set toggles reach the session metadata");

// Run the real next-episode workflow with file/UI boundaries replaced.
const source = fs.readFileSync("src/views/entity-actions.ts", "utf8");
const exported: any = {};
const previous = createBlankSession("story", "scenario", "hello", undefined, "novel", {
  personaFile: "p", personaIds: ["old"], memory: "keep", variables: { score: "1" },
  series: { id: "series", name: "story", index: 1 },
});
let next: any, opened = false;
const order: string[] = [];
const deps: Record<string, unknown> = {
  obsidian: { Notice: class {}, Platform: {} },
  "../util/new-session": newSession, "../util/session-text": sessionText,
  "../util/settings-pins": settingsPins, "../util/extension-gates": extensionGates,
  "../util/summarize-session": summarizeSession, "../session/summary-contribution": summaryContribution,
  "../session/episode-media": episodeMedia,
  "../session/seed-command": { seedSessionTail },
  "../util/uuid": { uuidv4: () => "series" },
  "../util/scenario-list-helpers": { defaultSessionName: () => "created" },
  "./session-host": { runAutoQuickRepliesFor: async () => {} },
};
// Test exported orchestration with unchanged selection/building logic; UI opener is replaced in-memory.
const code = ts.transpileModule(source + "\nopenSessionByPath = async () => { testOpened(); };", {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
vm.runInNewContext(code, { exports: exported, console, testOpened: () => { opened = true; },
  require: (name: string) => deps[name] ?? {} });

async function main() {
  const plugin: any = {
    flushSessionEdits: async () => {}, resolveActiveSettings: async () => ({}),
    store: {
      getSession: async () => previous, getSessionSummaries: async () => ({}), getSessions: async () => [],
      patchSessionMetadata, seedSessionTail,
      getSessionDocument: (s: any) => new SessionDocumentCache().read(s, 0),
      preflightSessionMediaInheritance: async (_source: string, preview: any, map: Record<string, string>) => {
        order.push("preflight");
        assert.ok(Object.values(map).every(id => preview.nodes[id]), "preflight sees the same tail");
      },
      inheritSessionMedia: async (_source: string, _target: string, map: Record<string, string>) => {
        order.push("inherit");
        assert.equal(next.meta.series, undefined, "series is attached only after inheritance");
        assert.ok(Object.keys(map).length, "actual workflow passes the ownership map");
        assert.ok(Object.values(map).every(id => next.nodes[id]));
      },
      createSession: async (_folder: string, scenario: string, name: string, seed: string, settings: any, mode: any) => {
        order.push("create");
        next = createBlankSession(name, scenario, seed, settings, mode);
        return { session: next, sessionFile: "new" };
      },
      saveSession: async () => {},
    },
  };
  assert.equal(await exported.startNextEpisode(plugin, "story/SESSIONS/old/session.json", 3), true);
  assert.equal(opened, true);
  assert.deepEqual(order, ["preflight", "create", "inherit"], "media is checked before the new episode exists");
  assert.equal(next.meta.memory, "keep");
  assert.equal(next.meta.series.prevId, previous.meta.id);
  assert.equal(next.meta.series.index, 2);
  assert.equal(next.meta.autoTitleGenerated, true);
  assert.notEqual(next.meta.variables, previous.meta.variables);
  next.meta.variables.score = "9";
  assert.equal(previous.meta.variables!.score, "1");
  assert.deepEqual(Array.from(next.meta.personaIds), ["old"]);
  // 다음 화의 요약 정리는 요약 확장이 켜져 있을 때만 AI 를 부른다(저장된 옛 '요약 사용' 값은 보지 않는다).
  for (let i = 1; i <= 4; i++) {
    previous.nodes["n" + i] = { id: "n" + i, parent: i === 1 ? previous.meta.rootId : "n" + (i - 1), kind: "ai-continue", createdAt: i,
      patches: [{ op: "append", spans: [{ author: "ai", text: " part" + i }] }] };
    previous.meta.activeLeafId = "n" + i;
  }
  for (const [extension, enabled, wanted] of [[true, true, 1], [false, true, 0], [true, false, 1]] as const) {
    let summarized = 0;
    plugin.isExtensionEnabled = (id: string) => id !== "stella:summary" || extension;
    plugin.resolveActiveSettings = async () => ({ summarize: { enabled } });
    plugin.summary = { summarize: async () => { summarized++; } };
    assert.equal(await exported.startNextEpisode(plugin, "story/SESSIONS/old/session.json", 2), true);
    assert.equal(summarized, wanted, `summary extension=${extension} enabled=${enabled}`);
  }
  let firstWrite: any;
  plugin.app = { workspace: {} };
  plugin.data = { current: {} };
  plugin.resolveActiveUserProfile = async () => ({ userFile: "persona.json", profile: { id: "persona" } });
  plugin.store.ensureScenarioId = async () => "scenario";
  plugin.store.createSession = async (_folder: string, scenario: string, name: string, seed: string,
    settings: any, mode: any, _prefill: any, creationMeta: any) => {
    const created = createBlankSession(name, scenario, seed, settings, mode, creationMeta);
    firstWrite = JSON.parse(JSON.stringify(created));
    return { session: created, sessionFile: "created" };
  };
  plugin.store.saveSession = async () => { throw new Error("initial metadata must not require a second write"); };
  await exported.createAndOpenSession(plugin, { folder: "folder", scenarioFile: "scenario.json" }, {
    seed: "seed", mode: "chat", memory: "initial memory", authorNote: "initial note",
  });
  assert.equal(firstWrite.meta.personaFile, "persona.json");
  assert.deepEqual(firstWrite.meta.personaIds, ["persona"]);
  assert.equal(firstWrite.meta.memory, "initial memory");
  assert.equal(firstWrite.meta.authorNote, "initial note");
  assert.equal(firstWrite.meta.mode, "chat");
  console.log("session-metadata-command: field removal, identity guards, persona history and actual episode inheritance passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

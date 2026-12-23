import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { createBlankSession } from "../src/util/new-session";
import { buildSpans } from "../src/util/session-text";

// Load actual planner + all pure dependencies; only the host Obsidian module is replaced.
const modules = new Map<string, { exports: any }>();
function load(filename: string): any {
  filename = path.resolve(filename);
  const cached = modules.get(filename); if (cached) return cached.exports;
  const mod = { exports: {} as any }; modules.set(filename, mod);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { module: mod, exports: mod.exports, console, Date, Uint8Array, Buffer, btoa,
    require: (id: string) => id === "obsidian" ? { TFile: class {}, TFolder: class {}, normalizePath: (p: string) => p }
      : id.startsWith(".") ? load(path.resolve(path.dirname(filename), id + ".ts")) : require(id) });
  return mod.exports;
}
const { planSessionRequest } = load("src/util/build-session-context.ts");
const { LorebookPlusService } = load("src/services/lorebook-plus-service.ts");
const { defaultLorebookEntry, defaultLorebookMeta } = load("src/types/lorebook.ts");

async function main() {
  for (const mode of ["novel", "chat"] as const) for (const kind of ["text", "chat"] as const) {
    const session = createBlankSession("story", "scenario", "Earlier story", undefined, mode);
    session.nodes.user = { id: "user", parent: session.meta.rootId, kind: "user-write", createdAt: 2,
      patches: [{ op: "append", spans: [{ author: "user", text: "\n\nCurrent story tail." }] }],
      attachments: [{ id: "i", kind: "image", path: "assets/test.png", mediaType: "image/png", caption: "IMAGE_CAPTION", createdAt: 2 }] };
    session.meta.activeLeafId = "user";
    const profile = { id: "profile", name: "profile", kind, supportsVision: true, maxContextTokens: 16000 };
    let hidden = false, binaries = 0;
    const plugin: any = {
      data: {}, app: { vault: {} }, isExtensionEnabled: (id: string) => id === "stella:character-assets",
      resolveActiveSettings: async () => ({ modelProfileId: "profile", naiFormat: false }),
      resolveActiveUserProfile: async () => ({ profile: { name: "User", description: "" } }),
      ai: { isAvailable: () => true, listGenerationProfiles: () => [profile], countTokens: (s: string) => Math.ceil(s.length / 4) },
      extensions: { collectContext: async () => [], pickSlot: () => "", getLorebookSelector: () => null, hasContextRevisers: false },
      store: {
        getSession: async () => session, getSessionSpans: () => buildSpans(session),
        getSessionNodeMeta: async () => ({ schemaVersion: 1, nodes: hidden ? { user: { hidden: true } } : {} }),
        getScenarios: async () => [{ folder: "G/SCENARIOS/s", folderName: "s", scenarioFile: "G/SCENARIOS/s/scenario.json",
          scenario: { data: { name: "Character", description: "{{img_keywords_autogen}}", extensions: { stella: { id: "scenario" } } } } }],
        listScenarioCharacterAssets: async () => [{ filename: "asset-parity.png" }],
        readAssetBytes: async () => { binaries++; return new Uint8Array([1, 2, 3]); },
      },
    };
    const file = "G/SCENARIOS/s/SESSIONS/e/session.json";
    const preview = await planSessionRequest(plugin, file, { dryRun: true });
    const actual = await planSessionRequest(plugin, file);
    assert.ok(!actual.error, actual.error);
    assert.equal(JSON.stringify(preview.payload), JSON.stringify(actual.payload), `${mode}/${kind} preview must be byte-identical`);
    assert.match(JSON.stringify(actual.payload), /IMAGE_CAPTION/);
    assert.match(JSON.stringify(actual.payload), /asset-parity.png/, "asset macros are not chat-only");
    if (kind === "chat") {
      assert.equal(binaries, 2, "each plan reads only the latest attachment binary");
      assert.ok(actual.payload.messages.some((m: any) => Array.isArray(m.content) && m.content.some((p: any) => p.type === "image")));
      if (mode === "novel") {
        assert.ok(actual.payload.messages.filter((m: any) => Array.isArray(m.content)).every((m: any) => m.role === "user"));
        assert.ok(actual.payload.messages.some((m: any) => m.role === "assistant" && typeof m.content === "string" && m.content.endsWith("Current story tail.")));
      }
    } else assert.equal(binaries, 0);
    hidden = true; binaries = 0;
    const excluded = await planSessionRequest(plugin, file, { dryRun: true });
    assert.doesNotMatch(JSON.stringify(excluded.payload), /IMAGE_CAPTION/);
    assert.equal(binaries, 0, "hidden attachments never read binary data");

    // 저장값이 이 모델의 상한보다 크면 전송할 때 자른다 — 저장값은 그대로, 미리보기도 같은 예산.
    const params = { maxContext: 100000, maxOutputTokens: 50000 };
    plugin.resolveActiveSettings = async () => ({ modelProfileId: "profile", naiFormat: false, params });
    (profile as any).maxOutputTokensLimit = 2000;
    const capped = await planSessionRequest(plugin, file);
    const cappedPreview = await planSessionRequest(plugin, file, { dryRun: true });
    assert.equal(capped.paramsOverride[kind === "text" ? "max_tokens" : "maxTokens"], 2000);
    assert.equal(capped.meta.tokenBudget, 14000, "잘린 출력 길이만큼만 입력 자리를 비운다");
    assert.equal(JSON.stringify(cappedPreview.payload), JSON.stringify(capped.payload));
    assert.deepEqual(params, { maxContext: 100000, maxOutputTokens: 50000 });
  }
  // 확장을 끄면 전송본에서도 멈춘다 — 안쪽 설정이 켜진 채 남아 있어도 확장이 없을 때와 같다.
  for (const mode of ["novel", "chat"] as const) {
    const session = createBlankSession("story", "scenario", "The dragon woke. SECRET", undefined, mode);
    const profile = { id: "profile", name: "profile", kind: "chat", maxContextTokens: 16000 };
    const off = new Set<string>();
    const book = {
      meta: { ...defaultLorebookMeta("sillytavern", "book", "book"), id: "book" },
      entries: [
        { ...defaultLorebookEntry("sillytavern"), uid: "kw", keys: ["dragon"], content: "KEYWORD_ENTRY" },
        { ...defaultLorebookEntry("sillytavern"), uid: "ai", keys: ["nowhere"], content: "PICKED_ENTRY" },
      ],
    };
    const script = (id: string, find: string, to: string) => ({ id, scriptName: id, findRegex: find, replaceString: to,
      trimStrings: [], placement: [1, 2], disabled: false, markdownOnly: false, promptOnly: true, runOnEdit: false,
      substituteRegex: 0, minDepth: -1, maxDepth: NaN });
    let calls = 0;
    const lorebookPlus: any = { aiMatching: true, keywordMatching: false, applyToExtensions: true };
    const plugin: any = {
      data: { regexScripts: [script("g", "/SECRET/g", "GLOBAL_DONE")], regexScriptsAllowedScenarios: ["scenario"] },
      app: { vault: {} },
      isExtensionEnabled: (id: string) => ["stella:lorebook-plus", "stella:regex"].includes(id) && !off.has(id),
      resolveActiveSettings: async () => ({ modelProfileId: "profile", naiFormat: false, lorebookPlus }),
      resolveActiveUserProfile: async () => ({ profile: { name: "User", description: "" } }),
      ai: { isAvailable: () => true, listGenerationProfiles: () => [profile], getProfileById: () => profile,
        getDefaultGenerationProfile: () => profile, countTokens: (s: string) => Math.ceil(s.length / 4),
        chat: async () => { calls++; return { text: "[2]" }; } },
      extensions: { collectContext: async () => [], pickSlot: () => "", hasContextRevisers: false,
        getLorebookSelector: () => null },
      store: {
        getSession: async () => session, getSessionSpans: () => buildSpans(session),
        getSessionNodeMeta: async () => ({ schemaVersion: 1, nodes: {} }),
        getScenarios: async () => [{ folder: "G/SCENARIOS/s", folderName: "s", scenarioFile: "G/SCENARIOS/s/scenario.json",
          scenario: { data: { name: "Character", description: "", extensions: { stella: { id: "scenario" },
            regex_scripts: [script("s", "/woke/g", "SCOPED_DONE")] } } } }],
        getLorebookById: async () => ({ lorebook: book }),
        listScenarioCharacterAssets: async () => [],
      },
    };
    session.meta.extraLorebookIds = ["book"];
    plugin.lorebookPlus = new LorebookPlusService(plugin);
    const file = "G/SCENARIOS/s/SESSIONS/e/session.json";
    const both = async () => {
      const actual = await planSessionRequest(plugin, file);
      assert.ok(!actual.error, actual.error);
      const after = calls;
      const preview = await planSessionRequest(plugin, file, { dryRun: true });
      assert.equal(calls, after, "미리보기는 AI 를 부르지 않는다");
      assert.equal(JSON.stringify(preview.payload), JSON.stringify(actual.payload), `${mode}: 확장 상태와 무관하게 미리보기 = 전송본`);
      return JSON.stringify(actual.payload);
    };
    const task = () => plugin.lorebookPlus.buildTaskLorebookText({ sessionFile: file, books: [book],
      scanText: "The dragon woke.", taskPrompt: "translate", taskLabel: "번역" });

    const on = await both();
    assert.equal(calls, 1, "켜짐: 생성 때 AI 선택 1회");
    assert.match(on, /PICKED_ENTRY/); assert.doesNotMatch(on, /KEYWORD_ENTRY/);
    assert.match(on, /GLOBAL_DONE/); assert.match(on, /SCOPED_DONE/); assert.doesNotMatch(on, /SECRET/);
    assert.match(await task(), /PICKED_ENTRY/); assert.equal(calls, 2, "켜짐: 번역·삽화에도 쓰기");

    off.add("stella:lorebook-plus");
    const noPlus = await both();
    assert.equal(calls, 2, "꺼짐: AI 선택 호출 없음");
    assert.match(noPlus, /KEYWORD_ENTRY/, "꺼짐: 키워드로 넣기는 기본(켜짐)으로 돌아간다");
    assert.doesNotMatch(noPlus, /PICKED_ENTRY/, "꺼짐: 지난 선별 결과도 쓰지 않는다");
    const taskOff = await task();
    assert.equal(calls, 2); assert.match(taskOff, /KEYWORD_ENTRY/); assert.doesNotMatch(taskOff, /PICKED_ENTRY/);

    off.add("stella:regex");
    const noRegex = await both();
    assert.match(noRegex, /The dragon woke\. SECRET/, "꺼짐: 전역·시나리오 정규식 모두 적용하지 않는다");
    assert.doesNotMatch(noRegex, /GLOBAL_DONE|SCOPED_DONE/);
  }
  console.log("session-media-planner: real novel/chat + text/vision payload and preview parity passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

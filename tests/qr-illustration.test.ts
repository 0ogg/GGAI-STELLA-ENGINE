import { isIllustrationActive } from "../src/util/extension-gates";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { parseQrScript } from "../src/util/qr-script";
import { normalizeQuickReplySet } from "../src/types/quick-reply";
import { composeMediaPrompt } from "../src/util/media-prompt-body";
import { splitImagePrompt } from "../src/util/image-char-prompts";
import * as sessionText from "../src/util/session-text";
import * as anchors from "../src/util/illustration-anchors";
import { illustrationSizeOverride } from "../src/util/illustrations";

const qrExports: any = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/services/qr-illustration.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: qrExports, require: () => anchors });
const runQrIllustration = qrExports.runQrIllustration;

async function main() {
  const artifact = JSON.parse(fs.readFileSync("examples/quick-replies/scene-comic.json", "utf8"));
  const set = normalizeQuickReplySet(artifact, "comic");
  const commands = parseQrScript(set.qrList[0].message);
  assert.equal(commands.length, 1, "프롬프트 내부 |는 QR 파이프가 아니다");
  assert.equal(commands[0].name, "imagine");
  const instruction = commands[0].named.instruction;
  assert.ok(instruction.includes("{{main}}") && instruction.includes("{{lorebook}}"));
  assert.ok(instruction.includes("one pose/action state"));
  assert.ok(instruction.includes("Prefer tags. Use one brief natural-language phrase only"));
  assert.ok(instruction.includes("Put appearance and clothing in the character blocks"));
  assert.ok(instruction.includes("shortest unique cue among the cast"));
  assert.ok(instruction.includes("Time advances only between panels"));
  assert.ok(instruction.includes("A panel has no internal passage of time"));
  assert.ok(instruction.includes("Describe the page hierarchically from its largest regions"));
  assert.ok(instruction.includes("one upper-left panel and one middle-left panel"));
  assert.ok(instruction.includes("Positions in reading order: upper-right panel, upper-left panel, middle-left panel, bottom panel"));
  assert.ok(instruction.includes('<shortest unique character identifier> said with one speech bubble containing'));
  assert.ok(!instruction.includes("gojou satoru"), "사용자가 준 수동 예시를 QR에 복사하지 않는다");
  assert.ok(!instruction.includes('<character>: \\"<dialogue>'), "대사를 각본식 이름: 대사 형식으로 유도하지 않는다");
  assert.equal(commands[0].body, "");
  assert.equal(set.qrList[0].executeOnAi, false);
  assert.equal(set.qrList[0].executeBeforeGeneration, false);

  const session: any = { meta: { activeLeafId: "scene" }, nodes: {
    scene: { id: "scene", parent: null, kind: "root", patches: [{ op: "append", spans: [{ author: "ai", text: "장면" }] }] },
  } };
  const events: string[] = [];
  let recorded: any;
  let sent: any;
  let request: any;
  let taskPrompt = "";
  let rejectImage = false;
  let releaseImage: (() => void) | undefined;
  let imageReady: (() => void) | undefined;
  const output = 'offscreen: none ; onscreen: A ; sceneInfo: sfw, two-panel comic page.\n\ntop panel: speech bubble containing "안녕".\nfree-standing manga sound effect text "톡" near the hand.\n\nbottom panel: waving.\n| girl, original character, brown hair';
  const deps: Record<string, unknown> = {
    "../util/extension-gates": { isIllustrationActive },
    "../util/default-media-prompts": { resolveMediaPrompt: () => ({ prompt: "DEFAULT {{main}} {{lorebook}}" }) },
    "../util/media-prompt-body": { composeMediaPrompt },
    "../util/media-lorebook": {
      getScenarioMediaLorebookIds: async () => ["shared"],
      mergeLorebookIds: (a: string[], b: string[]) => [...a, ...b],
      loadMediaLorebooks: async (_: unknown, ids: string[]) => { assert.deepEqual(ids, ["local", "shared"]); return []; },
    },
    "../util/illustrations": { illustrationSizeOverride, recordIllustrationVariant: (_: unknown, value: any) => { recorded = value; return "variant"; } },
    "../util/illustration-anchors": anchors,
    "../util/session-text": sessionText,
    "../util/session-regex": { createExtensionRegexApplier: async () => (s: string) => { events.push("regex"); return s.replace(/^.*sceneInfo:\s/, ""); } },
    "../util/image-char-prompts": { splitImagePrompt },
  };
  const moduleExports: any = {};
  const compiled = ts.transpileModule(fs.readFileSync("src/services/illustration-service.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  vm.runInNewContext(compiled.outputText, { exports: moduleExports, require: (name: string) => deps[name], atob, Uint8Array });
  const settings = { illustration: { imageProfileId: "image", lorebookIds: ["local"] } };
  const before = JSON.stringify(settings);
  const plugin: any = {
    isExtensionEnabled: () => true,
    data: {},
    flushSessionEdits: async () => { events.push("flush"); },
    resolveActiveSettings: async () => settings,
    store: {
      getSession: async () => session,
      getSessionIllustrations: async () => ({ nodes: {} }),
      saveSessionAsset: async (file: string) => { assert.equal(file, "session.json"); events.push("asset"); return "assets/comic.png"; },
      saveSessionIllustrations: async () => { events.push("variant"); },
    },
    lorebookPlus: { buildTaskLorebookText: async (input: any) => { taskPrompt = input.taskPrompt; return "外見"; } },
    ai: {
      isAvailable: () => true,
      getProfileById: () => ({ id: "text", kind: "text" }),
      generate: async (input: any) => { request = input; events.push("llm"); return { text: output }; },
      image: async (input: any) => {
        sent = input; events.push("image");
        if (rejectImage) throw new Error("image failed");
        if (imageReady) await new Promise<void>((resolve) => { releaseImage = resolve; imageReady!(); });
        session.meta.activeLeafId = "elsewhere";
        return { images: [{ data: "AA==" }] };
      },
    },
  };
  plugin.illustration = new moduleExports.IllustrationService(plugin);
  assert.equal(await runQrIllustration(plugin, "session.json", { instruction }), "assets/comic.png");
  assert.equal(taskPrompt, instruction.replace(/\\(["\\])/g, "$1"));
  assert.ok(request.prompt.includes('speech bubble containing "<Korean dialogue>"'), "QR 따옴표 이스케이프는 LLM 지침에서 실제 따옴표로 복원");
  assert.ok(request.prompt.includes("장면") && request.prompt.includes("外見"));
  assert.equal(sent.profileId, "image");
  assert.equal(sent.paramsOverride, undefined, "크기를 고르지 않았으면 프로필 크기 그대로(아무것도 덮지 않는다)");
  assert.ok(sent.prompt.startsWith("sfw, two-panel"));
  assert.ok(sent.prompt.includes('speech bubble containing "안녕".'));
  assert.ok(sent.prompt.includes('\nfree-standing manga sound effect text "톡"'), "대사와 효과음 사이 줄바꿈을 이미지 요청까지 보존");
  assert.deepEqual(sent.charCaptions, [{ char_caption: "girl, original character, brown hair" }]);
  assert.equal(recorded.nodeId, "scene", "생성 중 다른 노드로 이동해도 실행한 노드에 등록");
  assert.deepEqual(events, ["flush", "llm", "regex", "image", "asset", "variant"]);
  assert.equal(JSON.stringify(settings), before);

  session.meta.activeLeafId = "scene";
  rejectImage = true;
  events.length = 0;
  await assert.rejects(runQrIllustration(plugin, "session.json", { instruction }), /image failed/);
  assert.ok(!events.includes("asset"));
  rejectImage = false;
  await runQrIllustration(plugin, "session.json", {});
  assert.equal(taskPrompt, "DEFAULT {{main}} {{lorebook}}", "1회용 지침은 기본 설정에 남지 않는다");

  session.meta.activeLeafId = "scene";
  const ready = new Promise<void>((resolve) => { imageReady = resolve; });
  const pending = runQrIllustration(plugin, "session.json", { instruction });
  await ready;
  await assert.rejects(runQrIllustration(plugin, "session.json", { instruction }), /생성 중/);
  releaseImage!();
  await pending;
  await assert.rejects(runQrIllustration(plugin, null, { instruction }), /세션/);

  session.meta.activeLeafId = "scene";
  imageReady = undefined;
  (settings.illustration as any).size = "landscape";
  await runQrIllustration(plugin, "session.json", {});
  assert.deepEqual(sent.paramsOverride, { width: 1216, height: 832 }, "고른 삽화 크기는 그 요청에만 덮어 보낸다");
  (settings.illustration as any).size = "profile";
  session.meta.activeLeafId = "scene";
  await runQrIllustration(plugin, "session.json", {});
  assert.equal(sent.paramsOverride, undefined, "프로필 그대로를 고르면 크기를 보내지 않는다");
  console.log("qr-illustration: passed");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });

/**
 * Windows 줄바꿈(`\r\n`)이 전송본에 섞이지 않는지 검사.
 *
 * Xialong 실측(940회): 본문에 `\r` 이 있으면 응답 문단이 1.7배 길어지고 절반이 같은
 * 글자를 따라 쓰며, 글 끝 줄바꿈과 겹치면 빈 응답이 난다. 카드 가져오기와 전송본
 * 조립 두 곳이 `normalizeLineEndings` 하나로 막는다.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { normalizeLineEndings } from "../src/util/line-endings";
import { parseCharacterCard } from "../src/import/parse-charactercard";
import { createBlankSession } from "../src/util/new-session";
import { buildSpans } from "../src/util/session-text";

// 1) 규칙 자체
assert.equal(normalizeLineEndings("a\r\nb\rc\nd"), "a\nb\nc\nd");
assert.equal(normalizeLineEndings("a\r\n\r\nb"), "a\n\nb");
const same = "no carriage return\n\nhere";
assert.equal(normalizeLineEndings(same), same);

// 2) 카드 가져오기 — 본문 필드·인사말·카드 로어북 내용
{
  const { scenario, lorebook } = parseCharacterCard({
    spec: "chara_card_v2",
    data: {
      name: "Edda",
      description: "Keeper.\r\n\r\nDry humor.",
      first_mes: "The wind rose.\r\n\r\n\"Get your coat.\"",
      alternate_greetings: ["Hello.\r\nAgain.", 7],
      group_only_greetings: ["Group.\r\nHi."],
      post_history_instructions: "[Keep it grounded.]\r\n",
      mes_example: "<START>\r\n{{char}}: Hi.",
      character_book: { entries: [{ keys: ["lamp"], content: "Clockwork.\r\nWound every four hours.", enabled: true }] },
    },
  });
  const d = scenario.data;
  assert.equal(d.description, "Keeper.\n\nDry humor.");
  assert.equal(d.first_mes, "The wind rose.\n\n\"Get your coat.\"");
  assert.deepEqual(d.alternate_greetings, ["Hello.\nAgain.", "7"], "non-string greetings still become strings");
  assert.deepEqual(d.group_only_greetings, ["Group.\nHi."]);
  assert.equal(d.post_history_instructions, "[Keep it grounded.]\n");
  assert.equal(d.mes_example, "<START>\n{{char}}: Hi.");
  assert.equal(lorebook?.entries[0].content, "Clockwork.\nWound every four hours.");
}

// 3) 전송본 — 소설/챗 × 텍스트/챗 모델 × NAI 형식, 미리보기와 byte 동일
const modules = new Map<string, { exports: any }>();
function load(filename: string): any {
  filename = path.resolve(filename);
  const cached = modules.get(filename); if (cached) return cached.exports;
  const mod = { exports: {} as any }; modules.set(filename, mod);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { module: mod, exports: mod.exports, console, Date, Uint8Array, Buffer, btoa,
    require: (id: string) => id === "obsidian" ? { TFile: class {}, TFolder: class {}, Events: class {}, normalizePath: (p: string) => p }
      : id.startsWith(".") ? load(path.resolve(path.dirname(filename), id + ".ts")) : require(id) });
  return mod.exports;
}
const { planSessionRequest } = load("src/util/build-session-context.ts");

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, out));
  return out;
}

async function main() {
  for (const mode of ["novel", "chat"] as const)
    for (const kind of ["text", "chat"] as const)
      for (const naiFormat of [true, false]) {
        if (kind === "chat" && !naiFormat) continue; // NAI 형식은 텍스트 모델 전용
        const session = createBlankSession("story", "scenario", "The wind rose.\r\n\r\nEdda lit the lamp.", undefined, mode);
        session.nodes.user = { id: "user", parent: session.meta.rootId, kind: "user-write", createdAt: 2,
          patches: [{ op: "append", spans: [{ author: "user", text: "\r\n\r\nThe beam stopped.\r\n\"Get your coat.\"" }] }] };
        session.meta.activeLeafId = "user";
        const profile = { id: "profile", name: "profile", kind, maxContextTokens: 16000 };
        const plugin: any = {
          data: {}, app: { vault: {} }, isExtensionEnabled: () => false,
          resolveActiveSettings: async () => ({ modelProfileId: "profile", naiFormat, continueAnchor: true }),
          resolveActiveUserProfile: async () => ({ profile: { name: "User", description: "Visitor.\r\nQuiet." } }),
          ai: { isAvailable: () => true, listGenerationProfiles: () => [profile], countTokens: (s: string) => Math.ceil(s.length / 4) },
          extensions: { collectContext: async () => [], pickSlot: () => "", getLorebookSelector: () => null, hasContextRevisers: false },
          store: {
            getSession: async () => session, getSessionSpans: () => buildSpans(session),
            getSessionNodeMeta: async () => ({ schemaVersion: 1, nodes: {} }),
            getScenarios: async () => [{ folder: "G/SCENARIOS/s", folderName: "s", scenarioFile: "G/SCENARIOS/s/scenario.json",
              scenario: { data: { name: "Edda", description: "Keeper.\r\n\r\nDry humor.", post_history_instructions: "[Stay grounded.]\r\n",
                extensions: { stella: { id: "scenario" } } } } }],
            listScenarioCharacterAssets: async () => [],
            readAssetBytes: async () => null,
          },
        };
        const file = "G/SCENARIOS/s/SESSIONS/e/session.json";
        const label = `${mode}/${kind}/nai=${naiFormat}`;
        const preview = await planSessionRequest(plugin, file, { dryRun: true });
        const actual = await planSessionRequest(plugin, file);
        assert.ok(!actual.error, `${label}: ${actual.error}`);
        assert.equal(JSON.stringify(preview.payload), JSON.stringify(actual.payload), `${label}: preview must be byte-identical`);
        const sent = strings(actual.payload);
        assert.ok(sent.some((s) => s.includes("Edda lit the lamp.")), `${label}: body is sent`);
        assert.ok(sent.some((s) => s.includes("Keeper.\n\nDry humor.")), `${label}: card text is sent with \\n`);
        assert.ok(!sent.some((s) => s.includes("\r")), `${label}: no \\r anywhere in the payload`);
        if (actual.payload.kind === "text") {
          assert.equal(actual.payload.segments.map((s: any) => s.text).join(""), actual.payload.prompt, `${label}: segments join to prompt`);
          assert.ok(actual.payload.prompt.includes("The wind rose.\n\nEdda lit the lamp."), `${label}: paragraph break kept as \\n\\n`);
        }
        if (actual.payload.kind === "chat" && actual.payload.anchor !== undefined) {
          assert.ok(!actual.payload.anchor.includes("\r"), `${label}: anchor sentence has no \\r`);
        }
      }
  // 4) 부가 기능 — 번역·요약·삽화 프롬프트 등은 AIService 를 거친다. 모든 호출에서 `\r` 이 빠진다.
  const sentToCore: unknown[] = [];
  const reply = { text: "ok", stopReason: "end", usage: { inputTokens: 1, outputTokens: 1 } };
  const api = {
    chat: async (req: unknown) => { sentToCore.push(req); return reply; },
    generate: async (req: unknown) => { sentToCore.push(req); return reply; },
    chatStream: (req: unknown) => { sentToCore.push(req); return (async function* () { yield { type: "done", response: reply }; })(); },
  };
  const { AIService } = load("src/services/ai-service.ts");
  const ai = new AIService({ plugins: { plugins: { "ggai-core": { api } } } });
  const crMessages = [
    { role: "system", content: "Translate.\r\nKeep names." },
    { role: "user", content: [{ type: "text", text: "Para one.\r\n\r\nPara two." }, { type: "image", source: { kind: "url", url: "x" } }] },
  ];
  const untouched = [{ role: "user", content: "already\nclean" }];
  await ai.chat({ messages: crMessages, label: "번역" });
  for await (const _ of ai.chatStream({ messages: crMessages })) { /* drain */ }
  await ai.generate({ profileId: "p", prompt: "Summary of:\r\nA\r\nB" });
  await ai.chatWithImages({ prompt: "Describe.\r\nBriefly.", images: [{ mediaType: "image/png", data: "AA==" }] });
  const cleanReq = { messages: untouched };
  await ai.chat(cleanReq);
  assert.equal(sentToCore.length, 5);
  for (const [i, req] of sentToCore.entries()) {
    assert.ok(!strings(req).some((s) => s.includes("\r")), `AIService call #${i + 1} sends no \\r`);
  }
  assert.ok(strings(sentToCore[0]).includes("Para one.\n\nPara two."), "paragraph break kept");
  assert.equal((sentToCore[0] as any).label, "번역", "other request fields pass through");
  assert.equal(sentToCore[4], cleanReq, "clean requests are passed as-is");
  assert.ok(String(crMessages[0].content).includes("\r"), "caller's own messages are not mutated");

  console.log("line-endings: card import + every payload shape + AIService calls send \\n only, preview parity kept");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });

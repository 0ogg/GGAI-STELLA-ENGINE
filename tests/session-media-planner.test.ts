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
  }
  console.log("session-media-planner: real novel/chat + text/vision payload and preview parity passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

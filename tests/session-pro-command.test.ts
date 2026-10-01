import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { applySessionEdit } from "../src/session/edit-command";
import * as sessionText from "../src/util/session-text";
import * as paragraphs from "../src/util/translate-paragraphs";
import * as conversion from "../src/util/pro-convert";

const events: string[] = [];
const deps: Record<string, unknown> = {
  obsidian: { Notice: class {} },
  "../util/session-text": sessionText,
  "../util/translate-paragraphs": paragraphs,
  "../util/pro-convert": conversion,
  "../util/uuid": { uuidv4: () => "converted" },
  "../util/default-media-prompts": { resolveMediaPrompt: () => ({}) },
  "./pro-glossary-service": { ProGlossaryService: class { scanIfNeeded() { events.push("glossary"); } } },
};
const exportsObject: any = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/services/pro-service.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: exportsObject, console, require: (name: string) => deps[name] ?? {} });

async function main() {
  for (const mode of ["normal", "busy", "changed-text", "changed-leaf", "api-failed", "translations-save-failed", "session-save-failed"]) {
    events.length = 0;
    const session: any = {
      schemaVersion: 1, future: { keep: true },
      meta: { rootId: "root", activeLeafId: "root", mode: "novel" },
      nodes: { root: { id: "root", parent: null, kind: "root", createdAt: 1,
        patches: [{ op: "append", spans: [{ author: "ai", text: "Old" }] }], future: { media: [1] } } },
    };
    const root = session.nodes.root;
    const translations: any = { paragraphs: {}, proDraft: "초고\n추가", future: { keep: true } };
    const oldHash = paragraphs.collectParagraphs("Old")[0].hash;
    paragraphs.recordTranslationVariant(translations, { hash: oldHash, source: "Old", text: "수정", kind: "user-edit" });
    paragraphs.upsertPendingReflection(translations, oldHash, "Old", "수정");
    const before = JSON.stringify(translations);
    const ops = [{ from: 0, to: 3, expect: "Old", ko: "수정" }, { from: 3, to: 3, ko: "초고" }];
    const plugin: any = {
      ai: { isAvailable: () => true, getProfileById: () => ({ id: "p" }) },
      data: {}, resolveActiveSettings: async () => ({ pro: {} }),
      store: {
        getSession: async () => session, getSessionTranslations: async () => translations,
        applySessionEdit: (s: any, c: any) => {
          events.push("command");
          return mode === "busy" ? { ok: false, reason: "busy" } : applySessionEdit(s, c);
        },
        saveSessionTranslations: async () => {
          events.push("translations-save");
          if (mode === "translations-save-failed") throw new Error("translation disk");
        },
        saveSession: async () => {
          events.push("session-save");
          if (mode === "session-save-failed") throw new Error("session disk");
        },
      },
    };
    const service = new exportsObject.ProService(plugin);
    service.convertWriteSegments = async () => {
      events.push("convert");
      if (mode === "changed-text") root.patches[0].spans[0].text = "Other";
      if (mode === "changed-leaf") {
        session.nodes.branch = { id: "branch", parent: "root", kind: "user-edit", patches: [], createdAt: 2 };
        session.meta.activeLeafId = "branch";
      }
      ops[0].ko = "caller mutation must not change accepted author text";
      if (mode === "api-failed") return { ok: false, errors: ["provider"] };
      return { ok: true, assemblies: [
        { englishText: "New", pairs: [{ en: "New", ko: "수정" }] },
        { englishText: "Draft", pairs: [{ en: "Draft", ko: "초고" }] },
      ] };
    };
    if (mode.endsWith("save-failed")) {
      await assert.rejects(service.convertAndSplice("s", ops), /disk/);
    } else {
      const result = await service.convertAndSplice("s", ops);
      assert.equal(result.ok, mode === "normal");
    }
    const accepted = mode === "normal" || mode.endsWith("save-failed");
    assert.equal(session.nodes.root, root);
    assert.deepEqual(session.future, { keep: true });
    if (accepted) {
      assert.equal(sessionText.spansToText(sessionText.buildSpans(session)), "New\nDraft");
      assert.equal(translations.proDraft, "추가");
      assert.ok(!translations.pendingReflections?.[oldHash]);
      const tokens = paragraphs.collectParagraphs("New\nDraft");
      assert.equal(paragraphs.getActiveTranslation(translations, tokens[0].hash)?.text, "수정");
      assert.equal(paragraphs.getActiveTranslation(translations, tokens[1].hash)?.text, "초고");
      assert.ok(events.includes("translations-save") && events.includes("session-save"));
    } else {
      assert.equal(JSON.stringify(translations), before, "rejected conversion preserves pairs, pending edits and draft");
      assert.ok(!session.nodes.converted);
      assert.ok(!events.includes("translations-save") && !events.includes("session-save"));
    }
    assert.equal(events.includes("glossary"), mode === "normal");
  }
  console.log("session-pro-command: splice ownership, pairing, draft preservation and save failures passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

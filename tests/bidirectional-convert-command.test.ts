import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { applySessionEdit } from "../src/session/edit-command";
import * as sessionText from "../src/util/session-text";
import * as paragraphs from "../src/util/translate-paragraphs";
import * as conversion from "../src/util/bidirectional-convert";
import * as translationCommands from "../src/session/translation-command";

const events: string[] = [];
const deps: Record<string, unknown> = {
  obsidian: { Notice: class {} },
  "../util/session-text": sessionText,
  "../util/translate-paragraphs": paragraphs,
  "../util/bidirectional-convert": conversion,
  "../session/translation-command": translationCommands,
  "../util/uuid": { uuidv4: () => "converted" },
  "../util/default-media-prompts": { resolveMediaPrompt: () => ({}) },
  "./translation-glossary-service": { TranslationGlossaryService: class { scanIfNeeded() { events.push("glossary"); } } },
};
const exportsObject: any = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/services/bidirectional-service.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: exportsObject, console, require: (name: string) => deps[name] ?? {} });

async function main() {
  for (const mode of ["normal", "busy", "changed-text", "changed-leaf", "changed-translation", "changed-draft", "extended-draft", "api-failed", "translations-save-failed", "session-save-failed"]) {
    events.length = 0;
    const session: any = {
      schemaVersion: 1, future: { keep: true },
      meta: { rootId: "root", activeLeafId: "root", mode: "novel" },
      nodes: { root: { id: "root", parent: null, kind: "root", createdAt: 1,
        patches: [{ op: "append", spans: [{ author: "ai", text: "Old" }] }], future: { media: [1] } } },
    };
    const root = session.nodes.root;
    const translations: any = { schemaVersion: 1, paragraphs: {}, pendingDraft: "초고\n추가", future: { keep: true } };
    const oldHash = paragraphs.collectParagraphs("Old")[0].hash;
    paragraphs.recordTranslationVariant(translations, { hash: oldHash, source: "Old", text: "수정", kind: "user-edit" });
    paragraphs.upsertPendingReflection(translations, oldHash, "Old", "수정");
    let before = JSON.stringify(translations);
    const ops = [{ from: 0, to: 3, expect: "Old", ko: "수정" }, { from: 3, to: 3, ko: "초고" }];
    const plugin: any = {
      ai: { isAvailable: () => true, getProfileById: () => ({ id: "p" }) },
      data: {}, resolveActiveSettings: async () => ({ bidirectional: {} }),
      store: {
        getSession: async () => session, getSessionTranslations: async () => translations,
        applyTranslationCommand: (_file: string, doc: any, c: any, source: any) => {
          const prepared = translationCommands.prepareTranslationCommand(doc, c);
          if (!prepared.ok) return prepared;
          events.push("command");
          const result = mode === "busy" ? { ok: false, reason: "busy" } : applySessionEdit(source.session, source.command);
          if (!result.ok) return result;
          translationCommands.publishTranslationCommand(doc, prepared);
          return { ok: true, value: prepared.value };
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
    const service = new exportsObject.BidirectionalService(plugin);
    service.convertWriteSegments = async () => {
      events.push("convert");
      if (mode === "changed-text") root.patches[0].spans[0].text = "Other";
      if (mode === "changed-leaf") {
        session.nodes.branch = { id: "branch", parent: "root", kind: "user-edit", patches: [], createdAt: 2 };
        session.meta.activeLeafId = "branch";
      }
      if (mode === "changed-translation") paragraphs.upsertPendingReflection(translations, oldHash, "Old", "최신 수정");
      if (mode === "changed-draft") translations.pendingDraft = "고친 초고";
      if (mode === "extended-draft") translations.pendingDraft += "\n후속 입력";
      before = JSON.stringify(translations);
      ops[0].ko = "caller mutation must not change accepted author text";
      if (mode === "api-failed") return { ok: false, errors: ["provider"] };
      return { ok: true, assemblies: [
        { englishText: "New", pairs: [{ en: "New", ko: "수정" }] },
        { englishText: "Draft", pairs: [{ en: "Draft", ko: "초고" }] },
      ] };
    };
    const options = { beforeCommit: async () => { events.push("preflight"); }, onAccepted: () => { events.push("ui-accepted"); } };
    if (mode.endsWith("save-failed")) {
      await assert.rejects(service.convertAndSplice("s", ops, options), /disk/);
    } else {
      const result = await service.convertAndSplice("s", ops, options);
      assert.equal(result.ok, mode === "normal" || mode === "extended-draft");
    }
    const accepted = mode === "normal" || mode === "extended-draft" || mode.endsWith("save-failed");
    assert.equal(session.nodes.root, root);
    assert.deepEqual(session.future, { keep: true });
    if (accepted) {
      assert.equal(sessionText.spansToText(sessionText.buildSpans(session)), "New\nDraft");
      assert.equal(translations.pendingDraft, mode === "extended-draft" ? "추가\n후속 입력" : "추가");
      assert.ok(!translations.pendingReflections?.[oldHash]);
      const tokens = paragraphs.collectParagraphs("New\nDraft");
      assert.equal(paragraphs.getActiveTranslation(translations, tokens[0].hash)?.text, "수정");
      assert.equal(paragraphs.getActiveTranslation(translations, tokens[1].hash)?.text, "초고");
      assert.ok(events.includes("translations-save") && events.includes("session-save"));
      assert.ok(events.indexOf("ui-accepted") < events.indexOf("translations-save"), "local baseline reconciles before disk waiting (even on failure)");
    } else {
      assert.equal(JSON.stringify(translations), before, "rejected conversion preserves pairs, pending edits and draft");
      assert.ok(!session.nodes.converted);
      assert.ok(!events.includes("translations-save") && !events.includes("session-save"));
    }
    assert.equal(events.includes("glossary"), mode === "normal" || mode === "extended-draft");
  }
  console.log("bidirectional-convert-command: splice ownership, pairing, draft preservation and save failures passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as extensionGates from "../src/util/extension-gates";
import * as conversion from "../src/util/bidirectional-convert";
import { createEmptySessionTranslations } from "../src/types/media";
import { recordTranslationVariant } from "../src/util/translate-paragraphs";

// 번역 용어집 자동 수집은 양방향 번역을 "지금 쓰는" 세션에서만 돈다 — 판정은 isBidirectionalActive 하나.
const deps: Record<string, unknown> = {
  "../util/extension-gates": extensionGates,
  "../util/bidirectional-convert": conversion,
};
const exportsObject: any = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/services/translation-glossary-service.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: exportsObject, console, require: (name: string) => deps[name] ?? {} });

async function scans(input: { translationOn: boolean; settings: any; meta?: any }): Promise<boolean> {
  const translations = createEmptySessionTranslations();
  recordTranslationVariant(translations, { hash: "h", source: "New", text: "새 글", kind: "authored" });
  const service = new exportsObject.TranslationGlossaryService({
    isExtensionEnabled: (id: string) => id === "stella:translation" && input.translationOn,
    resolveActiveSettings: async () => input.settings,
    store: {
      getSession: async () => ({ meta: input.meta ?? {} }),
      getSessionTranslations: async () => translations,
    },
  });
  let scanned = false;
  service.scan = async () => { scanned = true; return { ok: true, skipped: false, added: 0, errors: [] }; };
  await service.scanIfNeeded("s/session.json");
  return scanned;
}

async function main() {
  const bidirectional = { glossaryInterval: 1 };
  const on = { translation: { bidirectional: true }, bidirectional };
  assert.equal(await scans({ translationOn: true, settings: on }), true, "공통값으로 켠 세션도 수집한다");
  assert.equal(await scans({ translationOn: false, settings: on, meta: { translation: { bidirectional: true } } }), false,
    "번역 확장을 끄면 세션 값이 켜져 있어도 수집하지 않는다");
  assert.equal(await scans({ translationOn: true, settings: { translation: {}, bidirectional }, meta: { proWriting: true } }), false,
    "옛 집필 프로 표시는 판정에 쓰지 않는다");
  assert.equal(await scans({ translationOn: true, settings: { ...on, bidirectional: { ...bidirectional, glossaryEnabled: false } } }), false);
  console.log("translation-glossary-gate: bidirectional gate is the only automatic scan condition");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

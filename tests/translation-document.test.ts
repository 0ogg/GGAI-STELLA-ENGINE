import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { projectTranslationDocument } from "../src/session/translation-document";
import { translationStamp } from "../src/session/translation-command";
import { openTranslationEdit } from "../src/session/translation-editor";
import { createEmptySessionTranslations } from "../src/types/media";
import { getActiveTranslation, legacyParagraphKey, lastParagraphSource, tokenizeParagraphs } from "../src/util/translate-paragraphs";

function fixture(text: string) {
  const translations = createEmptySessionTranslations();
  for (const token of tokenizeParagraphs(text)) if (token.kind === "paragraph") {
    translations.paragraphs[token.hash] = { source: token.source, activeVariantId: "v", variants: {
      v: { id: "v", kind: "authored", sourceHash: token.hash, text: "번역 " + token.source + "\n두 줄😀", createdAt: 1, updatedAt: 1 },
    } };
  }
  translations.pendingDraft = "보존할 초안\n\n";
  translations.pendingReflections = { dormant: { en: "other branch", ko: "대기", createdAt: 1, updatedAt: 1 } };
  (translations as any).extension = { unknown: ["keep"] };
  return translations;
}
const source = "A\r\n\nNo.\nB\nNo.\nB\nNo.\n";
const tr = fixture(source), before = JSON.stringify(tr);
const tokens = tokenizeParagraphs(source);
const doc = projectTranslationDocument(tokens, tr);
assert.equal(JSON.stringify(tr), before, "projection must not normalize/migrate/consume any stored payload");
assert.equal(doc.sourceLength, source.length);
assert.equal(doc.displayLength, doc.text.length);
for (const segment of doc.segments) {
  assert.equal(doc.text.slice(segment.displayFrom, segment.displayTo), segment.text);
  assert.equal(source.slice(segment.sourceFrom, segment.sourceTo), segment.kind === "paragraph" ? segment.source : segment.text);
  assert(Object.isFrozen(segment));
}
assert(Object.isFrozen(doc) && Object.isFrozen(doc.paragraphs));
assert.equal(doc.paragraphs.length, 6, "repeated context-sensitive keys are occurrences, not deduplicated IDs");
assert.equal(doc.paragraphs[3].hash, doc.paragraphs[5].hash);
assert.notEqual(doc.paragraphs[3].sourceFrom, doc.paragraphs[5].sourceFrom);
const first = doc.paragraphs[0], entry = tr.paragraphs[first.hash];
entry.variants.v.text = "later";
assert.notEqual(doc.paragraphs[0].text, "later", "published model is detached from mutable variants");
assert.equal(doc.paragraphs[0].translation!.kind, "authored");
const legacy = legacyParagraphKey(first.hash);
tr.paragraphs[legacy] = { ...entry, variants: { v: { ...entry.variants.v, text: "legacy" } } };
entry.activeVariantId = "";
assert.equal(projectTranslationDocument(tokens, tr).paragraphs[0].text, first.source, "inactive modern entry masks legacy");
delete tr.paragraphs[first.hash];
assert.equal(projectTranslationDocument(tokens, tr).paragraphs[0].text, "legacy");
tr.paragraphs[legacy].source = "different";
assert.equal(projectTranslationDocument(tokens, tr).paragraphs[0].text, first.source, "source mismatch never attaches an old translation");
assert.equal(projectTranslationDocument(tokenizeParagraphs(""), tr).text, "", "draft is not appended to rendered source");
assert.equal(projectTranslationDocument(tokens, null).text, source);

let seed = 91;
const random = () => seed = (seed * 1664525 + 1013904223) >>> 0;
for (let n = 0; n < 400; n++) {
  const text = Array.from({ length: 1 + random() % 25 }, () => ["No.", "😀한글", "A\r", "", "{{user}}", "***"][random() % 6]).join("\n");
  const data = fixture(text);
  for (const entry of Object.values(data.paragraphs)) {
    const choice = random() % 5;
    if (choice === 0) entry.activeVariantId = "";
    if (choice === 1) entry.variants.v.text = "  ";
    if (choice === 2) entry.source += "mismatch";
  }
  const toks = tokenizeParagraphs(text);
  const old = toks.map(token => token.kind === "separator" ? token.text : getActiveTranslation(data, token.hash, token.source)?.text ?? token.source).join("");
  const snapshot = JSON.stringify(data), next = projectTranslationDocument(toks, data);
  assert.equal(next.text, old);
  assert.equal(next.sourceLength, text.length);
  assert.equal(JSON.stringify(data), snapshot);
}
const messages = ["First?", "No.", "Another?", "No.\nEnd😀"];
const flat = messages.join("\n\n"), data = fixture(flat);
let prev = "";
const parts = messages.map(message => {
  const result = projectTranslationDocument(tokenizeParagraphs(message, prev), data);
  prev = lastParagraphSource(message) || prev; return result;
});
assert.equal(parts.map(part => part.text).join("\n\n"), projectTranslationDocument(tokenizeParagraphs(flat), data).text);
const long = projectTranslationDocument(tokenizeParagraphs("paragraph\n".repeat(10000)), null);
assert.equal(long.paragraphs.length, 10000);
assert.equal(long.sourceLength, 100000);

// Execute the actual native consumers, stubbing only UI state and macro formatting.
function methods(file: string, names: string[]) {
  const src = fs.readFileSync(file, "utf8"), parsed = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
  const klass = parsed.statements.find(ts.isClassDeclaration)!;
  return klass.members.filter(m => m.name && names.includes(m.name.getText(parsed))).map(m => m.getText(parsed)).join("\n");
}
const scope: any = { exports: {}, projectTranslationDocument, translationStamp, openTranslationEdit, tokenizeParagraphs, applyMacros: (text: string) => text };
vm.runInNewContext(ts.transpileModule(`export class Probe {
  ${methods("src/views/session-view.ts", ["syncTranslationBlocks"])}
  ${methods("src/views/chat-session-view.ts", ["translatedTextOf"])}
}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, scope);
const probe: any = new scope.exports.Probe();
let writes = 0, restores = 0;
const small = "one\ntwo", smallTokens = tokenizeParagraphs(small), smallData = fixture(small);
Object.assign(probe, { translations: smallData, pendingDraftEl: null, displayMacroCtx: {},
  getParagraphTokens: () => smallTokens, bidirectionalWriting: () => false, translationPlanMatches: () => true,
  captureTranslationCaret: () => ({ saved: true }), restoreTranslationCaret: () => restores++,
  translationAssetTags: () => [],
  appendTranslationText: (el: any, text: string) => { el.textContent = text; el.dataset.assetSignature = "[]"; writes++; },
  translationBlocks: projectTranslationDocument(smallTokens, null).paragraphs.map(p => ({
    hash: p.hash, source: p.source, offset: p.sourceFrom, baseline: p.source,
    el: { textContent: p.source, dataset: { assetSignature: "[]" }, empty() {}, toggleClass() {} },
  })),
});
assert.equal(probe.syncTranslationBlocks(), true);
assert.equal(writes, 2);
assert.equal(probe.syncTranslationBlocks(), true);
assert.equal(writes, 2, "unchanged native paragraphs are not repainted");
assert.equal(restores, 1, "caret restoration occurs only after a real text change");
assert.equal(probe.translatedTextOf(small, ""), projectTranslationDocument(smallTokens, smallData).text);
assert.equal(smallData.pendingDraft, "보존할 초안\n\n");
console.log("Translation document: 400 parity cases, scope/legacy/UTF-16/10k paragraphs, immutable read and actual novel/chat consumers passed");


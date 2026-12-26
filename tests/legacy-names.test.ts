/** 옛 저장 이름 → 지금 이름. 새 값 우선, 옛 키 제거, 이미 새 형식이면 같은 객체. */

import assert from "node:assert/strict";
import fs from "node:fs";
import { parseSessionDocument } from "../src/session/parse-session-document";
import { projectSessionAddons } from "../src/session/addons";
import { normalizeSessionTranslations } from "../src/types/media";
import type { ActiveSettings } from "../src/types/preset";
import { resolveMediaPrompt } from "../src/util/default-media-prompts";
import {
  renameLegacyMediaPrompts,
  renameLegacyPluginData,
  renameLegacySessionMeta,
  renameLegacySettings,
  renameLegacyTranslations,
} from "../src/util/legacy-names";
import { createBlankSession } from "../src/util/new-session";
import { hydrateSessionSettings, isSettingPinned } from "../src/util/settings-pins";

type Any = any;
const OLD_ID = "builtin:proConvert:1";
const NEW_ID = "builtin:bidirectionalConvert:1";
/** 옮긴 결과가 기대와 같고(키 순서 포함), 입력은 그대로이며, 다시 옮기면 같은 객체인가. */
function moves(rename: (v: Any) => Any, input: Any, expected: Any): void {
  const before = JSON.stringify(input);
  const out = rename(input);
  assert.equal(JSON.stringify(out), JSON.stringify(expected));
  assert.equal(JSON.stringify(input), before, "받은 객체를 바꾸지 않는다");
  assert.equal(rename(out), out, "이미 새 형식이면 받은 객체 그대로");
}

// ─── 활성 설정 묶음 ───────────────────────────────────────────
moves(renameLegacySettings,
  { modelProfileId: "m", translation: { bidirectional: true },
    pro: { modelProfileId: "a", promptId: OLD_ID, styleTailChars: 1, stylePairs: 2, glossaryEnabled: false,
      glossaryInterval: 3, glossaryModelProfileId: "g", glossaryPromptId: "p", future: 1 }, unknown: [1] },
  { modelProfileId: "m", translation: { bidirectional: true },
    bidirectional: { modelProfileId: "a", promptId: NEW_ID, styleTailChars: 1, stylePairs: 2, glossaryEnabled: false,
      glossaryInterval: 3, glossaryModelProfileId: "g", glossaryPromptId: "p", future: 1 }, unknown: [1] });
moves(renameLegacySettings,
  { pro: { stylePairs: 1, styleTailChars: 9 }, bidirectional: { stylePairs: 2 } },
  { bidirectional: { stylePairs: 2, styleTailChars: 9 } });
moves(renameLegacySettings, { pro: { promptId: "user-made" } }, { bidirectional: { promptId: "user-made" } });
assert.equal(renameLegacySettings(undefined), undefined);

// ─── 세션 메타 — 고정 목록 ─────────────────────────────────────
moves(renameLegacySessionMeta,
  { id: "s", pro: { modelProfileId: "a" }, pinnedSettings: ["pro.modelProfileId", "translation.bidirectional", "proactive.x"], future: 1 },
  { id: "s", bidirectional: { modelProfileId: "a" }, pinnedSettings: ["bidirectional.modelProfileId", "translation.bidirectional", "proactive.x"], future: 1 });
moves(renameLegacySessionMeta, { pinnedSettings: ["pro", "bidirectional", "params"] }, { pinnedSettings: ["bidirectional", "params"] });

// ─── 세션 파일을 읽는 길 — 고정한 값은 남고, 나머지는 공통값을 따라간다 ─────────────
{
  const file: Any = createBlankSession("s", "scenario", "body");
  file.meta.pro = { modelProfileId: "mine", stylePairs: 1 };
  file.meta.pinnedSettings = ["pro.modelProfileId"];
  const common: ActiveSettings = { bidirectional: { modelProfileId: "shared", stylePairs: 7 } };
  const read = (): Any => {
    const session: Any = parseSessionDocument(JSON.stringify(file));
    hydrateSessionSettings(session.meta, common, common);
    return session;
  };
  const session = read();
  assert.deepEqual(session.meta.bidirectional, { modelProfileId: "mine", stylePairs: 7 });
  assert.equal(isSettingPinned(session.meta.pinnedSettings, "bidirectional.modelProfileId"), true);
  assert.equal(isSettingPinned(session.meta.pinnedSettings, "translation.bidirectional"), false);
  assert.equal("pro" in session.meta, false);
  assert.equal(JSON.stringify(read()), JSON.stringify(session), "같은 파일을 다시 읽으면 글자까지 같다");

  // 고정 목록이 없던 옛 세션 — 공통값 기준 사본과 다른 항목만 고정한다.
  delete file.meta.pinnedSettings;
  const legacy = read();
  assert.deepEqual(legacy.meta.bidirectional, { modelProfileId: "mine", stylePairs: 1 });
  assert.equal(isSettingPinned(legacy.meta.pinnedSettings, "bidirectional.modelProfileId"), true);

  const current = JSON.stringify(createBlankSession("n", "scenario", "body"));
  assert.equal(JSON.stringify(parseSessionDocument(current)), current, "새 형식 세션은 글자까지 그대로");
}

// ─── 미디어 프롬프트 ───────────────────────────────────────────
moves(renameLegacyMediaPrompts,
  { summary: [], proConvert: [{ id: OLD_ID, title: "고친 기본", prompt: "x" }, { id: "u1", title: "내 것", prompt: "y" }], future: 1 },
  { summary: [], bidirectionalConvert: [{ id: NEW_ID, title: "고친 기본", prompt: "x" }, { id: "u1", title: "내 것", prompt: "y" }], future: 1 });
moves(renameLegacyMediaPrompts,
  { bidirectionalConvert: [{ id: NEW_ID, prompt: "새" }], proConvert: [{ id: OLD_ID, prompt: "옛" }, { id: "u1", prompt: "y" }] },
  { bidirectionalConvert: [{ id: NEW_ID, prompt: "새" }, { id: "u1", prompt: "y" }] });
{
  const library: Any = renameLegacyMediaPrompts({ proConvert: [{ id: OLD_ID, title: "고친 기본", prompt: "고친 지시" }] });
  const chosen: Any = renameLegacySettings({ pro: { promptId: OLD_ID } });
  assert.equal(resolveMediaPrompt("bidirectionalConvert", chosen.bidirectional.promptId, library)?.prompt, "고친 지시");
}

// ─── translations.json ────────────────────────────────────────
moves(renameLegacyTranslations,
  { schemaVersion: 1, paragraphs: {}, proDraft: "초고\n", future: { keep: true } },
  { schemaVersion: 1, paragraphs: {}, pendingDraft: "초고\n", future: { keep: true } });
moves(renameLegacyTranslations, { proDraft: "옛", pendingDraft: "새" }, { pendingDraft: "새" });
const unsupported = { schemaVersion: 99, proDraft: "x" };
assert.equal(renameLegacyTranslations(unsupported), unsupported, "지원하지 않는 버전은 해석하지 않는다");
{
  const doc = normalizeSessionTranslations({ schemaVersion: 1, paragraphs: {}, proDraft: "초고", future: 1 }) as Any;
  assert.equal(doc.pendingDraft, "초고");
  assert.equal(doc.future, 1);
  assert.equal("proDraft" in doc, false);
  const session = createBlankSession("a", "scenario", "body");
  const types = projectSessionAddons(session, 0, { "translations.json": { status: "loaded", source: "memory", value: doc } }).addons.map((a) => a.type);
  assert.ok(types.includes("stella.translation-pendingDraft"));
}

// ─── 플러그인 data.json ───────────────────────────────────────
const row = (key: string, panel = "stella:translation"): string => `row:${panel}::${key}`;
moves(renameLegacyPluginData,
  { current: { pro: { modelProfileId: "a" } }, settingsPinBaseline: { pro: { promptId: OLD_ID } },
    remote: { items: ["preset", row("pro.promptId"), row("translation.bidirectional"), row("pro.x", "other:panel")],
      labels: { [row("pro.promptId")]: "변환 프롬프트", preset: "프리셋" } },
    mediaPrompts: { proConvert: [{ id: "u1" }] }, future: { pro: 1 } },
  { current: { bidirectional: { modelProfileId: "a" } }, settingsPinBaseline: { bidirectional: { promptId: NEW_ID } },
    remote: { items: ["preset", row("bidirectional.promptId"), row("translation.bidirectional"), row("pro.x", "other:panel")],
      labels: { [row("bidirectional.promptId")]: "변환 프롬프트", preset: "프리셋" } },
    mediaPrompts: { bidirectionalConvert: [{ id: "u1" }] }, future: { pro: 1 } });
moves(renameLegacyPluginData, { a: 1, proFocusPins: ["model", "pro"], current: { naiFormat: true }, z: [2] },
  { a: 1, current: { naiFormat: true }, z: [2] });
const clean = { a: 1, current: { naiFormat: true }, z: [2] };
assert.equal(renameLegacyPluginData(clean), clean, "죽은 키가 없으면 같은 객체");
const empty = {};
assert.equal(renameLegacyPluginData(empty), empty, "처음 설치한 상태는 빈 채로 둔다");
assert.equal(renameLegacyPluginData(null), null);

// 공통값 기준 사본을 뜨기 전에 옮겨야 한다 — 나중이면 옛 묶음이 사본에서 빠진다.
const main = fs.readFileSync("src/main.ts", "utf8");
assert.ok(main.indexOf("renameLegacyPluginData((await") > 0);
assert.ok(main.indexOf("renameLegacyPluginData((await") < main.indexOf("this.data.settingsPinBaseline ="));

console.log("legacy-names.test: ok");

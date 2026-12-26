import assert from "node:assert/strict";
import {
  changedSettingLeaves,
  classifyLegacyPins,
  followCommonSettings,
  hydrateSessionSettings,
  isModelSettingPath,
  isSettingPinned,
  overlayCommonSettings,
  pickActiveSettings,
  readSettingLeaf,
  releaseSettingPins,
  visibleSettingPins,
  writeSettingLeaf,
} from "../src/util/settings-pins";
import { migrateProWriting } from "../src/util/legacy-names";
import { createBlankSession } from "../src/util/new-session";
import type { ActiveSettings } from "../src/types/preset";

// ─── 핀 판정 — 낱개 항목과 묶음 전체 ─────────────────────────────
assert.equal(isSettingPinned(["translation.auto"], "translation.auto"), true);
assert.equal(isSettingPinned(["translation.auto"], "translation.output"), false);
assert.equal(isSettingPinned(["params"], "params.temperature"), true, "묶음 핀은 그 안의 모든 항목을 고정한다");
assert.equal(isSettingPinned(["params"], "modelProfileId"), false);
assert.equal(isSettingPinned(undefined, "modelProfileId"), false);

// ─── 따라가기 — 핀이 없는 항목만 공통값이 된다 ─────────────────────
const common: ActiveSettings = {
  modelProfileId: "glm",
  params: { temperature: 0.9, topP: 1 },
  illustration: { imageProfileId: "anime", auto: false },
  translation: { enabled: true, auto: true },
};
const own: ActiveSettings = {
  modelProfileId: "gemma",
  params: { temperature: 0.5 },
  illustration: { imageProfileId: "watercolor", auto: true },
};
const effective = overlayCommonSettings(own, common, ["modelProfileId", "illustration.imageProfileId"]);
assert.equal(effective.modelProfileId, "gemma", "고정한 글 모델은 세션 값");
assert.equal(effective.illustration?.imageProfileId, "watercolor", "고정한 그림체는 세션 값");
assert.equal(effective.illustration?.auto, false, "같은 묶음이어도 핀이 없는 항목은 공통값");
assert.deepEqual(effective.params, { temperature: 0.9, topP: 1 });
assert.deepEqual(effective.translation, { enabled: true, auto: true });

// 공통값에서 사라진 항목은 따라가는 세션에서도 사라진다.
assert.deepEqual(overlayCommonSettings({ params: { temperature: 1, minP: 0.1 } }, { params: { temperature: 1 } }, []),
  { params: { temperature: 1 } });

// ─── 옛 세션 분류 — 기준값과 다른 항목만 고정, 그래서 쓰는 값이 달라지지 않는다 ───
const baseline: ActiveSettings = { modelProfileId: "glm", params: { temperature: 0.9 }, translation: { enabled: true } };
const legacy: ActiveSettings = { modelProfileId: "glm", params: { temperature: 0.4 }, illustration: { enabled: true } };
const legacyPins = classifyLegacyPins(legacy, baseline);
assert.deepEqual(visibleSettingPins([...legacyPins, "summarize.enabled", "lorebookPlus.autoGen"]), ["params.temperature"],
  "확장 스위치로 합쳐진 항목의 핀은 저장된 채로 두고 고정 목록에만 내지 않는다");
assert.deepEqual([...legacyPins].sort(), ["illustration.enabled", "params.temperature", "translation.enabled"]);
assert.deepEqual(overlayCommonSettings(legacy, baseline, legacyPins), legacy, "분류 직후에는 세션이 쓰는 값이 그대로다");
// 그 뒤 공통 글 모델이 바뀌면 — 기준값과 같던 항목만 따라간다.
assert.deepEqual(
  overlayCommonSettings(legacy, { ...baseline, modelProfileId: "glm-6" }, legacyPins),
  { ...legacy, modelProfileId: "glm-6" }
);

// ─── 불러올 때 맞춤 ──────────────────────────────────────────
const meta: Record<string, unknown> = { id: "s", name: "n", ...JSON.parse(JSON.stringify(legacy)), memory: "keep" };
const before = JSON.stringify(meta);
assert.equal(hydrateSessionSettings(meta, baseline, baseline), false, "기준값 그대로면 값은 바뀌지 않는다");
assert.deepEqual((meta.pinnedSettings as string[]).slice().sort(), [...legacyPins].sort());
delete meta.pinnedSettings;
assert.equal(JSON.stringify(meta), before, "핀 목록 말고는 한 글자도 바뀌지 않는다");
// 핀 목록이 있는 세션은 그 목록을 그대로 쓴다(다시 분류하지 않는다).
const pinned: Record<string, unknown> = { modelProfileId: "gemma", params: { temperature: 0.4 }, pinnedSettings: ["modelProfileId"] };
assert.equal(hydrateSessionSettings(pinned, { modelProfileId: "glm-6", params: { temperature: 1 } }, baseline), true);
assert.equal(pinned.modelProfileId, "gemma");
assert.deepEqual(pinned.params, { temperature: 1 });
assert.deepEqual(pinned.pinnedSettings, ["modelProfileId"]);
// 같은 입력이면 다시 맞춰도 바뀌는 것이 없다(디스크 사본과 메모리 사본이 같아야 한다).
const again = JSON.stringify(pinned);
assert.equal(followCommonSettings(pinned, { modelProfileId: "glm-6", params: { temperature: 1 } }, ["modelProfileId"]), false);
assert.equal(JSON.stringify(pinned), again);

// ─── 바뀐 항목 찾기 — 묶음은 통째 교체, 낱개 undefined 는 건드리지 않음 ───────
const changes = changedSettingLeaves(
  { modelProfileId: "glm", translation: { enabled: true, auto: true, output: "replace" } },
  { modelProfileId: undefined, translation: { enabled: true, auto: false } }
);
assert.deepEqual([...changes.entries()].sort(), [["translation.auto", false], ["translation.output", undefined]]);
assert.equal(changedSettingLeaves({ params: { temperature: 1 } }, { params: { temperature: 1 } }).size, 0);
assert.equal(changedSettingLeaves({ quickReply: { setIds: ["a"] } }, { quickReply: { setIds: ["a"] } }).size, 0, "배열 값도 내용으로 비교");

// ─── 적힌 항목만 바꾸기(mergeGroups) — 빠진 항목은 그대로, undefined 는 지우기 ───────
const mergeBase: ActiveSettings = { translation: { enabled: true, output: "split-h", promptId: "p" }, params: { temperature: 1 } };
assert.deepEqual(
  [...changedSettingLeaves(mergeBase, { translation: { retryOnFormatError: true } }, { mergeGroups: true }).entries()],
  [["translation.retryOnFormatError", true]],
  "빠진 항목을 지우지 않는다"
);
assert.deepEqual(
  [...changedSettingLeaves(mergeBase, { translation: { promptId: undefined }, params: { temperature: undefined, topP: undefined } }, { mergeGroups: true }).entries()],
  [["params.temperature", undefined], ["translation.promptId", undefined]],
  "undefined 를 적은 항목은 지운다. 원래 없던 항목은 바뀐 것이 아니다"
);
// 미설정으로 되돌린 공통값은 따라가는 세션에서도 사라지고, 고정한 세션에서는 남는다.
{
  const follower: Record<string, unknown> = { params: { temperature: 1, topP: 0.9 } };
  followCommonSettings(follower, { params: { topP: 0.9 } }, []);
  assert.deepEqual(follower.params, { topP: 0.9 });
  const keeper: Record<string, unknown> = { params: { topP: 0.9 } };
  assert.equal(followCommonSettings(keeper, { params: { temperature: 1, topP: 0.9 } }, ["params.temperature"]), false, "미설정도 고정된다");
}

// ─── 핀 풀기 — 묶음 핀에서 항목 하나만 빼기 ─────────────────────────
{
  const sessionOwn: ActiveSettings = { modelProfileId: "m", params: { temperature: 0.4, topP: 0.8 } };
  const shared: ActiveSettings = { modelProfileId: "g", params: { temperature: 1, topP: 1, topK: 40 } };
  const pins = releaseSettingPins(["modelProfileId", "params"], ["params.temperature"], sessionOwn, shared);
  assert.equal(pins.includes("params"), false);
  assert.equal(isSettingPinned(pins, "params.temperature"), false, "요청한 항목만 풀린다");
  assert.deepEqual(overlayCommonSettings(sessionOwn, shared, pins), { modelProfileId: "m", params: { temperature: 1, topP: 0.8 } },
    "나머지는 세션 값 그대로 — 세션에서 미설정이던 Top K 도 공통값을 따라가지 않는다");
  assert.equal(isSettingPinned(pins, "params.minP"), true, "어디에도 값이 없던 파라미터도 고정으로 남는다");
  // 묶음을 풀면 묶음 전체, 항목별 핀까지 풀린다.
  assert.deepEqual(releaseSettingPins(pins, ["params"], sessionOwn, shared), ["modelProfileId"]);
  // 묶음 핀이 없으면 적힌 것만 빠진다.
  assert.deepEqual(releaseSettingPins(["params.topP", "translation.auto"], ["params.topP"], sessionOwn, shared), ["translation.auto"]);
  // 다른 묶음의 핀은 건드리지 않는다.
  assert.deepEqual(releaseSettingPins(["params"], ["translation.auto"], sessionOwn, shared), ["params"]);
}

// ─── 옛 집필 프로 표시 → 이 세션에 고정된 양방향 번역 ─────────────────
{
  const pro: Record<string, unknown> = { mode: "novel", proWriting: true, translation: { auto: true }, pinnedSettings: ["modelProfileId"], future: 1 };
  assert.equal(migrateProWriting(pro), true);
  assert.deepEqual(pro, { mode: "novel", translation: { auto: true, bidirectional: true },
    pinnedSettings: ["modelProfileId", "translation.bidirectional"], future: 1 });
  assert.equal(migrateProWriting(pro), false, "두 번 불러도 같다");

  const grouped: Record<string, unknown> = { mode: "novel", proWriting: true, pinnedSettings: ["translation"] };
  migrateProWriting(grouped);
  assert.deepEqual(grouped.pinnedSettings, ["translation"], "이미 묶음째 고정돼 있으면 핀을 더하지 않는다");

  for (const meta of [{ mode: "chat", proWriting: true }, { mode: "novel", proWriting: false }, { mode: "novel" }]) {
    const before = JSON.stringify(meta);
    assert.equal(migrateProWriting(meta), false);
    assert.equal(JSON.stringify(meta), before);
  }

  // 불러오기 — 공통값이 꺼져 있어도 이 세션에서는 켜져 있고, 핀이 없던 옛 세션은 분류도 그대로 거친다.
  const legacy: Record<string, unknown> = { mode: "novel", proWriting: true, modelProfileId: "mine", translation: { auto: true } };
  const shared: ActiveSettings = { modelProfileId: "glm", translation: { auto: true, bidirectional: false } };
  assert.equal(hydrateSessionSettings(legacy, shared, shared), true);
  assert.equal(legacy.modelProfileId, "mine");
  assert.deepEqual(legacy.translation, { auto: true, bidirectional: true });
  assert.equal(isSettingPinned(legacy.pinnedSettings as string[], "modelProfileId"), true);
  assert.equal(isSettingPinned(legacy.pinnedSettings as string[], "translation.bidirectional"), true);
  assert.equal("proWriting" in legacy, false);

  // 공통값이 이미 켜져 있어도 고정된다 — 나중에 공통값을 꺼도 이 세션은 켜진 채다.
  const same: Record<string, unknown> = { mode: "novel", proWriting: true, pinnedSettings: [] };
  assert.equal(hydrateSessionSettings(same, { translation: { bidirectional: true } }, undefined), true);
  followCommonSettings(same, { translation: { bidirectional: false } }, same.pinnedSettings as string[]);
  assert.deepEqual(same.translation, { bidirectional: true });
}

// ─── 항목 쓰기 ─────────────────────────────────────────────
const target: ActiveSettings = { translation: { auto: true } };
writeSettingLeaf(target, "translation.auto", undefined);
assert.equal(target.translation, undefined, "비게 된 묶음은 지운다");
writeSettingLeaf(target, "illustration.lorebookIds", ["a"]);
assert.deepEqual(readSettingLeaf(target, "illustration.lorebookIds"), ["a"]);
writeSettingLeaf(target, "modelProfileId", "x");
assert.equal(readSettingLeaf(target, "modelProfileId"), "x");

// ─── 활성 설정만 고르기 — 독립 사본 ───────────────────────────────
const source = { modelProfileId: "m", params: { temperature: 1 }, memory: "no", pinnedSettings: ["x"] };
const picked = pickActiveSettings(source);
assert.deepEqual(picked, { modelProfileId: "m", params: { temperature: 1 } });
picked.params!.temperature = 2;
assert.equal(source.params.temperature, 1);

// ─── 새 세션 — 공통값을 그대로 받고 고정한 항목 없이 시작 ───────────────
const fresh = createBlankSession("s", "scenario", "", { ...common, quickReply: { setIds: ["q"] }, lorebookPlus: { aiMatching: true } });
assert.deepEqual(fresh.meta.pinnedSettings, []);
assert.deepEqual(fresh.meta.quickReply, { setIds: ["q"] }, "모든 활성 설정 키를 받는다");
assert.deepEqual(fresh.meta.lorebookPlus, { aiMatching: true });
assert.equal(followCommonSettings(fresh.meta as unknown as Record<string, unknown>, common, []), true, "공통값에 없는 항목은 정리된다");
assert.equal(fresh.meta.quickReply, undefined);

// ─── 모델 항목 판별 ──────────────────────────────────────────
assert.equal(isModelSettingPath("modelProfileId"), true);
assert.equal(isModelSettingPath("illustration.imageProfileId"), true);
assert.equal(isModelSettingPath("illustration.promptGenModelProfileId"), true);
assert.equal(isModelSettingPath("lorebookPlus.autoGenModelProfileId"), true);
assert.equal(isModelSettingPath("translation.promptId"), false);

console.log("settings-pins.test: ok");

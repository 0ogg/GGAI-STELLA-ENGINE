/** 리모컨에 올린 항목 — 옛 id 옮기기, 이름 기억, 지금 쓸 수 없는 항목의 이름. */

import assert from "node:assert/strict";
import {
  mergeRemoteItemLabels,
  migrateRemoteItemIds,
  unavailableRemoteItemLabel,
  type RemoteItemNames,
} from "../src/util/remote-item-ids";

// ─── 로어북 자동 기록 줄이 제 패널로 — 순서 유지, 한 번만 ─────────────────
const old = [
  "preset",
  "row:stella:lorebook-plus::lorebookPlus.autoGenInterval",
  "row:stella:lorebook-plus::lorebookPlus.aiMatching",
  "panel:stella:lorebook-plus",
  "row:stella:lorebook-plus::lorebookPlus.autoGen",
];
const moved = migrateRemoteItemIds(old);
assert.deepEqual(moved, [
  "preset",
  "row:stella:lorebook-gen::lorebookPlus.autoGenInterval",
  "row:stella:lorebook-plus::lorebookPlus.aiMatching",
  "panel:stella:lorebook-plus",
], "없어진 켜기 줄은 옛 자리에 있던 것도 내린다");
assert.equal(migrateRemoteItemIds(moved), moved, "옮긴 뒤에는 그대로");
assert.deepEqual(migrateRemoteItemIds([old[1], moved[1]]), [moved[1]], "이미 있으면 겹치지 않는다");

// ─── 확장 스위치로 합쳐져 없어진 줄("○○ 사용")의 별은 내린다 ──────────────
const withSwitches = [
  "row:stella:translation::translation.enabled",
  "preset",
  "row:stella:illustration::illustration.enabled",
  "row:stella:translation::translation.auto",
  "row:stella:summary::summarize.enabled",
  "row:stella:lorebook-gen::lorebookPlus.autoGen",
  "row:stella:repetition::반복 표현 알려주기",
  "row:stella:repetition::최소 반복 횟수",
];
const cleaned = migrateRemoteItemIds(withSwitches);
assert.deepEqual(cleaned, ["preset", "row:stella:translation::translation.auto", "row:stella:repetition::최소 반복 횟수"]);
assert.equal(migrateRemoteItemIds(cleaned), cleaned);

// ─── 이름 기억 ─────────────────────────────────────────────
const labels = mergeRemoteItemLabels(undefined, ["a", "b"], [{ id: "a", label: "가" }, { id: "x", label: "안 올린 것" }]);
assert.deepEqual(labels, { a: "가" });
assert.equal(mergeRemoteItemLabels(labels, ["a", "b"], [{ id: "a", label: "가" }]), labels, "같으면 저장하지 않는다");
assert.deepEqual(mergeRemoteItemLabels(labels, ["a", "b"], [{ id: "a", label: "새 이름" }]), { a: "새 이름" });
assert.deepEqual(mergeRemoteItemLabels(labels, ["b"], []), {}, "내려간 항목의 이름은 버린다");
assert.equal(mergeRemoteItemLabels(undefined, ["a"], []), undefined);

// ─── 쓸 수 없는 항목의 이름 ────────────────────────────────────
const names: RemoteItemNames = {
  remembered: { "prompt:7f3a": "문체 지시" },
  param: (key) => (key === "topK" ? "Top K" : undefined),
  extension: (id) => ({ "stella:phone": "스텔라 폰", "stella:repetition": "반복 표현" })[id],
  setting: (path) => `설정 ${path}`,
  row: (panelId, key) => (panelId === "stella:repetition" && key === "감시 범위 (최근 노드)" ? "살펴볼 범위" : undefined),
};
const nameOf = (id: string) => unavailableRemoteItemLabel(id, names);
assert.equal(nameOf("prompt:7f3a"), "문체 지시", "기억한 이름이 먼저");
assert.equal(nameOf("prompt:unknown"), "unknown");
assert.equal(nameOf("param:topK"), "Top K");
assert.equal(nameOf("panel:stella:phone"), "스텔라 폰");
assert.equal(nameOf("panel:other:thing"), "other:thing");
assert.equal(nameOf("row:stella:summary::summarize.threshold"), "설정 summarize.threshold");
assert.equal(nameOf("row:stella:repetition::감시 범위 (최근 노드)"), "반복 표현 · 살펴볼 범위");
assert.equal(nameOf("row:my-plugin:foo::어떤 줄#2"), "어떤 줄");

console.log("remote-item-ids.test: ok");

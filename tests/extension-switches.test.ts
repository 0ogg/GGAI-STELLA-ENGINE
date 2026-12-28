/** 확장 스위치 하나로 합치기 — 켜짐 판정의 기본값과 한 번만 도는 데이터 이전. */

import assert from "node:assert/strict";
import { readExtensionSwitch, writeExtensionSwitch } from "../src/util/extension-gates";
import { mergeExtensionSwitches, type ExtensionSwitchData } from "../src/util/extension-switch-migration";

const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** 확장 id → 옛 안쪽 스위치를 켜고 끈 데이터. */
const inner: Record<string, (enabled: boolean) => ExtensionSwitchData> = {
  "stella:translation": (enabled) => ({ current: { translation: { enabled, auto: true } } }),
  "stella:illustration": (enabled) => ({ current: { illustration: { enabled } } }),
  "stella:summary": (enabled) => ({ current: { summarize: { enabled } } }),
  "stella:lorebook-gen": (enabled) => ({ current: { lorebookPlus: { autoGen: enabled } } }),
  "stella:repetition": (enabled) => ({ repetition: { enabled, minCount: 5 } }),
};

// ─── 확장 켜짐 × 안쪽 켜짐 — 실제로 동작하던 것만 켜진 채로 ─────────────────
for (const [id, make] of Object.entries(inner)) {
  for (const extension of [undefined, true, false]) for (const enabled of [true, false]) {
    const data = make(enabled);
    if (extension !== undefined) data.extensionsEnabled = { [id]: extension };
    const before = plain(data);
    const wanted = extension !== false && enabled;
    assert.equal(mergeExtensionSwitches(data), true);
    assert.equal(readExtensionSwitch(data.extensionsEnabled, id), wanted, `${id} 확장=${extension} 안쪽=${enabled}`);
    for (const other of Object.keys(inner)) {
      if (other !== id) assert.equal(readExtensionSwitch(data.extensionsEnabled, other), false);
    }
    assert.deepEqual([data.current, data.repetition], [before.current, before.repetition], "옛 값은 지우지 않는다");

    // 다시 돌려도 그대로 — 이전 뒤에 사용자가 끄고 켠 것을 옛 값이 되돌리지 않는다.
    const once = plain(data);
    assert.equal(mergeExtensionSwitches(data), false);
    assert.deepEqual(plain(data), once);
    data.extensionsEnabled = writeExtensionSwitch(data.extensionsEnabled, id, !wanted);
    mergeExtensionSwitches(data);
    assert.equal(readExtensionSwitch(data.extensionsEnabled, id), !wanted);
  }
}

for (const id of ["stella:quick-reply", "stella:proactive"]) {
  assert.equal(readExtensionSwitch(undefined, id), true);
  const off = writeExtensionSwitch({ "stella:notification": false }, id, false);
  assert.equal(readExtensionSwitch(off, id), false);
  assert.equal(readExtensionSwitch(off, "stella:notification"), false);
  assert.equal(readExtensionSwitch(off, "stella:helper-runtime"), readExtensionSwitch(undefined, "stella:helper-runtime"));
  assert.equal(readExtensionSwitch(writeExtensionSwitch(off, id, true), id), true);
}

// ─── 새 설치 — 안쪽 기본이 꺼짐이던 확장은 꺼진 채, 나머지는 켜진 채로 시작한다 ──
{
  const data: ExtensionSwitchData = {};
  mergeExtensionSwitches(data);
  assert.deepEqual(data, { extensionsEnabled: {}, extensionSwitchesMerged: true });
  for (const id of Object.keys(inner)) assert.equal(readExtensionSwitch(data.extensionsEnabled, id), false);
  assert.equal(readExtensionSwitch(data.extensionsEnabled, "stella:regex"), true);
  assert.equal(readExtensionSwitch(undefined, "stella:character-assets"), false);
}

// ─── 다른 확장의 스위치는 건드리지 않는다 ─────────────────────────────
{
  const data: ExtensionSwitchData = { extensionsEnabled: { "stella:regex": false, "stella:helper-runtime": true } };
  mergeExtensionSwitches(data);
  assert.deepEqual(data.extensionsEnabled, { "stella:regex": false, "stella:helper-runtime": true });
}

// ─── 기본값과 같으면 적지 않는다 ─────────────────────────────────────
assert.deepEqual(writeExtensionSwitch({ "stella:translation": true }, "stella:translation", false), {});
assert.deepEqual(writeExtensionSwitch({}, "stella:regex", false), { "stella:regex": false });

console.log("extension-switches.test: ok");

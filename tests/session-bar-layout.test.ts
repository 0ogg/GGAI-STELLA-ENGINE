/** 세션창 하단 막대 아랫줄 구성 — 순서·폴더·넣기·빼기 (하단 막대 스펙.md). */
import assert from "node:assert/strict";
import {
  DEFAULT_BAR_ENTRIES, addBarButton, addBarFolder, barPool, findBarEntry, moveBarEntry, normalizeBarLayout,
  patchBarFolder, pinnedBarEntries, removeBarEntry, visibleBarEntries, isBarFolder, type SessionBarLayout,
} from "../src/util/session-bar-layout";

// 처음 쓰는 사람: 기본 다섯 개, 접힌 상태.
const fresh = normalizeBarLayout(undefined);
assert.deepEqual(fresh.entries, [...DEFAULT_BAR_ENTRIES]);
assert.equal(fresh.open, undefined);
assert.deepEqual(normalizeBarLayout({ entries: [] }).entries, [], "일부러 다 뺀 구성은 기본값으로 되살리지 않는다");

// 저장값 정리: 중복·잘못된 값 제거, 폴더의 모르는 필드는 보존.
const messy = normalizeBarLayout({ open: true, entries: [
  "translate", "translate", 3, "", "folder:fake",
  { folder: "folder:a", name: " ", icon: "", items: ["save", "translate", "x"], future: 1 },
  { folder: "nope", items: ["y"] }, { folder: "folder:a", items: ["z"] },
] });
assert.equal(messy.open, true);
assert.equal(messy.entries.length, 2);
const folderA = messy.entries[1];
assert.ok(isBarFolder(folderA));
assert.deepEqual([folderA.name, folderA.icon, folderA.items, (folderA as any).future], ["폴더", "folder", ["save", "x"], 1]);

// 그리기: 쓸 수 없는 버튼과 빈 폴더는 건너뛰되 저장된 구성은 그대로.
let layout: SessionBarLayout = { entries: ["translate", "illustrate", "para-regen", "save", "author-note", "proactive",
  { folder: "folder:1", name: "가끔", icon: "star", items: ["stella:phone:open", "gone"] },
  { folder: "folder:2", name: "빈", icon: "folder", items: [] }] };
const novel = new Set(["translate", "para-regen", "save", "author-note", "stella:phone:open"]);
const shown = visibleBarEntries(layout, novel);
assert.deepEqual(shown.map(e => isBarFolder(e) ? e.items : e),
  ["translate", "para-regen", "save", "author-note", ["stella:phone:open"]]);
assert.equal(layout.entries.length, 8, "그리기는 저장된 구성을 바꾸지 않는다");
const pinned = pinnedBarEntries(shown);
assert.deepEqual(pinned.left, ["translate", "para-regen", "save"]);
assert.equal(pinned.right.length, 2, "평소에는 앞의 다섯 개만: 왼쪽 셋, 오른쪽 둘");
assert.deepEqual(barPool(layout, ["translate", "new:action", "proactive"]), ["new:action"]);

// 옮기기: 같은 줄 안, 폴더 안으로, 폴더 밖으로. index 는 옮기기 전 기준.
layout = moveBarEntry(layout, "translate", { parent: null, index: 3 });
assert.deepEqual(layout.entries.slice(0, 3), ["illustrate", "para-regen", "translate"]);
layout = moveBarEntry(layout, "save", { parent: "folder:2", index: 0 });
assert.deepEqual(findBarEntry(layout, "save"), { parent: "folder:2", index: 0 });
layout = moveBarEntry(layout, "gone", { parent: null, index: 0 });
assert.equal(layout.entries[0], "gone");
const before = JSON.stringify(layout);
assert.equal(moveBarEntry(layout, "folder:1", { parent: "folder:2", index: 0 }), layout, "폴더는 폴더 안에 못 넣는다");
assert.equal(moveBarEntry(layout, "missing", { parent: null, index: 0 }), layout);
assert.equal(moveBarEntry(layout, "translate", { parent: "folder:x", index: 0 }), layout);
assert.equal(JSON.stringify(layout), before);
layout = moveBarEntry(layout, "folder:1", { parent: null, index: 0 });
assert.ok(isBarFolder(layout.entries[0]));

// 넣기·빼기·폴더.
layout = addBarButton(layout, "new:action");
assert.equal(layout.entries[layout.entries.length - 1], "new:action");
assert.equal(addBarButton(layout, "new:action"), layout, "이미 있는 버튼은 다시 넣지 않는다");
layout = removeBarEntry(layout, "new:action");
assert.equal(findBarEntry(layout, "new:action"), null);
layout = addBarFolder(layout, "folder:3");
const made = layout.entries[layout.entries.length - 1];
assert.ok(isBarFolder(made));
assert.equal(made.name, "폴더 1");
layout = patchBarFolder(layout, "folder:3", { name: "  내 것 ", icon: "heart" });
layout = patchBarFolder(layout, "folder:3", { name: "   " });
const patched = layout.entries.find(e => isBarFolder(e) && e.folder === "folder:3");
assert.ok(patched && isBarFolder(patched));
assert.deepEqual([patched.name, patched.icon], ["내 것", "heart"]);
const withSave = findBarEntry(layout, "folder:2")!.index;
layout = removeBarEntry(layout, "folder:2");
assert.equal(layout.entries[withSave], "save", "폴더를 빼면 안의 버튼은 그 자리로 나온다");
assert.equal(findBarEntry(layout, "folder:2"), null);

// JSON 왕복.
assert.deepEqual(normalizeBarLayout(JSON.parse(JSON.stringify(layout))).entries, layout.entries);
console.log("session-bar-layout: defaults, sanitizing, visibility, pinned five, move/add/remove/folders passed");

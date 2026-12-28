/**
 * 실리태번 로어북·프롬프트 호환 — 원본(SillyTavern release world-info.js / PromptManager.js)의
 * 번호·판정 규칙과 같아야 한다. 어긋나면 가져온 로어북이 엉뚱한 자리에 들어가거나 반대로 동작한다.
 */
import assert from "node:assert/strict";
import { parseSillyTavernWorldInfo } from "../src/import/parse-sillytavern";
import { entryToSillyTavern } from "../src/export/to-sillytavern-worldinfo";
import { parseNovelAIScenario } from "../src/import/parse-novelai-scenario";
import { parseSillyTavernChat } from "../src/import/parse-sillytavern-chat";
import { embedCharacterCardInPng } from "../src/export/png-card";
import { extractCharacterCardJsonFromPng, readPngTextChunks } from "../src/import/png-chunk";
import { buildCharacterCardExport, lorebooksToCharacterBook } from "../src/export/to-character-card";
import { parseCharacterCard } from "../src/import/parse-charactercard";
import { parseSillyTavernPromptPreset } from "../src/import/parse-sillytavern-prompt";
import { matchLorebookEntries, parseStRegexKey } from "../src/util/lorebook-match";
import { buildContext } from "../src/util/context-builder";
import { buildDefaultPromptPreset } from "../src/util/default-prompt-preset";
import { applyMacros } from "../src/util/macros";
import type { StellaLorebook, StellaLorebookEntry } from "../src/types/lorebook";
import { novelScanUnits } from "../src/util/novel-scan-units";
import { createBlankSession } from "../src/util/new-session";
import * as sessionText from "../src/util/session-text";

// 1) world_info_position 0~7 과 world_info_logic 0~3 을 그대로 가져오고 그대로 내보낸다.
const positions = ["before_char", "after_char", "before_author_note", "after_author_note",
  "at_depth", "before_examples", "after_examples", "outlet"];
const world = { entries: Object.fromEntries(positions.map((_, n) => [String(n), {
  key: ["k" + n], content: "c" + n, position: n, selectiveLogic: n % 4, outletName: n === 7 ? "status" : "",
}])) };
const book = parseSillyTavernWorldInfo(world, "호환");
book.entries.forEach((entry, n) => {
  assert.equal(entry.position, positions[n], "ST position " + n);
  assert.equal(entry.selectiveLogic, n % 4, "ST selectiveLogic " + n);
  const back = entryToSillyTavern(entry, n);
  assert.equal(back.position, n, "round trip position " + n);
  assert.equal(back.selectiveLogic, n % 4, "round trip logic " + n);
});
assert.equal(book.entries[7].outletName, "status");
assert.equal(entryToSillyTavern(book.entries[7], 7).outletName, "status");

// 2) 보조 키워드 네 가지 논리 (world-info.js matchSecondaryKeys).
const one = (logic: 0 | 1 | 2 | 3, text: string): boolean => {
  const entry: StellaLorebookEntry = { ...book.entries[1], uid: "x", keys: ["용"], secondaryKeys: ["불", "얼음"],
    selective: true, selectiveLogic: logic, probability: 100, scanDepth: null, position: "after_char" };
  const lore: StellaLorebook = { ...book, entries: [entry] };
  return matchLorebookEntries([lore], { recentMessages: [text] }).length === 1;
};
assert.deepEqual([one(0, "용 불"), one(0, "용")], [true, false], "AND ANY");
assert.deepEqual([one(1, "용 불"), one(1, "용 불 얼음")], [true, false], "NOT ALL");
assert.deepEqual([one(2, "용"), one(2, "용 불")], [true, false], "NOT ANY");
assert.deepEqual([one(3, "용 불 얼음"), one(3, "용 불")], [true, false], "AND ALL");

// 3) '/패턴/플래그' 키워드는 정규식 (parseRegexFromString), 한국어 단어 전체 매칭도 동작.
assert.ok(parseStRegexKey("/드래곤|용/i"));
assert.equal(parseStRegexKey("/a/b/"), null, "unescaped delimiter is not a regex");
const keyMatch = (key: string, text: string, wholeWords = false) => matchLorebookEntries([{ ...book, entries: [{
  ...book.entries[1], uid: "r", keys: [key], selective: false, probability: 100, matchWholeWords: wholeWords,
}] }], { recentMessages: [text] }).length === 1;
assert.equal(keyMatch("/드래곤|용/", "용이 나타났다"), true, "slash regex key matches");
assert.equal(keyMatch("/DRAGON/i", "a dragon"), true, "regex flags apply");
assert.equal(keyMatch("철수", "철수가 왔다", true), true, "Korean whole-word key matches with particle");
assert.equal(keyMatch("cat", "concatenate", true), false, "whole-word still rejects inner matches");

// 4) 캐릭터 카드 속 로어북은 ST convertCharacterBook 처럼 extensions 설정을 보존한다.
const card = parseCharacterCard({ spec: "chara_card_v2", data: { name: "카드", character_book: { entries: [{
  id: 3, keys: ["성"], content: "성 설명", enabled: true, insertion_order: 7, use_regex: true,
  extensions: { position: 2, depth: 6, probability: 40, selectiveLogic: 3, group: "g", group_weight: 9,
    sticky: 2, cooldown: 1, delay: 4, exclude_recursion: true, outlet_name: "" },
}] } } });
const ce = card.lorebook!.entries[0];
assert.deepEqual([ce.position, ce.depth, ce.probability, ce.selectiveLogic, ce.group, ce.groupWeight, ce.sticky, ce.cooldown, ce.delay, ce.excludeRecursion, ce.order, ce.useRegex, ce.uid],
  ["before_author_note", 6, 40, 3, "g", 9, 2, 1, 4, true, 7, true, "3"]);
const exported = lorebooksToCharacterBook([card.lorebook!], "카드")!;
assert.equal((exported.entries[0].extensions as any).position, 2, "card export keeps ST position number");

// PNG를 다시 내보내도 과거 카드가 먼저 읽히거나 미지 필드가 사라지지 않는다.
const onePixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l7sAAAAASUVORK5CYII=", "base64");
const old = embedCharacterCardInPng(onePixel, { ccv3: "{}", chara: "{}" });
const character = parseCharacterCard({ spec: "chara_card_v3", spec_version: "3.0",
  data: { name: "한글 🌙", description: "본문", first_mes: "안녕", extensions: { foreign: { value: 7 } } } });
const cards = buildCharacterCardExport(character.scenario, [card.lorebook!], true);
const png = embedCharacterCardInPng(old, { ccv3: JSON.stringify(cards.v3), chara: JSON.stringify(cards.v2) });
assert.deepEqual(readPngTextChunks(png).map(x => x.keyword).sort(), ["ccv3", "chara"]);
const decoded = extractCharacterCardJsonFromPng(png)!;
assert.equal(decoded.chunk, "ccv3");
for (const data of [decoded.data, cards.v2, buildCharacterCardExport(character.scenario, [card.lorebook!], false).v3]) {
  const roundTrip = parseCharacterCard(data);
  assert.equal(roundTrip.scenario.data.name, "한글 🌙");
  assert.equal(roundTrip.scenario.data.first_mes, "안녕");
  assert.deepEqual(roundTrip.scenario.data.extensions?.foreign, { value: 7 });
  assert.equal(roundTrip.lorebook!.entries[0].uid, ce.uid);
}

const chatImport = parseSillyTavernChat([
  { user_name: "나", character_name: "상대" },
  { is_user: true, mes: "질문" },
  { mes: "둘", swipes: ["하나", "둘"], swipe_id: 1, extra: { original_text_for_translation: "two" } },
  { is_system: true, mes: "숨긴 답변" },
].map(row => JSON.stringify(row)).join("\r\n"));
assert.equal(chatImport.messages.length, 3);
assert.equal(chatImport.messages[1].activeIndex, 1);
assert.deepEqual(chatImport.messages[1].swipes, [{ source: "하나" }, { source: "two", translation: "둘" }]);
assert.equal(chatImport.messages[2].hidden, true);
const nai = parseNovelAIScenario({ title: "새벽", prompt: "첫 장", context: [{ text: "기억" }, { text: "작가 노트" }], settings: { custom: 7 } });
assert.equal(nai.scenario.data.first_mes, "첫 장");
assert.equal(nai.scenario.data.scenario, "기억");
assert.equal(nai.scenario.data.extensions.novelai.settings.custom, 7);
assert.equal(nai.scenario.data.extensions.novelai.context[1].text, "작가 노트");

// 5) 작가 노트 위/아래 로어북은 노트 앞뒤에, 아울렛은 {{outlet::이름}} 자리에 들어간다.
const placed: StellaLorebook = { ...book, entries: [
  { ...book.entries[2], uid: "top", keys: [], constant: true, content: "노트 위 로어", probability: 100, name: "" },
  { ...book.entries[3], uid: "bottom", keys: [], constant: true, content: "노트 아래 로어", probability: 100, name: "" },
  { ...book.entries[7], uid: "out", keys: [], constant: true, content: "상태창 로어", probability: 100, name: "" },
] };
const preset = buildDefaultPromptPreset("Default");
const main = preset.prompts.find((p) => p.identifier === "main");
assert.ok(main && main.kind === "text");
(main as { content: string }).content = "메인 {{outlet::status}}";
const out = buildContext({
  preset, scenario: { name: "캐릭터", description: "설명" }, persona: { name: "유저", description: "" },
  lorebooks: [placed], mode: "chat", authorNote: "작가 노트 본문",
  sessionLog: [1, 2, 3, 4, 5, 6].map((n) => ({ role: n % 2 ? "user" as const : "assistant" as const, content: "m" + n })),
  tokenBudget: 100000, countTokens: (s) => Math.ceil(s.length / 4),
});
const note = out.messages.find((m) => m.content.includes("작가 노트 본문"));
assert.ok(note, "author note is sent");
assert.ok(note!.content.indexOf("노트 위 로어") < note!.content.indexOf("작가 노트 본문")
  && note!.content.indexOf("작가 노트 본문") < note!.content.indexOf("노트 아래 로어"), "AN top/bottom wrap the note");
assert.ok(out.messages.some((m) => m.content.includes("메인 상태창 로어")), "outlet macro receives its entries");
assert.equal(applyMacros("[{{outlet::없음}}]", {}), "[]", "unknown outlet is empty like ST");

// 6) Enhance Definitions 는 내용이 있는 일반 프롬프트다(ST PromptManager.systemPrompts).
const prompt = parseSillyTavernPromptPreset({
  prompts: [{ identifier: "enhanceDefinitions", name: "Enhance", content: "정의를 보강하라", role: "system", marker: false }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: "enhanceDefinitions", enabled: true }] }],
} as any, "프리셋");
const enhance = prompt.prompts.find((p) => p.identifier === "enhanceDefinitions");
assert.equal(enhance?.kind, "text");
assert.equal((enhance as { content: string }).content, "정의를 보강하라");

// 7) 소설의 스캔 깊이는 노드 단위 — AI 생성 한 번이 한 단위, 이어 쓴 사용자 글은 한 덩어리, 편집은 단위를 만들지 않는다.
const novel = createBlankSession("소설", "scenario", "옛마을을 떠났다.");
const appendNode = (id: string, parent: string, kind: any, text: string, author: "ai" | "user") => {
  novel.nodes[id] = { id, parent, kind, createdAt: 1, patches: [{ op: "append", spans: [{ author, text }] }] };
};
appendNode("a1", novel.meta.rootId, "ai-continue", " AI 하나.", "ai");
appendNode("u1", "a1", "user-write", " 사용자", "user");
appendNode("u2", "u1", "user-write", " 이어 씀.", "user");   // 자동 저장으로 나뉜 같은 덩어리
novel.nodes.e1 = { id: "e1", parent: "u2", kind: "user-edit", createdAt: 1,
  patches: [{ op: "replace", from: 0, to: 3, spans: [{ author: "user", text: "옛 마을" }] }] }; // 1장 오타 수정
appendNode("a2", "e1", "ai-continue", " AI 둘.", "ai");
appendNode("a3", "a2", "ai-continue", " AI 셋.", "ai");
const novelText = sessionText.spansToText(sessionText.buildSpans(novel, "a3"));
const units = novelScanUnits(novel, "a3", novelText);
assert.deepEqual(units, ["옛 마을을 떠났다.", " AI 하나.", " 사용자 이어 씀.", " AI 둘.", " AI 셋."], "node-based scan units");
assert.deepEqual(novelScanUnits(novel, "a3", novelText, new Set(["a2"])), ["옛 마을을 떠났다.", " AI 하나.", " 사용자 이어 씀.", " AI 셋."], "hidden node units are not scanned");
const novelLore: StellaLorebook = { ...book, meta: { ...book.meta, scanDepth: null }, entries: [
  { ...book.entries[1], uid: "town", keys: ["옛 마을"], content: "옛마을 설정", probability: 100, selective: false, scanDepth: null, name: "" },
] };
const novelOut = (depth: number | null) => buildContext({
  preset: buildDefaultPromptPreset("Default"), scenario: { name: "캐릭터", description: "설명" },
  persona: { name: "유저", description: "" }, lorebooks: [{ ...novelLore, meta: { ...novelLore.meta, scanDepth: depth } }], mode: "novel",
  sessionLog: [{ role: "assistant", content: novelText }], lorebookScanMessages: units,
  tokenBudget: 100000, countTokens: (s) => Math.ceil(s.length / 4),
}).messages.some((m) => m.content.includes("옛마을 설정"));
assert.equal(novelOut(null), false, "default depth 4 does not reach chapter 1 five units back");
assert.equal(novelOut(5), true, "scan depth 5 reaches it");

// 8) 시간 효과(ST timedWorldInfo): 켜진 시점의 메시지 수 기준. 재생성(메시지 수 그대로)은 턴을 소모하지 않고,
//    유지(sticky)가 끝난 뒤부터 대기(cooldown)가 시작된다.
{
  const timed: StellaLorebook = { ...book, entries: [{ ...book.entries[1], uid: "t", keys: ["용"], probability: 100,
    selective: false, sticky: 2, cooldown: 1, delay: 0, scanDepth: null }] };
  const states = new Map();
  const hit = (turn: number, text: string) =>
    matchLorebookEntries([timed], { recentMessages: [text], turnNumber: turn, timingStates: states }).length === 1;
  assert.equal(hit(5, "용"), true, "activates by keyword");
  assert.equal(hit(5, "없음"), false, "same message count (regen) does not ride the sticky");
  assert.equal(hit(5, "용"), true);
  assert.equal(hit(6, "없음"), true, "sticky keeps it on the next message");
  assert.equal(hit(7, "용"), false, "cooldown starts when sticky ends");
  assert.equal(hit(8, "용"), true, "after cooldown it can activate again");
  const delayed: StellaLorebook = { ...book, entries: [{ ...timed.entries[0], uid: "d", sticky: 0, cooldown: 0, delay: 3 }] };
  assert.equal(matchLorebookEntries([delayed], { recentMessages: ["용"], turnNumber: 2 }).length, 0, "delay counts messages");
  assert.equal(matchLorebookEntries([delayed], { recentMessages: ["용"], turnNumber: 3 }).length, 1);
}

console.log("st-lorebook-compat: positions/logic round trip, regex & Korean whole words, card extensions, AN/outlet placement, Enhance Definitions, novel node scan units passed");

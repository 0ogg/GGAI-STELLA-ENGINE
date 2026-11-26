/**
 * 실리태번 로어북·프롬프트 호환 — 원본(SillyTavern release world-info.js / PromptManager.js)의
 * 번호·판정 규칙과 같아야 한다. 어긋나면 가져온 로어북이 엉뚱한 자리에 들어가거나 반대로 동작한다.
 */
import assert from "node:assert/strict";
import { parseSillyTavernWorldInfo } from "../src/import/parse-sillytavern";
import { entryToSillyTavern } from "../src/export/to-sillytavern-worldinfo";
import { lorebooksToCharacterBook } from "../src/export/to-character-card";
import { parseCharacterCard } from "../src/import/parse-charactercard";
import { parseSillyTavernPromptPreset } from "../src/import/parse-sillytavern-prompt";
import { matchLorebookEntries, parseStRegexKey } from "../src/util/lorebook-match";
import { buildContext } from "../src/util/context-builder";
import { buildDefaultPromptPreset } from "../src/util/default-prompt-preset";
import { applyMacros } from "../src/util/macros";
import type { StellaLorebook, StellaLorebookEntry } from "../src/types/lorebook";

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

// 7) 소설은 본문 전체가 메시지 하나다. 스캔 깊이는 문단 수로 세어, 1장에 한 번 나온 키워드는 켜지지 않는다.
const novelLore: StellaLorebook = { ...book, meta: { ...book.meta, scanDepth: null }, entries: [
  { ...book.entries[1], uid: "town", keys: ["옛마을"], content: "옛마을 설정", probability: 100, selective: false, scanDepth: null, name: "" },
] };
const body = (first: string, last: string) => [first, ...Array.from({ length: 10 }, (_, i) => "문단 " + i), last].join("\n");
const novelOut = (text: string) => buildContext({
  preset: buildDefaultPromptPreset("Default"), scenario: { name: "캐릭터", description: "설명" },
  persona: { name: "유저", description: "" }, lorebooks: [novelLore], mode: "novel",
  sessionLog: [{ role: "assistant", content: text }], tokenBudget: 100000, countTokens: (s) => Math.ceil(s.length / 4),
});
assert.ok(!novelOut(body("옛마을을 떠났다.", "끝")).messages.some((m) => m.content.includes("옛마을 설정")), "keyword only in chapter 1 stays off");
assert.ok(novelOut(body("시작", "다시 옛마을이다.")).messages.some((m) => m.content.includes("옛마을 설정")), "keyword in recent paragraphs activates");

console.log("st-lorebook-compat: positions/logic round trip, regex & Korean whole words, card extensions, AN/outlet placement, Enhance Definitions passed");

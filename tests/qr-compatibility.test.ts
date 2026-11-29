import assert from "node:assert/strict";
import { runQrRegex, runQrRegexTest, runQrGetAt, parseQrScript } from "../src/util/qr-script";
import { parseSillyTavernWorldInfo } from "../src/import/parse-sillytavern";
import { lorebookToSillyTavern } from "../src/export/to-sillytavern-worldinfo";
import { setQrEntryField } from "../src/services/qr-world-info";
import { lorebooksToCharacterBook } from "../src/export/to-character-card";

async function main() {
  // EDEN: AI 태그 -> re-exec first= -> getat index=1 -> 변수에 넣을 문자열.
  const commands = parseQrScript('/re-exec first= find="/<CASTE_EVAL>\\s*(Alpha|Beta|Gamma|Delta)/" {{lastMessage}} | /getat index=1');
  const match = runQrRegex(commands[0].named.find, "결과 <CASTE_EVAL>Alpha", true);
  assert.equal(runQrGetAt(match, commands[1].named.index), "Alpha");
  assert.deepEqual(JSON.parse(match), { 0: "<CASTE_EVAL>Alpha", 1: "Alpha", index: 3, input: "결과 <CASTE_EVAL>Alpha" });
  assert.equal(runQrRegex('/x/', 'none', true), '');
  assert.equal(runQrRegex('/x/', 'none', false), '[]');
  assert.equal(JSON.parse(runQrRegex('/x/', 'xx', false)).length, 1);
  assert.equal(JSON.parse(runQrRegex('/x/g', 'xx', false)).length, 2);
  assert.equal(JSON.parse(runQrRegex('/(?:)/g', 'xx', false)).length, 1);
  assert.equal(runQrGetAt(runQrRegex('/(?<rank>Alpha)/', 'Alpha', true), ':rank'), 'Alpha');
  assert.equal(runQrRegexTest('/등록|각성/', '각성 완료'), 'true');
  assert.equal(runQrRegexTest('/등록/', '미확인'), 'false');
  assert.throws(() => runQrRegex('/[/', '', true));
  assert.equal(runQrGetAt('[1,2,3]', '-1'), '3');
  assert.equal(runQrGetAt('{"a":[{"b":false}]}', '["a",0,"b"]'), 'false');
  assert.equal(runQrGetAt('', '1'), '');

  // 드문 UID와 비활성 항목이 QR 초기화와 파일 왕복 중 그대로 연결된다.
  let book = parseSillyTavernWorldInfo({ entries: {
    8: { uid: 8, content: 'role', disable: true },
    30: { uid: 30, content: 'initvar', disable: true },
  } }, 'EDEN');
  assert.deepEqual(book.entries.map(e => e.uid), ['8', '30']);
  let writes = 0;
  const store = {
    async getLorebooks() { return [{ lorebookFile: 'eden.json', lorebook: book }]; },
    async saveLorebook(file: string, next: typeof book) {
      assert.equal(file, 'eden.json'); book = next; writes++;
    },
  };
  assert.equal(await setQrEntryField(store, 'EDEN', '8', 'disable', 'false'), null);
  assert.equal(book.entries[0].enabled, true);
  assert.equal(book.entries[1].enabled, false);
  assert.equal(await setQrEntryField(store, 'EDEN', '8', 'content', '\\{\\{user\\}\\}'), null);
  assert.equal(book.entries[0].content, '{{user}}');
  assert.ok(await setQrEntryField(store, 'EDEN', '0', 'disable', 'false'));
  assert.ok(await setQrEntryField(store, 'EDEN', '8', 'unsupported', 'false'));
  assert.equal(writes, 2);
  // Stella 에서 만든 항목(uid = UUID)도 /wi-list-entries 가 보여 준 번호로 고칠 수 있다.
  let stellaBook: typeof book = { ...book, meta: { ...book.meta, name: "STELLA" }, entries: [
    { ...book.entries[0], uid: "aaaa-uuid", content: "첫" }, { ...book.entries[1], uid: "bbbb-uuid", content: "둘" },
  ] };
  const listedIds = Object.keys((lorebookToSillyTavern(stellaBook) as any).entries);
  const stellaStore = {
    async getLorebooks() { return [{ lorebookFile: 'stella.json', lorebook: stellaBook }]; },
    async saveLorebook(_file: string, next: typeof book) { stellaBook = next; },
  };
  assert.equal(await setQrEntryField(stellaStore, 'STELLA', listedIds[1], 'content', '바뀜'), null);
  assert.equal(stellaBook.entries[1].content, '바뀜', "listed number resolves to the same entry");
  const exported = lorebookToSillyTavern(book) as any;
  assert.deepEqual(Object.keys(exported.entries), ['8', '30']);
  assert.equal(exported.entries[30].disable, true);
  assert.deepEqual(lorebooksToCharacterBook([book], 'EDEN')!.entries.map(e => e.id), [8, 30]);
  const otherBook = { ...book, meta: { ...book.meta, id: 'other' } };
  const merged = lorebooksToCharacterBook([book, otherBook, book], 'merged')!;
  assert.equal(merged.entries.length, 4, '다른 책의 같은 UID는 별개 항목이다');
  assert.equal(new Set(merged.entries.map(e => e.id)).size, 4);
  book.entries.unshift({ ...book.entries[0], uid: 'local-uuid' });
  assert.deepEqual(Object.keys((lorebookToSillyTavern(book) as any).entries), ['0', '8', '30']);
  const duplicateStore = { ...store, async getLorebooks() { return [
    { lorebookFile: 'a', lorebook: book }, { lorebookFile: 'b', lorebook: book },
  ]; } };
  assert.ok(await setQrEntryField(duplicateStore, 'EDEN', '8', 'disable', 'true'));
  assert.equal(writes, 2);
  console.log('qr-compatibility: passed');
}
void main();

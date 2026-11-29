import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import * as script from "../src/util/qr-script";
import * as calls from "../src/util/qr-call";
import * as macros from "../src/util/macros";
import * as variables from "../src/util/variables";
import * as scope from "../src/util/qr-scope";
import * as lalib from "../src/util/qr-lalib";
import * as expression from "../src/util/qr-expression";
import { normalizeQuickReplySet } from "../src/types/quick-reply";
import * as sessionText from "../src/util/session-text";
import { createBlankSession } from "../src/util/new-session";
import * as injections from "../src/services/qr-injections";

// 실제 runner를 실행하되 Obsidian/AI/뷰 경계만 대역으로 둔다.
const notices: string[] = [];
const dependencies: Record<string, unknown> = {
  obsidian: { Notice: class { constructor(text: string) { notices.push(text); } }, Platform: {} },
  "../util/qr-script": script,
  "../util/qr-call": calls,
  "../util/macros": macros,
  "../util/variables": variables,
  "../util/qr-scope": scope,
  "../util/qr-lalib": lalib,
  "../util/qr-expression": expression,
  "../util/session-text": sessionText,
  "./qr-injections": injections,
  "./qr-data": { QR_DATA_COMMANDS: new Set() },
  "../util/uuid": { uuidv4: () => "test-token" },
};
const source = fs.readFileSync(path.join(process.cwd(), "src/services/qr-runner.ts"), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
const exportsObject: any = {};
vm.runInNewContext(compiled.outputText, { exports: exportsObject, setTimeout, require: (name: string) => dependencies[name] ?? {} });

async function main() {
  const set = normalizeQuickReplySet({ name: "D&H", qrList: [
    { id: 1, label: "hidden", isHidden: true, message: "/setvar key=shared {{arg::value}} | /echo {{getvar::shared}}" },
    { id: 2, label: "inner", message: "/echo {{arg::value}}/{{arg::missing}}" },
    { id: 3, label: "outer", message: "/run value=child D&H.inner | /echo {{arg::value}}:{{pipe}}" },
    { id: 4, label: "stop", message: "/abort | /echo never" },
    { id: 5, label: "cycle", message: "/run D&H.cycle" },
    { id: 6, label: "label.with.dots", message: "/echo dotted" },
    { id: 7, label: "empty-pipe", message: "/echo {{pipe}}" },
    { id: 8, label: "literal", message: "/echo {{arg::value}}" },
  ] }, "D&H")!;
  const disabled = normalizeQuickReplySet({ name: "Draft", disableSend: true, qrList: [
    { id: 1, label: "draft", message: "/echo literal" },
  ] }, "Draft")!;
  let globals: Record<string, string> = {};
  const texts: { text: string; send: boolean }[] = [];
  const plugin: any = {
    store: { getQuickReplySets: async () => [{ set }, { set: disabled }] },
    // 실제 VariablesService.setGlobals 처럼 바뀐 이름만 반영한다(null 은 삭제).
    variables: { getGlobals: () => ({ ...globals }), setGlobals: async (patch: any) => {
      globals = { ...globals };
      for (const [k, v] of Object.entries(patch)) { if (v === null) delete globals[k]; else globals[k] = v as string; }
    } },
    resolveActiveUserProfile: async () => ({ profile: { name: "User" } }),
    data: { current: { quickReply: { setIds: [set.meta.id] } } },
  };
  const host = { sessionFile: () => null, runText: async (text: string, send: boolean) => { texts.push({ text, send }); } };
  const run = (text: string) => exportsObject.runQuickReplyScript(plugin, host, text);
  assert.equal((await run('/= 2 + 3 * 4')).pipe, '14');
  assert.equal((await run('/= 8 / 2 * 2')).pipe, '2');
  assert.equal((await run('/let x 3 | /= x += 2 | /var x')).pipe, '5');
  assert.equal((await run('/let x 3 | /= false and x++ | /var x')).pipe, '3');
  await assert.rejects(run('/let x 3 | /= false and (x = 4)'), /대입/);
  assert.equal((await run('/let x 3 | /= x++ | /echo {{pipe}}/{{var::x}}')).pipe, '3/4');
  assert.equal((await run('/let x 3 | /= x=9 x++ | /echo {{pipe}}/{{var::x}}')).pipe, '9/3');
  assert.equal((await run('/let x 3 | /= x=9 x += 1 | /var x')).pipe, '10');
  assert.equal((await run('/= "abc" == /a.c/')).pipe, 'true');
  assert.equal((await run('/= 2 in [1,2,3]')).pipe, 'true');
  assert.equal((await run('/= {{user}} starts with "Us"')).pipe, 'true');
  assert.equal((await run('/= {user} starts with "Us"')).pipe, 'true');
  assert.equal((await run('/filter ["a","a","a"] item == /a/g')).pipe, '["a","a","a"]');
  assert.equal((await run('/reduce [1,2,3] {: acc= item= /= acc + item :}')).pipe, '6');
  assert.equal((await run('/map [1,2,3] {: /= item * 2 :}')).pipe, '[2,4,6]');
  assert.equal((await run('/let list [1,2] | /push list 3 | /pop list | /echo {{pipe}}/{{var::list}}')).pipe, '3/[1,2]');
  assert.equal((await run('/setat index=["a",0] value={} 2')).pipe, '{"a":[2]}');
  assert.equal((await run('/split find=, a, b, c | /join glue=-')).pipe, 'a-b-c');
  assert.equal((await run('/flatten depth=0 [1,[2,[3]]]')).pipe, '[1,2,3]');
  assert.equal((await run('/slice start=1 length=2 [1,2,3,4]')).pipe, '[2,3]');
  assert.equal((await run('/splice start=1 delete=1 insert=[4,5] [1,2,3]')).pipe, '[1,4,5,3]');
  assert.equal((await run('/and true on 1')).pipe, 'true');
  assert.equal((await run('/ifempty value=[] fallback')).pipe, 'fallback');
  assert.equal((await run('/filter [1,2,3,4] item > 2')).pipe, '[3,4]');
  assert.equal((await run('/filter {"a":1,"b":2} {: /= item > 1 :}')).pipe, '{"b":2}');
  assert.equal((await run('/find last= index= [1,2,3,4] item > 2')).pipe, '3');
  assert.equal((await run('/find [1,2] item > 9')).pipe, '');
  assert.equal((await run('/groupby [1,2,3,4] item % 2')).pipe, '{"0":[2,4],"1":[1,3]}');
  assert.equal((await run('/sorte [3,1,2]')).pipe, '[1,2,3]');
  assert.equal((await run('/sorte [3,1,2] {: a= b= /= b - a :}')).pipe, '[3,2,1]');
  assert.equal((await run('/sorte key={: /getat index=n {{item}} :} [{"n":3},{"n":1},{"n":2}]')).pipe, '[{"n":1},{"n":2},{"n":3}]');
  assert.equal((await run('/let values [3,1,2] | /sorte values | /var values')).pipe, '[1,2,3]');
  assert.equal((await run('/let count 0 | /whilee count < 3 {: /= count++ :} | /var count')).pipe, '3');
  assert.equal((await run('/whilee true {: /break done :}')).pipe, 'done');
  assert.equal((await run('/try {: /var missing :} | /catch {: /echo caught :}')).pipe, 'caught');
  assert.equal((await run('/try {: /echo passed :} | /catch {: /echo unexpected :}')).pipe, 'passed');
  assert.equal((await run('/ife false {: /echo unexpected :} | /elseif true {: /echo second :} | /else {: /echo unexpected :}')).pipe, 'second');
  assert.equal((await run('/ife false | /then {: /echo unexpected :} | /else {: /echo fallback :}')).pipe, 'fallback');
  assert.equal((await run('/switch two | /case one {: /echo unexpected :} | /case two {: /echo matched :} | /case {: /echo unexpected :}')).pipe, 'matched');
  assert.equal((await run('/run name=override {: name=default /echo {{var::name}} :}')).pipe, 'override');
  assert.equal((await run('/run callback={: /echo callback :} {: callback= /run callback :}')).pipe, 'callback');
  assert.equal((await run('/re-replace find=/([a-z]+)/g cmd={: /echo [{{$1}}:{{$index}}] :} a bb')).pipe, '[a:0] [bb:2]');
  assert.equal((await run('/re-replace find=/(?<word>[a-z]+)/g cmd={: /echo {{$:word}} :} ab cd')).pipe, 'ab cd');
  assert.equal((await run('/re-replace find=/([a-z]+)/ cmd="/echo [$1]" a bb')).pipe, '[a] bb');
  await assert.rejects(run('/re-replace find=/a/ abc'), /replace/);
  // 첨부 자료와 독립적인 STScript 범위·일급 클로저 계약.
  assert.equal((await run('/let outer original | /run {: /var outer changed :} | /var outer')).pipe, 'changed');
  assert.equal((await run('/let outer original | /run {: /let outer shadow | /var outer changed :} | /var outer')).pipe, 'original');
  await assert.rejects(run('/let duplicate one | /let duplicate two'), /이미 선언/);
  await assert.rejects(run('/var absent value'), /클로저 변수/);
  assert.equal((await run('/let fn {: who=world /echo hello {{var::who}} :} | /run who=friend fn')).pipe, 'hello friend');
  assert.equal((await run('/let fn {: /echo callable :} | /run')).pipe, 'callable');
  assert.equal((await run('/let fn {: /echo callable :} | /let alias {{var::fn}} | /run alias')).pipe, 'callable');
  assert.equal((await run('/let fn {: /echo previous :} | /var fn {: /echo replaced :} | /run fn')).pipe, 'replaced');
  assert.equal((await run('/let fn {: /echo previous :} | /var fn | /run {{pipe}}')).pipe, 'previous');
  await assert.rejects(run('/let fn text | /run fn'), /호출할 수 없는/);
  assert.equal((await run('/run {: a=one b={{var::a}} /echo {{var::b}} :}')).pipe, 'one');
  assert.equal((await run('/let fn {: item= /echo {{var::item}} :} | /foreach [1,2] {{var::fn}}')).pipe, '2');
  assert.equal((await run('/let total start | /foreach [1,2] {: /var total {{var::total}}-{{var::item}} :} | /var total')).pipe, 'start-1-2');
  assert.equal((await run('/let value {"a": [1, 2]} | /var key=value index=a as=list [3,4] | /var key=value index=a || /echo {{pipe}}')).pipe, '[3,4]');
  assert.equal((await run('/let value {"a":1} | /var key=value index=a as=number 4 | /var value')).pipe, '{"a":4}');
  assert.equal((await run('/let value 0003 | /var value')).pipe, '3');
  assert.equal((await run('/let local only | /listvar scope=local return=object')).pipe, '[]');
  assert.equal((await run('/map [1,2] {: /echo {{var::item}} :}')).pipe, '[1,2]');
  assert.equal((await run('/map {"a":1,"b":false} {: /echo {{var::item}} :}')).pipe, '{"a":1,"b":false}');
  assert.equal((await run('/let f {: /echo {{var::index}} :} | /map aslist= {"a":1,"b":2} {{var::f}}')).pipe, '["a","b"]');
  assert.equal((await run('/map [1,2,3] {: /if left={{var::item}} right=2 rule=eq {: /break :} | /echo {{var::item}} :}')).pipe, '[1]');
  assert.equal((await run('/map [] {: /echo never :}')).pipe, '[]');
  assert.equal((await run('/reduce initial=start ["a","b"] {: acc= item= index= /echo {{var::acc}}/{{var::index}}:{{var::item}} :}')).pipe, 'start/0:a/1:b');
  assert.equal((await run('/reduce ["a","b","c"] {: acc= item= /echo {{var::acc}}-{{var::item}} :}')).pipe, 'a-b-c');
  assert.equal((await run('/let reducer {: acc= item= /echo {{var::acc}}{{var::item}} :} | /reduce initial= [1,2] {{var::reducer}}')).pipe, '12');
  assert.equal((await run('/reduce initial=kept [] {: /echo never :}')).pipe, 'kept');
  await assert.rejects(run('/reduce [] {: /echo never :}'), /initial/);
  await assert.rejects(run('/let fn {: /echo callable :} | /echo prefix{{pipe}}'), /클로저 파이프/);
  assert.equal((await run('/run value=kept D&H.hidden | /echo {{getvar::shared}}:{{pipe}}')).pipe, 'kept:kept');
  assert.equal((await run('/run value=parent D&H.outer')).pipe, 'parent:child/');
  assert.equal((await run('/run value=active hidden')).pipe, 'active');
  plugin.data.current.quickReply.setIds = [];
  await assert.rejects(run('/run hidden'), /QR/);
  assert.equal((await run('/run value=inactive D&H.hidden')).pipe, 'inactive');
  assert.equal((await run('/run D&H.label.with.dots')).pipe, 'dotted');
  assert.equal((await run('/echo outer | /run D&H.empty-pipe')).pipe, '');
  assert.equal((await run('/run value=\\{\\{getvar::absent\\}\\} D&H.literal')).pipe, '{{getvar::absent}}');
  const stopped = await run('/run D&H.stop | /echo never');
  assert.equal(stopped.aborted, true);
  assert.ok(!notices.includes('never'));
  await assert.rejects(run('/run D&H.cycle'), /64/);
  await assert.rejects(run('/setglobalvar key=beforeFailure saved | /run nonexistent'), /QR/);
  assert.equal(globals.beforeFailure, 'saved');
  await run('/run Draft.draft');
  assert.equal(texts[0].text, '/echo literal ');
  assert.equal(texts[0].send, false);

  assert.equal((await run('/echo inherited | /run {: /echo {{pipe}} :}')).pipe, 'inherited');
  assert.equal((await run('/run {: name=default /echo {{var::name}} :}')).pipe, 'default');
  assert.equal((await run('/run {: /echo "{: literal :}" :}')).pipe, '{: literal :}');
  assert.equal((await run('/run {: /echo first | /break done | /echo never :} | /echo {{pipe}}')).pipe, 'done');
  assert.throws(() => script.parseQrScript('/run {: /echo missing'), /클로저/);
  assert.equal(script.parseQrScript('/echo "{: literal :}"')[0].closures.length, 0);

  assert.equal((await run('/foreach ["a","b"] {: /echo {{var::index}}:{{var::item}} :}')).pipe, '1:b');
  await assert.rejects(run('/foreach [1] {: /echo {{var::item}} :} | /echo {{var::item}}'), /클로저 변수/);
  assert.equal((await run('/foreach {"key":{"v":2}} {: val= key= /getat index=v {{var::val}} :}')).pipe, '2');
  assert.equal((await run('/foreach [] {: /echo never :}')).pipe, '');
  await assert.rejects(run('/foreach 42 {: /echo never :}'), /JSON/);
  assert.equal((await run('/foreach [1,2,3] {: /if left={{var::item}} right=2 rule=eq {: /break :} | /echo {{var::item}} :}')).pipe, '1');
  assert.equal((await run('/foreach ["a","b"] {: /foreach [1,2] {: /echo {{var::item}} :} | /echo {{var::item}} :}')).pipe, 'b');
  assert.equal((await run('/foreach [1] {: /setvar key=persist {{var::item}} :} | /echo {{getvar::persist}}')).pipe, '1');
  // D&H의 listvar → foreach → getat → flushvar 연결. 전역은 삭제되지 않는다.
  globals = { untouched: 'yes' };
  const cleared = await run('/setvar key=a A | /setvar key=b B | /listvar scope=local return=object | /foreach {{pipe}} {: /getat index=key {{var::item}} | /flushvar {{pipe}} :} | /listvar scope=local return=object');
  assert.equal(cleared.pipe, '[]');
  assert.equal(globals.untouched, 'yes');
  assert.equal((await run('/listvar scope=global return=object')).pipe, '[{"key":"untouched","value":"yes","scope":"global"}]');
  // ST variables.js 와 같은 /addvar·/setvar index=·/if 동작.
  assert.equal((await run('/setvar key=t 안녕 | /addvar key=t 하세요 | /echo {{getvar::t}}')).pipe, '안녕하세요', 'addvar concatenates text');
  assert.equal((await run('/setvar key=l ["a"] | /addvar key=l b | /echo {{getvar::l}}')).pipe, '["a","b"]', 'addvar pushes to a list');
  assert.equal((await run('/setvar key=n 2 | /addvar key=n 3 | /echo {{getvar::n}}')).pipe, '5', 'addvar adds numbers');
  assert.equal((await run('/addvar key=fresh 4 | /echo {{getvar::fresh}}')).pipe, '4', 'empty variable starts at 0');
  assert.equal((await run('/setvar key=o index=hp 10 | /echo {{getvar::o}}')).pipe, '{"hp":"10"}', 'setvar index creates an object');
  assert.equal((await run('/setvar key=a index=1 x | /echo {{getvar::a}}')).pipe, '[null,"x"]', 'setvar numeric index creates a list');
  assert.equal((await run('/if left=1 rule=eq right=2 else={: /echo no :} {: /echo yes :}')).pipe, 'no', 'else= runs on false');
  assert.equal((await run('/if left=1 rule=eq right=1 else={: /echo no :} {: /echo yes :}')).pipe, 'yes');
  assert.equal((await run('/setvar key=flag 0 | /if left=flag else={: /echo off :} {: /echo on :}')).pipe, 'off', 'no right operand checks truthiness of the variable');
  assert.equal((await run('/setvar key=hp 5 | /if left=hp rule=gt right=3 {: /echo big :}')).pipe, 'big', 'operand names resolve to variable values');
  assert.equal((await run('/if left=ABC rule=eq right=abc {: /echo same :}')).pipe, 'same', 'string comparison is case-insensitive');
  // 생성을 넘기기 전에 앞 명령이 바꾼 변수가 저장되고, 생성 중 다른 곳에서 바꾼 값은 끝에 되돌리지 않는다.
  const qrSession: any = createBlankSession("qr", "scenario", "본문");
  qrSession.meta.variables = { other: "old" };
  const saved: any[] = [];
  const genPlugin: any = { ...plugin, isExtensionEnabled: () => false, store: { ...plugin.store,
    getSession: async () => qrSession,
    patchSessionMetadata: (s: any, p: any) => { Object.assign(s.meta, p); },
    saveSession: async () => { saved.push({ ...qrSession.meta.variables }); },
  } };
  const genHost: any = { ...host, sessionFile: () => "s.json", triggerGeneration: async () => {
    assert.equal(qrSession.meta.variables.location, "숲", "generation sees the value set earlier in the same button");
    qrSession.meta.variables.other = "changed during generation";
  } };
  await exportsObject.runQuickReplyScript(genPlugin, genHost, '/setvar key=location 숲 | /trigger | /setvar key=after yes');
  assert.equal(qrSession.meta.variables.other, "changed during generation", "untouched keys are not reverted");
  assert.equal(qrSession.meta.variables.after, "yes");
  // ST injectCallback: 기본 위치 after·깊이 4, none 은 프롬프트에 넣지 않고 scan 만, 반환값은 id.
  {
    const injectHost: any = { ...host, sessionFile: () => "inject.json" };
    const injectPlugin: any = { ...plugin, isExtensionEnabled: () => false, store: { ...plugin.store, getSession: async () => null } };
    const runInject = (text: string) => exportsObject.runQuickReplyScript(injectPlugin, injectHost, text);
    assert.equal((await runInject('/inject id=memo 기억할 것')).pipe, 'memo', 'returns the injection id');
    assert.equal((await runInject('/inject id=scanonly position=none scan=true 용')).pipe, 'scanonly');
    const listed = injections.listQrInjections("inject.json");
    const memo = listed.find((i: any) => i.id === "memo")!, scanOnly = listed.find((i: any) => i.id === "scanonly")!;
    assert.deepEqual([memo.position, memo.depth, memo.scan], ["after_char", 4, false], "ST defaults: after, depth 4");
    assert.deepEqual([scanOnly.position, scanOnly.scan], ["none", true], "none is kept only for lorebook scanning");
    injections.flushQrInjections("inject.json");
  }
  console.log('qr-runtime: passed');
  const cancelled = new AbortController(); cancelled.abort();
  assert.equal((await exportsObject.runQuickReplyScript(plugin, { ...host, signal: cancelled.signal }, '/setglobalvar key=cancelled wrong')).aborted, true);
  assert.equal(globals.cancelled, undefined);
  await assert.rejects(exportsObject.runQuickReplyScript(plugin, { ...host, strictCommands: true }, '/unsupported-helper-command | /setglobalvar key=unsupported wrong'), /지원하지 않는 커맨드/);
  assert.equal(globals.unsupported, undefined);
}
void main();

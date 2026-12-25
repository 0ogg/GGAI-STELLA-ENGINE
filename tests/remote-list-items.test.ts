/**
 * 정규식·변수 목록의 항목을 하나씩 리모컨에 올리기 — 실제 패널·호스트·항목 해석 코드를 가짜 DOM 위에서 돌린다.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { appendRegexScript } from "../src/util/regex-scripts";
import { createBlankRegexScript, type RegexScript } from "../src/types/regex";

/** 만들기·붙이기·클래스 찾기만 되는 요소. */
class FakeEl {
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  dataset: Record<string, string> = {};
  classes = new Set<string>();
  text = "";
  value = "";
  checked = false;
  ownerDocument = { activeElement: null };
  private listeners = new Map<string, Array<(e: any) => void>>();
  constructor(opts: any = {}) {
    if (typeof opts === "string") opts = { cls: opts };
    for (const cls of (opts.cls ?? "").split(" ")) if (cls) this.classes.add(cls);
    this.text = opts.text ?? "";
  }
  get isConnected(): boolean { return this === screen || !!this.parent?.isConnected; }
  createEl(_tag: string, opts?: any) { return this.appendChild(new FakeEl(opts)); }
  createDiv(opts?: any) { return this.createEl("div", opts); }
  createSpan(opts?: any) { return this.createEl("span", opts); }
  appendChild(el: FakeEl) {
    if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el);
    el.parent = this;
    this.children.push(el);
    return el;
  }
  empty() { for (const c of this.children) c.parent = null; this.children = []; }
  setText(text: string) { this.empty(); this.text = text; }
  addClass(cls: string) { this.classes.add(cls); }
  toggleClass(cls: string, on: boolean) { if (on) this.classes.add(cls); else this.classes.delete(cls); }
  setAttr() {}
  contains(other: unknown): boolean { return other === this || this.children.some((c) => c.contains(other)); }
  all(): FakeEl[] { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(selector: string): FakeEl[] {
    if (selector === "[data-ggai-row]") return this.all().filter((el) => "ggaiRow" in el.dataset);
    if (selector === ".ggai-star-btn[data-remote-id]") return this.all().filter((el) => el.classes.has("ggai-star-btn"));
    throw new Error(selector);
  }
  querySelector(selector: string): FakeEl | null {
    const cls = selector.replace(":scope > ", "").slice(1);
    const pool = selector.startsWith(":scope") ? this.children : this.all();
    return pool.find((el) => el.classes.has(cls)) ?? null;
  }
  addEventListener(name: string, fn: (e: any) => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); }
  emit(name: string) { for (const fn of this.listeners.get(name) ?? []) fn({ target: this, preventDefault() {}, stopPropagation() {} }); }
  byClass(cls: string) { return this.all().filter((el) => el.classes.has(cls)); }
}
const screen = new FakeEl();

const notices: string[] = [];
const fakes: Record<string, any> = {
  obsidian: { Notice: class { constructor(text: string) { notices.push(text); } }, setIcon() {} },
  "entity-actions": {}, "regex-edit-modal": {}, "model-actions": {}, "preset-section": {},
  "params-section": { PARAM_SPECS: [], isParamAllowed: () => true },
  modals: { confirmDelete: async () => true },
  "build-session-context": { scenarioFileOfSessionFile: () => "S/scenario.json" },
};
const modules = new Map<string, { exports: any }>();
function load(filename: string): any {
  filename = path.resolve(filename);
  const cached = modules.get(filename);
  if (cached) return cached.exports;
  const mod = { exports: {} as any };
  modules.set(filename, mod);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports, console, crypto: globalThis.crypto,
    document: Object.assign(screen, { activeElement: null }),
    createDiv: (opts: any) => new FakeEl(opts), createSpan: (opts: any) => new FakeEl(opts),
    window: { setTimeout: (fn: () => void) => setTimeout(fn, 0) },
    require: (id: string) => fakes[path.basename(id)]
      ?? (id.startsWith(".") ? load(path.resolve(path.dirname(filename), id + ".ts")) : require(id)),
  });
  return mod.exports;
}
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0)); };
const script = (id: string, scriptName: string): RegexScript => ({ ...createBlankRegexScript(id), scriptName, findRegex: "x" });

async function main() {
  const { createRegexSettingsPanel } = load("src/views/detail/panels/regex-panel.ts");
  const { createVariablesSettingsPanel } = load("src/views/detail/panels/variables-panel.ts");
  const { SettingsPanelHost } = load("src/views/detail/settings-panel-host.ts");
  const { PanelRowSource } = load("src/views/detail/panel-rows.ts");
  const { resolveRemoteItems } = load("src/views/detail/remote-items.ts");
  const { VariablesService } = load("src/services/variables-service.ts");

  let panels = [createRegexSettingsPanel(), createVariablesSettingsPanel()];
  const session: any = { meta: { rootId: "n1", activeLeafId: "n1", variables: { 애정도: "3" } }, nodes: { n1: { id: "n1", parent: null } } };
  const card: any = { data: { name: "카드", extensions: { stella: { id: "scn" }, regex_scripts: [script("s1", "카드 규칙")] } } };
  const events: any[][] = [];
  let log: any = { base: {}, nodes: {} };
  const plugin: any = {
    app: { workspace: { iterateAllLeaves() {} } },
    data: {
      remote: { items: ["model"] },
      regexScripts: [script("g1", "첫째"), script("g2", "둘째")],
      extensionRegex: { translation: [script("g1", "번역 규칙")] },
      globalVariables: { 점수: "10" },
    },
    savePluginData: async (patch: object) => void Object.assign(plugin.data, patch),
    settingsPanels: { list: () => panels },
    resolveActiveSettings: async () => ({}),
    store: {
      trigger: (...args: unknown[]) => events.push(args),
      getScenarios: async () => [{ scenarioFile: "S/scenario.json", scenario: card }],
      saveScenario: async () => {},
      getSession: async () => session,
      getSessionVariableLog: async () => plain(log),
      saveSessionVariableLog: async (_file: string, next: unknown) => void (log = plain(next)),
      patchSessionMetadata: (target: any, patch: object) => Object.assign(target.meta, patch),
      saveSession: async () => {},
    },
  };
  plugin.variables = new VariablesService(plugin);

  const open = async (panelId: string, file: string | null = "s.json") => {
    screen.empty();
    await new SettingsPanelHost(screen, plugin, file, panelId).load();
    await settle();
    return screen.byClass("ggai-star-btn");
  };
  const resolve = async (file: string | null = "s.json") => {
    const rows = new PanelRowSource({ plugin, sessionFile: file, settings: {}, afterPatch: async () => ({}), rerender() {} });
    return resolveRemoteItems(plugin, {}, plugin.data.remote.items, rows);
  };
  const drawn = (item: any) => {
    const el = new FakeEl();
    item.render(el, { plugin, sessionFile: null, settings: {}, openSettings() {}, bindLabel() {} });
    return el;
  };
  const ids = () => plain(plugin.data.remote.items) as string[];

  // ─── 정규식 — 보이는 목록 전부에 별, 범위마다 다른 id ─────────────────
  let stars = await open("stella:regex");
  assert.deepEqual(stars.map((s) => s.dataset.remoteId), [
    "row:stella:regex::global::g1",
    "row:stella:regex::global::g2",
    "row:stella:regex::translation::g1",
    "row:stella:regex::scenario:scn::s1",
  ], "항목마다 별 하나");
  for (const star of stars) star.emit("click");
  await settle();
  assert.equal(notices[0], "정규식 치환 · 첫째: 리모컨에 올렸습니다.");
  let items = await resolve();
  assert.deepEqual([...items.values()].slice(1).map((i: any) => i.label), [
    "정규식 치환 · 첫째", "정규식 치환 · 둘째", "정규식 치환 · 번역 규칙", "정규식 치환 · 카드 규칙",
  ]);
  assert.equal((await resolve(null)).has("row:stella:regex::scenario:scn::s1"), false, "세션이 없으면 시나리오 항목은 쓸 수 없다");

  // 리모컨에는 스위치와 이름만 오고, 설정 창의 목록과 같은 자리에 저장한다.
  const first = drawn(items.get("row:stella:regex::global::g1"));
  const second = drawn(items.get("row:stella:regex::global::g2"));
  assert.equal(first.byClass("ggai-regex-row-btn").length, 0);
  assert.equal(first.byClass("ggai-regex-row-name")[0].text, "정규식 치환 · 첫째");
  events.length = 0;
  for (const el of [first, second]) {
    const toggle = el.byClass("ggai-form-checkbox")[0];
    toggle.checked = false;
    toggle.emit("change");
  }
  await settle();
  assert.deepEqual(plugin.data.regexScripts.map((s: RegexScript) => s.disabled), [true, true], "연달아 꺼도 앞의 변경이 남는다");
  assert.ok(events.some((e) => e[0] === "panel-data-changed" && e[1] === "stella:regex"), "다른 화면에 알린다");
  const scoped = drawn(items.get("row:stella:regex::scenario:scn::s1")).byClass("ggai-form-checkbox")[0];
  scoped.checked = false;
  scoped.emit("change");
  await settle();
  assert.equal(card.data.extensions.regex_scripts[0].disabled, true);

  // 이름을 바꿔도 별은 이어지고 보이는 이름만 바뀐다.
  plugin.data.regexScripts[0].scriptName = "새 이름";
  items = await resolve();
  assert.equal(items.get("row:stella:regex::global::g1").label, "정규식 치환 · 새 이름");

  // 지우면 그 별만 빠진다 — 같은 스크립트 id 를 쓰는 다른 목록의 별은 남는다.
  await open("stella:regex");
  screen.byClass("ggai-regex-row-btn")[2].emit("click");
  await settle();
  assert.deepEqual(plugin.data.regexScripts.map((s: RegexScript) => s.id), ["g2"]);
  assert.deepEqual(ids(), [
    "model", "row:stella:regex::global::g2", "row:stella:regex::translation::g1", "row:stella:regex::scenario:scn::s1",
  ]);

  // ─── 변수 ─────────────────────────────────────────────────
  plugin.data.remote = { items: ["model"] };
  stars = await open("stella:variables");
  assert.deepEqual(stars.map((s) => s.dataset.remoteId).sort(), [
    "row:stella:variables::global::점수", "row:stella:variables::session::애정도",
  ]);
  for (const star of stars) star.emit("click");
  await plugin.savePluginData({ remote: { ...plugin.data.remote, items: [...ids(), "preset"] } });
  items = await resolve();
  const love = drawn(items.get("row:stella:variables::session::애정도"));
  assert.equal(love.byClass("ggai-setting-row-label")[0].text, "변수 · 애정도");
  assert.equal(love.byClass("ggai-var-name").length + love.byClass("ggai-var-del").length, 0, "리모컨에는 값 칸만 온다");
  const value = love.byClass("ggai-var-value")[0];
  assert.equal(value.value, "3");
  value.value = "7";
  value.emit("change");
  await settle();
  assert.equal(session.meta.variables.애정도, "7");
  assert.equal((await resolve(null)).has("row:stella:variables::session::애정도"), false);

  // 이름을 바꾸면 올려 둔 자리·이름이 새 이름으로 이어지고, 다시 그리기 전의 별도 새 항목을 가리킨다.
  await open("stella:variables");
  const order = ids();
  const nameOf = (name: string) => screen.byClass("ggai-var-name").find((el) => el.value === name)!;
  nameOf("점수").value = "총점";
  nameOf("총점").emit("change");
  await settle();
  assert.deepEqual(plain(plugin.data.globalVariables), { 총점: "10" });
  assert.deepEqual(ids(), order.map((id) => id.replace("점수", "총점")));
  assert.equal(plugin.data.remote.labels["row:stella:variables::global::총점"], "변수 · 총점");
  assert.ok(screen.byClass("ggai-star-btn").some((s) => s.dataset.remoteId === "row:stella:variables::global::총점"));

  // 지우면 별도 빠진다.
  await open("stella:variables");
  const row = screen.byClass("ggai-var-row").find((el) => el.byClass("ggai-var-name")[0].value === "총점")!;
  row.byClass("ggai-var-del")[0].emit("click");
  await settle();
  assert.deepEqual(plain(plugin.data.globalVariables), {});
  assert.ok(!ids().some((id) => id.includes("총점")));
  assert.ok(ids().includes("row:stella:variables::session::애정도"));

  // 확장을 끄면(패널 등록 해제) 리모컨에서 숨지만 구성은 남는다.
  panels = [];
  assert.equal((await resolve()).has("row:stella:variables::session::애정도"), false);
  assert.ok(ids().includes("row:stella:variables::session::애정도"));

  // ─── 같은 파일을 두 번 가져와도 항목을 가려낼 수 있다 ───────────────────
  const twice = appendRegexScript(appendRegexScript([], script("same", "가")), script("same", "가"));
  assert.equal(twice[0].id, "same");
  assert.notEqual(twice[1].id, "same");

  // ─── 고정 목록 이름 — 양방향 번역 설정의 줄은 저장 자리(pro)와 무관하게 제 이름으로 ─────
  const source = fs.readFileSync("src/views/detail/bidirectional-settings.ts", "utf8");
  const shown = [...source.matchAll(/label: "([^"]+)",(?:(?!label:)[\s\S])*?setting: "(pro\.\w+)"/g)];
  assert.equal(shown.length, 8);
  const stub: any = new Proxy({}, { get: () => class {} });
  const code = ts.transpileModule(fs.readFileSync("src/settings/settings-tab.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const tab = { exports: {} as any };
  vm.runInNewContext(code, { module: tab, exports: tab.exports, console,
    require: (id: string) => id.endsWith("params-section") ? fakes["params-section"] : stub });
  for (const [, label, setting] of shown) {
    assert.equal(tab.exports.settingPathLabel(setting), `양방향 번역 · ${label}`);
  }
  assert.equal(tab.exports.settingPathLabel("translation.modelProfileId"), "번역 · 번역 모델");

  console.log("remote-list-items.test: ok");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });

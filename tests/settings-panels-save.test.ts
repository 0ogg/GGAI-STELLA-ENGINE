/**
 * 설정 화면이 저장하는 값 — 바꾼 항목만 저장하고, 그리는 것만으로는 저장하지 않는다.
 *
 * 실제 패널 코드를 불러오고 컨트롤 킷만 가짜로 바꿔, 한 번 그린 화면(옛 사본)에서 연달아 조작한다.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import type { ActiveSettings, ActiveSettingsPatch } from "../src/types/preset";
import { capOutputTokens } from "../src/util/generation-params";
import { parseNumberInput, resolveNumberInput } from "../src/util/number-input";
import { changedSettingLeaves, pickActiveSettings, writeSettingLeaf } from "../src/util/settings-pins";

type Row = Record<string, any>;
let rows: Row[] = [];
const notices: string[] = [];
const record = (opts: Row) => {
  rows.push(opts);
  return { markSet() {}, labelEl: { parentElement: null } };
};
const fakes: Record<string, any> = {
  "setting-controls": { renderEnableToggle: record, renderNumberRow: record, renderOptionGrid: record, renderTextRow: record,
    renderTextAreaRow: record, renderSliderRow: record, renderCollapsibleShell: () => ({ body: el(), setCollapsed() {} }) },
  "media-prompt-panel": { renderMediaModelPicker: record, renderMediaPromptPicker: record, renderMediaLorebookPicker: record },
  "summary-manager-modal": {}, "remote-star": {}, "preset-section": {}, "model-actions": {}, "pro-glossary-service": {}, "pro-service": {},
};
function el(): any {
  return { createDiv: () => el(), createEl: () => el(), createSpan: () => el(), addEventListener() {}, empty() {}, setText() {} };
}
const timers: Array<() => void> = [];
const modules = new Map<string, { exports: any }>();
function load(filename: string): any {
  filename = path.resolve(filename);
  const cached = modules.get(filename); if (cached) return cached.exports;
  const mod = { exports: {} as any }; modules.set(filename, mod);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { module: mod, exports: mod.exports, console: { ...console, log() {} },
    window: { setTimeout: (fn: () => void) => timers.push(fn), clearTimeout() {} },
    require: (id: string) => id === "obsidian" ? { Notice: class { constructor(text: string) { notices.push(text); } }, setIcon() {}, Modal: class {} }
      : fakes[path.basename(id)] ?? (id.startsWith(".") ? load(path.resolve(path.dirname(filename), id + ".ts")) : require(id)) });
  return mod.exports;
}
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 활성 설정 저장소 — patchActiveSettings 와 같은 계산(세션 없이 공통값만). */
function settingsStore(initial: ActiveSettings) {
  const state = { current: initial, saves: 0 };
  const patchActiveSettings = async (patchOrPlan: ActiveSettingsPatch, _file: unknown, opts?: { mergeGroups?: boolean }) => {
    await Promise.resolve();
    const patch = typeof patchOrPlan === "function" ? patchOrPlan(state.current) : patchOrPlan;
    const next = pickActiveSettings(state.current);
    const changes = changedSettingLeaves(state.current, patch, opts);
    if (changes.size) state.saves++;
    for (const [leaf, value] of changes) writeSettingLeaf(next, leaf, value);
    state.current = next;
  };
  return { state, patchActiveSettings };
}

async function main() {
  // ─── 확장 패널 — 한 번 그린 화면에서 연달아 바꿔도 앞의 변경이 남는다 ───────
  const cases: Array<[string, string, keyof ActiveSettings, Record<string, unknown>]> = [
    ["translation-panel", "createTranslationSettingsPanel", "translation", { enabled: true, retryOnFormatError: true }],
    ["illustration-panel", "createIllustrationSettingsPanel", "illustration", { enabled: true, autoMinParagraphs: 3 }],
    ["lorebook-plus-panel", "createLorebookPlusSettingsPanel", "lorebookPlus", { keywordMatching: false, aiMatching: true }],
    ["lorebook-gen-panel", "createLorebookGenSettingsPanel", "lorebookPlus", { autoGen: true, autoGenInterval: 4 }],
    ["summary-panel", "createSummarySettingsPanel", "summarize", { enabled: true, threshold: 7 }],
  ];
  for (const [file, factory, group, edits] of cases) {
    const { state, patchActiveSettings } = settingsStore({ [group]: { modelProfileId: "keep", autoGen: true } });
    rows = [];
    const plugin: any = { data: {}, ai: { listGenerationProfiles: () => [], listImageProfiles: () => [] },
      isExtensionEnabled: () => true, summary: { running: false }, store: { on: () => ({}), offref() {} } };
    const settings = plain(state.current);
    load(`src/views/detail/panels/${file}.ts`)[factory]().render(el(), {
      plugin, activeSessionFile: null, settings, rerender() {},
      patchSettings: async (patch: ActiveSettingsPatch, opts?: { mergeGroups?: boolean }) => {
        await patchActiveSettings(patch, null, opts);
        return state.current;
      },
    });
    for (const [key, value] of Object.entries(edits)) {
      const row = rows.find((r) => r.setting === `${group}.${key}`);
      assert.ok(row, `${group}.${key} row is rendered`);
      row.onChange(value);
    }
    await settle();
    const saved = plain(state.current)[group] as Record<string, unknown>;
    for (const [key, value] of Object.entries(edits)) assert.equal(saved[key], value, `${group}.${key} survives the next edit`);
    assert.equal(saved.modelProfileId, "keep");
    if (group === "translation" || group === "summarize") {
      assert.ok(saved.promptId, "켤 때 기본 프롬프트가 지정된다");
      // 옛 사본에는 프롬프트가 없지만, 그 사이 고른 것이 있으면 기본값으로 덮지 않는다.
      rows.find((r) => r.setting === `${group}.promptId`)!.onSelect("mine");
      rows.find((r) => r.setting === `${group}.enabled`)!.onChange(true);
      await settle();
      assert.equal((plain(state.current)[group] as any).promptId, "mine");
    }
  }

  // ─── 반복 표현 — 스위치를 켠 뒤 숫자를 바꿔도 켜진 채다 ─────────────────
  {
    const events: unknown[][] = [];
    const plugin: any = { data: {}, store: { trigger: (...args: unknown[]) => events.push(args) },
      savePluginData: async (patch: object) => void Object.assign(plugin.data, patch) };
    rows = [];
    const ctx = { plugin, rerender() {} };
    load("src/views/detail/panels/repetition-panel.ts").createRepetitionSettingsPanel().render(el(), ctx);
    const toggled = !rows[0].checked;
    rows[0].onChange(toggled);
    rows.find((r) => r.label === "최소 반복 횟수")!.onChange(9);
    await settle();
    assert.equal(plugin.data.repetition.enabled, toggled);
    assert.equal(plugin.data.repetition.minCount, 9);
    assert.equal(events.length, 2, "저장할 때마다 다른 화면에 알린다");
    assert.ok(events[0][0] === "panel-data-changed" && events[0][1] === "stella:repetition" && events[0][2] === ctx);
  }

  // ─── 요약 — 그려진 화면마다 진행 표시를 받고, 사라진 화면은 구독을 남기지 않는다 ──────
  {
    const subs = new Set<() => void>();
    const plugin: any = { data: {}, ai: { listGenerationProfiles: () => [] }, summary: { running: false },
      store: { on: (_name: string, fn: () => void) => (subs.add(fn), fn), offref: (fn: () => void) => subs.delete(fn) } };
    const screen = (connected: boolean) => {
      const texts: string[] = [];
      const node: any = { isConnected: connected, addEventListener() {}, setText: (t: string) => texts.push(t),
        createEl: () => node, createDiv: () => node, createSpan: () => node };
      return { node, texts };
    };
    const panel = load("src/views/detail/panels/summary-panel.ts").createSummarySettingsPanel();
    const draw = (s: { node: any }) =>
      panel.render(s.node, { plugin, activeSessionFile: null, settings: {}, rerender() {}, patchSettings: async () => ({}) });
    const first = screen(true), second = screen(true), offscreen = screen(false);
    draw(first); draw(second); draw(offscreen);
    assert.equal(subs.size, 1);
    for (const s of [first, second, offscreen]) s.texts.length = 0;
    plugin.summary.running = true;
    [...subs].forEach((fn) => fn());
    assert.ok(first.texts.includes("요약 정지") && second.texts.includes("요약 정지"), "화면 밖 그리기가 표시를 가져가지 않는다");
    assert.equal(offscreen.texts.length, 0);
    first.node.isConnected = second.node.isConnected = false;
    [...subs].forEach((fn) => fn());
    assert.equal(subs.size, 0);
  }

  // ─── 리모컨 — 저장하지 못한 별은 되돌리고, 지운 프롬프트의 별은 다른 세트에 없을 때만 뺀다 ───
  {
    let fail = true;
    let sets: any[] = [];
    const remote = { items: ["preset", "prompt:p1"], extra: 1 };
    const plugin: any = { data: { remote }, store: { trigger() {}, getPromptPresets: async () => sets },
      savePluginData: async (patch: object) => { Object.assign(plugin.data, patch); if (fail) throw new Error("disk"); } };
    const config = load("src/views/detail/remote-config.ts");
    assert.equal(await config.setRemoteItemStarred(plugin, "param:topK", true, "Top K"), false);
    assert.equal(plugin.data.remote, remote);
    assert.deepEqual(notices.splice(0), ["리모컨 구성을 저장하지 못했습니다."]);
    fail = false;
    assert.equal(await config.setRemoteItemStarred(plugin, "param:topK", true, "Top K"), true);
    assert.deepEqual(plain(plugin.data.remote), { items: ["preset", "prompt:p1", "param:topK"], extra: 1, labels: { "param:topK": "Top K" } });
    sets = [{ preset: { prompts: [{ identifier: "p1" }] } }];
    await config.dropDeletedPromptItem(plugin, "p1");
    assert.ok(plugin.data.remote.items.includes("prompt:p1"), "다른 세트에 남아 있으면 둔다");
    sets = [{ preset: { prompts: [] } }];
    await config.dropDeletedPromptItem(plugin, "p1");
    assert.deepEqual(plain(plugin.data.remote.items), ["preset", "param:topK"]);
  }

  // ─── 리모컨 — 지금 모델이 안 쓰는 파라미터는 빠지고, 모델이 바뀌면 돌아온다 ──────────
  {
    const allowed: Record<string, any> = { narrow: { allowedParams: { topK: false, topP: true } }, legacy: {} };
    const plugin: any = { settingsPanels: { list: () => [] }, ai: { getProfileById: (id: string) => allowed[id] } };
    const { resolveRemoteItems } = load("src/views/detail/remote-items.ts");
    const ids = ["param:topK", "param:topP", "param:temperature"];
    const shown = async (modelProfileId: string) => [...(await resolveRemoteItems(plugin, { modelProfileId }, ids, {})).keys()];
    assert.deepEqual(await shown("narrow"), ["param:topP", "param:temperature"]);
    assert.deepEqual(await shown("legacy"), ids);
  }

  // ─── 설정 줄 저장 실패 — 알리고, 오류는 그대로 전한다 ─────────────────────
  {
    const { createPanelContext } = load("src/views/detail/panel-rows.ts");
    const plugin: any = { data: {}, patchActiveSettings: async () => { throw new Error("disk"); } };
    const ctx = createPanelContext({ plugin, panel: { id: "x" }, sessionFile: null, settings: {}, afterPatch: async () => ({}), rerender() {} });
    await assert.rejects(ctx.patchSettings({}), /disk/);
    assert.deepEqual(notices.splice(0), ["설정을 저장하지 못했습니다."]);
  }

  // ─── 보조 프롬프트 — 고른 것을 지웠을 때만 선택을 비운다 ─────────────────
  {
    let notified = 0;
    const plugin: any = { data: { sessionTitlePromptId: "mine" }, store: { trigger: () => notified++ },
      savePluginData: async (patch: object) => void Object.assign(plugin.data, patch) };
    rows = [];
    new (load("src/views/detail/aux-prompts-section.ts").AuxPromptsSection)(el(), plugin);
    const row = rows.find((r) => r.bucket === "sessionTitle")!;
    row.onDeleted("other");
    await settle();
    assert.equal(plugin.data.sessionTitlePromptId, "mine");
    assert.equal(notified, 1, "목록은 다시 그린다");
    row.onDeleted("mine");
    await settle();
    assert.equal(plugin.data.sessionTitlePromptId, undefined);
  }

  // ─── 파라미터 ──────────────────────────────────────────────
  {
    const { state, patchActiveSettings } = settingsStore({ params: { temperature: 1, topP: 1, maxContext: 100000, maxOutputTokens: 8000 } });
    const plugin: any = { patchActiveSettings, noteManualSettingChange: async () => {},
      ai: { getProfileById: () => ({ maxContextTokens: 8000, maxOutputTokensLimit: 2000 }) } };
    const { ParamsSection } = load("src/views/detail/params-section.ts");
    const open = (key: string) => {
      rows = [];
      const section = new ParamsSection(el(), plugin, false, { bare: true, keys: [key] });
      rows = [];
      section.setActive(plain(state.current.params), null, "small");
      return { section, row: rows[0] };
    };
    // 그리기만 — 상한으로 잘라 보여 주되 저장하지 않는다.
    const context = open("maxContext");
    assert.equal(context.row.value, 8000);
    assert.equal(open("maxOutputTokens").row.value, 2000);
    timers.splice(0).forEach((fn) => fn());
    await settle();
    assert.equal(state.saves, 0, "그리는 것만으로 저장하지 않는다");
    // 리모컨처럼 줄마다 따로 그린 화면 — 놓자마자 다른 줄을 움직여도 둘 다 남는다.
    const temperature = open("temperature");
    const topP = open("topP");
    temperature.row.onChange(0.5); temperature.row.onCommit();
    topP.row.onChange(0.8); topP.row.onCommit();
    await settle();
    assert.deepEqual(plain(state.current.params), { temperature: 0.5, topP: 0.8, maxContext: 100000, maxOutputTokens: 8000 });
    // 칸을 비우면 그 파라미터만 미설정으로.
    temperature.row.onUnset(); temperature.row.onCommit();
    await settle();
    assert.deepEqual(plain(state.current.params), { topP: 0.8, maxContext: 100000, maxOutputTokens: 8000 });
    rows = [];
    const reopened = open("temperature");
    assert.equal(reopened.row.unset, true);
    // 저장이 실패하는 사이에 새로 움직인 값은 옛 값으로 되돌아가지 않는다.
    let rejectSave: (err: Error) => void = () => {};
    const good = plugin.patchActiveSettings;
    plugin.patchActiveSettings = () => new Promise((_, reject) => (rejectSave = reject));
    reopened.row.onChange(0.3); reopened.row.onCommit();
    reopened.row.onChange(0.9);
    rejectSave(new Error("disk"));
    await settle();
    plugin.patchActiveSettings = good;
    reopened.row.onCommit();
    await settle();
    assert.equal(state.current.params?.temperature, 0.9);
    // 저장에 실패한 값은 그 값을 만든 세션에만 다시 시도하고, 바뀐 세션으로 넘어가지 않는다.
    const targets: unknown[] = [];
    plugin.patchActiveSettings = async (_patch: unknown, file: unknown) => { targets.push(file); throw new Error("disk"); };
    const { section, row } = open("temperature");
    section.setActive({ temperature: 0.9 }, "a.json", undefined);
    row.onChange(0.4); row.onCommit();
    await settle();
    section.setActive({ temperature: 0.9 }, "b.json", undefined);
    await settle();
    section.setActive({ temperature: 0.8 }, "b.json", undefined);
    timers.splice(0).forEach((fn) => fn());
    section.flush();
    section.setActive({ temperature: 0.7 }, "c.json", undefined);
    await settle();
    assert.deepEqual(targets, ["a.json", "a.json"]);
    plugin.patchActiveSettings = good;
    notices.length = 0;
  }

  // ─── 숫자 칸 ───────────────────────────────────────────────
  assert.equal(parseNumberInput(""), null);
  assert.equal(parseNumberInput("  "), null);
  assert.equal(parseNumberInput("-"), null);
  assert.equal(parseNumberInput("0"), 0);
  assert.equal(resolveNumberInput("", { fallback: 60, min: 1 }), 60, "빈 칸은 기본값");
  assert.equal(resolveNumberInput("0", { fallback: 60, min: 0 }), 0, "직접 넣은 0 은 0");
  assert.equal(resolveNumberInput("0", { fallback: 60, min: 5 }), 5);
  assert.equal(resolveNumberInput("7.6", { fallback: 1, max: 100, integer: true }), 8);
  assert.equal(resolveNumberInput("900", { fallback: 1, max: 100 }), 100);

  // ─── 전송 — 출력 길이는 프로필 상한으로 자르고 원본은 그대로 ─────────────
  const stored = { temperature: 1, maxOutputTokens: 8000 };
  assert.deepEqual(capOutputTokens(stored, 2000), { temperature: 1, maxOutputTokens: 2000 });
  assert.equal(stored.maxOutputTokens, 8000);
  assert.equal(capOutputTokens(stored, undefined), stored);
  assert.equal(capOutputTokens(stored, 9000), stored);
  assert.equal(capOutputTokens(undefined, 2000), undefined);

  console.log("settings-panels-save.test: ok");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });

/**
 * 설정 화면을 언제 다시 그리는가 — 저장 한 번에 한 번, 쓰는 중·누르는 중에는 끝난 뒤에.
 *
 * 실제 화면 대신 포커스와 이벤트만 흉내 낸 가짜 요소로 `EditGuard` 와 `SettingsPanelHost` 를 돌린다.
 * 키보드가 닫히는지, 스크롤이 제자리인지는 실제 기기에서만 확인할 수 있다.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import type { ActiveSettings } from "../src/types/preset";
import {
  isBidirectionalActive,
  isIllustrationActive,
  isLorebookGenActive,
  isRepetitionActive,
  isSummaryActive,
  isTranslationActive,
} from "../src/util/extension-gates";

type Listener = (e: any) => void;

/** 리스너와 포커스만 있는 요소. */
class FakeEl {
  isConnected = true;
  isContentEditable = false;
  children: FakeEl[] = [];
  private listeners = new Map<string, Listener[]>();
  constructor(readonly tagName: string, readonly ownerDocument: FakeDoc, readonly type = "") {}
  addEventListener(name: string, fn: Listener) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); }
  removeEventListener(name: string, fn: Listener) { this.listeners.set(name, (this.listeners.get(name) ?? []).filter((f) => f !== fn)); }
  emit(name: string, target: FakeEl = this) { for (const fn of this.listeners.get(name) ?? []) fn({ target }); }
  contains(other: unknown): boolean { return other === this || this.children.some((c) => c.contains(other)); }
  closest() { return null; }
  add(tag: string, type = "") { const el = new FakeEl(tag, this.ownerDocument, type); this.children.push(el); return el; }
  createDiv() { return this.add("DIV"); }
  empty() { this.children = []; }
  querySelectorAll() { return []; }
  blur() { this.ownerDocument.focus(null); }
}
class FakeDoc extends FakeEl {
  activeElement: FakeEl | null = null;
  root!: FakeEl;
  constructor() { super("#document", null as any); }
  /** 브라우저 순서 그대로 — blur 를 알릴 때는 다음 칸이 아직 포커스를 받지 않았다. */
  focus(next: FakeEl | null) {
    const prev = this.activeElement;
    if (prev === next) return;
    this.activeElement = null;
    if (prev) this.root.emit("blur", prev);
    this.activeElement = next;
  }
}

let timers: Array<{ fn: () => void; ms: number }> = [];
const runTimers = () => { while (timers.length) timers.shift()!.fn(); };
const doc = new FakeDoc();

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
    module: mod, exports: mod.exports, console, document: doc,
    window: { setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }) },
    require: (id: string) => id === "obsidian" ? { Notice: class {}, setIcon() {} }
      : id.endsWith("remote-items") ? { panelRowLabel: () => "" }
      : id.startsWith(".") ? load(path.resolve(path.dirname(filename), id + ".ts")) : require(id),
  });
  return mod.exports;
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function main() {
  const { EditGuard, installGlobalImeTracker } = load("src/views/edit-guard.ts");
  installGlobalImeTracker(() => {});

  // ─── EditGuard.repaint ────────────────────────────────────
  {
    const root = new FakeEl("DIV", doc);
    doc.root = root;
    const first = root.add("INPUT", "number"), second = root.add("TEXTAREA");
    const button = root.add("BUTTON"), toggle = root.add("INPUT", "checkbox"), select = root.add("SELECT");
    const guard = new EditGuard();
    guard.attachRepaint(root);
    const drawn: string[] = [];
    const draw = (name: string) => guard.repaint(() => drawn.push(name));
    const take = () => drawn.splice(0).join(",");

    draw("idle");
    assert.equal(take(), "idle", "아무것도 안 하고 있으면 바로 그린다");

    doc.focus(first);
    draw("a");
    draw("b");
    runTimers();
    assert.equal(take(), "", "쓰는 동안에는 그리지 않는다");
    doc.focus(second);
    runTimers();
    assert.equal(take(), "", "다음 칸으로 옮겨 가도 그리지 않는다");
    doc.activeElement = null;
    root.emit("blur", second);
    draw("c");
    assert.equal(take(), "", "칸을 빠져나온 순간에는 다음 칸을 아직 모른다");
    runTimers();
    assert.equal(take(), "c", "포커스가 빠지면 마지막 것만 한 번 그린다");

    for (const el of [button, toggle]) {
      doc.focus(el);
      runTimers();
      draw("now");
      assert.equal(take(), "now", "버튼·스위치에 남은 포커스는 막지 않는다");
    }

    // 버튼을 누르고 있는 동안
    root.emit("pointerdown", button);
    draw("press");
    runTimers();
    assert.equal(take(), "", "누르는 동안에는 그리지 않는다");
    doc.emit("pointerup");
    assert.equal(take(), "", "click 이 지나갈 때까지 기다린다");
    assert.ok(timers.some((t) => t.ms > 0));
    runTimers();
    assert.equal(take(), "press");

    // 목록 칸 — 고르기 전에는 미루고, 고르면 바로 반영한다. pointerup 이 오지 않아도 멈추지 않는다.
    root.emit("pointerdown", select);
    doc.focus(select);
    draw("select");
    runTimers();
    assert.equal(take(), "");
    root.emit("change", select);
    runTimers();
    assert.equal(take(), "select");

    // iOS — 스위치를 눌러도 글 칸의 포커스가 남는다. 먼저 확정하고 바로 반영한다.
    doc.focus(first);
    runTimers();
    root.emit("click", toggle);
    assert.equal(doc.activeElement, null);
    draw("toggle");
    runTimers();
    assert.equal(take(), "toggle", "조건부 줄이 나타나는 스위치는 바로 반영된다");
    doc.focus(first);
    root.emit("click", first);
    assert.equal(doc.activeElement, first, "쓰던 칸 자신을 누르면 그대로다");
    doc.focus(null);
    runTimers();

    // 다른 화면에서 한글을 조합하는 중
    doc.emit("compositionstart");
    draw("ime");
    runTimers();
    assert.equal(take(), "");
    doc.emit("compositionend");
    runTimers();
    assert.equal(take(), "ime");
  }

  // ─── SettingsPanelHost — 저장 한 번에 한 번 그린다 ──────────────────
  {
    const { SettingsPanelHost } = load("src/views/detail/settings-panel-host.ts");
    let current: ActiveSettings = { summarize: { threshold: 3 } };
    let saved = true, renders = 0, ctx: any = null, host: any = null, body!: FakeEl;
    const plugin = {
      settingsPanels: { list: () => [{ id: "p", title: "P", render: (el: FakeEl, c: any) => { renders++; ctx = c; body = el; } }] },
      resolveActiveSettings: async () => current,
      patchActiveSettings: async (patch: ActiveSettings) => {
        if (!saved) return false;
        current = { ...current, ...patch };
        void host.refreshSettings(); // 저장 알림
        await settle(); // 파일 저장
        return true;
      },
    };
    const take = () => { const n = renders; renders = 0; return n; };
    host = new SettingsPanelHost(new FakeEl("DIV", doc) as any, plugin as any, null, "p");
    await host.load();
    assert.equal(take(), 1);
    doc.root = body;

    await ctx.patchSettings({ summarize: { threshold: 5 } });
    runTimers();
    assert.equal(take(), 1, "저장 알림과 저장 완료가 겹쳐도 한 번");
    await host.refreshSettings();
    assert.equal(take(), 0, "값이 그대로면 그리지 않는다");
    await host.refresh();
    assert.equal(take(), 1, "프롬프트 목록 등이 바뀌면 값이 같아도 그린다");

    const input = body.add("INPUT", "number");
    doc.focus(input);
    await ctx.patchSettings({ summarize: { threshold: 6 } });
    ctx.rerender();
    runTimers();
    assert.equal(take(), 0, "다음 칸에 쓰는 동안에는 그리지 않는다");
    doc.focus(null);
    runTimers();
    assert.equal(take(), 1);

    saved = false;
    await ctx.patchSettings({ summarize: { threshold: 9 } });
    assert.equal(take(), 1, "저장하지 못했으면 컨트롤을 원래 값으로 되돌려 그린다");
  }

  // ─── 확장 판정 ─────────────────────────────────────────────
  {
    const on = { isExtensionEnabled: () => true }, off = { isExtensionEnabled: () => false };
    for (const active of [isIllustrationActive, isTranslationActive, isSummaryActive, isLorebookGenActive, isRepetitionActive]) {
      assert.equal(active(on), true);
      assert.equal(active(off), false);
    }
    const bidi = { translation: { enabled: false, bidirectional: true } };
    assert.equal(isBidirectionalActive(on, bidi), true, "옛 '번역 사용' 값은 보지 않는다");
    assert.equal(isBidirectionalActive(off, bidi), false);
    assert.equal(isBidirectionalActive(on, {}), false);
  }

  // ─── 프롬프트 세트 삭제 — 다른 세트에 없는 항목의 별만 뺀다 ─────────────
  {
    const { dropDeletedPromptItems } = load("src/views/detail/remote-config.ts");
    let saves = 0;
    const plugin: any = {
      data: { remote: { items: ["model", "prompt:only", "prompt:shared", "prompt:unstarred-elsewhere"] } },
      savePluginData: async (patch: object) => { saves++; Object.assign(plugin.data, patch); },
      store: { trigger() {}, getPromptPresets: async () => [{ preset: { prompts: [{ identifier: "shared" }] } }] },
    };
    await dropDeletedPromptItems(plugin, ["only", "shared", "not-starred"]);
    assert.equal(plugin.data.remote.items.join(), "model,prompt:shared,prompt:unstarred-elsewhere");
    assert.equal(saves, 1);
    await dropDeletedPromptItems(plugin, ["shared"]);
    assert.equal(saves, 1);
  }

  // ─── 첫 설치 판정은 데이터 옮기기보다 먼저 ─────────────────────────
  {
    const source = fs.readFileSync("src/main.ts", "utf8");
    const judged = source.indexOf("const isFreshInstall =");
    assert.ok(judged > 0 && judged < source.indexOf("this.data.settingsPinBaseline = "));
    assert.ok(judged < source.indexOf("mergeExtensionSwitches(this.data)"));
  }

  console.log("settings-repaint.test: ok");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });

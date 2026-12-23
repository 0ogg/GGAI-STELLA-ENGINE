/**
 * 설정 화면이 고치는 대상 — 열린 세션창이 있으면 그 세션 기준, 없으면 공통값.
 * 실제 플러그인 메서드를 꺼내 가짜 작업공간·저장소 위에서 돌린다.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import type { ActiveSettings } from "../src/types/preset";
import * as presetTypes from "../src/types/preset";
import * as settingsPins from "../src/util/settings-pins";

const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const compile = (code: string): string => ts.transpileModule(code, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

const sessionHost: any = {};
vm.runInNewContext(compile(fs.readFileSync("src/views/session-host.ts", "utf8")), {
  exports: sessionHost, console, require: () => new Proxy({}, { get: (_t, key) => String(key) }),
});

const METHODS = [
  "getSettingsSessionFile", "getActiveOrLastSessionFile", "rememberActiveSessionFile", "noteActiveSession",
  "resolveActiveSettings", "patchActiveSettings",
];
const source = fs.readFileSync("src/main.ts", "utf8");
const ast = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true);
const cls = ast.statements.filter(ts.isClassDeclaration).find((c) => c.members.some((m) => m.name?.getText(ast) === METHODS[0]))!;
const bodies = METHODS.map((name) => cls.members.find((m) => ts.isMethodDeclaration(m) && m.name.getText(ast) === name)!.getText(ast));
const host: any = {};
vm.runInNewContext(compile(`export class Host { ${bodies.join("\n")} }`), {
  exports: host, ...presetTypes, ...settingsPins, ...sessionHost, Notice: class {},
});

const A = "s/a/session.json", B = "s/b/session.json";

function setup() {
  const sessions: Record<string, { meta: any }> = {
    [A]: { meta: { params: { temperature: 0.3, topP: 0.5 }, pinnedSettings: ["params.temperature"] } },
    [B]: { meta: { params: { temperature: 1, topP: 0.5 }, pinnedSettings: [] } },
  };
  const files = new Set([A, B]);
  const leaves: any[] = [];
  const events: string[] = [];
  const plugin = new host.Host();
  Object.assign(plugin, {
    data: { current: { params: { temperature: 1, topP: 0.5 } } as ActiveSettings, lastActiveSessionFile: A },
    app: {
      workspace: { activeLeaf: null, getLeavesOfType: (type: string) => (type === sessionHost.SESSION_HOST_VIEW_TYPES[0] ? leaves : []) },
      vault: { getAbstractFileByPath: (file: string) => (files.has(file) ? {} : null) },
    },
    store: {
      trigger: (name: string) => events.push(name),
      getSession: async (file: string) => sessions[file] ?? null,
      saveSession: async () => {},
      writeSessionSettingLeaves: (session: any, changes: Map<string, unknown>) => {
        for (const [path, value] of changes) settingsPins.writeSettingLeaf(session.meta, path, value);
      },
      syncCommonSettings: () => {
        for (const s of Object.values(sessions)) {
          settingsPins.followCommonSettings(s.meta, plugin.data.current, s.meta.pinnedSettings);
        }
      },
    },
    savePluginData: async (patch: object) => void Object.assign(plugin.data, patch),
    clearSessionUnread: async () => {}, releaseDeadModelPins: async () => {},
  });
  // 아직 불러오지 않은 탭에는 뷰 메서드가 없고 저장된 상태만 있다.
  const getViewType = () => sessionHost.SESSION_HOST_VIEW_TYPES[0];
  const opened = (file: string | null) => ({
    view: { getViewType, getSessionFile: () => file },
    getViewState: () => ({ state: { sessionFile: file } }),
  });
  const deferred = (file: string) => ({ view: { getViewType }, getViewState: () => ({ state: { sessionFile: file } }) });
  return { plugin, sessions, files, leaves, events, opened, deferred };
}

async function main() {
  const patch = { params: { temperature: 0.7 } };

  // ─── 열린 세션창이 없다 — 마지막으로 본 세션이 있어도 공통값 ─────────────
  {
    const { plugin, sessions } = setup();
    const target = plugin.getSettingsSessionFile();
    assert.equal(plugin.getActiveOrLastSessionFile(), A, "마지막 세션을 찾는 다른 용도는 그대로다");
    assert.equal(target, null);
    assert.equal((await plugin.resolveActiveSettings(target)).params.temperature, 1, "세션에 고정된 값이 아니라 공통값을 보여 준다");
    await plugin.patchActiveSettings(patch, target, { mergeGroups: true });
    assert.equal(plugin.data.current.params.temperature, 0.7);
    assert.equal(sessions[A].meta.params.temperature, 0.3, "닫힌 세션에 고정된 값은 바뀌지 않는다");
    assert.equal(sessions[B].meta.params.temperature, 0.7);
  }

  // ─── 세션이 열려 있다 — 고정된 항목은 그 세션에, 나머지는 공통값에 ─────────
  {
    const { plugin, sessions, leaves, opened } = setup();
    leaves.push(opened(A));
    const target = plugin.getSettingsSessionFile();
    assert.equal(target, A);
    assert.equal((await plugin.resolveActiveSettings(target)).params.temperature, 0.3);
    await plugin.patchActiveSettings({ params: { temperature: 0.7, topP: 0.9 } }, target, { mergeGroups: true });
    assert.deepEqual(plain(plugin.data.current.params), { temperature: 1, topP: 0.9 });
    assert.deepEqual(plain(sessions[A].meta.params), { temperature: 0.7, topP: 0.9 });
  }

  // ─── 어느 세션인가 — 보는 것, 마지막으로 본 것, 그 밖의 열린 것 ──────────
  {
    const { plugin, files, leaves, events, opened, deferred } = setup();
    leaves.push(deferred(B));
    assert.equal(plugin.getSettingsSessionFile(), B, "불러오지 않은 탭도 열려 있는 것이다");
    leaves.push(opened(A));
    assert.equal(plugin.getSettingsSessionFile(), A, "마지막으로 본 세션이 열려 있으면 그것");
    leaves[0] = opened(B);
    plugin.app.workspace.activeLeaf = leaves[0];
    assert.equal(plugin.getSettingsSessionFile(), B, "지금 보는 세션");
    leaves.push(opened(null));
    files.delete(B);
    assert.equal(plugin.getSettingsSessionFile(), A, "지워진 세션을 가리키는 탭은 세지 않는다");

    // 마지막 세션을 다시 열면 '활성 세션 바뀜'은 오지 않지만, 대상을 다시 읽으라는 신호는 온다.
    plugin.rememberActiveSessionFile(A);
    assert.deepEqual(events.splice(0), [sessionHost.OPEN_SESSIONS_CHANGED]);
    plugin.rememberActiveSessionFile(null);
    assert.deepEqual(events.splice(0), [sessionHost.OPEN_SESSIONS_CHANGED], "세션이 지워져 창이 비었을 때도");
    plugin.rememberActiveSessionFile(B);
    assert.deepEqual(events.splice(0), ["active-session-changed", sessionHost.OPEN_SESSIONS_CHANGED]);
  }

  // ─── 설정 화면은 모두 이 규칙을 쓴다 ───────────────────────────────
  const settingsTab = fs.readFileSync("src/settings/settings-tab.ts", "utf8");
  assert.ok(!settingsTab.includes("getActiveOrLastSessionFile") && settingsTab.includes("getSettingsSessionFile"));
  const detail = fs.readFileSync("src/views/detail-view.ts", "utf8");
  for (const section of ["BasicPane", "RemoteSection"]) {
    assert.match(detail, new RegExp(`new ${section}\\(\\s*this\\.tabContentEl,\\s*this\\.plugin,\\s*this\\.settingsSessionFile`));
  }

  console.log("settings-target.test: ok");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });

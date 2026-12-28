import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import vm from "node:vm";

// 실제 View와 서비스를 불러오고 Obsidian의 창과 디스크만 대체한다.
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { IllustrationService } from "./src/services/illustration-service";
    export { TranslationService } from "./src/services/translation-service";
    export { ChatSessionView } from "./src/views/chat-session-view";
    export { SessionView } from "./src/views/session-view";
    export { SessionQuickReplyBar } from "./src/views/session-quick-reply-bar";
    export { ProactiveService } from "./src/services/proactive-service";
    export { DISPLAY_ROWS } from "./src/views/view-style-popover";
    export { SESSION_VIEW_STYLE_LIMITS } from "./src/util/view-style";
    export { default as Plugin } from "./src/main";
  ` },
  platform: "node", format: "cjs", bundle: true, write: false,
  external: ["obsidian", "@codemirror/*", "@lezer/*", "electron"],
});
const notices = [];
const obsidian = new Proxy({ Notice: class { constructor(message) { notices.push(message); } } },
  { get: (target, key) => target[key] ?? class {} });
const module = { exports: {} };
const require = createRequire(import.meta.url);
vm.runInNewContext(bundle.outputFiles[0].text, {
  module, console, TextEncoder, TextDecoder, URL, setTimeout, clearTimeout,
  require: id => id === "obsidian" ? obsidian : require(id),
});
const { ChatSessionView, SessionView, SessionQuickReplyBar, ProactiveService, DISPLAY_ROWS,
  SESSION_VIEW_STYLE_LIMITS, Plugin } = module.exports;
assert.deepEqual([...DISPLAY_ROWS.map(row => row.key)].sort(), Object.keys(SESSION_VIEW_STYLE_LIMITS).sort());
const events = [];
const plugin = Object.assign(Object.create(Plugin.prototype), {
  data: {}, saveData: async () => {}, store: { trigger: name => events.push(name) },
});
await Promise.all([plugin.saveViewStyle({ fontScale: 1.2 }), plugin.saveViewStyle({ indent: 2 })]);
await plugin.saveSidebarLayout("cover");
assert.equal(plugin.getViewStyle().fontScale, 1.2);
assert.equal(plugin.getViewStyle().indent, 2);
assert.equal(plugin.data.sidebarCardLayout, "cover");
assert.deepEqual(events, ["view-style-changed", "view-style-changed", "sidebar-layout-changed"]);

plugin.data.extensionsEnabled = { "stella:quick-reply": false, "stella:proactive": false };
const root = { empty() {}, toggle(value) { this.visible = value; } };
const bar = new SessionQuickReplyBar({ createDiv: () => root }, plugin, {});
await bar.refresh();
assert.equal(root.visible, false);
await bar.runAuto("executeBeforeGeneration");
await bar.execute({}, { message: "/trigger" });
// 꺼진 확장은 다른 창에서 이미 열어 둔 요청도 AI와 저장소 접근 전에 거절한다.
const illustrations = new module.exports.IllustrationService(plugin);
const translation = new module.exports.TranslationService(plugin);
for (const result of [
  await illustrations.generateForNode("s"),
  await illustrations.regenWithPrompt("s", "n", { prompt: "scene" }),
  await illustrations.renderToVariant("s", "n", { prompt: "scene" }),
  await translation.translateParagraphs("s"),
]) {
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /확장 기능/);
}
const service = new ProactiveService(plugin);
await service.tick();
await service.startupCatchUp();
assert.equal((await service.send("chat")).cancelled, true);

let calls = 0;
const chat = Object.assign(Object.create(ChatSessionView.prototype), {
  session: {}, sessionFile: "chat", store: { retrySessionWrites: async () => {} },
  bidirectional: () => true, collectBidiOps: () => calls < 2 ? [{ ko: "수정본" }] : [],
  plugin: { bidirectional: { convertAndSplice: async () => ({ ok: ++calls === 2, errors: ["실패"] }) } },
  reloadFromStore: async () => {},
});
await chat.flushPendingEdits();
assert.equal(calls, 0);
assert.equal(await chat.prepareChatGeneration(), false);
assert.match(notices.at(-1), /수정본/);
assert.equal(await chat.prepareChatGeneration(), true);
assert.equal(calls, 2);
await chat.prepareChatGeneration();
assert.equal(calls, 2);
const novel = Object.assign(Object.create(SessionView.prototype), {
  commitPending: async () => {}, flushTranslationEdits() {}, bidirectionalWriting: () => true,
  runPendingConvert: async () => { calls++; return false; },
});
await novel.flushPendingEdits();
assert.equal(calls, 2);
await assert.rejects(novel.flushPendingEdits({ convert: true }), /반영/);
assert.equal(calls, 3);
console.log("migration controls passed");

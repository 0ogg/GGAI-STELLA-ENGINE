import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { appendSessionMessage, setSessionNodeSpeaker, type AppendSessionMessage } from "../src/session/message-command";
import type { StellaSession } from "../src/types/session";
import * as sessionText from "../src/util/session-text";
import { applySessionEdit } from "../src/session/edit-command";
import { SessionDocumentCache } from "../src/session/document-cache";
import { SessionRangeSources } from "../src/session/range-anchor";
import * as translationTools from "../src/util/translate-paragraphs";
import * as translationCommands from "../src/session/translation-command";
import { buildChatMessages } from "../src/util/chat-messages";
import * as postprocess from "../src/session/generation-postprocess";
import * as extensionGates from "../src/util/extension-gates";

function fixture(mode = "chat"): StellaSession {
  return JSON.parse(JSON.stringify({
    schemaVersion: 1, unknown: { extension: [1, 2] },
    meta: { id: "s", mode, rootId: "root", activeLeafId: "root", variables: { previous: "yes" } },
    nodes: { root: { id: "root", parent: null, kind: "root", createdAt: 1,
      patches: [{ op: "append", spans: [{ author: "ai", text: "원문" }] }], unknown: { keep: true } } },
  }));
}
function command(): AppendSessionMessage {
  return {
    expectedLeafId: "root", expectedText: "원문",
    node: { id: "new", parent: "root", kind: "ai-continue", createdAt: 2, proactive: true, speaker: "member",
      gen: { model: "m", tokensIn: 4, tokensOut: 3 },
      patches: [{ op: "append", spans: [{ author: "ai", text: "\n\n새 메시지🌙" }] }] },
    consumed: { variables: { next: "yes" }, timingStates: {} },
  };
}
function load(relative: string, deps: Record<string, unknown>, extra = ""): any {
  const source = fs.readFileSync(path.join(process.cwd(), relative), "utf8") + extra;
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
  const exports: any = {};
  vm.runInNewContext(code.outputText, { exports, console, setTimeout, require: (name: string) => deps[name] ?? {} });
  return exports;
}
async function main() {
  const speakerSession = fixture(), speakerNode = speakerSession.nodes.root;
  const speakerBefore = JSON.stringify(speakerSession);
  assert.equal(setSessionNodeSpeaker(speakerSession, { nodeId: "missing", expectedSpeaker: undefined, speaker: "member" }).ok, false);
  assert.equal(setSessionNodeSpeaker(speakerSession, { nodeId: "root", expectedSpeaker: "other", speaker: "member" }).ok, false);
  assert.equal(setSessionNodeSpeaker(speakerSession, { nodeId: "root", expectedSpeaker: undefined, speaker: "" }).ok, false);
  assert.equal(JSON.stringify(speakerSession), speakerBefore);
  assert.equal(setSessionNodeSpeaker(speakerSession, { nodeId: "root", expectedSpeaker: undefined, speaker: "member" }).ok, true);
  assert.equal(speakerSession.nodes.root, speakerNode);
  assert.equal(speakerSession.meta.activeLeafId, "root");
  assert.equal(sessionText.spansToText(sessionText.buildSpans(speakerSession)), "원문");
  for (const mode of ["novel", "chat"]) {
    const s = fixture(mode), root = s.nodes.root, meta = s.meta, nodes = s.nodes;
    const input = command();
    (input.node as any).future = { media: ["preserve"] };
    assert.equal(appendSessionMessage(s, input).ok, true);
    assert.equal(s.nodes.root, root); assert.equal(s.nodes, nodes); assert.equal(s.meta, meta);
    assert.equal(s.nodes.new.speaker, "member"); assert.equal(s.nodes.new.proactive, true);
    assert.equal(s.nodes.new.gen!.tokensOut, 3);
    input.node.gen!.tokensOut = 99;
    (input.node as any).future.media.push("not-owned");
    input.consumed!.variables!.next = "changed";
    assert.equal(s.nodes.new.gen!.tokensOut, 3);
    assert.equal(s.meta.variables!.next, "yes");
    assert.deepEqual((s.nodes.new as any).future, { media: ["preserve"] });
    assert.equal(sessionText.spansToText(sessionText.buildSpans(s)), "원문\n\n새 메시지🌙");
  }
  for (const mutate of [
    (c: AppendSessionMessage) => { c.expectedText = "old"; },
    (c: AppendSessionMessage) => { c.expectedLeafId = "missing"; },
    (c: AppendSessionMessage) => { c.node.id = "root"; },
    (c: AppendSessionMessage) => { c.node.parent = "missing"; },
    (c: AppendSessionMessage) => { c.node.kind = "root"; },
    (c: AppendSessionMessage) => { c.node.patches = [{ op: "delete", from: 0, to: 1 }]; },
    (c: AppendSessionMessage) => { c.node.createdAt = NaN; },
    (c: AppendSessionMessage) => { (c.node as any).cycle = c.node; },
  ]) {
    const s = fixture(), before = JSON.stringify(s), c = command(); mutate(c);
    assert.equal(appendSessionMessage(s, c).ok, false);
    assert.equal(JSON.stringify(s), before, "rejection is atomic including consumed variables");
  }
  const odd = fixture(), c = command(); c.node.id = "__proto__";
  assert.equal(appendSessionMessage(odd, c).ok, true);
  assert.equal(Object.getPrototypeOf(odd.nodes), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(odd.nodes, "__proto__"), true);

  // Execute the real QR append adapter and real proactive service around the pure command.
  let active = fixture(), busy = false, saveFails = false, id = 0;
  let events: string[] = [];
  const plugin: any = {
    isExtensionEnabled: () => true,
    app: { workspace: {} },
    flushSessionEdits: async () => { events.push("flush"); },
    resolveActiveUserProfile: async () => ({ profile: { name: "User" } }),
    store: {
      getSession: async () => active,
      appendSessionMessage: (s: StellaSession, input: AppendSessionMessage) => {
        events.push("command");
        return busy ? { ok: false, reason: "busy" } : appendSessionMessage(s, input);
      },
      saveSession: async () => { events.push("save"); if (saveFails) throw new Error("disk"); },
    },
    extensions: { runGenerationComplete: async () => { events.push("complete"); } },
  };
  const deps: Record<string, unknown> = {
    obsidian: { Notice: class {}, Platform: {} },
    "../util/session-text": sessionText,
    "../util/chat-messages": { CHAT_MESSAGE_SEPARATOR: "\n\n" },
    "../util/uuid": { uuidv4: () => "added-" + (++id) },
    "../util/session-regex": { applyRawRegexToGeneration: async (_p: unknown, _f: string, text: string) => { events.push("regex"); return text.replace("RAW", "saved"); } },
    "../views/session-host": { isSessionGenerating: () => false, isSessionBeingEdited: () => false },
    "../session/generation-postprocess": postprocess,
    "../util/idle-duration": { formatIdleEn: () => "" },
    "./ai-service": { isCancelledError: (err: any) => err?.code === "cancelled" },
    "../util/build-session-context": { planSessionRequest: async () => ({
      profile: { id: "p", model: "m", name: "profile" }, payload: { kind: "chat", messages: [] },
      meta: { scenarioName: "Guide" }, updatedVariables: { next: "yes" }, output: { updatedTimingStates: {} },
    }) },
  };
  const qr = load("src/services/qr-runner.ts", deps, "\nexport { appendSessionMessage as testAppend, runSendAs as testSendAs };");
  for (const mode of ["chat", "novel"]) for (const author of ["ai", "user"]) {
    active = fixture(mode); events = [];
    const result = await qr.testAppend({ plugin }, "session.json", "RAW", author);
    assert.ok(result);
    assert.equal(result.text, author === "ai" ? "saved" : "RAW");
    assert.equal(sessionText.spansToText(sessionText.buildSpans(active)), "원문" + (mode === "chat" ? "\n\n" : "\n") + result.text);
    assert.deepEqual(events, author === "ai" ? ["flush", "regex", "command", "save"] : ["flush", "command", "save"]);
    assert.equal(active.meta.variables!.previous, "yes", "QR without consumed state must preserve variables");
  }
  active = fixture(); busy = true; events = [];
  await assert.rejects(qr.testAppend({ plugin }, "session.json", "RAW"), /QR 메시지/);
  assert.ok(!events.includes("save")); busy = false;

  plugin.store.getGroupById = async () => ({ group: { members: [{ scenarioId: "member" }] } });
  plugin.store.getScenarios = async () => [{ scenario: { data: { name: "Guide", extensions: { stella: { id: "member" } } } } }];
  plugin.store.setSessionNodeSpeaker = (s: StellaSession, input: any) => {
    events.push("speaker");
    return busy ? { ok: false, reason: "busy" } : setSessionNodeSpeaker(s, input);
  };
  plugin.ai = { getProfileById: () => ({ id: "p" }) };
  active = fixture(); active.meta.groupId = "group"; events = [];
  await qr.testSendAs({ plugin, host: { sessionFile: () => "session.json" }, macro: {} }, "Guide", "RAW");
  assert.equal(active.nodes[active.meta.activeLeafId].speaker, "member");
  assert.deepEqual(events, ["flush", "regex", "command", "save", "speaker", "save", "complete"]);

  // Execute native host methods in isolation: real method bodies, injected UI boundaries.
  function hostMethod(file: string, name: string): Function {
    const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const cls = ast.statements.find(ts.isClassDeclaration)!;
    const method = cls.members.find(m => ts.isMethodDeclaration(m) && m.name.getText(ast) === name)!;
    const output = ts.transpileModule("export class Host { " + method.getText(ast) + " }", {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    });
    const exports: any = {};
    vm.runInNewContext(output.outputText, { exports, ...sessionText, ...translationTools, ...translationCommands, ...extensionGates, buildChatMessages,
      isSessionGenerating: () => false, reportSessionFailure: () => {},
      uuidv4: () => "host-node", CHAT_MESSAGE_SEPARATOR: "\n\n", Notice: class {} });
    return exports.Host.prototype[name];
  }
  // 챗: 편집 뒤 재생성(갈아끼우기)한 답을 다시 재생성하면 같은 범위를 갈아끼운다 — 옛 답이 되살아나지 않는다.
  {
    const S = "\n\n";
    const chat: any = { schemaVersion: 1, meta: { id: "c", rootId: "r", activeLeafId: "r1", mode: "chat" }, nodes: {
      r: { id: "r", parent: null, kind: "seed", createdAt: 1, patches: [{ op: "append", spans: [{ author: "ai", text: "인사" }] }] },
      u1: { id: "u1", parent: "r", kind: "user-write", createdAt: 2, patches: [{ op: "append", spans: [{ author: "user", text: S + "반가워." }] }] },
      a1: { id: "a1", parent: "u1", kind: "ai-continue", createdAt: 3, patches: [{ op: "append", spans: [{ author: "ai", text: S + "옛 답" }] }] },
      e1: { id: "e1", parent: "a1", kind: "user-edit", createdAt: 4, patches: [{ op: "replace", from: 4, to: 7, spans: [{ author: "user", text: "안녕!" }] }] },
    } };
    const flat = sessionText.spansToText(sessionText.buildSpans(chat, "e1"));
    const from = flat.length - (S + "옛 답").length;
    chat.nodes.r1 = { id: "r1", parent: "e1", kind: "ai-regen", createdAt: 5,
      patches: [{ op: "delete", from, to: flat.length }, { op: "append", spans: [{ author: "ai", text: S + "새 답" }] }] };
    const runs: any[] = [];
    const host: any = {
      session: chat, sessionFile: "chat", bidirectional: () => false,
      prepareChatGeneration: hostMethod("src/views/chat-session-view.ts", "prepareChatGeneration"),
      isGenerating: () => false, flushPendingEdits: async () => {}, cancelAutoChain: () => {},
      chooseSpeaker: () => undefined,
      store: { getSessionText: (s: StellaSession, leaf?: string) => sessionText.spansToText(sessionText.buildSpans(s, leaf)) },
      runGeneration: async (parent: string, kind: string, opts: any) => { runs.push({ parent, kind, opts }); },
    };
    await hostMethod("src/views/chat-session-view.ts", "regenerateLastAssistant").call(host);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].parent, "e1", "second regenerate is a sibling of the replacement");
    assert.equal(runs[0].opts.replaceFrom, from, "second regenerate replaces the same old answer range");
  }
  // 챗: 생성이 끼어들어 메시지 수정이 거절돼도 고친 내용은 확정 대기로 남고, 알림은 한 번만 뜬다.
  {
    const chat: any = { schemaVersion: 1, meta: { id: "c", rootId: "r", activeLeafId: "u1", mode: "chat" }, nodes: {
      r: { id: "r", parent: null, kind: "seed", createdAt: 1, patches: [{ op: "append", spans: [{ author: "ai", text: "인사" }] }] },
      u1: { id: "u1", parent: "r", kind: "user-write", createdAt: 2, patches: [{ op: "append", spans: [{ author: "user", text: "\n\n오타" }] }] },
    } };
    const bubble: any = { dataset: { index: "1" }, textContent: "고친 글" };
    const notices: string[] = [];
    const host: any = {
      session: chat, sessionFile: "s.json", pendingEditBubble: null,
      sourceEditBaselines: new Map([[bubble, { nodeId: "u1", text: "오타" }]]),
      displayTextOf: (m: any) => m.text.replace(/^\n\n/, ""),
      editKeptNotices: new WeakMap(),
      noticeEditKept(b: any, message: string) { if (this.editKeptNotices.get(b) === message) return; this.editKeptNotices.set(b, message); notices.push(message); },
      store: { getSessionText: (s: StellaSession, leaf?: string) => sessionText.spansToText(sessionText.buildSpans(s, leaf)),
        applySessionEdit: () => ({ ok: false, reason: "busy" }) },
    };
    const commit = hostMethod("src/views/chat-session-view.ts", "commitBubbleEdit");
    for (let i = 0; i < 3; i++) {
      await assert.rejects(commit.call(host, bubble), /busy/);
      assert.equal(host.pendingEditBubble, bubble, "busy rejection keeps the edited bubble pending");
    }
    assert.equal(notices.length, 1, "repeated rejection is announced once");
  }
  // 양방향 번역 — 번역이 유효할 때만 변환한다. 꺼져 있으면 대기분이 있어도 친 글 그대로 보낸다.
  // 저장된 옛 '번역 사용' 값은 판정에 끼지 않는다.
  for (const [active, enabled] of [[true, true], [false, true], [true, false]]) {
    const s = fixture("chat"), calls: string[] = [];
    (s.meta as any).translation = { enabled, bidirectional: true };
    const pendingReflections = { queued: { en: "a", ko: "b" } };
    const host: any = {
      session: s, sessionFile: "session.json", generation: null, inputDraft: "입력", inputEl: { value: "입력" }, pendingImages: [],
      translations: { displayMode: "translation", pendingReflections },
      bidirectional: hostMethod("src/views/chat-session-view.ts", "bidirectional"),
      prepareChatGeneration: hostMethod("src/views/chat-session-view.ts", "prepareChatGeneration"),
      runBidiReflect: hostMethod("src/views/chat-session-view.ts", "runBidiReflect"),
      collectBidiOps: () => active ? [] : [{}],
      store: { ownsSessionWork: () => true, getSessionText: () => "원문",
        appendSessionMessage: (session: StellaSession, c: AppendSessionMessage) => appendSessionMessage(session, c) },
      plugin: { isExtensionEnabled: () => active, extensions: { runUserText: () => {} },
        bidirectional: { convertChatMessage: async () => { calls.push("convert"); return { ok: true, text: "converted" }; } } },
      flushPendingEdits: async () => {}, cancelAutoChain: () => {}, autosizeInput: () => {}, persistSession: async () => true,
      renderMessages: () => {}, updateToolbar: () => {}, isGroupChat: () => false, chooseSpeakerForNext: () => undefined,
      runGeneration: async () => { calls.push("generate"); },
    };
    await hostMethod("src/views/chat-session-view.ts", "sendMessage").call(host, {});
    assert.deepEqual(calls, active ? ["convert", "generate"] : ["generate"]);
    assert.equal(sessionText.spansToText(sessionText.buildSpans(s)), "원문\n\n" + (active ? "converted" : "입력"));
    assert.deepEqual(host.translations.pendingReflections, { queued: { en: "a", ko: "b" } }, "대기분은 그대로 남는다");

    // 보기도 같은 판정 — 꺼져 있으면 저장된 보기가 번역이어도 원문으로 돌아온다.
    let renders = 0; const flushes: any[] = [];
    Object.assign(host, { closed: false, translationViewActive: true, updateViewToggleBtn: () => {}, renderMessages: () => { renders++; },
      flushPendingEdits: async (o: any) => { flushes.push(o); },
      resolveTranslationView: hostMethod("src/views/chat-session-view.ts", "resolveTranslationView") });
    await hostMethod("src/views/chat-session-view.ts", "syncTranslationView").call(host);
    assert.equal(host.translationViewActive, active);
    assert.equal(renders, active ? 0 : 1);
    assert.equal(flushes.length, active ? 0 : 1);
    if (!active) assert.equal(flushes[0].convert, false, "설정을 끈 순간에 AI 를 부르지 않는다");
    assert.equal(host.translations.displayMode, "translation");
  }
  const novelAppend = hostMethod("src/views/session-view.ts", "applyQuickReplyText");
  const chatSend = hostMethod("src/views/chat-session-view.ts", "sendMessage");
  for (const mode of ["novel", "chat"]) for (const rejected of [false, true]) for (const saved of [false, true]) {
    const s = fixture(mode), calls: string[] = [];
    const attachment = { kind: "image", path: "assets/p.png", mediaType: "image/png", caption: "그림" };
    const host: any = {
      session: s, sessionFile: "session.json", generation: null,
      inputDraft: "입력", inputEl: { value: "입력" }, pendingImages: [attachment],
      store: {
        ownsSessionWork: () => true,
        getSessionText: (s: StellaSession, leaf?: string) => sessionText.spansToText(sessionText.buildSpans(s, leaf)),
        getSessionSpans: (s: StellaSession, leaf?: string) => sessionText.buildSpans(s, leaf),
        appendSessionMessage: (session: StellaSession, c: AppendSessionMessage) => {
          calls.push("command");
          return rejected ? { ok: false, reason: "busy" } : appendSessionMessage(session, c);
        },
      },
      plugin: { extensions: { runUserText: () => { calls.push("user-hook"); } } },
      prepareChatGeneration: hostMethod("src/views/chat-session-view.ts", "prepareChatGeneration"),
      commitPending: async () => {}, flushPendingEdits: async () => {}, bidirectional: () => false,
      cancelAutoChain: () => {}, savePendingImages: async () => [attachment],
      autosizeInput: () => {}, clearPendingImages: () => { host.pendingImages = []; },
      persistSession: async () => { calls.push("save"); return saved; },
      renderMessages: () => {}, redrawBodyPreservingCaret: () => {}, updateToolbar: () => {},
      isGroupChat: () => false, chooseSpeakerForNext: () => undefined,
      runGeneration: async () => { calls.push("generate"); },
      handleContinue: async () => { calls.push("generate"); },
      flushPendingUserText: () => { calls.push("user-hook"); },
    };
    if (mode === "novel") await novelAppend.call(host, "입력", true);
    else await chatSend.call(host, {});
    assert.equal(s.meta.activeLeafId, rejected ? "root" : "host-node");
    assert.equal(calls.includes("save"), !rejected);
    assert.equal(calls.includes("generate"), !rejected && saved);
    if (rejected) {
      assert.equal(host.inputDraft, "입력");
      assert.equal(host.pendingImages.length, 1);
      assert.ok(!calls.includes("user-hook"));
    } else {
      assert.equal(sessionText.spansToText(sessionText.buildSpans(s)), "원문\n\n입력");
      if (mode === "chat") {
        assert.deepEqual(s.nodes["host-node"].attachments, [attachment]);
        assert.notEqual(s.nodes["host-node"].attachments![0], attachment);
        assert.equal(calls.includes("user-hook"), saved);
      }
    }
  }

  for (const rejected of [false, true]) {
    function editHost() {
      const s = fixture("novel");
      const calls: string[] = [];
      const sources = new SessionRangeSources();
      const read = (s: StellaSession, leaf?: string) => new SessionDocumentCache().read(s, 0, leaf);
      return {
        session: s, sessionFile: "s", generation: null, baselineText: "원문",
        source: sources.capture(s, read(s)),
        baselineSpans: sessionText.buildSpans(s), calls,
        store: { getSessionText: (s: StellaSession, leaf?: string) => sessionText.spansToText(sessionText.buildSpans(s, leaf)),
          resolveSessionRange: (s: StellaSession, source: any, from: number, to: number, expected: string) =>
            sources.resolve(s, source, from, to, expected, leaf => read(s, leaf)),
          getSessionSpans: (s: StellaSession, leaf?: string) => sessionText.buildSpans(s, leaf),
          applySessionEdit: (session: StellaSession, c: any) =>
          rejected ? { ok: false, reason: "busy" } : applySessionEdit(session, c) },
        commitPending: async (options: any) => { assert.equal(options.force, true); },
        translationFlushes: 0,
        flushTranslationEdits() { this.translationFlushes++; },
        flushPendingEdits: async () => {},
        persistSession: async () => { calls.push("save"); return true; },
        refreshDisplayBaseline: () => {}, renderBodySpans: () => {},
        preserveReadingPosition: (render: Function) => { calls.push("render"); render(); },
        renderMessages: () => { calls.push("render"); }, updateToolbar: () => {},
      };
    }
    for (const [file, method] of [["session-view.ts", "applyParagraphRegen"], ["chat-session-view.ts", "applyRangeReplace"]]) {
      const host = editHost();
      const result = await hostMethod("src/views/" + file, method).call(host, 0, 2, "원문", "새글", host.source);
      assert.equal(result, !rejected);
      assert.equal(sessionText.spansToText(sessionText.buildSpans(host.session)), rejected ? "원문" : "새글");
      assert.equal(host.calls.includes("save"), !rejected);
      assert.equal(host.calls.includes("render"), !rejected);
    }
    for (const [file, method] of [["session-view.ts", "applyParagraphRegen"], ["chat-session-view.ts", "applyRangeReplace"]]) {
      const host = editHost();
      assert.equal(applySessionEdit(host.session, { id: "prefix", kind: "user-edit",
        expectedLeafId: "root", expectedText: "원문", createdAt: 2,
        patches: [{ op: "replace", from: 0, to: 0, spans: [{ author: "user", text: "앞😀" }] }] }).ok, true);
      const result = await hostMethod("src/views/" + file, method).call(host, 0, 2, "원문", "새글", host.source);
      assert.equal(result, !rejected);
      assert.equal(sessionText.spansToText(sessionText.buildSpans(host.session)), rejected ? "앞😀원문" : "앞😀새글",
        "real native method maps old selection and preserves intervening edits even if UI baseline is old");
      for (const changed of ["overlap", "session", "forged"] as const) {
        const stale = editHost();
        let token: any = stale.source;
        if (changed === "overlap") applySessionEdit(stale.session, { id: "overlap", kind: "user-edit",
          expectedLeafId: "root", expectedText: "원문", createdAt: 2,
          patches: [{ op: "replace", from: 0, to: 2, spans: [{ author: "user", text: "원문" }] }] });
        if (changed === "session") stale.session = fixture("novel");
        if (changed === "forged") token = JSON.parse(JSON.stringify(token));
        const before = JSON.stringify(stale.session);
        assert.equal(await hostMethod("src/views/" + file, method).call(stale, 0, 2, "원문", "새글", token), false);
        assert.equal(JSON.stringify(stale.session), before);
        assert.deepEqual(stale.calls, [], "conflict neither persists nor redraws");
      }
    }
    const host: any = editHost();
    host.session.nodes.root.patches = [{ op: "append", spans: [{ author: "ai", text: "First\n\nSecond\n\nThird" }] }];
    host.baselineSpans = sessionText.buildSpans(host.session);
    host.baselineText = sessionText.spansToText(host.baselineSpans);
    host.translations = { schemaVersion: 1, paragraphs: {}, pendingDraft: "초고", pendingReflections: { second: { source: "Second", text: "둘" } } };
    host.savedDraft = "초고";
    host.store.applyTranslationCommand = (_f: string, doc: any, command: any, source: any) => {
      const prepared = translationCommands.prepareTranslationCommand(doc, command);
      if (!prepared.ok) return prepared;
      if (source) { const accepted = host.store.applySessionEdit(source.session, source.command); if (!accepted.ok) return accepted; }
      translationCommands.publishTranslationCommand(doc, prepared);
      return { ok: true, value: prepared.value };
    };
    host.pendingDraft = "초고"; host.pendingDraftEl = { textContent: "초고" };
    host.rangeCoversElement = (_r: unknown, el: any) => el.full;
    host.selectionOffsetsWithin = () => ({ start: 0, end: 1 });
    host.bidirectionalWriting = () => true;
    host.saveTranslationsSuppressed = async () => { host.calls.push("translations"); };
    host.updateViewToggleBtn = () => {};
    const blocks = [
      { hash: "first", offset: 0, source: "First", baseline: "첫글", el: { textContent: "첫글", full: false } },
      { hash: "second", offset: 7, source: "Second", baseline: "둘", el: { textContent: "둘", full: true } },
    ];
    for (const b of blocks as any[]) b.stamp = translationCommands.translationStamp(host.translations, b.hash);
    const before = JSON.stringify(host.translations);
    await hostMethod("src/views/session-view.ts", "performTranslationStructuralDelete").call(host, {}, blocks, true);
    assert.equal(host.translationFlushes, 1, "other paragraphs' translation edits are confirmed before the source changes");
    assert.equal(sessionText.spansToText(sessionText.buildSpans(host.session)), rejected ? host.baselineText : "First\n\nThird");
    assert.equal(host.pendingDraft, rejected ? "초고" : "고");
    assert.equal(blocks[0].baseline, rejected ? "첫글" : "글");
    if (rejected) {
      assert.equal(JSON.stringify(host.translations), before);
      assert.deepEqual(host.calls, []);
    } else {
      assert.ok(host.calls.includes("translations"));
      assert.ok(!host.translations.pendingReflections?.second);
    }
  }

  // Starting generation must not compact away authored nodes or external addon targets.
  for (const failFlush of [false, true]) {
    const s = fixture("novel");
    s.nodes.a = { id: "a", parent: "root", kind: "user-write", createdAt: 2,
      patches: [{ op: "append", spans: [{ author: "user", text: "첫" }] }] };
    s.nodes.b = { id: "b", parent: "a", kind: "user-write", createdAt: 3,
      patches: [{ op: "append", spans: [{ author: "user", text: "둘" }] }] };
    (s.nodes.a as any).future = { addon: "payload" };
    (s.nodes.b as any).attachments = [{ path: "assets/p.png" }];
    s.meta.activeLeafId = "b";
    const before = JSON.stringify(s), a = s.nodes.a, b = s.nodes.b;
    const events: string[] = [];
    const host: any = {
      session: s, sessionFile: "s", app: { workspace: {} }, plugin: {},
      store: { acquireSessionWork: () => ({ release: () => events.push("release") }) },
      updateToolbar: () => {},
      editable: true,
      setBodyEditable(value: boolean) { this.editable = value; },
      flushPendingEdits: async () => {
        assert.equal(host.editable, false, "body is locked before preparation can await");
        if (failFlush) throw new Error("flush");
      },
      bidirectionalWriting: () => false,
      flushPendingUserText: () => events.push("user"),
      runGeneration: async (parent: string) => {
        assert.equal(host.editable, false, "typing stays locked until the generation takes over");
        assert.equal(parent, "b");
        assert.equal(s.nodes.a, a); assert.equal(s.nodes.b, b);
        assert.equal(JSON.stringify(s), before);
        events.push("generate");
      },
    };
    await hostMethod("src/views/session-view.ts", "handleContinue").call(host);
    assert.equal(JSON.stringify(s), before);
    assert.equal(events.includes("generate"), !failFlush);
    assert.equal(events[events.length - 1], "release");
    assert.equal(host.preparing, false);
    assert.equal(host.editable, true, "preparation that ends without a live generation unlocks the body");
  }

  let mutateDuringAi = false;
  plugin.ai = { chat: async () => {
    events.push("ai");
    if (mutateDuringAi) (active.nodes.root.patches[0] as any).spans[0].text = "edited";
    return { text: "RAW", usage: { inputTokens: 8, outputTokens: 4 } };
  } };
  const { ProactiveService } = load("src/services/proactive-service.ts", deps);
  const service = new ProactiveService(plugin);
  active = fixture(); events = [];
  assert.equal((await service.send("session.json")).ok, true);
  assert.deepEqual(events, ["flush", "ai", "regex", "command", "save", "complete"]);
  assert.equal(active.nodes[active.meta.activeLeafId].proactive, true);
  assert.equal(active.meta.variables!.next, "yes");
  active = fixture(); mutateDuringAi = true; events = [];
  assert.equal((await service.send("session.json")).ok, false);
  assert.equal(active.meta.activeLeafId, "root");
  assert.equal(active.meta.variables!.previous, "yes");
  assert.ok(!events.includes("save")); assert.ok(!events.includes("complete"));
  mutateDuringAi = false; saveFails = true; active = fixture(); events = [];
  // 저장 실패도 throw 대신 결과 객체(예약 발화가 예외로 멈춰 1분마다 재요청하지 않게).
  const failedSave = await service.send("session.json");
  assert.equal(failedSave.ok, false);
  assert.match((failedSave as { error: string }).error, /disk/);
  assert.ok(!events.includes("complete"));
  assert.notEqual(active.meta.activeLeafId, "root", "failed save retains accepted in-memory message");
  console.log("session-message-command: atomic append, legacy fields, QR and proactive adapters passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

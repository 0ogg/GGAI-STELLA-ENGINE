import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { appendSessionMessage, type AppendSessionMessage } from "../src/session/message-command";
import type { StellaSession } from "../src/types/session";
import * as sessionText from "../src/util/session-text";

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
    "../views/session-host": { isSessionGenerating: () => false },
    "../util/idle-duration": { formatIdleEn: () => "" },
    "../util/build-session-context": { planSessionRequest: async () => ({
      profile: { id: "p", model: "m", name: "profile" }, payload: { kind: "chat", messages: [] },
      meta: { scenarioName: "Guide" }, updatedVariables: { next: "yes" }, output: { updatedTimingStates: {} },
    }) },
  };
  const qr = load("src/services/qr-runner.ts", deps, "\nexport { appendSessionMessage as testAppend };");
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
  await assert.rejects(service.send("session.json"), /disk/);
  assert.ok(!events.includes("complete"));
  assert.notEqual(active.meta.activeLeafId, "root", "failed save retains accepted in-memory message");
  console.log("session-message-command: atomic append, legacy fields, QR and proactive adapters passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

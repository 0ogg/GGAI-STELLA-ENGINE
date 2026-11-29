import assert from "node:assert/strict";
import { runSessionGeneration, type RunningGeneration, type SessionGenerationExecution } from "../src/session/generation-execution";
import { prepareSessionGeneration } from "../src/session/generation-preparation";
import { SessionGenerations } from "../src/session/generation";
import { SessionWorkCoordinator } from "../src/session/work-coordinator";
import type { StellaSession, SessionNode } from "../src/types/session";
import type { GenerationTransport, GenerationWirePayload } from "../src/session/generation-transport";
import { buildSpans, spansToText } from "../src/util/session-text";

async function exercise(options: {
  mode?: "novel" | "chat" | "headless";
  wire?: "text" | "chat";
  outcome?: "ok" | "blank" | "cancel" | "cancel-empty" | "partial-error" | "done-only" | "core-timeout";
  normalize?: boolean;
  regexBlank?: boolean;
  stop?: string;
  fail?: string;
  save?: boolean;
  rejectBegin?: boolean;
} = {}) {
  const mode = options.mode ?? "chat", wire = options.wire ?? "chat";
  const session = JSON.parse(JSON.stringify({
    schemaVersion: 1, unknown: { preserved: ["extension"] },
    meta: { id: "s", name: "s", rootId: "root", activeLeafId: "old", variables: { old: "yes" } },
    nodes: {
      root: { id: "root", parent: null, kind: "root", patches: [{ op: "append", spans: [{ author: "ai", text: "He opened the door." }] }], createdAt: 1 },
      old: { id: "old", parent: "root", kind: "ai-continue", patches: [{ op: "append", spans: [{ author: "ai", text: "Old variant." }] }], createdAt: 2, unknown: { attachment: "keep" } },
    },
  })) as StellaSession;
  const oldNode = JSON.stringify(session.nodes.old);
  const jobs = new SessionGenerations(), work = new SessionWorkCoordinator();
  const lease = work.acquire(session)!;
  const calls: string[] = [], updates: string[] = [];
  let current = true, state: RunningGeneration | undefined, released = 0;
  const failure = new Error(options.fail);
  const step = (name: string) => {
    calls.push(name);
    if (options.stop === name) current = false;
    if (options.fail === name) throw failure;
  };
  const parentText = spansToText(buildSpans(session, "root"));
  const anchor = mode === "novel" && wire === "chat" ? parentText : undefined;
  const sep = mode === "chat" ? "\n\n" : "";
  const content = options.outcome === "blank" || options.outcome === "cancel-empty"
    ? "" : (anchor ? anchor + " " : "") + "New answer.";
  const response = { text: content, usage: { inputTokens: 11, outputTokens: 5 }, stopReason: "stop", raw: { value: 1 } };
  const payload: GenerationWirePayload = wire === "text"
    ? { kind: "text", prompt: "exact prompt\n" }
    : { kind: "chat", messages: [{ role: "user", content: "exact message" }] };
  const params = { temperature: 0.7 };
  const ai: GenerationTransport = {
    isAvailable: () => true,
    generate: async request => {
      step("request");
      assert.equal(request.paramsOverride, params);
      assert.equal(request.prompt, wire === "text" ? (payload as { prompt: string }).prompt : "");
      assert.equal(request.signal, state!.abort.signal);
      return response;
    },
    chatStream: async function* (request) {
      step("request");
      assert.equal(request.messages, (payload as { messages: unknown }).messages);
      assert.equal(request.paramsOverride, params);
      assert.equal(request.signal, state!.abort.signal);
      try {
        if (options.outcome !== "done-only") {
          yield { type: "text-delta", delta: content };
          step("delta");
        }
        // 사용자 중단 = 우리가 중단 신호를 보낸 뒤 Core 가 cancelled 로 끝낸다.
        if (options.outcome === "cancel" || options.outcome === "cancel-empty") state!.abort.abort();
        if (options.outcome === "cancel" || options.outcome === "cancel-empty" || options.outcome === "partial-error" || options.outcome === "core-timeout") {
          throw Object.assign(new Error("transport"), { code: options.outcome === "partial-error" ? "provider" : "cancelled" });
        }
        yield { type: "done", response };
      } finally { step("iterator-close"); }
    },
  };
  let caught: unknown;
  try {
    await runSessionGeneration(async () => {
      const prepared = await prepareSessionGeneration({
        isCurrent: () => current,
        beforeGeneration: async () => step("qr"),
        captureDocument: () => ({ expectedLeafId: session.meta.activeLeafId, expectedParentText: parentText }),
        readContext: async () => step("context"),
        pickPreset: async () => step("preset"),
        plan: async () => { step("plan"); return payload; },
      });
      if (!prepared.ok) return;
      const node: SessionNode = { id: "new", parent: "root", kind: "ai-regen", createdAt: 3,
        patches: [{ op: "append", spans: [{ author: "ai", text: sep }] }],
        gen: { model: "m", profile: "p", tokensIn: 0, tokensOut: 0 } };
      const run: SessionGenerationExecution = {
        nodeId: node.id, ai,
        request: { payload: prepared.plan, paramsOverride: params, profileId: "p", label: "test" },
        canStart: () => current,
        isCurrent: () => current && state !== undefined && session.meta.activeLeafId === node.id,
        begin: () => {
          step("begin");
          return options.rejectBegin ? { ok: false, reason: "busy" } :
            jobs.begin(session, { ...prepared.snapshot, node, emptyResultTarget: mode === "novel" ? "parent" : undefined });
        },
        update: text => { updates.push(text); return jobs.update(session, node.id, sep + text); },
        finish: input => { step("finish"); return jobs.finish(session, node.id, input); },
        release: () => { released++; jobs.release(session, node.id); step("release"); },
        consumed: { variables: { next: "yes" }, timingStates: {} },
        responsePolicy: {
          anchor, parentText,
          transformTextResponse: options.normalize ? text => text.replace("New", "Normalized") : undefined,
        },
        normalizeOutput: options.normalize && wire === "chat" ? text => text.replace("New", "Normalized") : undefined,
        finalizeContinuation: anchor ? raw => jobs.finalizeContinuation(session, node.id, anchor, raw) : undefined,
        hasContent: text => text.trim().length > 0,
        trimIncomplete: false,
        applyRegex: async text => { step("regex"); return options.regexBlank ? "" : text.replace("New", "Final"); },
        onRejected: () => step("rejected"),
        onStarted: value => { state = value; step("started"); },
        onResponse: () => step("paint"),
        onError: (_error, aborted) => step(aborted ? "cancelled" : "error"),
        beforeOutput: () => step("before-output"),
        onSettled: () => { state = undefined; step("settled"); },
        completion: () => {
          const leaf = session.meta.activeLeafId;
          return {
            isCurrent: () => current && work.owns(session, lease) && session.meta.activeLeafId === leaf,
            save: async () => { step("save"); return options.save !== false; },
            beforeComplete: async () => step("title"),
            complete: async () => step("extensions"),
            afterComplete: () => step("chain"),
          };
        },
        onCompleted: () => step("completed"),
        onReleased: () => { state = undefined; step("ui-release"); },
      };
      return run;
    });
  } catch (error) { caught = error; }
  finally { lease.release(); }
  assert.equal(jobs.isActive(session), false);
  assert.ok(work.acquire(session), "workflow released even on failure");
  assert.equal(JSON.stringify(session.nodes.old), oldNode, "inactive branch payload remains byte-identical");
  assert.deepEqual((session as any).unknown, { preserved: ["extension"] });
  return { session, calls, updates, released, caught, failure };
}

async function main() {
  for (const mode of ["novel", "chat", "headless"] as const) for (const wire of ["text", "chat"] as const) {
    const result = await exercise({ mode, wire });
    assert.equal(result.caught, undefined);
    assert.equal(result.session.meta.activeLeafId, "new");
    assert.equal(result.session.nodes.new.gen!.tokensOut, 5);
    assert.equal(result.session.meta.variables!.next, "yes");
    assert.equal(result.released, 1);
    const order = result.calls.filter(x => !["paint", "delta", "iterator-close"].includes(x));
    assert.deepEqual(order, ["qr", "context", "preset", "plan", "begin", "started", "request",
      "before-output", "regex", "finish", "settled", "save", "title", "extensions", "chain", "completed", "release", "ui-release"]);
    assert.match(spansToText(buildSpans(result.session)), /Final answer\.$/);
    assert.equal((spansToText(buildSpans(result.session)).match(/He opened the door/g) ?? []).length, 1);
  }
  for (const mode of ["novel", "chat"] as const) {
    const blank = await exercise({ mode, outcome: "blank" });
    assert.equal(blank.session.nodes.new, undefined);
    assert.equal(blank.session.meta.activeLeafId, mode === "novel" ? "root" : "old");
    assert.equal(blank.session.meta.variables!.old, "yes");
    assert.ok(blank.calls.includes("save"));
    assert.ok(!blank.calls.includes("extensions"));
    const finalOnly = await exercise({ mode, outcome: "done-only" });
    assert.equal(finalOnly.caught, undefined);
    assert.match(spansToText(buildSpans(finalOnly.session)), /Final answer\.$/);
  }
  for (const outcome of ["cancel", "partial-error"] as const) {
    const result = await exercise({ outcome });
    assert.equal(result.caught, undefined);
    assert.ok(result.calls.includes("save"), "partial output must be saved");
    assert.equal(result.calls.includes("extensions"), outcome === "partial-error", "preserve legacy noncancelled partial-error policy");
    assert.match(spansToText(buildSpans(result.session)), /Final answer\.$/);
  }
  const failedSave = await exercise({ save: false });
  assert.ok(!failedSave.calls.includes("extensions"));
  assert.ok(failedSave.session.nodes.new, "save failure does not erase the in-memory result");
  const rejected = await exercise({ rejectBegin: true });
  assert.equal(rejected.released, 0);
  assert.ok(!rejected.calls.includes("request"));
  for (const wire of ["text", "chat"] as const) {
    const normalized = await exercise({ wire, normalize: true });
    assert.match(spansToText(buildSpans(normalized.session)), /Normalized answer\.$/);
    const erased = await exercise({ wire, regexBlank: true });
    assert.equal(erased.session.nodes.new, undefined, "regex-to-empty uses the normal rollback path");
    assert.ok(!erased.calls.includes("extensions"));
  }
  for (const mode of ["novel", "chat"] as const) {
    const cancelled = await exercise({ mode, outcome: "cancel-empty" });
    assert.equal(cancelled.session.nodes.new, undefined);
    assert.equal(cancelled.session.meta.activeLeafId, mode === "novel" ? "root" : "old");
    assert.ok(!cancelled.calls.includes("extensions"));
    // Core 자체 시간 초과(cancelled 코드, 우리 중단 신호 없음)는 사용자 중단이 아니라 실패로 알린다.
    const timeout = await exercise({ mode, outcome: "core-timeout" });
    assert.ok(timeout.calls.includes("error") && !timeout.calls.includes("cancelled"), "Core timeout is reported as a failure");
    const partial = await exercise({ mode, outcome: "cancel" });
    assert.match(spansToText(buildSpans(partial.session)), /Final answer\.$/);
    assert.ok(!partial.calls.includes("extensions"));
  }
  for (const fail of ["qr", "context", "preset", "plan", "started", "regex", "finish", "settled", "save", "title", "extensions", "release"]) {
    const result = await exercise({ fail });
    assert.equal(result.caught, result.failure, fail);
    assert.equal(result.released, ["qr", "context", "preset", "plan"].includes(fail) ? 0 : 1, fail);
    if (fail !== "release") assert.ok(!result.calls.includes("chain"), fail);
    else assert.ok(result.calls.includes("ui-release"), "UI cleanup still runs if release throws");
  }
  for (const stop of ["preset", "delta", "regex", "save", "title", "extensions"]) {
    const result = await exercise({ stop });
    assert.equal(result.caught, undefined);
    assert.ok(!result.calls.includes("chain"), stop);
    assert.equal(result.released, stop === "preset" ? 0 : 1);
  }
  console.log("session-generation-execution: native/headless, full sequence, compatibility and failure integration passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

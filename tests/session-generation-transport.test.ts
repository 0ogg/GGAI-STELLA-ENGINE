import assert from "node:assert/strict";
import { streamSessionGeneration, type GenerationTransport, type GenerationWirePayload } from "../src/session/generation-transport";
import type { ChatResponse, ChatStreamEvent } from "../src/services/ai-service";

const response: ChatResponse = { text: "응답", stopReason: "stop", usage: { inputTokens: 11, outputTokens: 7 }, raw: { keep: true } };
async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of source) items.push(item);
  return items;
}
async function main() {
  const calls: unknown[] = [];
  let closed = 0;
  let events: ChatStreamEvent[] = [{ type: "text-delta", delta: "응" }, { type: "done", response }];
  const ai: GenerationTransport = {
    isAvailable: () => true,
    generate: async request => { calls.push(request); return response; },
    chatStream: async function* (request) {
      calls.push(request);
      try { yield* events; } finally { closed++; }
    },
  };
  const signal = new AbortController().signal;
  const paramsOverride = { maxTokens: 123, temperature: 0.5, stop: ["END"], nested: { unchanged: true } };
  const base = { profileId: "profile", signal, label: "이어쓰기", paramsOverride, isCurrent: () => true };
  const text: GenerationWirePayload = { kind: "text", prompt: "원문\n\n{{literal}}\r\n" };
  const result = await collect(streamSessionGeneration(ai, { ...base, payload: text }));
  assert.deepEqual(result, [{ type: "text-response", response }]);
  assert.deepEqual(calls.pop(), { profileId: base.profileId, signal, label: base.label, paramsOverride, prompt: text.prompt });

  const chat: GenerationWirePayload & { anchor: string } = { kind: "chat", anchor: "앵커", messages: [
    { role: "user", content: [{ type: "text", text: "그림 그대로" }, { type: "image", source: { kind: "base64", mediaType: "image/png", data: "test-fixture" } }] },
  ] };
  const snapshot = JSON.stringify(chat);
  assert.deepEqual(await collect(streamSessionGeneration(ai, { ...base, payload: chat })), events);
  const request = calls.pop() as { messages: unknown; paramsOverride: unknown; signal: unknown };
  assert.equal(request.messages, chat.messages, "no message rebuilding or image stripping");
  assert.equal(request.paramsOverride, paramsOverride);
  assert.equal(request.signal, signal);
  assert.equal(JSON.stringify(chat), snapshot);
  assert.equal(closed, 1);

  events = [{ type: "text-delta", delta: "부분" }, { type: "error", error: { message: "취소", code: "cancelled" } }];
  const received: unknown[] = [];
  await assert.rejects(async () => {
    for await (const event of streamSessionGeneration(ai, { ...base, payload: chat })) received.push(event);
  }, (err: any) => err.code === "cancelled" && err.message === "취소");
  assert.deepEqual(received, [events[0]], "partial output precedes the original cancellation error");
  assert.equal(closed, 2);
  const failure = new Error("transport failure");
  await assert.rejects(collect(streamSessionGeneration({ ...ai, generate: async () => { throw failure; } }, { ...base, payload: text })), err => err === failure);

  calls.length = 0;
  assert.deepEqual(await collect(streamSessionGeneration(ai, { ...base, payload: text, isCurrent: () => false })), []);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(collect(streamSessionGeneration(ai, { ...base, payload: chat, signal: aborted.signal })), (err: any) => err.code === "cancelled");
  await assert.rejects(collect(streamSessionGeneration({ ...ai, isAvailable: () => false }, { ...base, payload: text })), /GGAI Core/);
  assert.equal(calls.length, 0, "stale, cancelled, or unavailable requests do not dispatch");

  let current = true;
  let resolve!: (response: ChatResponse) => void;
  const pending = new Promise<ChatResponse>(r => { resolve = r; });
  const late = collect(streamSessionGeneration({ ...ai, generate: () => pending }, { ...base, payload: text, isCurrent: () => current }));
  current = false; resolve(response);
  assert.deepEqual(await late, [], "late text response cannot reach another job");
  current = true;
  events = [{ type: "text-delta", delta: "첫 조각" }, { type: "done", response }];
  const before = closed;
  for await (const event of streamSessionGeneration(ai, { ...base, payload: chat, isCurrent: () => current })) {
    assert.equal(event.type, "text-delta");
    current = false;
  }
  assert.equal(closed, before + 1, "stale stream closes its source iterator");
  for await (const event of streamSessionGeneration(ai, { ...base, payload: chat })) { break; }
  assert.equal(closed, before + 2, "consumer break also closes source");
  console.log("session-generation-transport: exact payload, images, usage, errors, cancellation and teardown passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

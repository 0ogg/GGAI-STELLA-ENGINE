import assert from "node:assert/strict";
import { SessionPresentationRegistry } from "../src/session/presentation-registry";
import type { SessionMeta } from "../src/types/session";

const registry = new SessionPresentationRegistry();
registry.register({ id: "stella:novel", viewType: "novel", interactionModes: ["novel", "textgame"] });
registry.register({ id: "stella:chat", viewType: "chat", interactionModes: ["chat"] });
const meta = { mode: "novel" } as SessionMeta;
assert.equal(registry.resolve(undefined), "novel");
assert.equal(registry.resolve(meta), "novel");
assert.equal(registry.resolve({ ...meta, mode: "chat" }), "chat");
assert.equal(registry.resolve({ ...meta, mode: "textgame" }), "novel");
// 없어진 집필 프로 화면을 고른 채 남은 세션 — 소설 화면으로 열리고 저장된 선택은 그대로다.
const retired = { ...meta, presentation: { viewId: "stella:pro" } };
const retiredBefore = JSON.stringify(retired);
assert.equal(registry.resolve(retired), "novel");
assert.equal(registry.resolve({ ...retired, mode: "textgame" }), "novel");
assert.equal(JSON.stringify(retired), retiredBefore);
const chosen = { ...meta, presentation: { viewId: "extension:timeline" } };
const before = JSON.stringify(chosen);
assert.equal(registry.resolve(chosen), "novel");
const unregister = registry.register({ id: "extension:timeline", viewType: "timeline" });
assert.equal(registry.resolve(chosen), "timeline");
assert.equal(registry.resolve({ ...chosen, mode: "chat" }), "timeline");
assert.throws(() => registry.register({ id: "extension:timeline", viewType: "other" }));
assert.throws(() => registry.register({ id: "extension:other", viewType: "timeline" }));
unregister();
unregister();
assert.equal(registry.resolve(chosen), "novel");
assert.equal(JSON.stringify(chosen), before, "missing extension never rewrites stored choice or interaction policy");
assert.equal(registry.resolve({ ...meta, presentation: { viewId: "stella:chat" } }), "novel",
  "legacy native renderers remain capability-gated until generation moves out of views");
console.log("session-presentation: legacy routing, extension removal, policy isolation passed");

import assert from "node:assert/strict";
import { applySessionEdit, type SessionEditCommand } from "../src/session/edit-command";
import type { StellaSession } from "../src/types/session";
import { buildSpans, spansToText } from "../src/util/session-text";
import { buildChatMessages } from "../src/util/chat-messages";

function fixture(): StellaSession {
  return JSON.parse(JSON.stringify({
    schemaVersion: 1, unknownExtension: { future: [1, 2, 3] },
    meta: { id: "s", name: "test", scenarioId: "c", mode: "chat", createdAt: 1,
      modifiedAt: 1, lastPlayedAt: 1, favorite: false, rootId: "root", activeLeafId: "root",
      futureSetting: { enabled: true } },
    nodes: {
      root: { id: "root", parent: null, kind: "root", createdAt: 1,
        patches: [{ op: "append", spans: [{ author: "ai", text: "안녕 🌌" }] }],
        attachments: [{ kind: "future-media", payload: { path: "assets/a" } }] },
      alternate: { id: "alternate", parent: "root", kind: "ai-regen", createdAt: 2,
        patches: [{ op: "append", spans: [{ author: "ai", text: "다른 가지" }] }] },
    },
  }));
}
function command(overrides: Partial<SessionEditCommand> = {}): SessionEditCommand {
  return { id: "edit", expectedLeafId: "root", expectedText: "안녕 🌌", kind: "user-edit",
    patches: [{ op: "replace", from: 0, to: 2, spans: [{ author: "user", text: "반가워" }] }],
    createdAt: 3, ...overrides };
}

const session = fixture();
const original = JSON.parse(JSON.stringify(session));
const identities = [session.meta, session.nodes, session.nodes.root];
const edit = command();
assert.equal(applySessionEdit(session, edit).ok, true);
assert.equal(spansToText(buildSpans(session)), "반가워 🌌");
assert.equal(buildChatMessages(session)[0].role, "assistant");
assert.equal(buildChatMessages(session)[0].nodeId, "root");
assert.equal(session.meta, identities[0]);
assert.equal(session.nodes, identities[1]);
assert.equal(session.nodes.root, identities[2]);
edit.patches.length = 0;
assert.equal(session.nodes.edit.patches.length, 1, "caller cannot mutate accepted patches");
const roundtrip = JSON.parse(JSON.stringify(session));
delete roundtrip.nodes.edit;
roundtrip.meta.activeLeafId = "root";
assert.deepEqual(roundtrip, original, "unknown data and inactive branches survive exactly");

for (const bad of [
  command({ expectedText: "stale" }), command({ expectedLeafId: "alternate" }),
  command({ id: "root" }), command({ patches: [] }),
  command({ patches: [{ op: "delete", from: -1, to: 1 }] }),
  command({ patches: [{ op: "delete", from: 1, to: 99 }] }),
  command({ patches: [{ op: "delete", from: 1.5, to: 2 }] }),
  command({ patches: [{ op: "append", spans: [{ author: "user", text: "valid" }] },
    { op: "delete", from: 0, to: 999 }] }),
]) {
  const untouched = fixture();
  const before = JSON.stringify(untouched);
  assert.equal(applySessionEdit(untouched, bad).ok, false);
  assert.equal(JSON.stringify(untouched), before, "rejection must be atomic");
}
const novel = fixture();
novel.meta.mode = "novel";
assert.equal(applySessionEdit(novel, command()).ok, true);
assert.equal(spansToText(buildSpans(novel)), spansToText(buildSpans(session)));
const corrupt = fixture();
corrupt.nodes.root.parent = "missing";
assert.equal(applySessionEdit(corrupt, command({ expectedText: "" })).ok, false);
const replay = fixture();
assert.equal(applySessionEdit(replay, command()).ok, true);
assert.equal(applySessionEdit(replay, command()).ok, false);
console.log("session-edit-command: compatibility, atomic rejection, ownership, modes passed");

// 대체 첫 메시지(alternate greeting)는 parent=null 형제 루트다 — 그 위에서도 편집·메시지 추가가 된다.
{
  const alt = fixture();
  alt.nodes.greeting2 = { id: "greeting2", parent: null, kind: "root", createdAt: 5,
    patches: [{ op: "append", spans: [{ author: "ai", text: "두 번째 인사" }] }] };
  alt.meta.activeLeafId = "greeting2";
  const edited = applySessionEdit(alt, command({ expectedLeafId: "greeting2", expectedText: "두 번째 인사",
    patches: [{ op: "replace", from: 0, to: 2, spans: [{ author: "user", text: "셋" }] }] }));
  assert.equal(edited.ok, true, "edit on an alternate first message");
  assert.equal(spansToText(buildSpans(alt)), "셋번째 인사");
  assert.equal(alt.meta.rootId, "root", "session identity root is unchanged");
}

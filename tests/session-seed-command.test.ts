import assert from "node:assert/strict";
import { seedSessionTail } from "../src/session/seed-command";
import { createBlankSession, buildEpisodeTailNodes, buildChatEpisodeTailNodes } from "../src/util/new-session";
import { buildSpans, spansToText } from "../src/util/session-text";
import { buildChatMessages } from "../src/util/chat-messages";

for (const mode of ["novel", "chat"] as const) {
  const session = createBlankSession("next", "scenario", "", undefined, mode);
  const root = session.nodes[session.meta.rootId], nodes = session.nodes, meta = session.meta;
  (root as any).future = { preserved: true };
  const built = mode === "chat"
    ? buildChatEpisodeTailNodes(root.id, [{ role: "user", text: "질문" }, { role: "assistant", text: "대답" }], 100)
    : buildEpisodeTailNodes(root.id, "긴 본문\n".repeat(5000), 100);
  (built.nodes[built.leafId] as any).future = { media: ["opaque"] };
  assert.equal(seedSessionTail(session, { expectedRootId: root.id, ...built }).ok, true);
  assert.equal(session.nodes, nodes); assert.equal(session.meta, meta);
  assert.equal(session.nodes[root.id], root);
  assert.equal(session.meta.activeLeafId, built.leafId);
  (built.nodes[built.leafId] as any).future.media.push("caller");
  assert.deepEqual((session.nodes[built.leafId] as any).future, { media: ["opaque"] });
  if (mode === "chat") {
    assert.deepEqual(buildChatMessages(session).map(m => [m.role, m.text.trim()]), [["user", "질문"], ["assistant", "대답"]]);
  } else assert.equal(spansToText(buildSpans(session)), "긴 본문\n".repeat(5000));
  const before = JSON.stringify(session);
  assert.equal(seedSessionTail(session, { expectedRootId: root.id, ...built }).ok, false);
  assert.equal(JSON.stringify(session), before);
}
for (const defect of ["missing-parent", "cycle", "root-collision", "bad-leaf", "extra-node", "id-mismatch", "nonempty-root", "bad-span"]) {
  const session = createBlankSession("next", "scenario");
  const root = session.meta.rootId;
  const built = buildEpisodeTailNodes(root, "tail", 2);
  const node = built.nodes[built.leafId];
  if (defect === "missing-parent") node.parent = "missing";
  if (defect === "cycle") node.parent = node.id;
  if (defect === "root-collision") built.nodes[root] = { ...node, id: root };
  if (defect === "bad-leaf") built.leafId = root;
  if (defect === "extra-node") built.nodes.orphan = { ...node, id: "orphan" };
  if (defect === "id-mismatch") node.id = "wrong";
  if (defect === "bad-span") (node.patches[0] as any).spans[0].author = "user";
  if (defect === "nonempty-root") session.nodes[root].patches = [{ op: "append", spans: [{ author: "ai", text: "existing" }] }];
  const before = JSON.stringify(session);
  assert.equal(seedSessionTail(session, { expectedRootId: root, ...built }).ok, false, defect);
  assert.equal(JSON.stringify(session), before, defect + " must not partially insert");
}
const empty = createBlankSession("next", "scenario");
assert.equal(seedSessionTail(empty, { expectedRootId: empty.meta.rootId, nodes: {}, leafId: empty.meta.rootId }).ok, true);
console.log("session-seed-command: native builders, long tails, roles, ownership and atomic rejection passed");

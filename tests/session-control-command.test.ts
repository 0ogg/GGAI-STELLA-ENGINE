import assert from "node:assert/strict";
import { patchSessionControls, setSessionNodeFavorite } from "../src/session/control-command";
import { createBlankSession } from "../src/util/new-session";
import { SessionNavigation } from "../src/session/navigation";
import { appendSessionMessage } from "../src/session/message-command";

const session = createBlankSession("s", "scenario");
const root = session.nodes[session.meta.rootId], meta = session.meta;
(session.meta as any).future = { keep: true };
const history = new SessionNavigation();
appendSessionMessage(session, { expectedLeafId: root.id, expectedText: "",
  node: { id: "child", parent: root.id, kind: "user-write", createdAt: 1,
    patches: [{ op: "append", spans: [{ author: "user", text: "text" }] }] } });
history.apply(session, { expectedLeafId: "child", action: "undo" });
const controls: any = {
  translation: { enabled: true, auto: true, future: { nested: [1] } },
  illustration: { enabled: true, auto: false },
  proactive: { enabled: true, realtime: true, future: "keep" }, autoTitleGenerated: true,
};
patchSessionControls(session, controls);
assert.equal(session.meta, meta); assert.equal(session.nodes[root.id], root);
assert.equal(session.meta.activeLeafId, root.id);
assert.deepEqual(history.redoCandidates(session), ["child"]);
controls.translation.future.nested.push(2);
assert.deepEqual((session.meta.translation as any).future.nested, [1]);
assert.deepEqual((session.meta as any).future, { keep: true });
assert.equal(session.meta.autoTitleGenerated, true);
assert.equal(setSessionNodeFavorite(session, root.id, true), true);
assert.equal(root.favorite, true);
assert.equal(setSessionNodeFavorite(session, "missing", true), false);
assert.deepEqual(history.redoCandidates(session), ["child"]);
const before = JSON.stringify(session);
assert.throws(() => patchSessionControls(session, { activeLeafId: "other", autoTitleGenerated: false } as any));
assert.equal(JSON.stringify(session), before);
const circular: any = {}; circular.self = circular;
assert.throws(() => patchSessionControls(session, { proactive: circular }));
assert.equal(JSON.stringify(session), before);
console.log("session-control-command: detached settings, legacy payloads, node identity and undo preservation passed");

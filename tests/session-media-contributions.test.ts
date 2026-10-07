import assert from "node:assert/strict";
import fs from "node:fs";
import { createBlankSession, planChatEpisodeTail } from "../src/util/new-session";
import { buildSpans, spansToText } from "../src/util/session-text";
import { seedSessionTail } from "../src/session/seed-command";
import { buildMediaEpisodeTail, planEpisodeMedia } from "../src/session/episode-media";
import { nodeImageAttachments, sessionAttachmentContributions, appendNovelAttachmentContext, latestPromptAttachments, safeRelativeAssetPath } from "../src/session/media-contributions";
import { getActiveTranslation, paragraphKey } from "../src/util/translate-paragraphs";
import { getActiveIllustration } from "../src/util/illustrations";
import type { AddonDocument } from "../src/session/addons";

const source = createBlankSession("story", "scenario", "First\n", undefined, "chat");
const root = source.meta.rootId;
source.nodes.user = { id: "user", parent: root, kind: "user-write", createdAt: 1, speaker: "speaker",
  patches: [{ op: "append", spans: [{ author: "user", text: "\nLook" }] }], attachments: [
    { id: "image", kind: "image", path: "assets/photo.png", caption: "saved caption", mediaType: "image/png", createdAt: 1 },
  ] };
(source.nodes.user as any).future = { payload: [1, 2] };
source.nodes.answer = { id: "answer", parent: "user", kind: "ai-continue", createdAt: 2,
  patches: [{ op: "append", spans: [{ author: "ai", text: "\n\nAnswer" }] }] };
source.nodes.other = { ...source.nodes.user, id: "other", parent: root };
source.meta.activeLeafId = "answer";
const saved = JSON.stringify(source);
assert.equal(nodeImageAttachments(source, "user").length, 1);
assert.equal(sessionAttachmentContributions(source).length, 1, "inactive branches never contribute");
assert.equal(sessionAttachmentContributions(source, "answer", new Set(["user"])).length, 0);
assert.equal(latestPromptAttachments(source, "answer", false, new Set()).length, 0);
assert.equal(latestPromptAttachments(source, "answer", true, new Set()).length, 1);
assert.equal(latestPromptAttachments(source, "answer", true, new Set(["user"])).length, 0);
assert.equal(latestPromptAttachments(source, "answer", true, new Set(["answer"])).length, 1, "tail exclusion precedes hidden filtering");
assert.equal(appendNovelAttachmentContext("body", source, "answer", new Set(["user"]), "guidance"), "body");
assert.match(appendNovelAttachmentContext("body", source, "answer", new Set(), "guidance"), /saved caption/);
assert.ok(appendNovelAttachmentContext("body", source, "answer", new Set(), "guidance").endsWith("body"));
for (const bad of ["../secret", "/absolute", "C:/x", "https://x", "a\\b", "a/../b", "a//b", "a\u0000b"]) assert.equal(safeRelativeAssetPath(bad), false, bad);
assert.equal(safeRelativeAssetPath("assets/한글.png"), true);

const key = paragraphKey("Look", "First");
const tr: any = { schemaVersion: 1, future: { preserved: true }, proDraft: "stay in source", pendingReflections: { [key]: { ko: "draft", en: "Look" } }, paragraphs: {
  [key]: { source: "Look", activeVariantId: "v", variants: { v: { id: "v", kind: "user-edit", text: "봐", sourceHash: key }, old: { id: "old", text: "보세요", sourceHash: key } } },
} };
assert.equal(getActiveTranslation(tr, key, "changed"), null);
assert.equal(getActiveTranslation(tr, key, "Look")?.text, "봐");
const illustrations: any = { schemaVersion: 1, future: true, nodes: { user: { activeVariantId: "v", variants: {
  v: { id: "v", path: "assets/picture.png", sourceNodeId: "user", custom: 4 }, old: { id: "old", path: "assets/old.png", sourceNodeId: "user" },
} } } };
assert.ok(getActiveIllustration(illustrations, "user"));
assert.equal(getActiveIllustration({ ...illustrations, nodes: { other: illustrations.nodes.user } }, "other"), null);
const docs: Record<string, AddonDocument> = Object.fromEntries(Object.entries({
  "translations.json": tr, "illustrations.json": illustrations,
  "notes.json": { schemaVersion: 1, future: 1, notes: [{ id: "note", nodeId: "user", body: "note", extra: true }, { id: "off", nodeId: "other", body: "other" }] },
  "node-meta.json": { schemaVersion: 1, nodes: { user: { hidden: true, speakerName: "Anonymous", custom: 5 } } },
}).map(([name, value]) => [name, { status: "loaded", source: "memory", value }]));
const oldDocs = JSON.stringify(docs);
const target = createBlankSession("next", "scenario", "");
const built = buildMediaEpisodeTail(source, target.meta.rootId, { tail: "Look\n\nAnswer" }, 10);
assert.equal(seedSessionTail(target, { expectedRootId: target.meta.rootId, ...built }).ok, true);
assert.equal(spansToText(buildSpans(target)), "Look\n\nAnswer");
const transferred = target.nodes[built.nodeMap.user];
assert.equal(transferred.speaker, "speaker");
assert.deepEqual((transferred as any).future, { payload: [1, 2] });
assert.notEqual(transferred.attachments, source.nodes.user.attachments);
const plan = planEpisodeMedia(source, target, built.nodeMap, docs);
assert.deepEqual(new Set(plan.assets), new Set(["assets/photo.png", "assets/picture.png", "assets/old.png"]));
const copied: any = plan.files;
const newKey = paragraphKey("Look", "");
assert.equal(copied["translations.json"].paragraphs[newKey].variants.old.sourceHash, newKey);
assert.equal(copied["translations.json"].proDraft, undefined);
assert.equal(copied["translations.json"].paragraphs[newKey].variants.v.kind, "authored", "copied user text must not auto-reflect into the next episode");
assert.deepEqual(copied["translations.json"].future, { preserved: true });
assert.equal(copied["illustrations.json"].nodes[built.nodeMap.user].variants.v.sourceNodeId, built.nodeMap.user);
assert.equal(copied["illustrations.json"].nodes[built.nodeMap.user].variants.v.custom, 4);
assert.equal(copied["node-meta.json"].nodes[built.nodeMap.user].hidden, true);
assert.equal(copied["notes.json"].notes.length, 1);
assert.equal(copied["notes.json"].notes[0].extra, true);
assert.equal(JSON.stringify(source), saved); assert.equal(JSON.stringify(docs), oldDocs);
assert.throws(() => planEpisodeMedia(source, target, built.nodeMap, { "notes.json": { status: "error", message: "bad" } }));
assert.throws(() => planEpisodeMedia(source, target, built.nodeMap, { "notes.json": { status: "loaded", source: "disk", value: { schemaVersion: 99 } } }));
assert.throws(() => buildMediaEpisodeTail(source, target.meta.rootId, { tail: "no longer the same tail" }, 1));
const chat = planChatEpisodeTail(source, 2);
const chatBuilt = buildMediaEpisodeTail(source, "next-root", { messages: chat.messages }, 4);
assert.equal(chatBuilt.nodes[chatBuilt.nodeMap.user].speaker, "speaker");
assert.equal(chatBuilt.nodes[chatBuilt.nodeMap.user].kind, "user-write");

const planner = fs.readFileSync("src/util/build-session-context.ts", "utf8");
assert.match(planner, /appendNovelAttachmentContext\(/); assert.match(planner, /latestPromptAttachments\(/);
for (const name of ["session-view", "chat-session-view"]) {
  const view = fs.readFileSync(`src/views/${name}.ts`, "utf8");
  assert.match(view, /createSessionImageWidget/); assert.match(view, /getSessionAssetResource/);
  assert.match(view, /resolveCharacterAssetResource/);
}
console.log("session-media-contributions: shared payload policies, prompts, branch/hidden scope, transfer and provenance passed");

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createBlankSession } from "../src/util/new-session";
import { SessionDocumentCache } from "../src/session/document-cache";
import { selectPromptSummaries } from "../src/session/summary-contribution";
import * as gates from "../src/util/extension-gates";
import * as compose from "../src/util/summarize-session";
import type { SessionSummaries } from "../src/types/summary";

async function main() {
  const session = createBlankSession("summary", "scenario", "Original");
  const root = session.meta.rootId;
  session.nodes.append = { id: "append", parent: root, kind: "user-write", createdAt: 1,
    patches: [{ op: "append", spans: [{ author: "user", text: " More" }] }] };
  session.nodes.edit = { id: "edit", parent: "append", kind: "user-edit", createdAt: 2,
    patches: [{ op: "replace", from: 0, to: 8, spans: [{ author: "user", text: "Changed!" }] }] };
  session.meta.activeLeafId = "edit";
  const summaries: SessionSummaries = { schemaVersion: 1, anchors: {
    [root]: { nodeId: root, events: "old event", state: "old state", createdAt: 1, updatedAt: 1 },
    append: { nodeId: "append", fromNodeId: root, events: "new event", state: "new state", createdAt: 2, updatedAt: 2 },
  }, compactions: { [root]: { throughNodeId: root, events: "compact event", state: "compact state", createdAt: 1, updatedAt: 1 } } };
  (summaries as any).future = { keep: true };
  const before = JSON.stringify({ session, summaries });
  const cache = new SessionDocumentCache();
  const read = (leaf: string) => cache.read(session, 1, leaf);
  // 요약한 구간 앞부분을 나중에 고쳐도(오타 수정) 요약은 활성 분기 위에 있으므로 계속 보낸다.
  const edited = selectPromptSummaries(session, summaries, "edit", read);
  assert.equal(Object.keys(edited.anchors).length, 2, "an edit inside the summarized prefix must not drop the plot summary");
  assert.equal(Object.keys(edited.compactions ?? {}).length, 1);
  const prior = selectPromptSummaries(session, summaries, "append", read);
  assert.equal(Object.keys(prior.anchors).length, 2, "requested ancestor, not UI leaf, controls applicability");
  assert.deepEqual(compose.composeSummaryParts(session, prior, "append"), compose.composeSummaryParts(session, summaries, "append"));
  assert.equal(selectPromptSummaries(session, summaries, root, read).anchors.append, undefined);
  assert.deepEqual(selectPromptSummaries(session, { ...summaries, schemaVersion: 99 } as any, root, read).anchors, {});
  const malformed = { schemaVersion: 1, anchors: { [root]: { events: 3, state: null } } } as any;
  assert.deepEqual(selectPromptSummaries(session, malformed, root, read).anchors, {});
  assert.equal(JSON.stringify({ session, summaries }), before, "filtering never removes saved summaries or changes selection");
  // Projection must not enumerate attachments/unknown data on every other branch.
  Object.defineProperty(session.nodes.append, "attachments", { get() { throw new Error("unrelated attachment read"); }, configurable: true });
  selectPromptSummaries(session, summaries, root, read);

  const exports: any = {};
  const deps: Record<string, unknown> = {
    "obsidian": { Notice: class {} },
    "../views/detail/panels/summary-panel": { createSummarySettingsPanel: () => ({}) },
    "../util/summarize-session": compose,
    "../util/extension-gates": gates,
    "../session/summary-contribution": { selectPromptSummaries },
  };
  const code = ts.transpileModule(fs.readFileSync("src/extensions/summary-extension.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(code, { exports, require: (id: string) => {
    if (!(id in deps)) throw new Error(id);
    return deps[id];
  } });
  let extension: any, reads = 0;
  let on = false;
  const plugin = { isExtensionEnabled: () => on, extensions: { register: (ext: any) => { extension = ext; return () => {}; } },
    registerSettingsPanel: () => () => {}, store: {
      getSessionSummaries: async () => { reads++; return summaries; }, getSessionDocument: (_: unknown, leaf: string) => read(leaf),
    } };
  exports.registerSummaryExtension(plugin);
  const input: any = { plugin, session, sessionFile: "session.json", leafId: "append", settings: { summarize: { enabled: true } },
    bodyText: read("append").text, hiddenNodeIds: new Set(), visibleBodyChars: 999, dryRun: false };
  assert.equal((await extension.contributeContext(input)).length, 0);
  assert.equal(await extension.reviseContext(input), null);
  assert.equal(reads, 0, "disabled summary never reads media");
  on = true;
  input.settings.summarize = { enabled: false, splitPlacement: true, skipVisibleBody: true };
  const live = await extension.contributeContext(input);
  assert.equal(live.length, 2); assert.equal(live[0].position, "after_char");
  assert.equal(JSON.stringify(live), JSON.stringify(await extension.contributeContext({ ...input, dryRun: true })), "preview and generation use identical contributions");
  const revised = await extension.reviseContext(input);
  assert.ok(revised); assert.ok(revised[0].text.includes("compact event"));
  assert.ok(!revised[0].text.includes("new event")); assert.ok(revised[1].text.includes("new state"));
  assert.equal((await extension.contributeContext({ ...input, leafId: "edit" })).length, 2, "an edited prefix keeps sending its summary");
  input.settings.summarize.splitPlacement = false;
  assert.equal((await extension.contributeContext(input)).length, 1);
  assert.equal(session.meta.activeLeafId, "edit");
  console.log("session-summary-contribution tests passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

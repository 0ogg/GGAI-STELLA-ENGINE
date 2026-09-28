import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as messages from "../src/util/chat-messages";
import * as worldInfo from "../src/export/to-sillytavern-worldinfo";
import { defaultLorebookMeta, defaultLorebookEntry } from "../src/types/lorebook";

function load(file: string, modules: Record<string, unknown> = {}): any {
  const exports = {};
  const output = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(output, { exports, require: (key: string) => {
    if (!(key in modules)) throw new Error(`Unexpected dependency: ${key}`);
    return modules[key];
  } });
  return exports;
}
const adapter = load("src/services/qr-data.ts", {
  "../util/chat-messages": messages,
  "../export/to-sillytavern-worldinfo": worldInfo,
  "../util/resolve-active-lorebooks": load("src/util/resolve-active-lorebooks.ts"),
});
async function main() {
  const book = { meta: defaultLorebookMeta("sillytavern", "Shared", "book"), entries: [{ ...defaultLorebookEntry("sillytavern"), uid: "9", content: "lore" }] };
  const scenario = { data: { name: "Guide", description: "Description", extensions: { stella: { id: "char", defaultLorebookId: "book" } } } };
  const session = { meta: { scenarioId: "char", groupId: "group", rootId: "a", activeLeafId: "b", mode: "chat" }, nodes: {
    a: { id: "a", parent: null, kind: "root", patches: [{ op: "append", spans: [{ author: "ai", text: "Hello" }] }], createdAt: 1 },
    b: { id: "b", parent: "a", kind: "user-write", patches: [{ op: "append", spans: [{ author: "user", text: "\n\nAnswer" }] }], createdAt: 2 },
    c: { id: "c", parent: "a", kind: "user-write", patches: [{ op: "append", spans: [{ author: "user", text: "\n\nOther branch" }] }], createdAt: 3 },
  } };
  const group = { id: "group", name: "Party", members: [{ scenarioId: "char", muted: true }] };
  let flushes = 0;
  const plugin = { flushSessionEdits: async () => { flushes++; }, resolveActiveUserProfile: async () => ({ profile: { name: "Player" } }), store: {
    getSession: async () => session, getScenarios: async () => [{ scenario }],
    getGroups: async () => [{ group }], getGroupById: async () => ({ group }),
    getSessionNodeMeta: async () => ({ nodes: { a: { hidden: true, speakerName: "Narrator" } } }),
    getLorebooks: async () => [{ lorebook: book }], getLorebookById: async (id: string) => id === "book" ? { lorebook: book } : null,
  } };
  const run = (name: string, input = "", args = {}) => adapter.runQrDataCommand(plugin, "session.json", name, input, args);
  assert.equal(await run("char-get", "guide", { index: "description" }), "Description");
  assert.equal(await run("char-get", "missing"), "");
  assert.equal(await run("group-get", "", { index: "members" }), '["char"]');
  assert.equal(JSON.parse(await run("group-get", "", { chars: "true" })).members[0].name, "Guide");
  assert.equal(JSON.parse(await run("message-get", "-1")).mes, "Answer");
  const list = JSON.parse(await run("message-list"));
  assert.equal(list.length, 2); assert.equal(list[0].name, "Narrator"); assert.equal(list[0].is_system, true);
  assert.equal(list[1].name, "Player"); assert.equal(flushes, 2);
  assert.equal(await run("message-list", "1-0"), "[]");
  assert.equal(JSON.parse(await run("message-list", "-1-")).length, 1);
  await assert.rejects(run("message-list", "invalid"), /범위/);
  assert.equal(await run("wi-list-books"), '["Shared"]');
  assert.equal(JSON.parse(await run("wi-list-entries", "Shared"))[0].uid, 9);
  assert.equal(JSON.parse(await run("wi-list-entries")).Shared.entries[0].book, "Shared");
  session.meta.activeLeafId = "c";
  assert.equal(JSON.parse(await run("message-get", "-1")).mes, "Other branch");
  await assert.rejects(run("wi-list-entries", "missing"), /로어북/);
  console.log("qr-data: passed");
}
void main();

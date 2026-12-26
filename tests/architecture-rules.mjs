import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = process.cwd();

const guardedFiles = [
  path.join(root, "src", "main.ts"),
  ...walk(path.join(root, "src", "views")).filter((p) => p.endsWith(".ts")),
];

const forbiddenWrites = [
  {
    name: "View/main must not write files through app.vault",
    pattern:
      /\b(?:this\.|plugin\.)?app\.vault\.(?:create|createFolder|createBinary|modify|modifyBinary|trash|delete|rename|copy)\s*\(/g,
  },
  {
    name: "View/main must not move files through fileManager",
    pattern: /\bfileManager\.renameFile\s*\(/g,
  },
  {
    name: "View/main must not import the raw import pipeline",
    pattern: /import\s+\{[^}]*\bimportFile\b[^}]*\}\s+from\s+["'][^"']*import["']/g,
  },
];

const failures = [];
for (const file of guardedFiles) {
  const text = readFileSync(file, "utf8");
  for (const rule of forbiddenWrites) {
    for (const match of text.matchAll(rule.pattern)) {
      failures.push({
        file: path.relative(root, file),
        line: lineOf(text, match.index ?? 0),
        rule: rule.name,
        snippet: match[0],
      });
    }
  }
}

assert.deepEqual(
  failures,
  [],
  "Architecture rule violations:\n" +
    failures
      .map((f) => `${f.file}:${f.line} ${f.rule} (${f.snippet})`)
      .join("\n")
);

// 세션 본문 전체 재렌더(renderBodySpans)는 스크롤 복원 경로를 반드시 통과해야 한다.
// 새 재렌더 진입점이 복원을 잊으면 "스크롤이 맨 위로" 회귀가 되살아난다 —
// 같은 줄의 preserveReadingPosition(...) 이거나, 바로 앞 줄에 누가 스크롤을
// 책임지는지 밝히는 `// scroll-owner:` 주석이 있어야 한다 (회귀금지: 세션창/스크롤).
const sessionViewPath = path.join(root, "src", "views", "session-view.ts");
const sessionViewText = readFileSync(sessionViewPath, "utf8");
const sessionViewLines = sessionViewText.split(/\r?\n/);
const unowned = [];
sessionViewLines.forEach((line, i) => {
  if (!/\bthis\.renderBodySpans\(\)/.test(line)) return;
  if (/preserveReadingPosition\s*\(/.test(line)) return;
  if (/^\s*\/\/\s*scroll-owner:/.test(sessionViewLines[i - 1] ?? "")) return;
  unowned.push(i + 1);
});
assert.deepEqual(
  unowned,
  [],
  "renderBodySpans() 호출은 preserveReadingPosition 을 통과하거나 바로 앞 줄에 " +
    "`// scroll-owner:` 주석으로 스크롤 복원 주체를 밝혀야 합니다 " +
    `(src/views/session-view.ts:${unowned.join(", ")})`
);

// AI 에게 가는 본문은 `util/ai-body-text.ts` 한 창구를 거친다. 서비스/확장이 본문을
// 직접 재구성하면(`buildSpans` 등) "AI에게 숨김" 구간이 그 경로로 되살아나고, 지난 시점
// 본문을 되감아 만들면 나중에 지운 대목까지 되살아난다 — 요약·로어북 자동 생성·스텔라
// 폰이 실제로 그렇게 샜다(회귀금지: 노드 부가 정보/숨김). 표시·오프셋 계산처럼 원문이
// 필요한 자리는 바로 앞 줄(또는 같은 줄)에 `// body-raw: 이유` 주석으로 밝힌다.
const bodyRawFiles = [
  ...walk(path.join(root, "src", "services")),
  ...walk(path.join(root, "src", "extensions")),
].filter((p) => p.endsWith(".ts"));
// 마이그레이션의 store 원문 접근자(getSessionText/Spans/Document, 문서 textRange)도 같은 원문이다.
const rawBodyCalls = /\b(?:buildSpans|spansExcludingNodes|buildNodeSegments|getSessionText|getSessionSpans|getSessionDocument)\s*\(|\.textRange\s*\(/;
const unmarked = [];
for (const file of bodyRawFiles) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!rawBodyCalls.test(line)) return;
    if (/\/\/\s*body-raw:/.test(line)) return;
    if (/^\s*\/\/\s*body-raw:/.test(lines[i - 1] ?? "")) return;
    unmarked.push(`${path.relative(root, file)}:${i + 1}`);
  });
}
assert.deepEqual(
  unmarked,
  [],
  "서비스/확장이 본문을 직접 재구성하고 있습니다. AI 에게 보낼 본문은 " +
    "util/ai-body-text.ts (sendableText/sendablePassage/hiddenNodesOf) 를 쓰고, " +
    "표시·오프셋 용도라면 앞 줄에 `// body-raw: 이유` 를 남기세요:\n" +
    unmarked.join("\n")
);

// 빈 배열 폴백은 반환 타입을 밝힌다 — 타입 없는 `.catch(() => [])` 는 추론 순서에 따라 never[] 가 되어 빌드를 깨뜨린다.
const untypedEmptyCatch = walk(path.join(root, "src")).filter(p => p.endsWith(".ts"))
  .filter(p => readFileSync(p, "utf8").includes(".catch(() => [])"))
  .map(p => path.relative(root, p));
assert.deepEqual(untypedEmptyCatch, [], "빈 배열 폴백에 반환 타입을 적으세요: .catch((): T[] => [])\n" + untypedEmptyCatch.join("\n"));

const storeText = readFileSync(path.join(root, "src", "state", "store.ts"), "utf8");
assert.match(storeText, /async\s+importFile\s*\(/, "Store must expose importFile().");
assert.match(
  storeText,
  /async\s+copyScenarioForSession\s*\(/,
  "Store must expose copyScenarioForSession()."
);

for (const file of walk(path.join(root, "src", "session")).filter(p => p.endsWith(".ts"))) {
  const text = readFileSync(file, "utf8");
  assert.doesNotMatch(text, /from\s+["']obsidian["']|\b(?:document|window)\./,
    "Session domain must not depend on Obsidian or DOM: " + file);
}
for (const [filename, start, end] of [
  ["session-view.ts", "  private async commitPending(", "  private flushPendingUserText("],
  ["chat-session-view.ts", "  private async commitBubbleEdit(", "  private async triggerGeneration("],
]) {
  const text = readFileSync(path.join(root, "src", "views", filename), "utf8");
  const first = text.indexOf(start);
  const last = text.indexOf(end, first);
  assert.ok(first >= 0 && last > first, "Migrated edit boundary must remain inspectable");
  const body = text.slice(first, last);
  assert.match(body, /this\.store\.applySessionEdit\(/);
  assert.doesNotMatch(body, /this\.session\.nodes\[[^\]]+\]\s*=|this\.session\.meta\.activeLeafId\s*=/,
    "Migrated editors must not regain ownership of session mutation");
}

for (const [filename, methods] of [
  ["session-view.ts", ["handleUndo", "handleRedo", "handleJumpEnd", "handleSiblingNav", "jumpToIllustrationNode", "confirmRewind"]],
  ["chat-session-view.ts", ["handleUndo", "handleRedo", "handleJumpEnd", "swipeTo", "jumpToIllustrationNode", "confirmRewind"]],
  ["detail/branch-section.ts", ["handleJumpTo"]],
]) {
  const source = readFileSync(path.join(root, "src", "views", filename), "utf8");
  for (const method of methods) {
    const start = source.indexOf(`  private async ${method}(`);
    assert.ok(start >= 0, `Missing migrated navigation method: ${filename}:${method}`);
    const end = source.indexOf("\n  }", start);
    assert.ok(end > start);
    const body = source.slice(start, end);
    assert.match(body, /\.store\.navigateSession\(/, `Navigation must pass through store: ${method}`);
    assert.doesNotMatch(body, /\.meta\.activeLeafId\s*=(?!=)/, `View must not mutate active leaf: ${method}`);
  }
}

{
  const source = readFileSync(path.join(root, "src", "views", "chat-session-view.ts"), "utf8");
  const start = source.indexOf("  private async runGenerationInner(");
  const end = source.indexOf("  private streamPaintRaf:", start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  for (const method of ["beginSessionGeneration", "updateSessionGeneration", "finishSessionGeneration", "releaseSessionGeneration"]) {
    assert.ok(body.includes("this.store." + method + "("), "Chat generation must use store lifecycle: " + method);
  }
  assert.doesNotMatch(body, /this\.session\.nodes\[[^\]]+\]\s*=|delete\s+this\.session\.nodes|this\.session\.meta\.(?:activeLeafId|variables|timingStates)\s*=/);
  assert.doesNotMatch(body, /appendPatch\.spans\[0\]\.text\s*=|node\.gen\.tokens(?:In|Out)\s*=/);
  assert.match(body, /await runSessionGeneration\(/);
  assert.match(body, /afterComplete:.*scheduleAutoChain/);
}

{
  const source = readFileSync(path.join(root, "src", "views", "session-view.ts"), "utf8");
  const start = source.indexOf("  private async runGeneration(");
  const end = source.indexOf("  private async maybeGenerateSessionTitle(", start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  for (const method of ["beginSessionGeneration", "updateSessionGeneration", "finishSessionGeneration", "releaseSessionGeneration", "finalizeSessionContinuation"]) {
    assert.ok(body.includes("this.store." + method + "("), "Novel generation must use store lifecycle: " + method);
  }
  assert.doesNotMatch(body, /this\.session\.nodes\[[^\]]+\]\s*=|delete\s+this\.session\.nodes|this\.session\.meta\.(?:activeLeafId|variables|timingStates)\s*=/);
  assert.doesNotMatch(body, /append\.spans\[0\]\.text\s*=|node\.patches\.(?:push|splice)|node\.gen\.tokens(?:In|Out)\s*=/);
  assert.match(body, /await runSessionGeneration\(/);
  assert.match(body, /onEmptyResponse:/);
  const titleStart = source.indexOf("  private async maybeGenerateSessionTitle(");
  const titleEnd = source.indexOf("  private async generateSessionTitle(", titleStart);
  const titleBody = source.slice(titleStart, titleEnd);
  assert.match(titleBody, /await this.generateSessionTitle\(input\);\s+if \(!titleIsCurrent\(\)\) return;/);
  assert.match(titleBody, /this.store.renameSession\(sessionFile, title\)/, "Never rename a newly selected session with an old title result");
  assert.match(titleBody, /if \(!isCurrent\(\) \|\| this.session !== session/);
}

for (const filename of ["session-view.ts", "chat-session-view.ts"]) {
  const source = readFileSync(path.join(root, "src", "views", filename), "utf8");
  const start = source.indexOf(filename === "session-view.ts" ? "  private async runGeneration(" : "  private async runGenerationInner(");
  const end = source.indexOf(filename === "session-view.ts" ? "  private async maybeGenerateSessionTitle(" : "  private streamPaintRaf:", start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  assert.match(body, /await runSessionGeneration\(/);
  assert.match(body, /isCurrent: completionIsCurrent/);
  assert.match(body, /session.nodes\[completionLeaf\] === completionNode/);
  assert.doesNotMatch(body, /for await|new AbortController|postprocessGeneration\(|completeSessionGeneration\(|accumulateGenerationResponse\(|streamSessionGeneration\(/,
    "Views supply adapters; the common engine owns execution order and response loops");
  assert.doesNotMatch(body, /this\.ai\.(generate|chatStream)\(/, "Native generation uses the common engine");
  assert.doesNotMatch(source, /trimIncompleteTail\(/, "Do not restore duplicated output processing");
}

// 생성 엔진 밖에서 메시지 한 개를 받는 경로(선채팅·QR)도 마무리를 다시 구현하지 않는다 —
// session/generation-postprocess.ts 의 finishSingleMessage 를 쓴다.
for (const file of ["proactive-service.ts", "qr-runner.ts"]) {
  const source = readFileSync(path.join(root, "src", "services", file), "utf8");
  assert.doesNotMatch(source, /trimIncompleteTail\(|trimChatCompletionOutput\(/, `${file}: use finishSingleMessage instead of re-implementing output processing`);
}

{
  const engine = readFileSync(path.join(root, "src", "session", "generation-execution.ts"), "utf8");
  for (const helper of ["streamSessionGeneration", "accumulateGenerationResponse", "postprocessGeneration", "completeSessionGeneration"]) {
    assert.ok(engine.includes(helper + "("), "The engine must wire " + helper);
  }
  assert.match(engine, /if \(!processed.ok \|\| !run.isCurrent\(\)\) return;/);
  assert.match(engine, /finally \{\s+try \{ run.release\(\); \} finally \{ run.onReleased\(\); \}/);
}

for (const [filename, methods] of [
  ["session-view.ts", ["handleContinue", "handleRegen"]],
  ["chat-session-view.ts", ["handleSend", "runGeneration"]],
]) {
  const source = readFileSync(path.join(root, "src", "views", filename), "utf8");
  for (const method of methods) {
    const start = source.indexOf("  private async " + method + "(");
    const end = source.indexOf("\n  }", start);
    const body = source.slice(start, end);
    assert.ok(start >= 0 && end > start);
    const acquire = body.indexOf("this.store.acquireSessionWork(");
    assert.ok(acquire >= 0 && acquire < body.indexOf("await "), "Acquire before preparation awaits: " + method);
    assert.match(body, /finally\s*\{[^}]*work\.release\(\)/, "Always release workflow: " + method);
  }
}

for (const filename of ["session-view.ts", "chat-session-view.ts"]) {
  const source = readFileSync(path.join(root, "src", "views", filename), "utf8");
  assert.match(source, /await prepareSessionGeneration\(/, "Both views use the shared preparation order");
  assert.match(source, /if \(!prepared.ok \|\| !preparationIsCurrent\(\)\) return;/);
  assert.doesNotMatch(source, /await this\.plugin\.pickRotationPreset\(/, "Preset selection belongs to the preparation sequence");
}

for (const filename of ["qr-runner.ts", "proactive-service.ts"]) {
  const source = readFileSync(path.join(root, "src", "services", filename), "utf8");
  assert.match(source, /\.store\.appendSessionMessage\(/, "Completed messages must use the shared command");
  assert.doesNotMatch(source, /session\.nodes\[node\.id\]\s*=|session\.meta\.activeLeafId\s*=/,
    "Services must not insert nodes or advance the active branch directly");
}
{
  const source = readFileSync(path.join(root, "src", "state", "store.ts"), "utf8");
  const start = source.indexOf("  appendSessionMessage(");
  const body = source.slice(start, source.indexOf("\n  }", start));
  assert.match(body, /sessionGenerations.isActive\(session\)/);
  assert.match(body, /if \(result.ok\)\s*\{\s*this.clearSessionHistory\(session\)/);
}

for (const [filename, method] of [["session-view.ts", "applyQuickReplyText"], ["chat-session-view.ts", "sendMessage"]]) {
  const source = readFileSync(path.join(root, "src", "views", filename), "utf8");
  const start = source.indexOf("  private async " + method + "(");
  const body = source.slice(start, source.indexOf("\n  }", start));
  assert.match(body, /this\.store\.appendSessionMessage\(/);
  assert.doesNotMatch(body, /this\.session\.nodes\[[^\]]+\]\s*=|this\.session\.meta\.activeLeafId\s*=/);
}
{
  const source = readFileSync(path.join(root, "src", "services", "qr-runner.ts"), "utf8");
  assert.match(source, /\.store\.setSessionNodeSpeaker\(/);
  assert.doesNotMatch(source, /session\.nodes\[[^\]]+\]\.speaker\s*=/);
}

for (const [filename, methods] of [
  ["session-view.ts", ["applyParagraphRegen", "performTranslationStructuralDelete"]],
  ["chat-session-view.ts", ["applyRangeReplace"]],
]) {
  const source = readFileSync(path.join(root, "src", "views", filename), "utf8");
  for (const method of methods) {
    const start = source.indexOf("  private async " + method + "(");
    const body = source.slice(start, source.indexOf("\n  }", start));
    assert.match(body, method === "performTranslationStructuralDelete" ? /this\.store\.applyTranslationCommand\(/ : /this\.store\.applySessionEdit\(/);
    assert.doesNotMatch(body, /this\.session\.nodes\[[^\]]+\]\s*=|this\.session\.meta\.activeLeafId\s*=/);
  }
}

{
  const source = readFileSync(path.join(root, "src", "services", "bidirectional-service.ts"), "utf8");
  assert.match(source, /\.store\.applyTranslationCommand\(/);
  assert.doesNotMatch(source, /session\.nodes\[[^\]]+\]\s*=|session\.meta\.activeLeafId\s*=/);
}
{
  const source = readFileSync(path.join(root, "src", "views", "entity-actions.ts"), "utf8");
  assert.match(source, /\.store\.seedSessionTail\(/);
  assert.doesNotMatch(source, /Object.assign\(ns.nodes|ns.meta.activeLeafId\s*=/);
  const store = readFileSync(path.join(root, "src", "state", "store.ts"), "utf8");
  const start = store.indexOf("  seedSessionTail(");
  const body = store.slice(start, store.indexOf("\n  }", start));
  assert.match(body, /sessionGenerations.isActive/);
  assert.match(body, /if \(result.ok\)/);
  assert.match(body, /clearSessionHistory/);
}
{
  const source = readFileSync(path.join(root, "src", "views", "detail", "branch-section.ts"), "utf8");
  assert.match(source, /\.store\.pruneSessionTree\(/);
  assert.doesNotMatch(source, /delete session.nodes\[|session.meta.activeLeafId\s*=(?!=)/);
  const dashboard = readFileSync(path.join(root, "src", "views", "dashboard-view.ts"), "utf8");
  const start = dashboard.indexOf("  private async jumpToIllustrationBranch(");
  const body = dashboard.slice(start, dashboard.indexOf("\n  }", start));
  assert.match(body, /prepareSessionTreeChange/);
  assert.match(body, /\.store.navigateSession\(/);
  assert.doesNotMatch(body, /session.meta.activeLeafId\s*=(?!=)/);
}
{
  const view = readFileSync(path.join(root, "src", "views", "session-view.ts"), "utf8");
  const tree = readFileSync(path.join(root, "src", "util", "session-tree.ts"), "utf8");
  assert.doesNotMatch(view + tree, /mergeTrailingUserWrites/, "Generation must preserve authored node identities and addon targets");
}
for (const filename of ["session-view.ts", "chat-session-view.ts"]) {
  const source = readFileSync(path.join(root, "src", "views", filename), "utf8");
  assert.match(source, /this.store.patchSessionControls\(/);
  assert.doesNotMatch(source, /this.session.meta.(translation|illustration|proactive|autoTitleGenerated)\s*=(?!=)/);
}
{
  const source = readFileSync(path.join(root, "src", "state", "store.ts"), "utf8");
  for (const method of ["patchSessionControls", "setSessionNodeFavorite"]) {
    const start = source.indexOf("  " + method + "(");
    const body = source.slice(start, source.indexOf("\n  }", start));
    assert.match(body, /this.touchSession\(session\)/);
    assert.doesNotMatch(body, /clearSessionHistory/);
  }
  const start = source.indexOf("  private touchSession(");
  const touch = source.slice(start, source.indexOf("\n  }", start));
  assert.match(touch, /session.meta.modifiedAt = Math.max/);
  assert.match(touch, /this.sessionRuntime.changed\(session\)/);
  assert.match(touch, /this.sessionDocuments.transition\(/);
  for (const method of ["createSessionRangeAnchor", "resolveSessionRangeAnchor"]) {
    const start = source.indexOf("  " + method + "(");
    const body = source.slice(start, source.indexOf("\n  }", start));
    assert.match(body, /this.sessionRuntime.assertAvailable\(session\)/);
    assert.match(body, /this.sessionGenerations.isActive\(session\)/);
  }
  for (const method of ["beginSessionGeneration", "updateSessionGeneration", "finishSessionGeneration",
    "finalizeSessionContinuation", "navigateSession", "patchSessionMetadata", "selectSessionPersona",
    "patchSessionControls", "setSessionNodeFavorite", "pruneSessionTree", "seedSessionTail",
    "setSessionNodeSpeaker", "appendSessionMessage", "applySessionEdit"]) {
    const offset = source.indexOf("  " + method + "(");
    const body = source.slice(offset, source.indexOf("\n  }", offset));
    assert.match(body, /this.sessionRuntime.assertAvailable\(session\)/, method + ": terminal session guard");
    assert.match(body, /this.touchSession\(session(?:,|\))/, method + ": accepted mutations must advance revision");
  }
  assert.equal((source.match(/await diskSaveSession\(/g) ?? []).length, 0, "writes must use the tracked persistence closure");
  assert.equal((source.match(/diskSaveSession\(this.vault/g) ?? []).length, 1);
  assert.equal((source.match(/this.sessionByFile.delete\(/g) ?? []).length, 2, "only terminal forget and retarget may remove identity");
  for (const method of ["updateSessionGeneration", "finalizeSessionContinuation"]) {
    const start = source.indexOf("  " + method + "(");
    assert.match(source.slice(start, source.indexOf("\n  }", start)), /touchSession\(session, "node", nodeId\)/);
  }
  for (const method of ["pruneSessionTree", "seedSessionTail"]) {
    const start = source.indexOf("  " + method + "(");
    assert.match(source.slice(start, source.indexOf("\n  }", start)), /touchSession\(session, "reset"\)/);
  }
}
for (const file of ["src/views/session-view.ts", "src/views/chat-session-view.ts"]) {
  const source = readFileSync(path.join(root, file), "utf8");
  assert.doesNotMatch(source, /\bbuildSpans\(/, "native raw body reads use the store document cache");
  assert.match(source, /this.store.getSessionText\(/);
  assert.match(source, /this.store.captureSessionRangeSource\(/);
  assert.match(source, /this.store.resolveSessionRange\(/);
}
{
  const source = readFileSync(path.join(root, "src/util/build-session-context.ts"), "utf8");
  assert.match(source, /hiddenIds.size > 0\s*\? spansExcludingNodes\(session, leafId, hiddenIds\)\s*: plugin.store.getSessionSpans\(session, leafId\)/,
    "only unfiltered body may use the raw document cache; hidden-node prompt policy remains intact");
}
for (const file of [
  path.join(root, "src", "main.ts"),
  ...walk(path.join(root, "src", "views")).filter(p => p.endsWith(".ts")),
  ...walk(path.join(root, "src", "services")).filter(p => p.endsWith(".ts")),
  ...walk(path.join(root, "src", "extensions")).filter(p => p.endsWith(".ts")),
]) {
  const source = readFileSync(file, "utf8");
  assert.doesNotMatch(source, /\b(?:session|fresh|prev|ns)\.meta\.\w+\s*=(?!=)|delete\s+(?:this\.)?(?:session|fresh|prev|ns)\.meta\./,
    file + ": session metadata changes belong to store commands");
  assert.doesNotMatch(source, /applyActiveSettingsPatch\(session.meta|rememberSessionPersona\([^,]*\.meta/,
    file + ": do not bypass metadata commands through mutable helpers");
}
{
  const source = readFileSync(path.join(root, "src/state/store.ts"), "utf8");
  const start = source.indexOf("  async getSessionAddons(");
  assert.ok(start >= 0);
  const body = source.slice(start, source.indexOf("\n  }", start));
  assert.match(body, /projectSessionAddons\(/);
  assert.match(body, /this.sessionRuntime.assertAvailable\(session\)/);
  assert.doesNotMatch(body, /vault\.(?:modify|create|trash|rename)\(|normalizeSession|saveSession/,
    "addon read adapters must not migrate, normalize away or save source documents");
  const adapter = readFileSync(path.join(root, "src/session/addons.ts"), "utf8");
  const validityStart = source.indexOf("  async getSessionAddonState(");
  assert.ok(validityStart >= 0);
  const validity = source.slice(validityStart, source.indexOf("\n  }", validityStart));
  assert.match(validity, /assessSessionAddons\(/);
  assert.match(validity, /sessionGenerations.isActive\(session\)/);
  assert.match(validity, /sessionByFile.get\(sessionFile\) !== session/);
  assert.doesNotMatch(validity, /vault\.(?:modify|create|trash|rename)\(|saveSession/);
  assert.doesNotMatch(adapter, /from ["']obsidian|\bbuildSpans\(|\.meta\.mode|document\.createElement/,
    "addon envelope does not depend on mode, DOM or whole-body reconstruction");
}
// Session translation writers share store approval; utility mutation is internal staging only.
for (const relative of ["src/views/session-view.ts", "src/views/chat-session-view.ts",
  "src/services/bidirectional-service.ts", "src/services/translation-service.ts",
  "src/views/detail/bidirectional-settings.ts", "src/extensions/translation-extension.ts"]) {
  const source = readFileSync(path.join(root, relative), "utf8");
  assert.doesNotMatch(source, /\b(?:recordTranslationVariant|setActiveTranslationVariant|resolvePendingEditVariants|discardPendingReflections|upsertPendingReflection|pushTranslationUndoEntry|undoLastTranslation|redoLastTranslation)\s*\(/,
    relative + ": translation writes must use store commands");
}
{
  const source = readFileSync(path.join(root, "src/state/store.ts"), "utf8");
  const start = source.indexOf("  applyTranslationCommand(");
  assert.ok(start >= 0);
  const body = source.slice(start, source.indexOf("\n  }", start));
  const prepare = body.indexOf("prepareTranslationCommand(");
  const edit = body.indexOf("this.applySessionEdit(");
  const publish = body.indexOf("publishTranslationCommand(");
  assert.ok(prepare >= 0 && edit > prepare && publish > edit, "prepare translation, approve source, then publish");
  assert.doesNotMatch(body, /\bawait\b/, "two-document memory approval cannot yield");
}
// 소설 본문의 블록 위젯은 여백 없는 틀(widgetFrame)에 담아서만 꽂는다. 호스트 엘리먼트를 그대로
// 꽂으면 그 바깥 여백이 편집 엔진의 세로 좌표에서 빠져 아래 모든 줄의 클릭이 다른 줄로 밀린다
// (회귀금지: 세션창/스크롤). 틀의 모양은 편집기가 소유한다 — styles.css 에서 여백을 주지 않는다.
{
  const source = readFileSync(path.join(root, "src/views/novel-editor.ts"), "utf8");
  const mounts = [...source.matchAll(/\btoDOM\s*\([^)]*\)\s*\{([^}]*)\}/g)];
  assert.ok(mounts.length > 0, "novel-editor.ts: widget mount point not found");
  for (const mount of mounts) {
    assert.match(mount[1], /return\s+widgetFrame\(/,
      "src/views/novel-editor.ts: 블록 위젯 DOM 은 widgetFrame() 으로 감싸 돌려줘야 합니다");
  }
  assert.doesNotMatch(readFileSync(path.join(root, "styles.css"), "utf8"), /\.ggai-novel-widget\b/,
    "styles.css: .ggai-novel-widget 틀은 편집기(novel-editor.ts)만 꾸밉니다");
}
console.log("architecture rules harness passed");

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

function lineOf(text, index) {
  return text.slice(0, index).split(/\r?\n/).length;
}

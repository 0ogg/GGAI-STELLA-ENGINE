import { build } from "esbuild";
import { mkdtemp, writeFile, readFile, rm, realpath, access } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const candidates = [process.env.TEST_BROWSER, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].filter(Boolean);
let browser;
for (const candidate of candidates) { try { await access(candidate); browser = candidate; break; } catch {} }
if (!browser) throw new Error("브라우저 테스트에는 TEST_BROWSER 경로가 필요합니다.");
const dir = await mkdtemp(path.join(os.tmpdir(), "stella-helper-test-"));
let processHandle, connection;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  await build({ entryPoints: ["tests/helper-browser.ts"], bundle: true, platform: "browser", format: "iife", target: "es2020", minify: true, outfile: path.join(dir, "test.js") });
  const script = await readFile(path.join(dir, "test.js"), "utf8");
  const css = await readFile("styles.css", "utf8");
  const imageStyles = [...css.matchAll(/\.(?:ggai-chat-message-images|ggai-session-images|ggai-tr-paragraph \.ggai-rendered-asset-tag|ggai-inline-illustration|ggai-speaker-label|ggai-note-block|ggai-ai-start-marker|ggai-tr-edit|ggai-tr-sep|ggai-tr-pending)[^{]*\{[^}]*\}/g)]
    .map(match => match[0]).join("\n");
  // Exercise the real view methods, substituting only Obsidian/service boundaries.
  const source = await readFile("src/views/chat-session-view.ts", "utf8");
  const parsed = ts.createSourceFile("chat.ts", source, ts.ScriptTarget.Latest, true);
  const klass = parsed.statements.find(ts.isClassDeclaration);
  const names = new Set(["renderMessages", "renderBubbleNotes", "setBubbleDisplay"]);
  const methods = klass.members.filter(m => m.name && names.has(m.name.getText(parsed))).map(m => m.getText(parsed)).join("\n");
  let probe = ts.transpileModule(`window.createChatRenderProbe = (deps) => {
    const {buildChatMessages, planSessionRender, reconcileHelperRows, nodeSpeakerName, isNodeHidden,
      dayKeyOf, formatDateDivider, renderThumb, setIcon, notesOfNode, createNoteWidgetEl, updateNoteWidgetEl, isImeComposing, runWhenImeIdle} = deps;
    return new class { ${methods} };
  };`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const novelSource = await readFile("src/views/session-view.ts", "utf8");
  const novelAst = ts.createSourceFile("novel.ts", novelSource, ts.ScriptTarget.Latest, true);
  const novelClass = novelAst.statements.find(ts.isClassDeclaration);
  const settingsAst = ts.createSourceFile("settings.ts", await readFile("src/settings/settings-tab.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const extensionNames = new Set(["renderExtensionsTab", "syncExtensionRows", "renderExtensionRow", "selectExtension", "syncExtensionSelection"]);
  const extensionMethods = settingsAst.statements.find(ts.isClassDeclaration).members
    .filter(m => m.name && extensionNames.has(m.name.getText(settingsAst))).map(m => m.getText(settingsAst)).join("\n");
  const topBar = (view, ast) => view.members.find(m => m.name?.getText(ast) === "topBarSpecs").getText(ast);
  probe += ts.transpileModule(`window.createSettingsProbe = (deps) => {
    const {createDiv, setIcon, ToggleComponent, withSaveNotice, panelRemoteItemId, renderRemoteStar} = deps;
    const settings = new class { ${extensionMethods} };
    const novel = new class { ${topBar(novelClass, novelAst)} };
    const chat = new class { ${topBar(klass, parsed)} };
    return { settings, novel, chat, css: ${JSON.stringify(css)} };
  };`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const imageMethod = novelClass.members.find(m => m.name?.getText(novelAst) === "renderSessionImages").getText(novelAst);
  probe += ts.transpileModule(`window.createSessionImagesProbe = (deps) => {
    const {pathToLeaf, buildChatMessages, nodeImageAttachments, inlineAnchorOffset,
      createSessionImageWidget, placeSessionImageWidget, isInlineWidgetNode, Menu, Notice} = deps;
    return new class { ${imageMethod} };
  };`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const translationNames = new Set(["renderTranslationBlocks", "rebuildTranslationPanel", "syncTranslationBlocks", "translationPlanMatches", "baselineParagraphPlan",
    "renderPendingDraftRegion", "setPendingDraftContent", "syncPendingDraftFiller", "pendingDraftParts", "captureTranslationCaret", "restoreTranslationCaret", "caretOffsetWithin", "setCaretWithin", "flushTranslationEdits", "scheduleTranslationCommit", "translationAssetTags", "appendTranslationText"]);
  const translationMethods = novelClass.members.filter(m => m.name && translationNames.has(m.name.getText(novelAst))).map(m => m.getText(novelAst)).join("\n");
  probe += ts.transpileModule(`window.createTranslationProbe = (deps) => {
    const {projectTranslationDocument, openTranslationEdit, buildTranslationEditCommand, acceptTranslationEdits, translationStamp,
      applyMacros, attachTapToEdit, setEditAllowed, beginEdit, Notice, IDLE_COMMIT_MS, adoptTranslationBoundaryText, isImeComposing} = deps;
    return new class { ${translationMethods} };
  };`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const sdkSource = await readFile("src/examples/session-sdk-view.ts", "utf8");
  const sdkAst = ts.createSourceFile("sdk.ts", sdkSource, ts.ScriptTarget.Latest, true);
  const sdkClass = sdkAst.statements.find(ts.isClassDeclaration).getText(sdkAst).replace(/^export /, "");
  probe += ts.transpileModule(`window.createSdkViewProbe = (deps, engine) => {
    const {ItemView, Notice, SessionSdkEditor, EditGuard, runWhenImeIdle} = deps;
    const SDK_EXAMPLE_VIEW = "stella-sdk-example";
    ${sdkClass}
    return new SessionSdkExampleView({}, engine);
  };`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const chatEditNames = new Set(["beginTranslationBubbleEdit", "commitTranslationBubbleEdit"]);
  const chatEditMethods = klass.members.filter(m => m.name && chatEditNames.has(m.name.getText(parsed))).map(m => m.getText(parsed)).join("\n");
  probe += ts.transpileModule(`window.createChatTranslationProbe = (deps) => {
    const {projectTranslationDocument, tokenizeParagraphs, translationStamp, openTranslationEdit, buildTranslationEditCommand, acceptTranslationEdits} = deps;
    return new class { ${chatEditMethods} };
  };`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  await writeFile(path.join(dir, "test.html"), `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${imageStyles}</style><body><script>${(probe + script).replace(/<\/script/gi, "<\\/script")}</script></body>`);
  processHandle = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", `--user-data-dir=${path.join(dir, "profile")}`, "--remote-debugging-port=0", "about:blank"], { windowsHide: true, stdio: "ignore" });
  let port;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { port = (await readFile(path.join(dir, "profile", "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0]; break; } catch { await delay(100); }
  }
  if (!port) throw new Error("Test browser did not start");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  connection = new WebSocket(targets.find(target => target.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { connection.addEventListener("open", resolve, { once: true }); connection.addEventListener("error", reject, { once: true }); });
  let id = 0; const pending = new Map();
  connection.addEventListener("message", event => { const data = JSON.parse(event.data); if (data.id) { pending.get(data.id)?.(data); pending.delete(data.id); } });
  const call = (method, params = {}) => new Promise(resolve => { const requestId = ++id; pending.set(requestId, resolve); connection.send(JSON.stringify({ id: requestId, method, params })); });
  if (process.env.STELLA_BROWSER_PROFILE === "mobile") {
    const metrics = await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    if (metrics.error) throw new Error(JSON.stringify(metrics.error));
    const touch = await call("Emulation.setTouchEmulationEnabled", { enabled: true });
    if (touch.error) throw new Error(JSON.stringify(touch.error));
  }
  await call("Page.navigate", { url: pathToFileURL(path.join(dir, "test.html")).href });
  let passed = false;
  for (let attempt = 0; attempt < 300; attempt++) {
    const result = await call("Runtime.evaluate", { expression: "JSON.stringify({result:document.getElementById('result')?.textContent,failure:document.body?.dataset.failure})", returnByValue: true });
    const value = result.result?.result?.value;
    if (value) {
      const status = JSON.parse(value);
      if (status.failure) throw new Error(status.failure);
      if (status.result === "HELPER_BROWSER_PASS") { passed = true; break; }
    }
    await delay(100);
  }
  if (!passed) throw new Error("Helper browser timed out");
  // 실제 한글 조합 — 본문이 빈 줄로 끝날 때(이어쓰기 칸 앞이 편집 불가 줄바꿈) 빈 칸의 첫 글자.
  // 둘째 자모가 이어 붙지 못하면 그 뒤 입력·삭제가 전부 거부된다(입력 마비 재발 지점).
  const evaluate = async expression => {
    const response = await call("Runtime.evaluate", { expression, returnByValue: true });
    if (response.result?.exceptionDetails) throw new Error(JSON.stringify(response.result.exceptionDetails));
    return JSON.parse(response.result.result.value);
  };
  const input = async (method, params) => { const response = await call(method, params); if (response.error) throw new Error(JSON.stringify(response.error)); await delay(50); };
  await input("Emulation.setFocusEmulationEnabled", { enabled: true });
  const draftBefore = await evaluate("JSON.stringify(window.openDraftImeProbe())");
  if (!draftBefore.afterSeparator || !draftBefore.empty) throw new Error("Draft IME probe setup: " + JSON.stringify(draftBefore));
  for (const text of ["ㅂ", "베"]) await input("Input.imeSetComposition", { text, selectionStart: 1, selectionEnd: 1 });
  await input("Input.insertText", { text: "베" });
  await input("Input.imeSetComposition", { text: "아", selectionStart: 1, selectionEnd: 1 });
  await input("Input.insertText", { text: "아" });
  const draftAfter = await evaluate("JSON.stringify(window.readDraftImeProbe())");
  if (draftAfter.draft !== "베아" || draftAfter.parts !== 1 || draftAfter.paragraphs.join("|") !== draftBefore.paragraphs.join("|"))
    throw new Error("Empty draft after a trailing blank line must keep composing Hangul: " + JSON.stringify(draftAfter));
  const measured = await call("Runtime.evaluate", { expression: "JSON.stringify(window.sessionPerformance)", returnByValue: true });
  console.log("SESSION_PERFORMANCE " + measured.result?.result?.value);
  await call("Browser.close");
  console.log("Browser: settings navigation, session settings buttons, linked translation editor 3k paragraphs, DOM/caret/IME/conflict preservation, empty-draft Hangul composition and actual chat edit parity; chat 1k rows, novel 30k paragraphs, Helper isolation passed");
} finally {
  connection?.close();
  processHandle?.kill();
  await delay(500);
  const resolved = await realpath(dir), temporaryRoot = await realpath(os.tmpdir());
  if (path.dirname(resolved) !== temporaryRoot || !path.basename(resolved).startsWith("stella-helper-test-")) throw new Error("Unexpected temporary directory");
  await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}

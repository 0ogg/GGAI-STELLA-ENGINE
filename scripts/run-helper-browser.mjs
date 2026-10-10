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
  // Exercise the real view methods, substituting only Obsidian/service boundaries.
  const source = await readFile("src/views/chat-session-view.ts", "utf8");
  const parsed = ts.createSourceFile("chat.ts", source, ts.ScriptTarget.Latest, true);
  const klass = parsed.statements.find(ts.isClassDeclaration);
  const names = new Set(["renderMessages", "renderBubbleNotes", "setBubbleDisplay"]);
  const methods = klass.members.filter(m => m.name && names.has(m.name.getText(parsed))).map(m => m.getText(parsed)).join("\n");
  const probe = ts.transpileModule(`window.createChatRenderProbe = (deps) => {
    const {buildChatMessages, planSessionRender, reconcileHelperRows, nodeSpeakerName, isNodeHidden,
      dayKeyOf, formatDateDivider, renderThumb, setIcon, notesOfNode, createNoteWidgetEl} = deps;
    return new class { ${methods} };
  };`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  await writeFile(path.join(dir, "test.html"), `<!doctype html><body><script>${(probe + script).replace(/<\/script/gi, "<\\/script")}</script></body>`);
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
  await call("Browser.close");
  console.log("Browser: chat 1k rows / one-row append-edit, media, focus, scroll, scope and stream; novel 30k paragraphs/200k-character line, input/copy/widgets; Helper isolation/bridge/DOM preservation passed");
} finally {
  connection?.close();
  processHandle?.kill();
  await delay(500);
  const resolved = await realpath(dir), temporaryRoot = await realpath(os.tmpdir());
  if (path.dirname(resolved) !== temporaryRoot || !path.basename(resolved).startsWith("stella-helper-test-")) throw new Error("Unexpected temporary directory");
  await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}

import { HelperRuntime } from "../src/services/helper-runtime";
import { testNovelEditor } from "./novel-editor-browser";
import { testChatRenderer } from "./chat-render-browser";
import { testSettingsLayout } from "./settings-layout-browser";
import { testTranslationEditor } from "./translation-editor-browser";
import { testSdkView } from "./session-sdk-browser";
import { measureSessionPerformance } from "./session-performance-browser";
import { createSessionImageWidget, placeSessionImageWidget } from "../src/views/session-image-widget";
import { reconcileHelperRows } from "../src/util/helper-rows";
import { splitHelperHtml, helperFrameDocument } from "../src/util/helper-frame";

const assert = (value: unknown, message: string) => { if (!value) throw new Error(message); };
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(test: () => boolean) { for (let n = 0; n < 100; n++) { if (test()) return; await pause(25); } throw new Error("browser condition timed out: " + JSON.stringify((window as any).debug)); }
async function main() {
  await testNovelEditor();
  // Actual native view wiring: duplicate asset occurrences must delete only the selected range.
  let removeImage: (() => Promise<void>) | undefined;
  const menuItem: any = { setTitle: () => menuItem, setIcon: () => menuItem,
    onClick: (fn: () => Promise<void>) => { removeImage = fn; return menuItem; } };
  const imageProbe: any = (window as any).createSessionImagesProbe({
    pathToLeaf: () => [], inlineAnchorOffset: (_text: string, at: number) => at,
    createSessionImageWidget, placeSessionImageWidget,
    Menu: class { addItem(fn: (item: any) => void) { fn(menuItem); return this; } showAtMouseEvent() {} }, Notice: class {},
  });
  const tag = "{{img::photo.png}}", imageText = `앞\n${tag}\n중간\n${tag}\n뒤`, imageSource = {};
  let widgets: any[] = [], deleted: any[] = [];
  Object.assign(imageProbe, { session: { meta: { activeLeafId: "root" } }, sessionFile: "test", bodyEl: document.createElement("div"), baselineText: imageText,
    generation: null, deferWhileComposing: () => false, characterAssetFolders: [], sessionImagePool: new Map(),
    plugin: { isExtensionEnabled: () => true, flushSessionEdits: async () => {} },
    store: { captureSessionRangeSource: () => imageSource, resolveCharacterAssetResource: () => "image.png" },
    rawOffsetToDisplayOffset: (n: number) => n,
    novelEditor: { setWidgets: (_group: string, values: any[]) => { widgets = values; } },
    applyParagraphRegen: async (...args: any[]) => { deleted.push(args); },
  });
  imageProbe.renderSessionImages();
  imageProbe.bodyEl.style.width = "600px"; document.body.append(imageProbe.bodyEl);
  imageProbe.bodyEl.append(widgets[0].el);
  assert(widgets[0].el.getBoundingClientRect().width === 600 &&
    widgets[0].el.querySelector("img").getBoundingClientRect().width === 600 &&
    getComputedStyle(widgets[0].el.querySelector("img")).objectFit === "contain",
    "real asset CSS uses full paragraph width without cropping or a half-empty grid");
  imageProbe.bodyEl.remove();
  assert(widgets.length === 2 && widgets[1].replaceTo === imageText.lastIndexOf(tag) + tag.length, "asset tags have independent replacement ranges");
  widgets[1].el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await removeImage!();
  assert(deleted.length === 1 && deleted[0][0] === imageText.lastIndexOf(tag) && deleted[0][2] === tag && deleted[0][3] === "" && deleted[0][4] === imageSource,
    "context deletion uses captured range and normal edit path, not an asset file deletion");
  imageProbe.sessionFile = "other"; await removeImage!();
  assert(deleted.length === 1, "stale menu cannot delete in another session");
  await testChatRenderer();
  await testSettingsLayout();
  await testTranslationEditor();
  await testSdkView();
  await measureSessionPerformance();
  const editor = document.createElement("div"); editor.contentEditable = "true";
  const original = document.createTextNode("editable source {{img::photo.png}}"); editor.append(original); document.body.append(editor);
  editor.focus(); window.getSelection()!.collapse(original, 4);
  const widget = createSessionImageWidget([{ src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", caption: "caption must not become source" }]);
  editor.append(widget);
  assert(widget.textContent === "", "image widget must contain zero source characters");
  assert(editor.textContent === original.data, "image/caption must not enter editor diff");
  assert(window.getSelection()!.anchorNode === original && window.getSelection()!.anchorOffset === 4, "image insertion preserves selection");
  assert(widget.contentEditable === "false", "images are noneditable atomic siblings");
  const another = createSessionImageWidget([]); editor.append(another);
  const observer = new MutationObserver(() => {}); observer.observe(editor, { childList: true });
  const isWidget = (node: Node) => node instanceof HTMLElement && node.classList.contains("ggai-session-images");
  placeSessionImageWidget(editor, widget, null, isWidget);
  placeSessionImageWidget(editor, another, null, isWidget);
  assert(observer.takeRecords().length === 0, "unchanged neighboring widgets must not detach/reload"); observer.disconnect();
  editor.remove();
  assert(splitHelperHtml("before\n```html\n<b>hello</b>\n```\nafter").map(p => p.kind).join() === "text,html,text", "fence extraction");
  assert(splitHelperHtml("```js\nalert(1)\n```").every(p => p.kind === "text"), "JS fences must stay text");
  assert(splitHelperHtml("```html\n<script>incomplete").every(p => p.kind === "text"), "incomplete fence must stay text");
  const context = { messageId: 0, iframeName: "TH-message--0--0", messages: [{ message_id: 0, role: "assistant" as const, name: "Name", message: "Hello", is_hidden: false, data: {}, extra: {} }] };
  assert(helperFrameDocument("<p>hello</p>", { ...context, iframeName: "</script><script>bad()" }).includes("\\u003c/script>"), "bootstrap JSON escape");
  const root = document.createElement("div"); document.body.append(root);
  const signatures = new WeakMap<Element, string>(), sources = new WeakMap<Element, string>();
  const draft = (label: string) => {
    const host = document.createElement("div"), row = document.createElement("div"); row.dataset.nodeId = "node";
    const avatar = document.createElement("button"); avatar.textContent = label;
    const stack = document.createElement("div"), bubble = document.createElement("div"); bubble.className = "ggai-chat-bubble"; bubble.dataset.index = "0";
    bubble.textContent = "source"; sources.set(bubble, "session/source"); stack.append(bubble); row.append(avatar, stack); host.append(row); return host;
  };
  reconcileHelperRows(root, draft("old"), signatures, sources);
  const bubble = root.querySelector<HTMLElement>(".ggai-chat-bubble")!;
  const runtime = new HelperRuntime();
  const calls: string[] = [];
  (window as any).debug = { calls, loads: 0 };
  const source = '<html><body><button id="button">test</button><script>window.count=(window.count||0)+1; let blocked=false;try{parent.document.body}catch(e){blocked=true;} triggerSlash("boot:"+count+":"+blocked+":"+getCurrentMessageId()+":"+getChatMessages(-1)[0].message); window.addEventListener("message",e=>{if(e.data=== "probe")triggerSlash("probe:"+count+":"+getLastMessageId())});<\/script></body></html>'.replace("<\\/script>", "</script>");
  const host = { canRun: () => true, triggerSlash: async (command: string) => { calls.push(command); if (command === "fail") throw new Error("expected failure"); return "result"; }, renderText: (el: HTMLElement, text: string) => { el.textContent = text; } };
  runtime.render(bubble, source, context, host);
  const iframe = bubble.querySelector("iframe")!;
  iframe.addEventListener("load", () => { (window as any).debug.loads++; });
  assert(iframe.getAttribute("sandbox") === "allow-scripts", "opaque sandbox required");
  await until(() => calls.length > 0);
  assert(calls[0] === "boot:1:true:0:Hello", "iframe execution, sandbox and synchronous API");
  reconcileHelperRows(root, ["node"], signatures, sources);
  assert(root.querySelector("iframe") === iframe && iframe.isConnected, "data-only retained row keeps running frame connected");
  reconcileHelperRows(root, draft("new"), signatures, sources);
  assert(root.querySelector("iframe") === iframe, "same iframe node after surrounding row change");
  assert(root.querySelector("button")!.textContent === "new", "surrounding controls updated");
  runtime.render(bubble, source, { ...context, messages: [...context.messages, { ...context.messages[0], message_id: 1 }] }, host);
  await pause(50);
  iframe.contentWindow!.postMessage("probe", "*");
  await until(() => calls.length > 1);
  assert(calls[1] === "probe:1:1", "iframe not reloaded and snapshot updated");
  assert(calls.filter(x => x.startsWith("boot:")).length === 1, "single initialization");
  let release: () => void = () => {};
  let signal: AbortSignal | undefined;
  const pendingBubble = document.createElement("div"); document.body.append(pendingBubble);
  const slowCalls: string[] = [];
  runtime.render(pendingBubble, '<html><script>triggerSlash("slow");triggerSlash("later");<\/script></html>', context, {
    ...host, triggerSlash: async (command, abort) => { slowCalls.push(command); signal = abort; await new Promise<void>(resolve => { release = resolve; }); return "finished"; },
  });
  await until(() => slowCalls.length === 1);
  runtime.release(pendingBubble); release(); await pause(50);
  assert(signal?.aborted, "frame disposal aborts in-flight host request");
  assert(slowCalls.join() === "slow", "queued requests do not run after disposal");
  const moduleBubble = document.createElement("div"); document.body.append(moduleBubble);
  const moduleCalls: string[] = [];
  runtime.render(moduleBubble, '<html><script type="module">const result=await triggerSlash("module-first"); await triggerSlash(result);<\/script></html>', context, {
    ...host, triggerSlash: async command => { moduleCalls.push(command); return "module-second"; },
  });
  await until(() => moduleCalls.length === 2);
  assert(moduleCalls.join() === "module-first,module-second", "top-level await must not deadlock iframe loading");
  const changed = draft("new");
  sources.set(changed.querySelector(".ggai-chat-bubble")!, "another-session/source");
  reconcileHelperRows(root, changed, signatures, sources);
  assert(!iframe.isConnected, "same rendered HTML in another session must not reuse old script");
  const newBubble = root.querySelector<HTMLElement>(".ggai-chat-bubble")!;
  runtime.render(newBubble, source, context, host);
  const disabledFrame = newBubble.querySelector("iframe")!;
  const disabled = draft("new");
  sources.set(disabled.querySelector(".ggai-chat-bubble")!, "another-session/source");
  reconcileHelperRows(root, disabled, signatures, sources, false);
  assert(!disabledFrame.isConnected && !root.querySelector("iframe"), "disabling Helper removes a frame even when static HTML/source match");
  root.remove(); runtime.sweep();
  assert(!iframe.isConnected, "detached iframe disposed");
  runtime.dispose();
  const result = document.createElement("pre"); result.id = "result"; result.textContent = "HELPER_BROWSER_PASS"; document.body.append(result);
}
main().catch(error => { document.body.dataset.failure = String(error.stack ?? error) + " / " + document.body.innerText; });

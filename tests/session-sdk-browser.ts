import { SessionSdkEditor } from "../src/session/view-sdk-editor";
import { EditGuard, runWhenImeIdle, installGlobalImeTracker } from "../src/views/edit-guard";
const assert = (value: unknown, message: string) => { if (!value) throw new Error("SDK view: " + message); };
export async function testSdkView() {
  const disposers: (() => void)[] = [];
  installGlobalImeTracker(fn => disposers.push(fn));
  const root = document.createElement("div"); document.body.append(root);
  let text = "first\nsecond", leafId = "root", file = "session", commits = 0, closed = false;
  let listener = () => {};
  const connection: any = {
    apiVersion: 1, state: () => ({ file, deleted: false, persistence: "saved" }),
    document: () => ({ text, leafId }),
    subscribe: (fn: () => void) => { listener = fn; return () => { listener = () => {}; }; },
    dispose: () => { closed = true; },
    save: async () => ({ ok: true, applied: true }),
    edit: async (command: any) => {
      if (command.expectedText !== text || command.expectedLeafId !== leafId)
        return { ok: false, applied: false, reason: "conflict" };
      text = command.patches[0].spans[0].text; leafId = command.id; commits++; listener();
      return { ok: true, applied: true };
    },
  };
  class ItemView {
    contentEl = root;
    async setState() {}
    registerDomEvent(el: EventTarget, type: string, fn: EventListener) {
      el.addEventListener(type, fn); disposers.push(() => el.removeEventListener(type, fn));
    }
  }
  const view: any = (window as any).createSdkViewProbe({
    ItemView, Notice: class {}, SessionSdkEditor, EditGuard, runWhenImeIdle,
  }, { connectSessionView: async () => connection });
  await view.onOpen(); await view.setState({ sessionFile: file }, {});
  const input = root.querySelector("textarea")!;
  assert(input.value === text, "third view uses SDK document");
  input.focus(); input.setSelectionRange(2, 2);
  input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  input.value = "한글"; input.dispatchEvent(new Event("input"));
  assert(view.editor.draft === "한글" && commits === 0, "composition updates draft without committing");
  listener(); assert(input.value === "한글", "notification cannot replace composing draft");
  input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  await view.flushPendingEdits();
  assert(text === "한글" && document.activeElement === input, "commit preserves focused DOM");
  const original = input;
  file = "renamed"; listener();
  assert(view.getSessionFile() === "renamed" && original === root.querySelector("textarea"), "rename does not recreate editor");
  input.value = "local draft"; input.dispatchEvent(new Event("input"));
  text = "remote"; leafId = "remote-node"; listener();
  let conflict = false;
  try { await view.flushPendingEdits(); } catch { conflict = true; }
  assert(conflict && input.value === "local draft" && text === "remote", "conflict preserves both inputs");
  view.editor.draft = view.editor.baseline; view.editor.refresh(); input.value = text;
  await view.onClose();
  assert(closed, "view close disposes connection");
  disposers.forEach(fn => fn()); root.remove();
}

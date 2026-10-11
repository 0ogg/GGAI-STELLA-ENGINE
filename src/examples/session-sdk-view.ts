import { ItemView, Notice, type WorkspaceLeaf } from "obsidian";
import type { SessionHostView } from "../views/session-host";
import type { SessionPresentation } from "../session/presentation-registry";
import type { SessionViewConnection } from "../session/view-sdk";
import { SessionSdkEditor } from "../session/view-sdk-editor";
import { EditGuard, runWhenImeIdle } from "../views/edit-guard";

export const SDK_EXAMPLE_VIEW = "stella-sdk-example";
export interface SessionViewEngine {
  readonly sessionViewApiVersion: number;
  connectSessionView(file: string): Promise<SessionViewConnection>;
  registerSessionPresentation(definition: SessionPresentation): () => void;
}

/** Opt-in development example, NOT registered in the normal plugin UI. */
export class SessionSdkExampleView extends ItemView implements SessionHostView {
  private connection?: SessionViewConnection;
  private editor?: SessionSdkEditor;
  private input?: HTMLTextAreaElement;
  private off?: () => void;
  private guard = new EditGuard();
  private epoch = 0;
  private timer: number | undefined;
  private saving: Promise<void> | null = null;
  constructor(leaf: WorkspaceLeaf, private engine: SessionViewEngine) { super(leaf); }
  getViewType() { return SDK_EXAMPLE_VIEW; }
  getDisplayText() { return "세션 SDK 예제"; }
  getSessionFile() { return this.connection?.state().file ?? null; }
  getState() { return { sessionFile: this.getSessionFile() }; }
  isGenerating() { return false; } // This v1 example does not offer AI generation.
  isBusyEditing() { return this.guard.isEditing() || !!this.editor?.dirty || !!this.saving; }
  scrollToNode(_nodeId: string) { return false; }
  retargetSessionFile(_oldFile: string, _newFile: string) { /* bound connection follows store identity */ }
  async onOpen() {
    const input = this.contentEl.createEl("textarea", { attr: { "aria-label": "세션 원문" } });
    input.style.width = "100%"; input.style.height = "100%";
    this.input = input; input.value = this.editor?.draft ?? ""; this.guard.attach(input);
    this.registerDomEvent(input, "input", () => {
      if (this.editor) this.editor.draft = input.value;
      if (!this.guard.isComposing) this.autoFlush();
    });
    this.registerDomEvent(input, "compositionend", () => {
      if (this.editor) this.editor.draft = input.value;
      this.autoFlush();
    });
    this.registerDomEvent(input, "blur", () => this.autoFlush());
    this.registerDomEvent(window, "blur", () => this.autoFlush());
    this.registerDomEvent(document, "visibilitychange", () => { if (document.hidden) this.autoFlush(); });
  }
  private autoFlush() {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      void this.flushPendingEdits().catch(error => new Notice(String(error)));
    }, 350);
  }
  private refresh() {
    const epoch = this.epoch;
    runWhenImeIdle(() => {
      if (epoch !== this.epoch || !this.connection || this.connection.state().deleted ||
          this.guard.isEditing() || this.guard.isSavingSelf || this.saving) return;
      if (this.editor?.refresh() && this.input && this.input.value !== this.editor.draft) {
        const top = this.input.scrollTop;
        this.input.value = this.editor.draft; this.input.scrollTop = top;
      }
    });
  }
  async setState(state: unknown, result: any) {
    const file = (state as { sessionFile?: string })?.sessionFile;
    if (typeof file !== "string" || file === this.getSessionFile()) return;
    await this.flushPendingEdits();
    const epoch = ++this.epoch;
    const connection = await this.engine.connectSessionView(file);
    if (epoch !== this.epoch) { connection.dispose(); return; }
    this.off?.(); this.connection?.dispose();
    this.connection = connection; this.editor = new SessionSdkEditor(connection);
    if (this.input) this.input.value = this.editor.draft;
    this.off = connection.subscribe(() => this.refresh());
    await super.setState(state, result);
  }
  async flushPendingEdits() {
    if (this.timer !== undefined) { window.clearTimeout(this.timer); this.timer = undefined; }
    if (this.saving) await this.saving;
    if (!this.editor) return;
    const editor = this.editor;
    const saving = this.guard.runSave(() => editor.flush());
    this.saving = saving;
    try { await saving; } finally { if (this.saving === saving) this.saving = null; }
    if (editor.dirty) await this.flushPendingEdits();
    else this.refresh();
  }
  async onClose() {
    await this.flushPendingEdits();
    ++this.epoch; this.off?.(); this.connection?.dispose(); this.connection = undefined;
  }
}

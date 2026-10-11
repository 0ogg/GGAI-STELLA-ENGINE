import type { SessionViewConnection } from "./view-sdk";

/** Minimal third-view editor model: only public SDK calls; draft survives failed approval. */
export class SessionSdkEditor {
  private baseline: string;
  private leaf: string;
  draft: string;
  constructor(readonly connection: SessionViewConnection) {
    const doc = connection.document();
    this.baseline = this.draft = doc.text;
    this.leaf = doc.leafId;
  }
  get dirty() { return this.draft !== this.baseline; }
  refresh(): boolean {
    if (this.dirty) return false;
    const doc = this.connection.document();
    this.baseline = this.draft = doc.text; this.leaf = doc.leafId;
    return true;
  }
  async flush(): Promise<void> {
    if (!this.dirty) {
      if (this.connection.state().persistence === "failed") {
        const saved = await this.connection.save();
        if (!saved.ok) throw new Error(saved.reason);
      }
      return;
    }
    const text = this.draft, id = crypto.randomUUID();
    const result = await this.connection.edit({
      id, createdAt: Date.now(), kind: "user-edit",
      expectedLeafId: this.leaf, expectedText: this.baseline,
      patches: [{ op: "replace", from: 0, to: this.baseline.length, spans: [{ author: "user", text }] }],
    });
    if (result.applied) {
      this.baseline = text;
      // Capture the approved command leaf, not a newer concurrent edit.
      this.leaf = id;
    }
    if (!result.ok) throw new Error(result.reason);
  }
}

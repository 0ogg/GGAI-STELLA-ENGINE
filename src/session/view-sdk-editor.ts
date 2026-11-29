import type { SessionViewConnection } from "./view-sdk";
import { rangePatch, textDiff } from "../util/session-diff";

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
    // 바뀐 구간만 보낸다 — 원고 전체를 갈아 끼우면 AI 가 쓴 글이 전부 '사용자 글'이 되고,
    // 챗 세션에서는 모든 말풍선이 첫 말풍선 하나로 합쳐진다(내부 편집기와 같은 최소 범위 정책).
    const diff = textDiff(this.baseline, text)!;
    const result = await this.connection.edit({
      id, createdAt: Date.now(), kind: "user-edit",
      expectedLeafId: this.leaf, expectedText: this.baseline,
      patches: [rangePatch(diff.from, diff.to, diff.inserted, this.baseline.length)],
    });
    if (result.applied) {
      this.baseline = text;
      // Capture the approved command leaf, not a newer concurrent edit.
      this.leaf = id;
    }
    if (!result.ok) throw new Error(result.reason);
  }
}

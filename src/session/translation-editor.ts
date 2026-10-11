import type { SessionTranslations } from "../types/media";
import type { TranslationParagraph } from "./translation-document";
import { translationStamp, type TranslationCommand } from "./translation-command";

/** View-independent edit buffer. Coordinates address an occurrence, never a shared hash alone. */
export interface LinkedTranslationEdit {
  readonly paragraph: TranslationParagraph;
  stamp: string;
  baseline: string;
  text: string;
}
export function openTranslationEdit(paragraph: TranslationParagraph, doc: SessionTranslations | null, text = paragraph.text): LinkedTranslationEdit {
  return { paragraph, stamp: doc ? translationStamp(doc, paragraph.hash) : "", baseline: text, text };
}
export function translationEditChanged(edit: LinkedTranslationEdit): boolean {
  return edit.text !== edit.baseline && !(edit.text.trim() === "" && edit.baseline.trim() !== "");
}
/** One batch approval, so a stale later paragraph cannot partially commit earlier edits. */
export function buildTranslationEditCommand(edits: readonly LinkedTranslationEdit[], pending: boolean): TranslationCommand {
  const changed = edits.filter(translationEditChanged);
  const byHash = new Map<string, LinkedTranslationEdit>();
  for (const edit of changed) {
    const previous = byHash.get(edit.paragraph.hash);
    if (previous !== undefined && previous.text !== edit.text)
      throw new Error("같은 번역 키를 공유하는 문단을 서로 다르게 수정했습니다. 한 문단씩 확정해 주세요.");
    byHash.set(edit.paragraph.hash, edit);
  }
  return {
    expected: changed.map(e => ({ hash: e.paragraph.hash, stamp: e.stamp })),
    operations: [...byHash].map(([hash, edit]) => {
      const text = edit.text;
      return { type: "record" as const, input: { hash, source: edit.paragraph.source, text, kind: "user-edit" as const }, pending };
    }),
  };
}
export function acceptTranslationEdits(edits: readonly LinkedTranslationEdit[], doc: SessionTranslations): void {
  for (const edit of edits) {
    if (translationEditChanged(edit)) {
      edit.stamp = translationStamp(doc, edit.paragraph.hash);
      edit.baseline = edit.text;
    }
  }
}

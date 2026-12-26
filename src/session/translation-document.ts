import type { SessionTranslations, TranslationVariantKind } from "../types/media";
import { getActiveTranslation, type ParagraphToken } from "../util/translate-paragraphs";

interface LinkedRange {
  /** UTF-16 positions in this source slice, not in the whole session or DOM. */
  readonly sourceFrom: number;
  readonly sourceTo: number;
  /** UTF-16 positions before view-specific macros/Markdown/HTML formatting. */
  readonly displayFrom: number;
  readonly displayTo: number;
  readonly text: string;
}
export interface TranslationParagraph extends LinkedRange {
  readonly kind: "paragraph";
  /** Legacy translation lookup key, NOT a unique paragraph identity or edit authority. */
  readonly hash: string;
  readonly source: string;
  readonly translation: Readonly<{ id: string; kind: TranslationVariantKind }> | null;
}
export interface TranslationSeparator extends LinkedRange { readonly kind: "separator" }
export type TranslationSegment = TranslationParagraph | TranslationSeparator;
export interface TranslationDocument {
  readonly segments: readonly TranslationSegment[];
  readonly paragraphs: readonly TranslationParagraph[];
  readonly sourceLength: number;
  readonly displayLength: number;
  readonly text: string;
}

/**
 * Read-only linked translation projection shared by novel and chat.
 * Tokenization owns context-sensitive/legacy keys. Callers slicing messages must seed
 * tokenizeParagraphs with the preceding source paragraph. Repeated keys stay distinct.
 * Variants, undo/redo, pending reflections and pending drafts are never rewritten or consumed.
 * This snapshot is not a persistence document or permission to apply a future edit.
 */
export function projectTranslationDocument(
  tokens: readonly ParagraphToken[],
  translations: SessionTranslations | null,
): TranslationDocument {
  let sourceFrom = 0, displayFrom = 0;
  const segments: TranslationSegment[] = [], paragraphs: TranslationParagraph[] = [];
  for (const token of tokens) {
    const source = token.kind === "separator" ? token.text : token.source;
    const active = token.kind === "paragraph" && translations
      ? getActiveTranslation(translations, token.hash, source) : null;
    const text = active?.text ?? source;
    const range = { sourceFrom, sourceTo: sourceFrom + source.length, displayFrom, displayTo: displayFrom + text.length, text };
    const segment: TranslationSegment = token.kind === "separator"
      ? Object.freeze({ ...range, kind: "separator" as const })
      : Object.freeze({ ...range, kind: "paragraph" as const, hash: token.hash, source,
          translation: active ? Object.freeze({ id: active.id, kind: active.kind }) : null });
    segments.push(segment);
    if (segment.kind === "paragraph") paragraphs.push(segment);
    sourceFrom = range.sourceTo; displayFrom = range.displayTo;
  }
  // Do not join the entire displayed manuscript unless a text consumer actually needs it.
  let text: string | undefined;
  return Object.freeze({ segments: Object.freeze(segments), paragraphs: Object.freeze(paragraphs),
    sourceLength: sourceFrom, displayLength: displayFrom,
    get text() { return text ??= segments.map(segment => segment.text).join(""); },
  });
}


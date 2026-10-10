import type { SessionTranslations } from "../types/media";
export interface SetTranslationDraft { expectedDraft: string; draft: string }
export type TranslationDraftResult =
  | { ok: true; changed: boolean }
  | { ok: false; reason: "unsupported-schema" | "invalid-command" | "stale-draft" | "detached-document" };

/** Compare-and-set of the author draft only. No trimming, conversion, variant cleanup or I/O. */
export function setTranslationDraft(translations: SessionTranslations, command: SetTranslationDraft): TranslationDraftResult {
  if (translations.schemaVersion !== 1) return { ok: false, reason: "unsupported-schema" };
  if (!command || typeof command.expectedDraft !== "string" || typeof command.draft !== "string"
    || (translations.proDraft !== undefined && typeof translations.proDraft !== "string"))
    return { ok: false, reason: "invalid-command" };
  const current = translations.proDraft ?? "";
  if (current === command.draft) return { ok: true, changed: false };
  if (current !== command.expectedDraft) return { ok: false, reason: "stale-draft" };
  if (command.draft === "") delete translations.proDraft;
  else translations.proDraft = command.draft;
  return { ok: true, changed: true };
}


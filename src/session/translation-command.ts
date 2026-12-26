import type { SessionTranslations, TranslationUndoItem, TranslationVariant } from "../types/media";
import { carryParagraphTranslations, clearPendingReflections, discardPendingReflections, legacyParagraphKey, recordTranslationVariant, resolvePendingEditVariants, setActiveTranslationVariant, pushTranslationUndoEntry, undoLastTranslation, redoLastTranslation, upsertPendingReflection, type RecordTranslationInput, type UndoTranslationResult, type RedoTranslationResult, type PendingReflectionSummary } from "../util/translate-paragraphs";
import { setTranslationDraft } from "./translation-draft-command";

/** Captures only addressed records, including legacy fallback and pending work. Never a hash-only authority. */
export function translationStamp(doc: SessionTranslations, hash: string): string {
  const legacy = legacyParagraphKey(hash);
  return JSON.stringify([doc.paragraphs[hash] ?? null, doc.paragraphs[legacy] ?? null,
    doc.pendingReflections?.[hash] ?? null, doc.pendingReflections?.[legacy] ?? null]);
}
export type TranslationOperation =
  | { type: "record"; input: RecordTranslationInput; pending?: boolean }
  | { type: "select"; hash: string; variantId: string }
  | { type: "resolve"; hashes: string[] }
  | { type: "clear-pending"; hashes: string[] }
  | { type: "discard-pending" }
  | { type: "draft"; expectedDraft: string; draft: string }
  | { type: "consume-draft"; prefix: string }
  | { type: "display"; mode: "source" | "translation" }
  | { type: "push-undo"; items: TranslationUndoItem[] }
  /** 원문 수정으로 키만 달라진 문단의 번역을 새 키로 잇는다. store 의 원문 수정 관문이 낸다. */
  | { type: "carry"; pairs: { from: string; to: string }[] }
  | { type: "undo" | "redo" };
export interface TranslationCommand {
  source?: { expectedLeafId: string; expectedText: string };
  expected?: { hash: string; stamp: string }[];
  operations: TranslationOperation[];
}
export interface TranslationOutcome {
  variants: TranslationVariant[];
  undo?: UndoTranslationResult | null;
  redo?: RedoTranslationResult | null;
  discarded?: PendingReflectionSummary;
  /** carry 로 새 키에 이어 붙인 건수. */
  carried?: number;
  draft: string;
}
export type TranslationCommandResult = { ok: true; value: TranslationOutcome }
  | { ok: false; reason: string };
export type PreparedTranslation = { ok: true; next: SessionTranslations; value: TranslationOutcome }
  | { ok: false; reason: string };

/** Copy-on-write staging: untouched entries/variants retain identity; no disk, DOM or source mutation. */
export function prepareTranslationCommand(doc: SessionTranslations, command: TranslationCommand): PreparedTranslation {
  if (doc.schemaVersion !== 1) return { ok: false, reason: "unsupported-schema" };
  if (!command || !Array.isArray(command.operations) || (command.expected !== undefined && !Array.isArray(command.expected)))
    return { ok: false, reason: "invalid-command" };
  const safeKey = (key: unknown): key is string => typeof key === "string" && key.length > 0 && !["__proto__", "constructor", "prototype"].includes(key);
  if ((command.expected ?? []).some(e => !e || !safeKey(e.hash) || typeof e.stamp !== "string")) return { ok: false, reason: "invalid-command" };
  for (const e of command.expected ?? [])
    if (translationStamp(doc, e.hash) !== e.stamp) return { ok: false, reason: "stale-translation" };
  // Internal overlay only: publish copies own touched entries into the existing plain map.
  // Avoid copying a long manuscript\'s entire paragraph index for a one-paragraph command.
  const next: SessionTranslations = { ...doc, paragraphs: Object.create(doc.paragraphs),
    ...(doc.pendingReflections ? { pendingReflections: { ...doc.pendingReflections } } : {}),
    ...(doc.undoStack ? { undoStack: [...doc.undoStack] } : {}),
    ...(doc.redoStack ? { redoStack: [...doc.redoStack] } : {}) };
  const copied = new Set<string>();
  const copy = (hash: string, includeLegacy = true) => {
    for (const key of new Set(includeLegacy ? [hash, legacyParagraphKey(hash)] : [hash])) {
      const entry = next.paragraphs[key];
      if (entry && !copied.has(key)) {
        next.paragraphs[key] = { ...entry, variants: { ...entry.variants } };
        copied.add(key);
      }
    }
  };
  const value: TranslationOutcome = { variants: [], draft: doc.pendingDraft ?? "" };
  try {
    for (const op of command.operations) {
      switch (op.type) {
        case "record":
          if (!op.input || !safeKey(op.input.hash) || typeof op.input.source !== "string" || typeof op.input.text !== "string") throw Error("invalid-record");
          copy(op.input.hash, false);
          value.variants.push(recordTranslationVariant(next, op.input));
          if (op.pending) upsertPendingReflection(next, op.input.hash, op.input.source, op.input.text, op.input.now);
          break;
        case "select":
          if (!safeKey(op.hash) || !safeKey(op.variantId)) throw Error("invalid-selection");
          copy(op.hash);
          if (!setActiveTranslationVariant(next, op.hash, op.variantId)) throw Error("missing-variant");
          break;
        case "resolve":
          if (!Array.isArray(op.hashes) || !op.hashes.every(safeKey)) throw Error("invalid-hashes");
          op.hashes.forEach(hash => copy(hash)); resolvePendingEditVariants(next, op.hashes); break;
        case "clear-pending":
          if (!Array.isArray(op.hashes) || !op.hashes.every(safeKey)) throw Error("invalid-hashes");
          clearPendingReflections(next, op.hashes); break;
        case "discard-pending":
          new Set([...Object.keys(doc.paragraphs), ...Object.keys(next.paragraphs)]).forEach(hash => copy(hash));
          for (const entry of Object.values(next.paragraphs)) {
            const active = entry.variants[entry.activeVariantId];
            if (active) entry.variants[active.id] = { ...active };
          }
          value.discarded = discardPendingReflections(next); break;
        case "draft": {
          const result = setTranslationDraft(next, op);
          if (!result.ok) throw Error(result.reason);
          break;
        }
        case "consume-draft": {
          if (typeof op.prefix !== "string" || (next.pendingDraft !== undefined && typeof next.pendingDraft !== "string")) throw Error("invalid-draft");
          const draft = next.pendingDraft ?? "";
          if (op.prefix && draft.startsWith(op.prefix)) {
            const rest = draft.slice(op.prefix.length).replace(/^\n+/, "");
            if (rest) next.pendingDraft = rest; else delete next.pendingDraft;
          }
          break;
        }
        case "display":
          if (op.mode !== "source" && op.mode !== "translation") throw Error("invalid-display");
          next.displayMode = op.mode; break;
        case "carry":
          if (!Array.isArray(op.pairs) || !op.pairs.every(p => p && safeKey(p.from) && safeKey(p.to))) throw Error("invalid-carry");
          value.carried = (value.carried ?? 0) + carryParagraphTranslations(next, op.pairs);
          if (next.pendingReflections && Object.keys(next.pendingReflections).length === 0) delete next.pendingReflections;
          break;
        case "push-undo": pushTranslationUndoEntry(next, op.items.map(i => ({ ...i, createdVariantIds: [...i.createdVariantIds] }))); break;
        case "undo":
          next.undoStack?.[next.undoStack.length - 1]?.items.forEach(i => copy(i.hash));
          value.undo = undoLastTranslation(next); break;
        case "redo":
          next.redoStack?.[next.redoStack.length - 1]?.items.forEach(i => copy(i.hash));
          value.redo = redoLastTranslation(next); break;
        default: throw Error("invalid-operation");
      }
    }
  } catch (err) { return { ok: false, reason: err instanceof Error ? err.message : "invalid-command" }; }
  value.draft = next.pendingDraft ?? "";
  return { ok: true, next, value };
}
export function publishTranslationCommand(doc: SessionTranslations, prepared: Extract<PreparedTranslation, { ok: true }>): void {
  for (const key of ["pendingDraft", "pendingReflections"] as const)
    if (!(key in prepared.next)) delete doc[key];
  const { paragraphs, ...fields } = prepared.next;
  for (const [hash, entry] of Object.entries(paragraphs)) Object.defineProperty(doc.paragraphs, hash, {
    value: entry, enumerable: true, configurable: true, writable: true,
  });
  Object.assign(doc, fields);
}

import { trimIncompleteTail } from "../util/trim-incomplete";

export interface GenerationPostprocessInput {
  text: string;
  trimIncomplete: boolean;
  /** Keep existing policy differences (novel invisible characters vs chat whitespace). */
  hasContent: (text: string) => boolean;
  isCurrent: () => boolean;
  applyRegex: (text: string) => Promise<string>;
  /** The caller must use the store's ownership-checked mutation, never a node reference. */
  commit: (text: string) => void;
}

export type GenerationPostprocessResult =
  | { ok: true; text: string }
  | { ok: false; reason: "stale-generation" };

/** Output only: never changes the request, renders, persists, or fires completion hooks. */
export async function postprocessGeneration(input: GenerationPostprocessInput): Promise<GenerationPostprocessResult> {
  if (!input.isCurrent()) return { ok: false, reason: "stale-generation" };
  let text = input.text;
  if (input.trimIncomplete && input.hasContent(text)) {
    const trimmed = trimIncompleteTail(text);
    if (trimmed !== text && input.hasContent(trimmed)) {
      input.commit(trimmed);
      text = trimmed;
    }
  }
  if (input.hasContent(text)) {
    const regexed = await input.applyRegex(text);
    // Even an unchanged result cannot authorize saving a different session/job.
    if (!input.isCurrent()) return { ok: false, reason: "stale-generation" };
    if (regexed !== text) {
      input.commit(regexed);
      text = regexed;
    }
  }
  return { ok: true, text };
}

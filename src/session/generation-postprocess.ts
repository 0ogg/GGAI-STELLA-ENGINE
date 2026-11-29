import { trimIncompleteTail } from "../util/trim-incomplete";
import { trimChatCompletionOutput, type ChatCompletionNames } from "../util/text-completion-prompt";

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

/**
 * 생성 엔진 밖에서 메시지 한 개를 받는 경로(선채팅, QR `/impersonate`)의 마무리 — 생성 엔진과 같은
 * 규칙(그룹 이름 턴 자르기 → 미완성 문장 자르기 → 저장 원문 정규식)을 같은 함수로 적용한다.
 * 경로마다 다시 구현하면 한쪽만 고쳐져 결과가 달라진다. 정규식을 뒤 단계(appendSessionMessage)가
 * 이미 적용하는 경로는 `applyRegex` 를 넘기지 않는다.
 */
export async function finishSingleMessage(input: {
  text: string;
  names?: ChatCompletionNames;
  trimIncomplete: boolean;
  applyRegex?: (text: string) => Promise<string>;
}): Promise<string> {
  let text = input.text.trim();
  if (input.names) text = trimChatCompletionOutput(text, input.names, { dropIncompleteTail: false });
  const result = await postprocessGeneration({
    text, trimIncomplete: input.trimIncomplete, hasContent: (t) => !!t.trim(), isCurrent: () => true,
    applyRegex: input.applyRegex ?? (async (t) => t), commit: () => undefined,
  });
  return result.ok ? result.text : text;
}

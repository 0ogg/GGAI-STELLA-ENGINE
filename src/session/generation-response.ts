import type { GenerationTransportEvent } from "./generation-transport";
import { anchorSkipStreaming } from "../util/continuation-anchor";

export interface GenerationResponseBuffer {
  accumulatedText: string;
  rawText?: string;
  lastRaw?: unknown;
}

/** Accumulates one response; persistence and painting remain explicit caller effects. */
export function accumulateGenerationResponse(
  buffer: GenerationResponseBuffer,
  event: GenerationTransportEvent,
  policy: {
    anchor?: string;
    parentText?: string;
    transformTextResponse?: (text: string) => string;
  } = {},
): { apply: boolean; usage?: { inputTokens: number; outputTokens: number } } {
  if (event.type === "text-response") {
    const text = event.response.text ?? "";
    buffer.accumulatedText = policy.transformTextResponse?.(text) ?? text;
    return { apply: true, usage: event.response.usage };
  }
  if (event.type === "text-delta") {
    if (policy.anchor) {
      buffer.rawText = (buffer.rawText ?? "") + event.delta;
      const skip = anchorSkipStreaming(buffer.rawText, policy.anchor, policy.parentText);
      buffer.accumulatedText = skip === null ? "" : buffer.rawText.slice(skip);
    } else {
      buffer.accumulatedText += event.delta;
    }
    return { apply: true };
  }
  if (event.type === "done") {
    buffer.lastRaw = event.response.raw;
    const text = event.response.text ?? "";
    // Never replace streamed text with a second copy in the final response.
    const apply = text.length > 0 && (buffer.rawText ?? buffer.accumulatedText) === "";
    if (apply) {
      // Anchor output remains pending until the existing final seam pass.
      if (policy.anchor) buffer.rawText = text;
      else buffer.accumulatedText = text;
    }
    return { apply, usage: event.response.usage };
  }
  return { apply: false };
}

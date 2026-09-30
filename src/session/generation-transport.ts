import type { AIService, ChatMessage, ChatResponse, ChatStreamEvent } from "../services/ai-service";

/** Structural subset of the planner payload; excludes preview/context/UI dependencies. */
export type GenerationWirePayload = { kind: "text"; prompt: string } | { kind: "chat"; messages: ChatMessage[] };

export type GenerationTransport = Pick<AIService, "isAvailable" | "generate" | "chatStream">;
export type GenerationTransportEvent =
  | Exclude<ChatStreamEvent, { type: "error" }>
  | { type: "text-response"; response: ChatResponse };

/** Sends the planner's payload unchanged through AIService; no session writes or rendering. */
export async function* streamSessionGeneration(ai: GenerationTransport, input: {
  payload: GenerationWirePayload;
  profileId: string;
  paramsOverride: Record<string, unknown> | undefined;
  signal: AbortSignal;
  label: string;
  isCurrent: () => boolean;
}): AsyncGenerator<GenerationTransportEvent> {
  if (!input.isCurrent()) return;
  if (input.signal.aborted) throw Object.assign(new Error("생성이 취소되었습니다."), { code: "cancelled" });
  if (!ai.isAvailable()) throw new Error("GGAI Core를 사용할 수 없습니다.");
  const common = {
    profileId: input.profileId, paramsOverride: input.paramsOverride,
    signal: input.signal, label: input.label,
  };
  if (input.payload.kind === "text") {
    const response = await ai.generate({ ...common, prompt: input.payload.prompt });
    if (input.isCurrent()) yield { type: "text-response", response };
    return;
  }
  for await (const event of ai.chatStream({ ...common, messages: input.payload.messages })) {
    if (!input.isCurrent()) return;
    if (event.type === "error") {
      throw Object.assign(new Error(event.error.message), { code: event.error.code });
    }
    yield event;
  }
}

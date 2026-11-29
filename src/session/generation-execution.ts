import { streamSessionGeneration, type GenerationTransport, type GenerationTransportEvent } from "./generation-transport";
import { accumulateGenerationResponse, type GenerationResponseBuffer } from "./generation-response";
import { postprocessGeneration } from "./generation-postprocess";
import { completeSessionGeneration } from "./generation-completion";
import type { FinishSessionGeneration, GenerationMutationResult } from "./generation";

export interface RunningGeneration extends GenerationResponseBuffer {
  nodeId: string;
  abort: AbortController;
}
export interface SettledGeneration {
  text: string;
  blank: boolean;
  aborted: boolean;
  emptyResponse: boolean;
}
type CompletionPorts = Omit<Parameters<typeof completeSessionGeneration>[0], "hasContent" | "aborted" | "emptyResponse">;

/** Native adapters supply policies and effects, not execution order or stream loops. */
export interface SessionGenerationExecution {
  nodeId: string;
  ai: GenerationTransport;
  request: Omit<Parameters<typeof streamSessionGeneration>[1], "signal" | "isCurrent">;
  canStart: () => boolean;
  isCurrent: () => boolean;
  begin: () => GenerationMutationResult;
  update: (text: string) => GenerationMutationResult;
  finish: (input: FinishSessionGeneration) => GenerationMutationResult;
  release: () => void;
  consumed: Pick<FinishSessionGeneration, "variables" | "timingStates">;
  responsePolicy?: Parameters<typeof accumulateGenerationResponse>[2];
  finalizeContinuation?: (raw: string) => { ok: true; text: string } | { ok: false };
  normalizeOutput?: (text: string) => string;
  hasContent: (text: string) => boolean;
  trimIncomplete: boolean;
  applyRegex: (text: string) => Promise<string>;
  onRejected: () => void;
  onStarted: (state: RunningGeneration) => void;
  onResponse?: (event: GenerationTransportEvent, state: RunningGeneration) => void;
  onNormalized?: (state: RunningGeneration) => void;
  onEmptyResponse?: (kind: "text" | "chat", state: RunningGeneration) => void;
  onError: (error: unknown, aborted: boolean, state: RunningGeneration) => void;
  beforeOutput?: () => void;
  onSettled: (result: SettledGeneration) => void;
  completion: (result: SettledGeneration) => CompletionPorts;
  onCompleted?: () => void;
  onReleased: () => void;
}

/** One owner for prepare -> begin -> receive -> settle -> persist/complete -> release. */
export async function runSessionGeneration(
  prepare: () => Promise<SessionGenerationExecution | undefined>,
): Promise<void> {
  const run = await prepare();
  if (!run || !run.canStart()) return;
  if (!run.begin().ok) { run.onRejected(); return; }
  try {
    const state: RunningGeneration = { nodeId: run.nodeId, abort: new AbortController(), accumulatedText: "" };
    run.onStarted(state);
    let usage = { inputTokens: 0, outputTokens: 0 };
    let aborted = false;
    let emptyResponse = false;
    const commit = (text: string): void => {
      if (!run.update(text).ok) throw new Error("생성 대상이 변경되어 결과 반영을 중단했습니다.");
      state.accumulatedText = text;
    };
    const finalizeSeam = (): void => {
      if (!run.finalizeContinuation || state.rawText === undefined) return;
      const result = run.finalizeContinuation(state.rawText);
      if (!result.ok) throw new Error("생성 대상이 변경되어 이음새 보정을 중단했습니다.");
      state.accumulatedText = result.text;
    };
    try {
      for await (const event of streamSessionGeneration(run.ai, {
        ...run.request, signal: state.abort.signal, isCurrent: run.isCurrent,
      })) {
        if (!run.isCurrent()) break;
        const received = accumulateGenerationResponse(state, event, run.responsePolicy);
        if (received.usage) usage = received.usage;
        if (received.apply) {
          commit(state.accumulatedText);
          run.onResponse?.(event, state);
        }
        if (run.onEmptyResponse && event.type === "text-response" && !event.response.text) {
          emptyResponse = true;
          run.onEmptyResponse("text", state);
        }
      }
      if (run.isCurrent() && run.request.payload.kind === "chat") {
        finalizeSeam();
        if (run.onEmptyResponse && state.accumulatedText.length === 0 && !state.abort.signal.aborted) {
          emptyResponse = true;
          run.onEmptyResponse("chat", state);
        }
      }
    } catch (error) {
      // 사용자 중단은 우리가 보낸 중단 신호로만 판정한다. Core 는 자체 요청 시간 초과도 같은
      // 'cancelled' 코드로 알리므로, 코드만으로 중단으로 보면 시간 초과가 아무 안내 없이 끝난다.
      aborted = state.abort.signal.aborted;
      run.onError(error, aborted, state);
    } finally {
      if (!run.isCurrent()) return;
      run.beforeOutput?.();
      finalizeSeam();
      if (run.normalizeOutput && state.accumulatedText) {
        commit(run.normalizeOutput(state.accumulatedText));
        run.onNormalized?.(state);
      }
      const processed = await postprocessGeneration({
        text: state.accumulatedText, trimIncomplete: run.trimIncomplete,
        hasContent: run.hasContent, isCurrent: run.isCurrent, applyRegex: run.applyRegex, commit,
      });
      if (!processed.ok || !run.isCurrent()) return;
      const result: SettledGeneration = {
        text: processed.text, blank: !run.hasContent(processed.text), aborted, emptyResponse,
      };
      const finished = run.finish({
        keep: !result.blank, tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, ...run.consumed,
      });
      if (!finished.ok) throw new Error("생성 대상이 변경되어 결과 확정을 중단했습니다.");
      run.onSettled(result);
      const completion = run.completion(result);
      const completed = await completeSessionGeneration({
        ...completion, hasContent: !result.blank, aborted, emptyResponse,
      });
      if (completed.status !== "stale" && completion.isCurrent()) run.onCompleted?.();
    }
  } finally {
    try { run.release(); } finally { run.onReleased(); }
  }
}

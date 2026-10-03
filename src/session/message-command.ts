import type { SessionNode, SessionMeta, StellaSession } from "../types/session";
import { buildSpans, pathToLeaf, spansToText } from "../util/session-text";

export interface AppendSessionMessage {
  expectedLeafId: string;
  expectedText: string;
  node: SessionNode;
  consumed?: Pick<SessionMeta, "variables" | "timingStates">;
}
export type AppendSessionMessageResult =
  | { ok: true; node: SessionNode }
  | { ok: false; reason: "busy" | "stale-document" | "duplicate-id" | "invalid-node" };

export interface SetSessionNodeSpeaker {
  nodeId: string;
  expectedSpeaker: string | undefined;
  speaker: string;
}
export type SetSessionNodeSpeakerResult =
  | { ok: true }
  | { ok: false; reason: "busy" | "stale-node" | "invalid-speaker" };

/** Metadata-only mutation: preserve text, attachments, node identity and branch history. */
export function setSessionNodeSpeaker(session: StellaSession, input: SetSessionNodeSpeaker): SetSessionNodeSpeakerResult {
  const node = Object.prototype.hasOwnProperty.call(session.nodes, input.nodeId)
    ? session.nodes[input.nodeId] : undefined;
  if (!node || node.speaker !== input.expectedSpeaker) return { ok: false, reason: "stale-node" };
  if (typeof input.speaker !== "string" || !input.speaker.trim()) return { ok: false, reason: "invalid-speaker" };
  node.speaker = input.speaker;
  return { ok: true };
}

/** Accept a completed message atomically; never rebuild existing nodes or unknown fields. */
export function appendSessionMessage(session: StellaSession, input: AppendSessionMessage,
  readText: () => string = () => spansToText(buildSpans(session, input.expectedLeafId))): AppendSessionMessageResult {
  const source = input.node;
  if (Object.prototype.hasOwnProperty.call(session.nodes, source.id)) return { ok: false, reason: "duplicate-id" };
  if (session.meta.activeLeafId !== input.expectedLeafId || source.parent !== input.expectedLeafId) {
    return { ok: false, reason: "stale-document" };
  }
  const path = pathToLeaf(session, input.expectedLeafId);
  if (!path.length || path[0].id !== session.meta.rootId || path[path.length - 1].id !== input.expectedLeafId ||
      path.some(node => session.nodes[node.id] !== node) ||
      readText() !== input.expectedText) {
    return { ok: false, reason: "stale-document" };
  }
  if (!source.id || !Number.isFinite(source.createdAt) ||
      (source.kind !== "user-write" && source.kind !== "ai-continue") ||
      source.patches.length !== 1 || source.patches[0].op !== "append") {
    return { ok: false, reason: "invalid-node" };
  }
  const spans = source.patches[0].spans;
  if (!spans.length || spans.some(span => typeof span.text !== "string" ||
      span.author !== (source.kind === "user-write" ? "user" : "ai"))) {
    return { ok: false, reason: "invalid-node" };
  }
  // Detach all caller-owned payloads before touching the shared session.
  let copied: { node: SessionNode; consumed?: AppendSessionMessage["consumed"] };
  try { copied = JSON.parse(JSON.stringify({ node: source, consumed: input.consumed })); }
  catch { return { ok: false, reason: "invalid-node" }; }
  Object.defineProperty(session.nodes, copied.node.id, {
    value: copied.node, enumerable: true, configurable: true, writable: true,
  });
  session.meta.activeLeafId = copied.node.id;
  if (copied.consumed) {
    session.meta.variables = copied.consumed.variables;
    session.meta.timingStates = copied.consumed.timingStates;
  }
  return { ok: true, node: copied.node };
}

import type { Patch, SessionNode, Span, StellaSession } from "../types/session";
import { buildSpans, pathToLeaf, spansLength, spansToText } from "../util/session-text";

/** UI-independent command. All positions are source UTF-16 offsets. */
export interface SessionEditCommand {
  id: string;
  expectedLeafId: string;
  expectedText: string;
  kind: "user-edit" | "user-write";
  patches: Patch[];
  createdAt: number;
}

export type SessionEditResult =
  | { ok: true; node: SessionNode }
  | { ok: false; reason: "stale-document" | "invalid-patch" | "duplicate-id" | "busy" };

/** Validate completely before mutation; only the store calls this in production. */
export function applySessionEdit(
  session: StellaSession,
  command: SessionEditCommand,
  readSpans: () => Span[] | { readonly text: string; readonly length: number } = () => buildSpans(session)
): SessionEditResult {
  if (Object.prototype.hasOwnProperty.call(session.nodes, command.id)) {
    return { ok: false, reason: "duplicate-id" };
  }
  if (session.meta.activeLeafId !== command.expectedLeafId || !session.nodes[command.expectedLeafId]) {
    return { ok: false, reason: "stale-document" };
  }
  const path = pathToLeaf(session, command.expectedLeafId);
  if (!path.length || path[0].id !== session.meta.rootId) return { ok: false, reason: "stale-document" };
  const source = readSpans();
  let length = Array.isArray(source) ? spansLength(source) : source.length;
  if ((Array.isArray(source) ? spansToText(source) : source.text) !== command.expectedText) return { ok: false, reason: "stale-document" };
  if (!command.id || !command.patches.length || !Number.isFinite(command.createdAt) ||
      (command.kind !== "user-write" && command.kind !== "user-edit")) {
    return { ok: false, reason: "invalid-patch" };
  }
  for (const patch of command.patches) {
    if (patch.op !== "append" && patch.op !== "replace" && patch.op !== "delete") {
      return { ok: false, reason: "invalid-patch" };
    }
    if (patch.op !== "delete" && patch.spans.some(s =>
      typeof s.text !== "string" || (s.author !== "user" && s.author !== "ai"))) {
      return { ok: false, reason: "invalid-patch" };
    }
    if (patch.op !== "append") {
      if (!Number.isInteger(patch.from) || !Number.isInteger(patch.to) ||
          patch.from < 0 || patch.to < patch.from || patch.to > length) {
        return { ok: false, reason: "invalid-patch" };
      }
    }
    if (patch.op !== "append") length -= patch.to - patch.from;
    if (patch.op !== "delete") length += spansLength(patch.spans);
  }
  const node: SessionNode = {
    id: command.id, parent: command.expectedLeafId, kind: command.kind,
    patches: command.patches.map(p => p.op === "delete" ? { ...p } :
      { ...p, spans: p.spans.map(s => ({ ...s })) }),
    createdAt: command.createdAt,
  };
  // Preserve shared object identities and unrecognized legacy fields.
  Object.defineProperty(session.nodes, node.id, {
    value: node, enumerable: true, configurable: true, writable: true,
  });
  session.meta.activeLeafId = node.id;
  return { ok: true, node };
}

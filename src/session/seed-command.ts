import type { SessionNode, StellaSession } from "../types/session";
import { buildSpans, spansToText } from "../util/session-text";

export interface SeedSessionTail {
  expectedRootId: string;
  nodes: Record<string, SessionNode>;
  leafId: string;
}
export type SeedSessionTailResult =
  | { ok: true }
  | { ok: false; reason: "busy" | "nonempty-session" | "invalid-chain" };

/** Initialize a newly created empty session without exposing partial chains. */
export function seedSessionTail(session: StellaSession, input: SeedSessionTail): SeedSessionTailResult {
  const root = session.nodes[input.expectedRootId];
  if (session.meta.rootId !== input.expectedRootId || session.meta.activeLeafId !== input.expectedRootId ||
      Object.keys(session.nodes).length !== 1 || !root || root.parent !== null ||
      root.id !== input.expectedRootId || root.kind !== "root" || spansToText(buildSpans(session)) !== "") {
    return { ok: false, reason: "nonempty-session" };
  }
  let nodes: Record<string, SessionNode>;
  try { nodes = JSON.parse(JSON.stringify(input.nodes)); }
  catch { return { ok: false, reason: "invalid-chain" }; }
  const ids = Object.keys(nodes);
  const visited = new Set<string>();
  let id = input.leafId;
  while (id !== root.id) {
    if (!Object.prototype.hasOwnProperty.call(nodes, id) || visited.has(id)) return { ok: false, reason: "invalid-chain" };
    const node = nodes[id];
    if (!node || node.id !== id || !id || !Number.isFinite(node.createdAt) ||
        (node.kind !== "user-write" && node.kind !== "ai-continue") ||
        !Array.isArray(node.patches) || node.patches.length !== 1 ||
        node.patches[0].op !== "append") return { ok: false, reason: "invalid-chain" };
    const spans = node.patches[0].spans;
    if (!Array.isArray(spans) || !spans.length || spans.some(s => !s || typeof s.text !== "string" ||
        s.author !== (node.kind === "user-write" ? "user" : "ai")) || typeof node.parent !== "string") {
      return { ok: false, reason: "invalid-chain" };
    }
    visited.add(id);
    id = node.parent;
  }
  if (visited.size !== ids.length) return { ok: false, reason: "invalid-chain" };
  for (const key of ids) Object.defineProperty(session.nodes, key, {
    value: nodes[key], enumerable: true, configurable: true, writable: true,
  });
  session.meta.activeLeafId = input.leafId;
  return { ok: true };
}

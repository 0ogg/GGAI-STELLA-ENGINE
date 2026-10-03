import type { SessionNode, SessionMeta, StellaSession } from "../types/session";
import { buildSpans, pathToLeaf, spansToText } from "../util/session-text";
import { anchorEndsParagraph, anchorSkipFinal, seamSeparator, trailingWhitespaceRange } from "../util/continuation-anchor";

export interface BeginSessionGeneration {
  expectedLeafId: string;
  expectedParentText: string;
  node: SessionNode;
  /** Novel legacy policy returns to the parent; chat keeps the selected variant. */
  emptyResultTarget?: "parent";
}
export interface FinishSessionGeneration {
  keep: boolean;
  tokensIn: number;
  tokensOut: number;
  variables: SessionMeta["variables"];
  timingStates: SessionMeta["timingStates"];
}
export type GenerationMutationResult =
  | { ok: true }
  | { ok: false; reason: "busy" | "stale-document" | "invalid-node" | "lost-ownership" };

/** Owns a live result node; request construction and presentation do not belong here. */
export class SessionGenerations {
  private active = new WeakMap<StellaSession, {
    node: SessionNode; previousLeafId: string; parentText: string; appendIndex: number;
    parentId: string; patches: SessionNode["patches"];
  }>();

  isActive(session: StellaSession): boolean { return this.active.has(session); }

  begin(session: StellaSession, input: BeginSessionGeneration,
    readText: (leafId: string) => string = leafId => spansToText(buildSpans(session, leafId))): GenerationMutationResult {
    if (this.isActive(session)) return { ok: false, reason: "busy" };
    if (session.meta.activeLeafId !== input.expectedLeafId) return { ok: false, reason: "stale-document" };
    const source = input.node;
    const path = source.parent ? pathToLeaf(session, source.parent) : [];
    const previousPath = pathToLeaf(session, input.expectedLeafId);
    if (!path.length || path[0].id !== session.meta.rootId ||
        !previousPath.length || previousPath[0].id !== session.meta.rootId ||
        path[path.length - 1].id !== source.parent ||
        previousPath[previousPath.length - 1].id !== input.expectedLeafId ||
        [...path, ...previousPath].some(node => session.nodes[node.id] !== node) ||
        readText(source.parent!) !== input.expectedParentText) {
      return { ok: false, reason: "stale-document" };
    }
    if (!source.id || Object.prototype.hasOwnProperty.call(session.nodes, source.id) ||
        (source.kind !== "ai-continue" && source.kind !== "ai-regen") || !Number.isFinite(source.createdAt)) {
      return { ok: false, reason: "invalid-node" };
    }
    let length = input.expectedParentText.length;
    for (const patch of source.patches) {
      if (patch.op !== "append" && patch.op !== "replace" && patch.op !== "delete") return { ok: false, reason: "invalid-node" };
      if (patch.op !== "append") {
        if (!Number.isInteger(patch.from) || !Number.isInteger(patch.to) ||
            patch.from < 0 || patch.to < patch.from || patch.to > length) return { ok: false, reason: "invalid-node" };
        length -= patch.to - patch.from;
      }
      if (patch.op !== "delete") {
        for (const span of patch.spans) {
          if (typeof span.text !== "string" || (span.author !== "ai" && span.author !== "user")) return { ok: false, reason: "invalid-node" };
          length += span.text.length;
        }
      }
    }
    const tail = source.patches[source.patches.length - 1];
    if (!tail || tail.op !== "append" || tail.spans.length !== 1 || tail.spans[0].author !== "ai") {
      return { ok: false, reason: "invalid-node" };
    }
    const node = JSON.parse(JSON.stringify(source)) as SessionNode;
    Object.defineProperty(session.nodes, node.id, { value: node, enumerable: true, writable: true, configurable: true });
    this.active.set(session, {
      node, previousLeafId: input.emptyResultTarget === "parent" ? source.parent! : input.expectedLeafId,
      parentText: input.expectedParentText, appendIndex: node.patches.length - 1,
      parentId: node.parent!, patches: [...node.patches],
    });
    session.meta.activeLeafId = node.id;
    return { ok: true };
  }

  update(session: StellaSession, nodeId: string, text: string): GenerationMutationResult {
    const state = this.owned(session, nodeId);
    if (!state) return { ok: false, reason: "lost-ownership" };
    const tail = state.node.patches[state.appendIndex];
    if (!tail || tail.op !== "append" || tail.spans.length !== 1) return { ok: false, reason: "lost-ownership" };
    tail.spans[0].text = text;
    return { ok: true };
  }

  /** Preserve the legacy append-then-delete seam layout, including repeated finalization. */
  finalizeContinuation(session: StellaSession, nodeId: string, anchor: string, rawText: string):
    { ok: true; text: string } | { ok: false; reason: "lost-ownership" } {
    const state = this.owned(session, nodeId);
    if (!state || state.appendIndex !== 0) return { ok: false, reason: "lost-ownership" };
    const append = state.node.patches[0];
    if (append.op !== "append" || append.spans.length !== 1) return { ok: false, reason: "lost-ownership" };
    const collapse = !anchorEndsParagraph(anchor);
    let text = rawText.slice(anchorSkipFinal(rawText, anchor, state.parentText));
    if (collapse) text = seamSeparator(state.parentText, text) + text.replace(/^\s+/, "");
    const ws = trailingWhitespaceRange(state.parentText);
    append.spans[0].text = text;
    state.node.patches.splice(1, state.node.patches.length - 1,
      ...(collapse && ws ? [{ op: "delete" as const, from: ws.from, to: ws.to }] : []));
    state.patches = [...state.node.patches];
    return { ok: true, text };
  }

  finish(session: StellaSession, nodeId: string, input: FinishSessionGeneration): GenerationMutationResult {
    const state = this.owned(session, nodeId);
    if (!state) { this.release(session, nodeId); return { ok: false, reason: "lost-ownership" }; }
    if (!input.keep && Object.values(session.nodes).some(n => n.parent === nodeId)) {
      this.release(session, nodeId);
      return { ok: false, reason: "lost-ownership" };
    }
    if (input.keep) {
      if (state.node.gen) {
        state.node.gen.tokensIn = input.tokensIn;
        state.node.gen.tokensOut = input.tokensOut;
      }
      session.meta.variables = input.variables ? { ...input.variables } : undefined;
      session.meta.timingStates = input.timingStates
        ? Object.fromEntries(Object.entries(input.timingStates).map(([id, value]) => [id, { ...value }])) : undefined;
    } else {
      const fallback = session.nodes[state.previousLeafId] ? state.previousLeafId : state.node.parent!;
      const path = pathToLeaf(session, fallback);
      if (!path.length || path[0].id !== session.meta.rootId ||
          path[path.length - 1].id !== fallback || path.some(node => session.nodes[node.id] !== node)) {
        this.release(session, nodeId);
        return { ok: false, reason: "lost-ownership" };
      }
      delete session.nodes[nodeId];
      session.meta.activeLeafId = fallback;
    }
    this.release(session, nodeId);
    return { ok: true };
  }

  /** Release on exceptional view teardown without deleting any collected text. */
  release(session: StellaSession, nodeId: string): void {
    if (this.active.get(session)?.node.id === nodeId) this.active.delete(session);
  }

  private owned(session: StellaSession, nodeId: string) {
    const state = this.active.get(session);
    return state?.node.id === nodeId && session.nodes[nodeId] === state.node &&
      session.meta.activeLeafId === nodeId && state.node.parent === state.parentId &&
      state.node.patches.length === state.patches.length &&
      state.patches.every((patch, i) => state.node.patches[i] === patch) ? state : undefined;
  }
}

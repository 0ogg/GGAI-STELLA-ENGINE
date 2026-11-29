import type { StellaSession } from "../types/session";
import { pathToLeaf } from "../util/session-text";
import { getChildren, getDeepestLatestDescendant } from "../util/session-tree";

export type SessionNavigationCommand = { expectedLeafId: string } & (
  | { action: "undo" | "redo" | "end" }
  | { action: "select"; nodeId: string; latestDescendant?: boolean }
);
export type SessionNavigationResult =
  | { ok: true; from: string; to: string }
  | { ok: false; reason: "stale-leaf" | "invalid-path" | "no-target" | "busy" };

/** One history per shared session, independent of how many views display it. Not serialized. */
export class SessionNavigation {
  private histories = new WeakMap<StellaSession, { leafId: string; redo: string[] }>();

  clear(session: StellaSession): void { this.histories.delete(session); }

  redoCandidates(session: StellaSession): readonly string[] {
    const state = this.histories.get(session);
    return state?.leafId === session.meta.activeLeafId ? state.redo.slice() : [];
  }

  apply(session: StellaSession, command: SessionNavigationCommand): SessionNavigationResult {
    const from = session.meta.activeLeafId;
    if (from !== command.expectedLeafId) return { ok: false, reason: "stale-leaf" };
    if (!this.validPath(session, from)) return { ok: false, reason: "invalid-path" };
    const redo = [...this.redoCandidates(session)];
    let to: string | undefined;
    switch (command.action) {
      case "undo":
        to = session.nodes[from].parent ?? undefined;
        if (to) redo.push(from);
        break;
      case "redo": {
        while (redo.length) {
          const candidate = redo.pop()!;
          // An existing node on a different branch is not a valid redo target.
          if (session.nodes[candidate]?.parent === from) { to = candidate; break; }
        }
        if (!to) {
          const children = getChildren(session, from);
          to = children[children.length - 1]?.id;
        }
        break;
      }
      case "end":
        to = getDeepestLatestDescendant(session, from)?.id;
        redo.length = 0;
        break;
      case "select":
        if (!this.validPath(session, command.nodeId)) return { ok: false, reason: "invalid-path" };
        to = command.latestDescendant
          ? getDeepestLatestDescendant(session, command.nodeId)?.id : command.nodeId;
        redo.length = 0;
        break;
    }
    if (!to || (to === from && command.action !== "select")) return { ok: false, reason: "no-target" };
    if (!this.validPath(session, to)) return { ok: false, reason: "invalid-path" };
    session.meta.activeLeafId = to;
    this.histories.set(session, { leafId: to, redo });
    return { ok: true, from, to };
  }

  private validPath(session: StellaSession, nodeId: string): boolean {
    if (!Object.prototype.hasOwnProperty.call(session.nodes, nodeId)) return false;
    const path = pathToLeaf(session, nodeId);
    // Any top-level node is a legal start: alternate greetings are sibling roots.
    return path.length > 0 &&
      path[path.length - 1].id === nodeId && path.every(node => session.nodes[node.id] === node);
  }
}

import type { StellaSession } from "../types/session";
import { pathToLeaf } from "../util/session-text";

export interface PruneSessionTree {
  expectedLeafId: string;
  nodeId: string;
  action: "delete-descendants" | "keep-line";
  /** Exact set shown by the caller's confirmation, not merely a count. */
  expectedDeleteIds: string[];
}
export type PruneSessionTreeResult =
  | { ok: true; deletedIds: string[] }
  | { ok: false; reason: "busy" | "stale-tree" | "invalid-path" };

export function pruneSessionTree(session: StellaSession, command: PruneSessionTree): PruneSessionTreeResult {
  if (session.meta.activeLeafId !== command.expectedLeafId) return { ok: false, reason: "stale-tree" };
  const path = pathToLeaf(session, command.nodeId);
  if (!path.length || path[0].id !== session.meta.rootId || path[0].parent !== null || path[path.length - 1].id !== command.nodeId ||
      path.some(node => session.nodes[node.id] !== node) ||
      Object.entries(session.nodes).some(([id, node]) => node.id !== id)) {
    return { ok: false, reason: "invalid-path" };
  }
  let deletedIds: string[];
  if (command.action === "keep-line") {
    const keep = new Set(path.map(node => node.id));
    deletedIds = Object.keys(session.nodes).filter(id => !keep.has(id));
  } else if (command.action === "delete-descendants") {
    const children = new Map<string, string[]>();
    for (const node of Object.values(session.nodes)) {
      if (node.parent === null) continue;
      const list = children.get(node.parent) ?? [];
      list.push(node.id); children.set(node.parent, list);
    }
    const seen = new Set<string>([command.nodeId]);
    const pending = [...(children.get(command.nodeId) ?? [])];
    deletedIds = [];
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id)) return { ok: false, reason: "invalid-path" };
      seen.add(id); deletedIds.push(id);
      for (const child of children.get(id) ?? []) pending.push(child);
    }
  } else return { ok: false, reason: "invalid-path" };
  const expected = new Set(command.expectedDeleteIds);
  if (expected.size !== command.expectedDeleteIds.length || deletedIds.length !== expected.size ||
      deletedIds.some(id => !expected.has(id)) || deletedIds.includes(session.meta.rootId)) {
    return { ok: false, reason: "stale-tree" };
  }
  for (const id of deletedIds) delete session.nodes[id];
  session.meta.activeLeafId = command.nodeId;
  return { ok: true, deletedIds };
}

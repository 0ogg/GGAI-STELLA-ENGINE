import type { SessionMeta, StellaSession } from "../types/session";

export type SessionControlPatch = Partial<Pick<SessionMeta,
  "translation" | "illustration" | "proactive" | "autoTitleGenerated">>;

/** UI controls only; never accepts tree pointers or replaces the shared meta object. */
export function patchSessionControls(session: StellaSession, patch: SessionControlPatch): void {
  const allowed = new Set(["translation", "illustration", "proactive", "autoTitleGenerated"]);
  if (Object.keys(patch).some(key => !allowed.has(key))) throw new Error("지원하지 않는 세션 설정입니다.");
  const copied = JSON.parse(JSON.stringify(patch)) as SessionControlPatch;
  Object.assign(session.meta, copied);
}

export function setSessionNodeFavorite(session: StellaSession, nodeId: string, favorite: boolean): boolean {
  if (!Object.prototype.hasOwnProperty.call(session.nodes, nodeId)) return false;
  session.nodes[nodeId].favorite = favorite;
  return true;
}

import type { StellaSession } from "../types/session";
import { renameLegacySessionMeta } from "../util/legacy-names";

/**
 * session.json 한 개를 읽어 검증한다. 세션을 여는 길(store.getSession·refreshSession)과 목록 스캔이
 * 모두 이 한 곳을 쓴다 — 검사가 두 갈래면 목록 스캔이 검증 안 된 문서를 공유 세션으로 등록한다.
 */
export function parseSessionDocument(text: string): StellaSession {
  const value = JSON.parse(text);
  if (!value || value.schemaVersion !== 1 || !value.meta || !value.nodes ||
    Array.isArray(value.nodes) || typeof value.nodes !== "object" ||
    typeof value.meta.id !== "string" || typeof value.meta.rootId !== "string" ||
    typeof value.meta.activeLeafId !== "string" ||
    !Object.prototype.hasOwnProperty.call(value.nodes, value.meta.rootId) ||
    !Object.prototype.hasOwnProperty.call(value.nodes, value.meta.activeLeafId)) {
    throw new Error("유효한 세션 문서가 아니므로 현재 내용을 유지합니다.");
  }
  value.meta = renameLegacySessionMeta(value.meta);
  return value as StellaSession;
}

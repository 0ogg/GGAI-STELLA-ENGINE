import type { StellaSession } from "../types/session";
import type { SessionSummaries, SummaryAnchor, SummaryCompaction } from "../types/summary";
import { projectSessionAddons } from "./addons";
import { assessSessionAddons } from "./addon-validity";
import type { SessionDocument } from "./document-cache";

/** Prompt-only projection. Never save this filtered result over the source JSON. */
export function selectPromptSummaries(session: StellaSession, summaries: SessionSummaries,
  leafId: string, read: (leaf: string) => SessionDocument): SessionSummaries {
  // Regeneration may request an ancestor while the UI still displays the original leaf.
  // Scope the resolver without mutating the shared session or its active selection.
  const scoped = { ...session, meta: { ...session.meta, activeLeafId: leafId } };
  const snapshot = projectSessionAddons(scoped, read(leafId).revision, {
    "summaries.json": { status: "loaded", source: "memory", value: summaries },
  }, { includeNodeData: false });
  const assessments = assessSessionAddons(scoped, snapshot, read);
  const anchors: [string, SummaryAnchor][] = [];
  const compactions: [string, SummaryCompaction][] = [];
  snapshot.addons.forEach((addon, index) => {
    // 요약은 원문의 체크섬이 아니라 줄거리다. 요약한 구간 앞부분이 나중에 고쳐졌어도(오타 수정·
    // 말풍선 수정) 그 요약이 활성 분기 위에 있으면 보낸다 — 빼면 예산 밖으로 잘린 앞 줄거리를
    // AI 가 통째로 잊는다. 판정(stale)은 그대로 남겨 화면이 '다시 요약' 대상을 알 수 있게 한다.
    const a = assessments[index];
    const usable = a.status === "valid" || (a.status === "stale" && a.reason === "historical-prefix-edited");
    if (!usable || addon.contribution.prompt !== "summary") return;
    const key = addon.storage.path[1];
    if (typeof key !== "string") return;
    if (addon.type === "stella.summary") anchors.push([key, addon.payload as SummaryAnchor]);
    if (addon.type === "stella.summary-compaction") compactions.push([key, addon.payload as SummaryCompaction]);
  });
  return { schemaVersion: 1, anchors: Object.fromEntries(anchors), compactions: Object.fromEntries(compactions) };
}

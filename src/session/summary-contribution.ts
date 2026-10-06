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
    if (assessments[index].status !== "valid" || addon.contribution.prompt !== "summary") return;
    const key = addon.storage.path[1];
    if (typeof key !== "string") return;
    if (addon.type === "stella.summary") anchors.push([key, addon.payload as SummaryAnchor]);
    if (addon.type === "stella.summary-compaction") compactions.push([key, addon.payload as SummaryCompaction]);
  });
  return { schemaVersion: 1, anchors: Object.fromEntries(anchors), compactions: Object.fromEntries(compactions) };
}

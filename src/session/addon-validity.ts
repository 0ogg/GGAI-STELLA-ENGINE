import type { StellaSession } from "../types/session";
import { pathToLeaf } from "../util/session-text";
import { legacyParagraphKey } from "../util/translate-paragraphs";
import type { SessionAddonEnvelope, SessionAddonSnapshot } from "./addons";
import type { SessionDocument } from "./document-cache";
import type { SessionParagraph } from "./paragraph-index";
import { createRangeAnchor, resolveRangeAnchor } from "./range-anchor";

export type AddonValidity = "valid" | "stale" | "detached" | "orphaned" | "invalid" | "unsupported" | "deferred";
export interface AddonAssessment {
  readonly id: string;
  readonly status: AddonValidity;
  readonly reason: string;
  /** Eligibility is not permission to render HTML, send a prompt or mutate a file. */
  readonly evidence: "none" | "session" | "node" | "legacy-key" | "legacy-history" | "range";
  readonly locations: readonly { readonly paragraphId?: string; readonly from: number; readonly to: number }[];
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const own = (v: object, key: string) => Object.prototype.hasOwnProperty.call(v, key);
const policies: Record<string, string> = {
  "stella.translation": "legacy-paragraph", "stella.pending-reflection": "legacy-paragraph",
  "stella.illustration": "node", "stella.attachment": "node", "stella.note": "node", "stella.node-meta": "node",
  "stella.summary": "node-range", "stella.summary-compaction": "node-range",
  "stella.translation-proDraft": "session", "stella.translation-undoStack": "session",
  "stella.translation-redoStack": "session", "stella.translation-displayMode": "session",
};

/** Derived state only. Never rewrite a target, discard an old variant or consume a draft. */
export function assessSessionAddons(session: StellaSession, snapshot: SessionAddonSnapshot,
  read: (leafId: string) => SessionDocument, busy = false): readonly AddonAssessment[] {
  const path = pathToLeaf(session, session.meta.activeLeafId);
  const indices = new Map(path.map((n, i) => [n.id, i]));
  const validPath = path[0]?.id === session.meta.rootId && path.every(n => own(session.nodes, n.id) && session.nodes[n.id] === n);
  let paragraphIndex: Map<string, SessionParagraph[]> | undefined;
  const paragraphs = () => {
    if (!paragraphIndex) {
      paragraphIndex = new Map();
      for (const p of read(session.meta.activeLeafId).paragraphs) {
        for (const key of new Set([p.hash, legacyParagraphKey(p.hash)])) {
          const list = paragraphIndex.get(key) ?? []; list.push(p); paragraphIndex.set(key, list);
        }
      }
    }
    return paragraphIndex;
  };
  const present = new Map<string, Set<string>>();
  for (const a of snapshot.addons) if (a.target.kind === "legacy-paragraph" && a.payload) {
    const keys = present.get(a.type) ?? new Set<string>(); keys.add(a.target.key); present.set(a.type, keys);
  }
  const nodeStatus = (id: string): AddonValidity => !own(session.nodes, id) ? "orphaned" : indices.has(id) ? "valid" : "detached";
  const summaryChecks = new Map<string, boolean>();
  const assess = (a: SessionAddonEnvelope): AddonAssessment => {
    const done = (status: AddonValidity, reason: string, evidence: AddonAssessment["evidence"] = "none",
      locations: AddonAssessment["locations"] = []) => Object.freeze({ id: a.id, status, reason, evidence,
        locations: Object.freeze(locations.map(location => Object.freeze({ ...location }))) });
    if (snapshot.owner.sessionId !== session.meta.id || snapshot.owner.rootId !== session.meta.rootId ||
        a.owner.sessionId !== session.meta.id || a.owner.rootId !== session.meta.rootId) return done("invalid", "different-owner");
    if (snapshot.version !== 1 || a.version !== 1 || a.typeVersion !== 1 || a.validity === "unsupported" || !own(policies, a.type)) return done("unsupported", "unsupported-type");
    if (busy) return done("deferred", "generation-active");
    if (!validPath) return done("invalid", "invalid-session-path");
    const t = a.target, value = a.payload;
    // Explicit persistent ranges use the same resolver as native paragraph editing.
    if (t.kind === "range") {
      const result = resolveRangeAnchor(session, t.anchor, read);
      if (result.ok) return done("valid", "range-unchanged", "range", [{ from: result.from, to: result.to }]);
      const reason = result.reason;
      return done(reason === "different-branch" ? (own(session.nodes, t.anchor.leafId) ? "detached" : "orphaned")
        : reason === "range-changed" || reason === "stale-source" ? "stale" : "invalid", reason);
    }
    if (policies[a.type] !== t.kind) return done("invalid", "target-type-mismatch");
    if (t.kind === "session") {
      const valid = a.type.endsWith("proDraft") ? typeof value === "string"
        : a.type.endsWith("displayMode") ? value === "source" || value === "translation" : Array.isArray(value);
      return valid ? done("valid", "session-owned", "session") : done("invalid", "invalid-payload");
    }
    if (!record(value)) return done("invalid", "invalid-payload");
    if (t.kind === "legacy-paragraph") {
      if (typeof t.source !== "string") return done("invalid", "missing-source");
      const matches = (paragraphs().get(t.key) ?? []).filter(p => p.source === t.source &&
        (p.hash === t.key || !present.get(a.type)?.has(p.hash)));
      if (!matches.length) return done("stale", "source-or-context-not-current");
      if (a.type === "stella.translation") {
        if (value.source !== t.source) return done("invalid", "source-mismatch");
        if (!record(value.variants) || typeof value.activeVariantId !== "string") return done("invalid", "invalid-variants");
        if (!value.activeVariantId) return done("detached", "no-active-variant");
        const active = own(value.variants, value.activeVariantId) ? value.variants[value.activeVariantId] : undefined;
        if (!record(active) || typeof active.text !== "string") return done("invalid", "missing-active-variant");
        if (!active.text.trim()) return done("detached", "empty-active-translation");
      } else if (typeof value.ko !== "string" || typeof value.en !== "string" || value.en !== t.source) return done("invalid", "invalid-reflection");
      return done("valid", t.key.includes(":") ? "source-and-context-match" : "legacy-source-match", "legacy-key",
        matches.map(p => ({ paragraphId: p.id, from: p.from, to: p.to })));
    }
    if (t.kind === "node") {
      const state = nodeStatus(t.nodeId);
      if (state !== "valid") return done(state, state === "orphaned" ? "missing-node" : "outside-active-branch");
      if (a.type === "stella.illustration") {
        if (!record(value.variants) || typeof value.activeVariantId !== "string") return done("invalid", "invalid-variants");
        if (!value.activeVariantId) return done("detached", "no-active-variant");
        const active = own(value.variants, value.activeVariantId) ? value.variants[value.activeVariantId] : undefined;
        if (!record(active) || typeof active.path !== "string" || !active.path) return done("invalid", "missing-active-variant");
        if (active.sourceNodeId !== undefined && active.sourceNodeId !== t.nodeId) return done("invalid", "node-mismatch");
      } else if (a.type === "stella.note" && (value.nodeId !== t.nodeId || typeof value.body !== "string")) return done("invalid", "invalid-note");
      else if (a.type === "stella.attachment" && (value.kind !== "image" || typeof value.path !== "string" || !value.path)) return done("invalid", "invalid-attachment");
      return done("valid", "node-on-active-branch", "node");
    }
    if (t.kind === "node-range") {
      const state = nodeStatus(t.throughNodeId);
      if (state !== "valid") return done(state, state === "orphaned" ? "missing-node" : "outside-active-branch");
      if (t.fromNodeId !== undefined) {
        const start = nodeStatus(t.fromNodeId);
        if (start !== "valid") return done(start, "missing-range-start");
        if (indices.get(t.fromNodeId)! >= indices.get(t.throughNodeId)!) return done("invalid", "reversed-node-range");
      }
      const payloadNode = a.type === "stella.summary" ? value.nodeId : value.throughNodeId;
      if (payloadNode !== undefined && payloadNode !== t.throughNodeId) return done("invalid", "node-mismatch");
      if (typeof value.events !== "string" || typeof value.state !== "string") return done("invalid", "invalid-summary");
      // Legacy summaries lack a creation checkpoint. Conservatively test the whole historical prefix,
      // not a fabricated contiguous range for a passage assembled from several generation events.
      let unchanged = summaryChecks.get(t.throughNodeId);
      if (unchanged === undefined) {
        const base = read(t.throughNodeId);
        const anchor = createRangeAnchor(session, base, 0, base.length);
        unchanged = base.checkpoint !== "invalid" && (base.length === 0 || resolveRangeAnchor(session, anchor, read).ok);
        summaryChecks.set(t.throughNodeId, unchanged);
      }
      return unchanged ? done("valid", "historical-prefix-unchanged", "legacy-history") : done("stale", "historical-prefix-edited", "legacy-history");
    }
    return done("unsupported", "unsupported-target");
  };
  return Object.freeze(snapshot.addons.map(assess));
}

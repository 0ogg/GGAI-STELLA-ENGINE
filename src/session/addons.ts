import type { StellaSession } from "../types/session";
import type { SessionRangeAnchor } from "./range-anchor";

/** Read contract, not a replacement on-disk schema. Targets retain legacy semantics. */
export type SessionAddonTarget =
  | { kind: "session" }
  | { kind: "node"; nodeId: string }
  | { kind: "node-range"; throughNodeId: string; fromNodeId?: string }
  | { kind: "legacy-paragraph"; key: string; source?: string }
  | { kind: "range"; anchor: SessionRangeAnchor };

export interface SessionAddonEnvelope {
  version: 1;
  id: string;
  owner: { sessionId: string; rootId: string };
  type: string;
  typeVersion: number | null;
  target: SessionAddonTarget;
  /** Old files have no source revision. Never substitute the observation revision. */
  sourceRevision: null;
  validity: "unchecked" | "unsupported";
  contribution: { display: string; prompt: string };
  storage: { file: string; path: readonly (string | number)[] };
  /** Complete entry, including inactive variants and unknown fields. */
  payload: unknown;
}

export type AddonDocument =
  | { status: "loaded"; value: unknown; source: "disk" | "memory" }
  | { status: "missing" }
  | { status: "error"; message: string };
export const ADDON_FILES = ["translations.json", "illustrations.json", "summaries.json", "notes.json", "node-meta.json"] as const;
export interface SessionAddonSnapshot {
  version: 1;
  owner: { sessionId: string; rootId: string };
  observed: { revision: number; leafId: string };
  /** Complete source documents retained for lossless inspection, NOT a save command. */
  documents: Readonly<Record<string, AddonDocument>>;
  addons: readonly SessionAddonEnvelope[];
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** JSON ownership boundary: no live mutable store objects escape. */
export function copyAddonJson<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}
function freezeJson<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeJson(child);
  }
  return value;
}

/** Pure adapters. No body reconstruction, inferred anchors, pruning or file writes. */
export function projectSessionAddons(session: StellaSession, revision: number,
  inputs: Readonly<Record<string, AddonDocument>>, options: { includeNodeData?: boolean } = {}): SessionAddonSnapshot {
  const owner = { sessionId: session.meta.id, rootId: session.meta.rootId };
  const documents = copyAddonJson(inputs);
  const addons: SessionAddonEnvelope[] = [];
  const add = (file: string, path: (string | number)[], type: string, target: SessionAddonTarget,
    payload: unknown, display = "none", prompt = "none", supported = true) => {
    addons.push({ version: 1, id: "a1:" + JSON.stringify([file, ...path]), owner,
      type, typeVersion: supported ? 1 : null, target, sourceRevision: null,
      validity: supported ? "unchecked" : "unsupported",
      contribution: supported ? { display, prompt } : { display: "none", prompt: "none" },
      storage: { file, path }, payload });
  };
  for (const [file, doc] of Object.entries(documents)) {
    if (doc.status !== "loaded") continue;
    const raw = doc.value;
    if (!object(raw) || raw.schemaVersion !== 1 || !(ADDON_FILES as readonly string[]).includes(file)) {
      add(file, [], "legacy.opaque", { kind: "session" }, raw, "none", "none", false);
      continue;
    }
    const entries = (field: string, visit: (key: string, value: unknown) => void) => {
      const map = raw[field];
      if (object(map)) for (const [key, value] of Object.entries(map)) visit(key, value);
      else if (map !== undefined) add(file, [field], "legacy.opaque", { kind: "session" }, map, "none", "none", false);
    };
    if (file === "translations.json") {
      entries("paragraphs", (key, value) => add(file, ["paragraphs", key], "stella.translation",
        { kind: "legacy-paragraph", key, ...(object(value) && typeof value.source === "string" ? { source: value.source } : {}) },
        value, "translation", "none", object(value) && object(value.variants) && typeof value.activeVariantId === "string" && typeof value.source === "string"));
      entries("pendingReflections", (key, value) => add(file, ["pendingReflections", key], "stella.pending-reflection",
        { kind: "legacy-paragraph", key, ...(object(value) && typeof value.en === "string" ? { source: value.en } : {}) }, value, "draft"));
      for (const field of ["pendingDraft", "undoStack", "redoStack", "displayMode"]) {
        if (Object.prototype.hasOwnProperty.call(raw, field)) add(file, [field], "stella.translation-" + field,
          { kind: "session" }, raw[field], field === "pendingDraft" ? "draft" : "none");
      }
    } else if (file === "illustrations.json") {
      entries("nodes", (key, value) => add(file, ["nodes", key], "stella.illustration",
        { kind: "node", nodeId: key }, value, "illustration", "none",
        object(value) && object(value.variants) && typeof value.activeVariantId === "string"));
    } else if (file === "summaries.json") {
      for (const field of ["anchors", "compactions"]) entries(field, (key, value) => add(file, [field, key],
        field === "anchors" ? "stella.summary" : "stella.summary-compaction",
        { kind: "node-range", throughNodeId: key,
          ...(object(value) && typeof value.fromNodeId === "string" ? { fromNodeId: value.fromNodeId } : {}) },
        value, "summary", "summary", object(value) && typeof value.events === "string" && typeof value.state === "string"));
      if (Object.prototype.hasOwnProperty.call(raw, "pending")) add(file, ["pending"], "legacy.summary-pending", { kind: "session" }, raw.pending, "none", "none", false);
    } else if (file === "notes.json") {
      if (Array.isArray(raw.notes)) raw.notes.forEach((value, index) => add(file, ["notes", index], "stella.note",
        object(value) && typeof value.nodeId === "string" ? { kind: "node", nodeId: value.nodeId } : { kind: "session" },
        value, "note", "none", object(value) && typeof value.nodeId === "string" && typeof value.body === "string"));
      else if (raw.notes !== undefined) add(file, ["notes"], "legacy.opaque", { kind: "session" }, raw.notes, "none", "none", false);
    } else if (file === "node-meta.json") {
      entries("nodes", (key, value) => add(file, ["nodes", key], "stella.node-meta", { kind: "node", nodeId: key }, value, "speaker", "visibility", object(value)));
    }
    const fields: Record<string, string[]> = {
      "translations.json": ["paragraphs", "pendingReflections", "pendingDraft", "undoStack", "redoStack", "displayMode"],
      "illustrations.json": ["nodes"], "summaries.json": ["anchors", "compactions", "pending"],
      "notes.json": ["notes"], "node-meta.json": ["nodes"],
    };
    for (const [field, value] of Object.entries(raw)) if (field !== "schemaVersion" && !fields[file].includes(field)) {
      add(file, [field], "legacy.document-extension", { kind: "session" }, value, "none", "none", false);
    }
  }
  // Include inactive branches. Assets are references only; never load binary data here.
  const coreFields = new Set(["id", "parent", "kind", "patches", "createdAt", "favorite", "label", "gen", "proactive", "speaker", "attachments"]);
  for (const [nodeId, node] of options.includeNodeData === false ? [] : Object.entries(session.nodes)) {
    const target: SessionAddonTarget = { kind: "node", nodeId };
    if (Array.isArray(node.attachments)) node.attachments.forEach((item, index) => add("session.json", ["nodes", nodeId, "attachments", index],
      "stella.attachment", target, copyAddonJson(item), "attachment", "attachment",
      object(item) && item.kind === "image" && typeof item.path === "string"));
    for (const [field, value] of Object.entries(node)) {
      if (!coreFields.has(field)) add("session.json", ["nodes", nodeId, field], "legacy.node-extension", target, copyAddonJson(value), "none", "none", false);
    }
  }
  return freezeJson({ version: 1, owner, observed: { revision, leafId: session.meta.activeLeafId }, documents, addons });
}

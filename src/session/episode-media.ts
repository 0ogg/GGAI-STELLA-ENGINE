import type { SessionNode, StellaSession } from "../types/session";
import type { AddonDocument } from "./addons";
import { copyAddonJson } from "./addons";
import { buildChatMessages, CHAT_MESSAGE_SEPARATOR } from "../util/chat-messages";
import { buildSpans, spansToText } from "../util/session-text";
import { tokenizeParagraphs, legacyParagraphKey } from "../util/translate-paragraphs";
import { uuidv4 } from "../util/uuid";
import { safeRelativeAssetPath } from "./media-contributions";

export interface EpisodeTailTransfer {
  nodes: Record<string, SessionNode>;
  leafId: string;
  nodeMap: Record<string, string>;
}

/** Preserve node ownership, including opaque extension fields, while flattening the selected tail. */
export function buildMediaEpisodeTail(source: StellaSession, rootId: string,
  selection: { tail: string } | { messages: { nodeId?: string; role: "user" | "assistant"; text: string }[] },
  now: number): EpisodeTailTransfer {
  let messages: { nodeId: string; role: "user" | "assistant"; text: string }[];
  if ("messages" in selection) {
    messages = selection.messages.map((m, i) => {
      if (!m.nodeId || !source.nodes[m.nodeId]) throw new Error("인계할 원본 메시지를 찾을 수 없습니다.");
      return { ...m, nodeId: m.nodeId, text: (i ? CHAT_MESSAGE_SEPARATOR : "") + m.text };
    });
  } else {
    const all = buildChatMessages(source);
    const full = all.map(m => m.text).join("");
    if (!full.endsWith(selection.tail)) throw new Error("본문이 변경되었습니다. 다음화를 다시 만들어 주세요.");
    let skip = full.length - selection.tail.length;
    messages = all.flatMap(m => {
      const text = m.text.slice(Math.min(skip, m.text.length));
      skip = Math.max(0, skip - m.text.length);
      return text ? [{ ...m, text }] : [];
    });
  }
  const nodes: Record<string, SessionNode> = {}, nodeMap: Record<string, string> = {};
  let parent = rootId;
  for (const [i, message] of messages.entries()) {
    const id = uuidv4();
    const original = copyAddonJson(source.nodes[message.nodeId]);
    nodes[id] = { ...original, id, parent, kind: message.role === "user" ? "user-write" : "ai-continue",
      patches: [{ op: "append", spans: [{ author: message.role === "user" ? "user" : "ai", text: message.text }] }],
      createdAt: now + i + 1 };
    nodeMap[message.nodeId] = id;
    parent = id;
  }
  return { nodes, nodeMap, leafId: parent };
}

const record = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value);
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

/** Known references are remapped, opaque payloads are copied without guessing their semantics. */
export function planEpisodeMedia(source: StellaSession, target: StellaSession, nodeMap: Record<string, string>,
  documents: Readonly<Record<string, AddonDocument>>) {
  const files: Record<string, unknown> = {};
  const assets = new Set<string>();
  const asset = (path: unknown) => {
    if (!safeRelativeAssetPath(path)) throw new Error("안전하지 않은 미디어 경로가 있어 다음화 인계를 중단했습니다.");
    assets.add(path);
  };
  for (const id of Object.values(nodeMap)) {
    for (const attachment of target.nodes[id]?.attachments ?? []) asset(attachment.path);
  }
  for (const name of ["illustrations.json", "notes.json", "node-meta.json", "translations.json"]) {
    const doc = documents[name];
    if (!doc || doc.status === "missing") continue;
    if (doc.status === "error" || !record(doc.value) || doc.value.schemaVersion !== 1) {
      throw new Error(`${name}을 안전하게 인계할 수 없습니다. 원본 파일을 확인해 주세요.`);
    }
    const raw = copyAddonJson(doc.value);
    if (name === "illustrations.json" || name === "node-meta.json") {
      if (!record(raw.nodes)) throw new Error(`${name}의 노드 목록이 잘못되었습니다.`);
      raw.nodes = Object.fromEntries(Object.entries(nodeMap).flatMap(([oldId, newId]) => {
        if (!own(raw.nodes, oldId)) return [];
        const entry = raw.nodes[oldId];
        if (name === "illustrations.json") {
          if (!record(entry?.variants)) throw new Error("삽화 variant를 읽을 수 없습니다.");
          for (const variant of Object.values(entry.variants) as any[]) {
            if (!record(variant)) throw new Error("삽화 variant가 잘못되었습니다.");
            asset(variant.path);
            if (variant.sourceNodeId === oldId) variant.sourceNodeId = newId;
          }
        }
        return [[newId, entry]];
      }));
    } else if (name === "notes.json") {
      if (!Array.isArray(raw.notes)) throw new Error("노트 목록이 잘못되었습니다.");
      raw.notes = raw.notes.flatMap((note: any) => record(note) && own(nodeMap, note.nodeId)
        ? [{ ...note, nodeId: nodeMap[note.nodeId] }] : []);
    } else {
      if (!record(raw.paragraphs)) throw new Error("번역 문단 목록이 잘못되었습니다.");
      const oldText = spansToText(buildSpans(source)), newText = spansToText(buildSpans(target));
      // Only exact suffix provenance permits rekeying the first paragraph. Never match by text search.
      const offset = oldText.endsWith(newText) ? oldText.length - newText.length : -1;
      let sourceOffset = 0, targetOffset = 0;
      const sourceRanges = new Map(buildChatMessages(source).map(message => {
        const from = sourceOffset; sourceOffset += message.text.length;
        return [message.nodeId, { from, text: message.text }] as const;
      }));
      const originalByTarget = new Map(Object.entries(nodeMap).map(([oldId, newId]) => [newId, oldId]));
      const provenance = buildChatMessages(target).map(message => {
        const from = targetOffset; targetOffset += message.text.length;
        const original = sourceRanges.get(originalByTarget.get(message.nodeId) ?? "");
        const comparable = original && original.text.trim() === message.text.trim();
        return { from, to: targetOffset, shift: comparable
          ? original!.from + original!.text.length - original!.text.trimStart().length -
            (from + message.text.length - message.text.trimStart().length) : null };
      });
      let pos = 0;
      const at = new Map<number, { hash: string; source: string }>();
      for (const token of tokenizeParagraphs(oldText)) {
        if (token.kind === "paragraph") at.set(pos, token);
        pos += token.kind === "paragraph" ? token.source.length : token.text.length;
      }
      pos = 0;
      const pairs: [string, unknown][] = [];
      for (const token of tokenizeParagraphs(newText)) {
        if (token.kind === "paragraph") {
          const origin = provenance.find(range => pos >= range.from && pos < range.to);
          const sourcePos = offset >= 0 ? offset + pos : origin?.shift != null ? pos + origin.shift : -1;
          const prior = at.get(sourcePos);
          const hash = prior?.source === token.source ? prior.hash : token.hash;
          const entry = raw.paragraphs[hash] ?? raw.paragraphs[legacyParagraphKey(hash)];
          if (entry?.source === token.source && record(entry.variants)) {
            const cloned = copyAddonJson(entry);
            for (const variant of Object.values(cloned.variants) as any[]) if (record(variant)) variant.sourceHash = token.hash;
            if (cloned.variants[cloned.activeVariantId]?.kind === "user-edit") cloned.variants[cloned.activeVariantId].kind = "authored";
            pairs.push([token.hash, cloned]);
          }
        }
        pos += token.kind === "paragraph" ? token.source.length : token.text.length;
      }
      raw.paragraphs = Object.fromEntries(pairs);
      // Live editing state stays owned by the previous episode; copying it would trigger unwanted work.
      delete raw.pendingDraft; delete raw.pendingReflections; delete raw.undoStack; delete raw.redoStack;
    }
    files[name] = raw;
  }
  return { files, assets: [...assets] };
}

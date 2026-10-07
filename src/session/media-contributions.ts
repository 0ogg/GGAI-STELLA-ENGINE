import type { SessionImageAttachment, StellaSession } from "../types/session";
import { buildChatMessages } from "../util/chat-messages";
import { appendAttachmentContext } from "../util/chat-attachments";

/** Local references only; consumers must still check existence and MIME support. */
export function safeRelativeAssetPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[\\\\:\u0000-\u001f]/.test(value) &&
    value.split("/").every(part => !!part && part !== "." && part !== "..");
}

/** Same payload eligibility for gallery, inline display, prompt and transfer. No mutation. */
export function nodeImageAttachments(session: StellaSession, nodeId: string): SessionImageAttachment[] {
  const node = Object.prototype.hasOwnProperty.call(session.nodes, nodeId) ? session.nodes[nodeId] : undefined;
  return Array.isArray(node?.attachments) ? node.attachments.filter(item => item && item.kind === "image" &&
    safeRelativeAssetPath(item.path) && typeof item.caption === "string" &&
    (!item.mediaType || /^image\/(png|jpeg|webp|gif)$/i.test(item.mediaType))) : [];
}

export function sessionAttachmentContributions(session: StellaSession, leafId = session.meta.activeLeafId,
  hidden: ReadonlySet<string> = new Set()) {
  return buildChatMessages(session, leafId).flatMap(message => hidden.has(message.nodeId) || !message.text.trim() ? [] :
    nodeImageAttachments(session, message.nodeId).map(attachment => ({ nodeId: message.nodeId, attachment })));
}

/** Novel history stays one assistant block; attachment context is presentation-independent. */
export function appendNovelAttachmentContext(text: string, session: StellaSession, leafId: string,
  hidden: ReadonlySet<string>, prompt: string): string {
  const context = appendAttachmentContext("", sessionAttachmentContributions(session, leafId, hidden).map(x => x.attachment), prompt).trimStart();
  // Keep the actual story tail last so text-completion continues prose, not the image guidance.
  return context ? `${context}\n\n${text}` : text;
}

/** Do not resend every historical binary. Hide filtering follows tail exclusion. */
export function latestPromptAttachments(session: StellaSession, leafId: string, excludeTail: boolean,
  hidden: ReadonlySet<string>): SessionImageAttachment[] {
  const messages = buildChatMessages(session, leafId).filter(m => m.text.trim());
  if (excludeTail && messages[messages.length - 1]?.role === "assistant") messages.pop();
  const visible = messages.filter(m => !hidden.has(m.nodeId));
  const latest = visible[visible.length - 1];
  return latest?.role === "user" ? nodeImageAttachments(session, latest.nodeId) : [];
}

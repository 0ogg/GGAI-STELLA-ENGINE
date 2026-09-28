import type { SessionMeta, SessionMode } from "../types/session";

export interface SessionPresentation {
  id: string;
  viewType: string;
  /** Omit when a view supports every interaction policy. */
  interactionModes?: readonly SessionMode[];
  requiresPro?: boolean;
}

/** Presentation selection never rewrites the session's interaction policy or unknown IDs. */
export class SessionPresentationRegistry {
  private entries = new Map<string, SessionPresentation>();

  register(definition: SessionPresentation): () => void {
    if (!definition.id || !definition.viewType || this.entries.has(definition.id) ||
        [...this.entries.values()].some(d => d.viewType === definition.viewType)) {
      throw new Error("Duplicate or invalid session presentation");
    }
    const entry = { ...definition, interactionModes: definition.interactionModes?.slice() };
    this.entries.set(entry.id, entry);
    return () => { if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id); };
  }

  resolve(meta: SessionMeta | undefined, proAvailable: boolean): string | undefined {
    const mode = meta?.mode === "chat" ? "chat" : meta?.mode === "textgame" ? "textgame" : "novel";
    const requested = meta?.presentation?.viewId;
    const supported = (entry: SessionPresentation | undefined): entry is SessionPresentation =>
      !!entry && (!entry.requiresPro || (proAvailable && meta?.proWriting === true)) &&
      (!entry.interactionModes || entry.interactionModes.includes(mode));
    const explicit = requested ? this.entries.get(requested) : undefined;
    if (supported(explicit)) return explicit.viewType;
    const fallback = mode === "chat" ? "stella:chat" :
      meta?.proWriting && proAvailable ? "stella:pro" : "stella:novel";
    const builtin = this.entries.get(fallback);
    return supported(builtin) ? builtin.viewType : undefined;
  }
}

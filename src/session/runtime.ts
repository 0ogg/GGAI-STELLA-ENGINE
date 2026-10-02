import type { StellaSession } from "../types/session";

export interface SessionRuntimeState {
  readonly revision: number;
  readonly savedRevision: number | null;
  readonly file: string | null;
  readonly deleted: boolean;
  /** This is session.json only, not translations or other addon files. */
  readonly persistence: "unknown" | "dirty" | "saving" | "saved" | "failed";
  readonly error: string | null;
}

export interface SessionRuntimeSnapshot {
  readonly state: SessionRuntimeState;
  /** Detached JSON v1 copy; editing it never changes the live session. */
  readonly session: StellaSession;
}

type Listener = (state: SessionRuntimeState) => void;
interface Entry {
  state: SessionRuntimeState;
  listeners: Set<Listener>;
  scheduled: boolean;
}

/** Ephemeral, object-scoped state. No JSON schema changes or per-delta tree copies. */
export class SessionRuntime {
  private readonly entries = new WeakMap<StellaSession, Entry>();

  private entry(session: StellaSession): Entry {
    let entry = this.entries.get(session);
    if (!entry) {
      entry = { state: Object.freeze({ revision: 0, savedRevision: null, file: null, deleted: false,
        persistence: "unknown", error: null }), listeners: new Set(), scheduled: false };
      this.entries.set(session, entry);
    }
    return entry;
  }

  read(session: StellaSession): SessionRuntimeState {
    return this.entry(session).state;
  }

  snapshot(session: StellaSession): SessionRuntimeSnapshot {
    return { state: this.read(session), session: JSON.parse(JSON.stringify(session)) };
  }

  /** Coalesced microtask notification; read() is immediate. No initial callback. */
  subscribe(session: StellaSession, listener: Listener): () => void {
    const entry = this.entry(session);
    // Each subscription has independent disposal, even for the same callback.
    const subscription: Listener = (state) => listener(state);
    entry.listeners.add(subscription);
    return () => { entry.listeners.delete(subscription); };
  }

  changed(session: StellaSession): void {
    this.assertAvailable(session);
    const state = this.read(session);
    this.publish(session, { ...state, revision: state.revision + 1,
      persistence: state.persistence === "saving" || state.persistence === "failed"
        ? state.persistence : "dirty" });
  }

  assertAvailable(session: StellaSession): void {
    if (this.read(session).deleted) throw new Error("삭제된 세션은 변경하거나 저장할 수 없습니다.");
  }

  /** First disk load/create and path retargets preserve the session's observer identity. */
  attach(session: StellaSession, file: string, persisted = false): void {
    this.assertAvailable(session);
    const state = this.read(session);
    if (state.file === file && !(persisted && state.persistence === "unknown")) return;
    const revision = state.file === null ? state.revision : state.revision + 1;
    const clean = state.persistence === "saved" || (persisted && state.persistence === "unknown");
    this.publish(session, { ...state, file, revision,
      savedRevision: clean ? revision : state.savedRevision,
      persistence: clean ? "saved" : state.persistence });
  }

  reloaded(session: StellaSession): void {
    this.assertAvailable(session);
    const state = this.read(session);
    const revision = state.revision + 1;
    this.publish(session, { ...state, revision, savedRevision: revision, persistence: "saved", error: null });
  }

  deleted(session: StellaSession): void {
    const state = this.read(session);
    if (state.deleted) return;
    this.publish(session, { ...state, revision: state.revision + 1, deleted: true,
      persistence: "failed", error: "세션 파일이 삭제되거나 외부로 이동되었습니다." });
  }

  /** Called INSIDE the serial write closure, immediately before serialization. */
  async write(session: StellaSession, write: () => Promise<void>): Promise<void> {
    this.assertAvailable(session);
    const state = this.read(session);
    const revision = state.revision;
    this.publish(session, { ...state, persistence: "saving", error: null });
    try {
      await write();
    } catch (error) {
      this.publish(session, { ...this.read(session), persistence: "failed",
        error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    const latest = this.read(session);
    // A completed older write cannot reattach an externally deleted session.
    if (latest.deleted) return;
    this.publish(session, { ...latest, savedRevision: revision,
      persistence: latest.revision === revision ? "saved" : "dirty", error: null });
  }

  private publish(session: StellaSession, state: SessionRuntimeState): void {
    const entry = this.entry(session);
    entry.state = Object.freeze(state);
    if (entry.scheduled || entry.listeners.size === 0) return;
    entry.scheduled = true;
    queueMicrotask(() => {
      entry.scheduled = false;
      const current = entry.state;
      for (const listener of [...entry.listeners]) {
        if (!entry.listeners.has(listener)) continue;
        try { listener(current); }
        catch (error) { console.error("[GGAI Stella] session runtime subscriber failed:", error); }
      }
    });
  }
}

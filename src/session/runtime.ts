import type { StellaSession } from "../types/session";

export interface SessionRuntimeState {
  readonly revision: number;
  readonly savedRevision: number | null;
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
      entry = { state: Object.freeze({ revision: 0, savedRevision: null,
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
    const state = this.read(session);
    this.publish(session, { ...state, revision: state.revision + 1,
      persistence: state.persistence === "saving" || state.persistence === "failed"
        ? state.persistence : "dirty" });
  }

  /** Called INSIDE the serial write closure, immediately before serialization. */
  async write(session: StellaSession, write: () => Promise<void>): Promise<void> {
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

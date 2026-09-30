/** Ephemeral capability for one preparation → generation → completion workflow. */
export interface SessionWorkLease {
  release(): void;
}

/** Serializes participating workflows, not edits performed inside their preparation. */
export class SessionWorkCoordinator {
  private readonly active = new WeakMap<object, SessionWorkLease>();

  acquire(session: object): SessionWorkLease | null {
    if (this.active.has(session)) return null;
    const lease: SessionWorkLease = Object.freeze({
      release: () => {
        if (this.active.get(session) === lease) this.active.delete(session);
      },
    });
    this.active.set(session, lease);
    return lease;
  }

  owns(session: object, lease: SessionWorkLease): boolean {
    return this.active.get(session) === lease;
  }

  permits(session: object, lease?: SessionWorkLease): boolean {
    return lease ? this.owns(session, lease) : !this.active.has(session);
  }
}

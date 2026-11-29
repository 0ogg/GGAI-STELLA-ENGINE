import type { StellaStore } from "../state/store";
import type { AppendSessionMessage } from "./message-command";
import type { SessionEditCommand } from "./edit-command";
import type { SessionNavigationCommand } from "./navigation";
import type { TranslationCommand } from "./translation-command";
import type { SessionRuntimeState } from "./runtime";

export const SESSION_VIEW_API_VERSION = 1 as const;
export type ViewWriteResult =
  | { ok: true; applied: true; persisted: true }
  | { ok: false; applied: boolean; persisted: false; reason: string };
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Bound connection: never exposes a live session, store, or mutable translation object. */
export interface SessionViewConnection {
  readonly apiVersion: 1;
  state(): SessionRuntimeState;
  snapshot(): ReturnType<StellaStore["getSessionSnapshot"]>;
  document(): ReturnType<StellaStore["getSessionDocument"]>;
  addons(): ReturnType<StellaStore["getSessionAddonState"]>;
  translations(): Promise<{ version: string; document: Awaited<ReturnType<StellaStore["getSessionTranslations"]>> }>;
  subscribe(listener: (state: SessionRuntimeState) => void): () => void;
  edit(command: SessionEditCommand): Promise<ViewWriteResult>;
  navigate(command: SessionNavigationCommand): Promise<ViewWriteResult>;
  append(command: AppendSessionMessage): Promise<ViewWriteResult>;
  selectPresentation(expectedViewId: string | undefined, viewId: string | undefined): Promise<ViewWriteResult>;
  createAnchor(from: number, to: number): ReturnType<StellaStore["createSessionRangeAnchor"]>;
  resolveAnchor(anchor: unknown): ReturnType<StellaStore["resolveSessionRangeAnchor"]>;
  translate(version: string, command: TranslationCommand): Promise<ViewWriteResult>;
  save(): Promise<ViewWriteResult>;
  dispose(): void;
}

/** Private adapter used by main; extension consumers only receive the returned interface. */
export async function connectSessionView(store: StellaStore, file: string, onDispose?: () => void): Promise<SessionViewConnection> {
  const session = await store.getSession(file);
  if (!session) throw new Error("세션을 찾을 수 없습니다.");
  let disposed = false;
  const cleanups = new Set<() => void>();
  const state = () => {
    if (disposed) throw new Error("세션 연결이 종료되었습니다.");
    return store.getSessionRuntimeState(session);
  };
  const path = () => {
    const current = state();
    if (current.deleted || !current.file) throw new Error("세션이 삭제되거나 연결이 끊겼습니다.");
    return current.file;
  };
  const assertCurrent = () => {
    path();
    store.getSessionDocument(session); // checks terminal session lifetime
  };
  const write = async (apply: () => { ok: boolean; reason?: string }): Promise<ViewWriteResult> => {
    let applied = false;
    try {
      assertCurrent();
      const result = apply();
      if (!result.ok) return { ok: false, applied, persisted: false, reason: result.reason ?? "rejected" };
      applied = true;
      await store.saveSession(path(), session);
      return { ok: true, applied: true, persisted: true };
    } catch (error) { return { ok: false, applied, persisted: false, reason: String(error) }; }
  };
  const api: SessionViewConnection = {
    apiVersion: SESSION_VIEW_API_VERSION,
    state,
    snapshot: () => { assertCurrent(); return store.getSessionSnapshot(session); },
    document: () => { assertCurrent(); return store.getSessionDocument(session); },
    addons: async () => {
      const target = path();
      const result = await store.getSessionAddonState(target);
      if (path() !== target) throw new Error("조회 중 세션이 이동되었습니다.");
      return result;
    },
    translations: async () => {
      const target = path();
      const doc = await store.getSessionTranslations(target);
      if (path() !== target) throw new Error("조회 중 세션이 이동되었습니다.");
      return { version: JSON.stringify(doc), document: copy(doc) };
    },
    subscribe: listener => {
      assertCurrent();
      const notify = (value: SessionRuntimeState) => {
        if (disposed) return;
        try { listener(value); } catch (error) { console.error("세션 화면 구독 오류:", error); }
      };
      const off = store.subscribeSession(session, notify);
      const refs = ["session-translations-changed", "session-illustrations-changed",
        "session-summaries-changed", "session-notes-changed", "session-node-meta-changed"]
        .map(event => store.on(event, (changed: string) => {
          if (!disposed && changed === state().file) notify(state());
        }));
      const cleanup = () => {
        off(); refs.forEach(ref => store.offref(ref)); cleanups.delete(cleanup);
      };
      cleanups.add(cleanup);
      return cleanup;
    },
    edit: command => {
      try { const input = copy(command); return write(() => store.applySessionEdit(session, input)); }
      catch (error) { return Promise.resolve({ ok: false, applied: false, persisted: false, reason: String(error) }); }
    },
    navigate: command => {
      try { const input = copy(command); return write(() => store.navigateSession(session, input)); }
      catch (error) { return Promise.resolve({ ok: false, applied: false, persisted: false, reason: String(error) }); }
    },
    append: command => {
      try {
        const input = copy(command);
        // v1 은 사용자 글만 받는다. AI 글은 생성 엔진을 거쳐야 저장 정규식·자동 번역·삽화·요약
        // (마무리 파이프)이 함께 붙는다 — 여기서 바로 붙이면 그 단계가 빠진 AI 노드가 생긴다.
        if (input?.node?.kind !== "user-write" ||
          input.node.patches?.some((p: { op: string; spans?: { author: string }[] }) => p.spans?.some((s) => s.author !== "user"))) {
          return Promise.resolve({ ok: false, applied: false, persisted: false, reason: "unsupported-ai-append" });
        }
        return write(() => store.appendSessionMessage(session, input));
      }
      catch (error) { return Promise.resolve({ ok: false, applied: false, persisted: false, reason: String(error) }); }
    },
    selectPresentation: (expected, id) => write(() => ({
      ok: store.setSessionPresentation(session, expected, id), reason: "stale-presentation",
    })),
    createAnchor: (from, to) => { assertCurrent(); return store.createSessionRangeAnchor(session, from, to); },
    resolveAnchor: anchor => { assertCurrent(); return store.resolveSessionRangeAnchor(session, copy(anchor)); },
    translate: async (version, command) => {
      let applied = false;
      try {
        const input = copy(command), target = path();
        const doc = await store.getSessionTranslations(target);
        if (path() !== target || JSON.stringify(doc) !== version)
          return { ok: false, applied, persisted: false, reason: "stale-translation" };
        const result = store.applyTranslationCommand(target, doc, input);
        if (!result.ok) return { ok: false, applied, persisted: false, reason: result.reason };
        applied = true;
        await store.saveSessionTranslations(target, doc);
        return { ok: true, applied: true, persisted: true };
      } catch (error) { return { ok: false, applied, persisted: false, reason: String(error) }; }
    },
    save: () => write(() => ({ ok: true })),
    dispose: () => { if (disposed) return; disposed = true; [...cleanups].forEach(off => off()); onDispose?.(); },
  };
  assertCurrent();
  return Object.freeze(api);
}

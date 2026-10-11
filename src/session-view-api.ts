/** Public source entrypoint. Runtime connections come from the loaded engine, never a new store. */
export { SESSION_VIEW_API_VERSION } from "./session/view-sdk";
export type { SessionViewConnection, ViewWriteResult } from "./session/view-sdk";
export type { SessionPresentation } from "./session/presentation-registry";
export type { SessionHostView } from "./views/session-host";
export type { SessionEditCommand } from "./session/edit-command";
export type { AppendSessionMessage } from "./session/message-command";
export type { SessionNavigationCommand } from "./session/navigation";
export type { TranslationCommand, TranslationOperation } from "./session/translation-command";
export type { SessionRuntimeState, SessionRuntimeSnapshot } from "./session/runtime";
export type { SessionDocument } from "./session/document-cache";
export { SessionSdkEditor } from "./session/view-sdk-editor";
export { EditGuard, runWhenImeIdle, isImeComposing } from "./views/edit-guard";

import type { SessionMeta, StellaSession } from "../types/session";
import type { ActiveSettings } from "../types/preset";
import { rememberSessionPersona } from "../util/session-persona";

const keys = [
  "autoTitleGenerated", "groupId", "personaFile", "personaIds", "series", "proWriting",
  "promptPresetId", "modelProfileId", "params", "promptSetId", "translation", "illustration",
  "summarize", "lorebookPlus", "quickReply", "pro", "glossaryScanAt", "proactive",
  "naiFormat", "continueAnchor", "trimIncomplete", "memory", "authorNote", "authorNoteTemplateId",
  "variables", "choiceValues", "enabledAgents", "agentResults", "timingStates",
  "disabledScenarioLorebookIds", "extraLorebookIds", "autoLorebookId", "lorebookGenAnchors",
] as const satisfies readonly (keyof SessionMeta)[];
export type SessionMetadataPatch = Partial<Pick<SessionMeta, typeof keys[number]>>;
const allowed = new Set<string>(keys);

/** Explicit undefined clears a field; omitted fields and unknown existing payloads survive. */
export function patchSessionMetadata(session: StellaSession, patch: SessionMetadataPatch): void {
  const names = Object.keys(patch);
  if (names.some(key => !allowed.has(key))) throw new Error("구조 필드는 설정 명령으로 변경할 수 없습니다.");
  const copied = JSON.parse(JSON.stringify(patch));
  // Clone and validate the entire input before touching the shared object.
  for (const key of names) {
    if (Object.prototype.hasOwnProperty.call(copied, key)) {
      Object.defineProperty(session.meta, key, { value: copied[key], enumerable: true, writable: true, configurable: true });
    } else delete (session.meta as unknown as Record<string, unknown>)[key];
  }
}

export function selectSessionPersona(session: StellaSession, file: string | undefined, id?: string): boolean {
  const next = { ...session.meta };
  const added = id ? rememberSessionPersona(next, id) : false;
  if (!added && next.personaFile === file) return false;
  patchSessionMetadata(session, { personaFile: file, ...(added ? { personaIds: next.personaIds } : {}) });
  return true;
}

/** Keep the legacy active-settings whitelist and undefined-as-no-op semantics. */
export function activeSessionSettingsPatch(patch: Partial<ActiveSettings>): SessionMetadataPatch {
  const out: SessionMetadataPatch = {};
  for (const key of ["modelProfileId", "params", "promptSetId", "translation", "illustration",
    "summarize", "lorebookPlus", "pro", "naiFormat", "continueAnchor", "trimIncomplete"] as const) {
    if (patch[key] !== undefined) (out as Record<string, unknown>)[key] = patch[key];
  }
  return out;
}

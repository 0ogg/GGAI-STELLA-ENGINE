/**
 * StellaStore — 플러그인 데이터의 단일 진실 소스.
 *
 * 모든 view 는 이 store 를 통해 데이터를 읽고 쓴다. **vault 직접 호출 금지.**
 *
 * 사용 패턴:
 *   await store.getScenarios()                       // 조회 (캐시 우선)
 *   await store.toggleScenarioFavorite(file)         // 변경 — store 가 cache+disk+이벤트 처리
 *   this.registerEvent(store.on("scenarios-changed", () => this.rerender()))
 *
 * 외부 변경 (Obsidian 외부 편집기, 동기화 도구 등) 도 vault 이벤트 → cache 무효화 → 이벤트 발화
 * 로 자동 propagate. 자기가 방금 쓴 파일은 grace 기간(500ms) 동안 무시 — cache 가 이미 최신.
 *
 * 이벤트:
 *   "scenarios-changed"                  - 시나리오 목록 또는 내용 변경 (세션 저장은 쏘지 않음)
 *   "sessions-changed"   (folder)        - 특정 시나리오의 세션 목록 변경
 *   "session-changed"    (sessionFile, detail?: SessionChangeDetail) - 특정 세션 변경.
 *       detail.kinds 로 "settings"(활성 설정만) / "content"(본문 등) 구분,
 *       detail.origin 으로 발신 뷰 토큰 전달. 없으면 전체 변경으로 취급.
 *   "common-settings-changed" (detail?: SessionChangeDetail) - 모든 세션이 따라가는 공통값 변경.
 *       세션을 보는 화면은 "session-changed" 로 충분하고, 세션 없이 공통값을 보는 화면이 받는다.
 *   "session-translations-changed" (sessionFile) - 특정 세션의 translations.json (문단 번역) 변경
 *   "session-summaries-changed" (sessionFile)    - 특정 세션의 summaries.json (노드 앵커 요약) 변경
 *   "session-notes-changed" (sessionFile)        - 특정 세션의 notes.json (QR /comment 노트) 변경
 *   "session-node-meta-changed" (sessionFile)    - 특정 세션의 node-meta.json (AI 숨김/발화자 이름표) 변경
 *   "quick-replies-changed"              - 빠른 답장(QR) 세트 목록 또는 내용 변경
 *   "quick-reply-changed" (setFile)      - 특정 QR 세트 변경
 *   "groups-changed"                     - 그룹 목록 또는 내용 변경 (G1)
 *   "phone-messages-changed" (personaId) - 스텔라 폰 문자함 변경 (PH1)
 *   "sns-feed-changed"                   - 스텔라 폰 SNS 피드 변경 (PH3)
 *   "phone-accounts-changed"             - 스텔라 폰 SNS 계정 DB 변경 (v2)
 *   "phone-gallery-changed"              - 스텔라 폰 갤러리 변경 (PH5)
 *   "session-stream-changed" (sessionFile) - 특정 세션의 stream.json (스텔라튜브 방송, v2) 변경
 *
 * 주의: 자기 view 가 발화한 이벤트도 본인에게 도달한다. 본인 변경 skip 은
 * saveSession 에 `{ origin: <뷰 토큰> }` 을 넘기고 핸들러에서 detail.origin 비교가
 * 표준이다 (ChatSessionView 패턴). 구 방식(저장 직전 플래그 세우기, SessionView 패턴)은
 * 마이그레이션 전 뷰에만 남아 있다.
 */

import { Events, EventRef, normalizePath, TFile, TFolder, Vault } from "obsidian";
import { BASE_FOLDER } from "../constants";
import { assessSessionAddons } from "../session/addon-validity";
import { planEpisodeMedia } from "../session/episode-media";
import { parseSessionDocument } from "../session/parse-session-document";
import {
  followCommonSettings,
  hydrateSessionSettings,
  normalizeSettingPins,
  writeSettingLeaf,
} from "../util/settings-pins";
import { renameLegacyTranslations } from "../util/legacy-names";
import { safeRelativeAssetPath } from "../session/media-contributions";
import { ADDON_FILES, copyAddonJson, projectSessionAddons, type AddonDocument } from "../session/addons";
import { applySessionEdit, type SessionEditCommand, type SessionEditResult } from "../session/edit-command";
import { appendSessionMessage, type AppendSessionMessage, type AppendSessionMessageResult } from "../session/message-command";
import { seedSessionTail, type SeedSessionTail, type SeedSessionTailResult } from "../session/seed-command";
import { patchSessionMetadata, selectSessionPersona, activeSessionSettingsPatch, type SessionMetadataPatch } from "../session/metadata-command";
import type { ActiveSettings } from "../types/preset";
import { patchSessionControls, setSessionNodeFavorite, type SessionControlPatch } from "../session/control-command";
import { setTranslationDraft, type SetTranslationDraft, type TranslationDraftResult } from "../session/translation-draft-command";
import { prepareTranslationCommand, publishTranslationCommand, type TranslationCommand, type TranslationCommandResult, type TranslationOutcome } from "../session/translation-command";
import { rekeyedParagraphs, type ParagraphRekey } from "../session/paragraph-index";
import { pruneSessionTree, type PruneSessionTree, type PruneSessionTreeResult } from "../session/tree-command";
import { setSessionNodeSpeaker, type SetSessionNodeSpeaker, type SetSessionNodeSpeakerResult } from "../session/message-command";
import { SessionNavigation, type SessionNavigationCommand, type SessionNavigationResult } from "../session/navigation";
import { SessionGenerations, type BeginSessionGeneration, type FinishSessionGeneration } from "../session/generation";
import { SessionWorkCoordinator, type SessionWorkLease } from "../session/work-coordinator";
import { SessionRuntime, type SessionRuntimeState } from "../session/runtime";
import { SessionDocumentCache, type DocumentChange } from "../session/document-cache";
import { SessionRangeSources, createRangeAnchor, resolveRangeAnchor, type SessionRangeSource } from "../session/range-anchor";
import {
  importFile as importVaultFile,
  type ImportResult,
} from "../import";
import {
  writeLorebook,
  type LorebookThumbnailInput,
} from "../import/write-lorebook";
import {
  resolveUniquePromptFile,
  writePromptPresetFile,
} from "../import/write-prompt";
import {
  resolveUniqueQuickReplyFile,
  writeQuickReplySetFile,
} from "../import/write-quick-reply";
import { lorebookToSillyTavern } from "../export/to-sillytavern-worldinfo";
import { defaultLorebookMeta, type StellaLorebook } from "../types/lorebook";
import {
  createEmptySessionTranslations,
  normalizeSessionTranslations,
  type SessionTranslations,
  createEmptySessionIllustrations,
  normalizeSessionIllustrations,
  type SessionIllustrations,
} from "../types/media";
import {
  createEmptyVariableLog,
  normalizeVariableLog,
  type SessionVariableLog,
} from "../types/variables";
import {
  createEmptySessionSummaries,
  normalizeSessionSummaries,
  type SessionSummaries,
} from "../types/summary";
import {
  createEmptySessionNotes,
  normalizeSessionNotes,
  type SessionNotes,
} from "../types/note";
import {
  createEmptyNodeMetaMap,
  normalizeNodeMetaMap,
  patchNodeMeta,
  type SessionNodeMeta,
  type SessionNodeMetaMap,
} from "../types/node-meta";
import {
  backfillAccountsFromSnsFeed,
  createEmptyPhoneGallery,
  createEmptyPhoneMessages,
  createEmptySnsFeed,
  normalizePhoneAccounts,
  normalizePhoneGallery,
  normalizePhoneMessages,
  normalizeSessionStream,
  normalizeSnsFeed,
  type SessionStreamFile,
  type PhoneAccountsFile,
  type PhoneGalleryFile,
  type PhoneMessagesFile,
  type SnsFeedFile,
  type SnsPost,
} from "../types/phone";
import type { StellaPreset } from "../types/preset";
import type { StellaPromptPreset } from "../types/prompt";
import {
  createEmptyQuickReplySet,
  serializeQuickReplySet,
  uniqueQuickReplySetName,
  type StellaQuickReplySet,
} from "../types/quick-reply";
import type { StellaScenario } from "../types/scenario";
import type { StellaSession } from "../types/session";
import {
  createDefaultUserProfile,
  type StellaUserProfile,
} from "../types/user";
import {
  buildReadingMarkdown,
  type ReadingExportMode,
} from "../util/export-session";
import { readGroup } from "../util/read-group";
import { readLorebook } from "../util/read-lorebook";
import { readPreset } from "../util/read-preset";
import { readPromptPreset } from "../util/read-prompt";
import { readQuickReplySet } from "../util/read-quick-reply";
import { scanGroups, GroupListItem } from "../util/scan-groups";
import { scanLorebooks, LorebookListItem } from "../util/scan-lorebooks";
import { scanPresets, PresetListItem } from "../util/scan-presets";
import { scanPrompts, PromptListItem } from "../util/scan-prompts";
import {
  scanQuickReplies,
  QuickReplyListItem,
} from "../util/scan-quick-replies";
import {
  scanScenarios,
  ScenarioListItem,
} from "../util/scan-scenarios";
import { scanSessions, SessionListItem } from "../util/scan-sessions";
import {
  normalizeUserProfile as normalizeScannedUserProfile,
  scanUsers,
  UserListItem,
} from "../util/scan-users";
import {
  createNewGroup as diskCreateGroup,
  saveGroupJson as diskSaveGroup,
  trashGroup as diskTrashGroup,
} from "../util/group-ops";
import type { StellaGroup } from "../types/group";
import {
  createNewScenario as diskCreateScenario,
  saveScenarioJson as diskSaveScenario,
  trashScenario as diskTrashScenario,
} from "../util/scenario-ops";
import {
  createNewSession as diskCreateSession,
  saveSession as diskSaveSession,
  trashSession as diskTrashSession,
} from "../util/session-ops";
import { WriteQueue } from "./write-queue";
import { uuidv4 } from "../util/uuid";
import {
  isCharacterAssetFilename,
  characterAssetLabel,
  type CharacterAssetFile,
} from "../util/character-assets";

/**
 * 자기 write 이후 vault.modify 무시 기간 — 캐시는 이미 최신이므로.
 * 500ms 는 부족했다: 동기화 폴더/느린 디스크에서 modify 에코가 늦게 도착하면
 * 자기 저장이 "외부 변경"으로 오인돼 편집 중 재렌더 → 입력 포커스 소실 (2026-07-06).
 */
const SELF_WRITE_GRACE_MS = 2000;

/** session-changed 가 실어 나르는 "무엇이 바뀌었나" 분류. */
export type SessionChangeKind =
  /** 활성 설정 (meta 의 model/params/promptSet/translation/illustration/summarize 등) — 본문 불변. */
  | "settings"
  /** 본문/노드 트리/활성 리프 등 그 외 전부. */
  | "content";

/**
 * session-changed 이벤트의 두 번째 인자. 저장하는 쪽이 이미 아는 정보를
 * 버리지 않고 전달해, 받는 쪽이 "전부 다시 그리기 vs 국소 갱신" 을 판단하게 한다.
 * - kinds 가 없으면 "알 수 없음" = 전체 변경으로 취급 (기존 동작과 동일).
 * - origin 은 발신 뷰의 토큰 — 자기 저장 에코를 플래그 없이 구분한다.
 */
export interface SessionChangeDetail {
  kinds?: SessionChangeKind[];
  origin?: string;
}

export class StellaStore extends Events {
  private readonly sessionNavigation = new SessionNavigation();
  private readonly sessionGenerations = new SessionGenerations();
  private readonly sessionWork = new SessionWorkCoordinator();
  private readonly sessionRuntime = new SessionRuntime();
  private readonly sessionDocuments = new SessionDocumentCache();
  private readonly sessionRanges = new SessionRangeSources();
  private sessionFileOperation: Promise<unknown> | null = null;
  private readonly sessionTopologyPaths = new Set<string>();
  private readonly invalidatedSessions = new Set<string>();
  private readonly sessionReadEpoch = new Map<string, number>();
  /** 읽기에 실패한 데이터 파일(세션 부가·폰·변수·기본 페르소나). 파일이 다시 바뀌기 전까지 어떤 저장도 덮어쓰지 않는다. */
  private readonly unreadableAddons = new Set<string>();

  private addonReadFailed(path: string, label: string, err: unknown): Error {
    console.warn(`[GGAI Stella] ${label} 로드 실패:`, err);
    if (!this.unreadableAddons.has(path)) {
      this.unreadableAddons.add(path);
      this.trigger("session-file-unreadable", path, label);
    }
    return new Error(`${label} 파일을 읽지 못했습니다. 원본 파일을 보존하고 덮어쓰지 않습니다.`);
  }

  private assertAddonWritable(path: string, label: string): void {
    if (this.unreadableAddons.has(path)) {
      throw new Error(`${label} 파일이 손상되어 있어 저장하지 않았습니다. 파일을 복구한 뒤 다시 시도해 주세요.`);
    }
  }

  /**
   * 세션 화면을 여는 데 필요한 부가 문서 묶음. 한 파일이 손상돼도 본문은 열리도록
   * 실패한 항목은 표시 전용 빈 문서로 대신한다(알림은 `session-file-unreadable` 이벤트). 대신한
   * 빈 문서는 `unreadableAddons` 때문에 저장 경로가 거부하므로 원본을 덮지 않는다.
   */
  async loadSessionAddonsForView(sessionFile: string): Promise<{
    translations: SessionTranslations;
    illustrations: SessionIllustrations;
    notes: SessionNotes;
    nodeMeta: SessionNodeMetaMap;
  }> {
    // 손상으로 판정된 파일만 빈 문서로 대신한다. 이동·경합 같은 다른 실패는 그대로 올린다 —
    // 그때 빈 번역을 쥐여 주면 저장 경로가 새 문서로 등록해 실제 파일을 덮을 수 있다.
    const load = async <T>(path: string | null, read: () => Promise<T>, empty: () => T): Promise<T> => {
      try { return await read(); } catch (err) {
        if (!path || !this.unreadableAddons.has(path)) throw err;
        return empty();
      }
    };
    const translations = await load(translationsFileOfSessionFile(sessionFile),
      () => this.getSessionTranslations(sessionFile), createEmptySessionTranslations);
    const illustrations = await load(illustrationsFileOfSessionFile(sessionFile),
      () => this.getSessionIllustrations(sessionFile), createEmptySessionIllustrations);
    const notes = await load(notesFileOfSessionFile(sessionFile),
      () => this.getSessionNotes(sessionFile), createEmptySessionNotes);
    const nodeMeta = await load(nodeMetaFileOfSessionFile(sessionFile),
      () => this.getSessionNodeMeta(sessionFile), createEmptyNodeMetaMap);
    return { translations, illustrations, notes, nodeMeta };
  }

  /** Rare topology operations serialize with each other; ordinary writes keep their per-file queue. */
  private runSessionFileOperation<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.sessionFileOperation;
    const run = Promise.resolve(previous).catch(() => undefined).then(async () => {
      // 이미 시작된 부가 파일 쓰기가 끝난 뒤에 옮기거나 지운다(옛 폴더에 반쯤 쓰이지 않게).
      while (this.addonWritesInFlight.size) await Promise.allSettled([...this.addonWritesInFlight]);
      try { return await work(); }
      finally { this.sessionTopologyPaths.clear(); }
    });
    this.sessionFileOperation = run;
    void run.finally(() => {
      if (this.sessionFileOperation === run) this.sessionFileOperation = null;
    }).catch(() => undefined);
    return run;
  }

  /** 이 경로가 진행 중인 우리 파일 작업이 표시한 경로이거나 그 아래인지. */
  private isOwnTopologyPath(path: string): boolean {
    for (const marked of this.sessionTopologyPaths) {
      if (path === marked || path.startsWith(marked + "/")) return true;
    }
    return false;
  }

  private markTopologyPath(path: string): void {
    this.sessionTopologyPaths.add(path);
    this.markSelfWrite(path);
  }

  private async waitForSessionFileOperations(): Promise<void> {
    while (this.sessionFileOperation) await this.sessionFileOperation.catch(() => undefined);
  }

  /** 이름 변경·이동으로 옮겨진 세션 파일의 옛 경로 → 새 경로. 오래 걸리는 작업이 시작 때 받은 경로를 따라간다. */
  private readonly movedSessionFiles = new Map<string, string>();
  /** 진행 중인 세션 부가 파일(요약·삽화·노트·노드 정보·변수 기록·에셋) 쓰기. 파일 작업은 이것이 끝나길 기다린다. */
  private readonly addonWritesInFlight = new Set<Promise<unknown>>();

  /** 옛 경로를 받으면 세션이 지금 있는 경로로 바꾼다. */
  private currentSessionFile(file: string): string {
    const seen = new Set<string>();
    while (this.movedSessionFiles.has(file) && !seen.has(file)) {
      seen.add(file);
      file = this.movedSessionFiles.get(file)!;
    }
    return file;
  }

  /**
   * 세션 부가 파일 쓰기의 공용 입구. 진행 중인 이름 변경·삭제를 기다린 뒤, 세션이 **지금 있는** 경로로
   * 쓴다. 세션이 지워졌으면 옛 폴더를 되살리지 않고 거절한다.
   */
  private async writeSessionAddon<T>(sessionFile: string, work: (file: string) => Promise<T>): Promise<T> {
    // 대기 확인과 등록 사이에 await 이 없어야 파일 작업이 끼어들지 못한다.
    while (this.sessionFileOperation) await this.sessionFileOperation.catch(() => undefined);
    const file = this.currentSessionFile(sessionFile);
    const run = (async () => {
      if (!(this.vault.getAbstractFileByPath(file) instanceof TFile)) {
        throw new Error("세션이 삭제되거나 이동되어 저장할 수 없습니다.");
      }
      return work(file);
    })();
    this.addonWritesInFlight.add(run);
    void run.finally(() => this.addonWritesInFlight.delete(run)).catch(() => undefined);
    return run;
  }

  private forgetSession(file: string): void {
    const session = this.sessionByFile.get(file);
    if (session) {
      this.sessionRuntime.deleted(session);
      this.clearSessionHistory(session);
    }
    this.sessionReadEpoch.set(file, (this.sessionReadEpoch.get(file) ?? 0) + 1);
    this.invalidatedSessions.delete(file);
    this.sessionByFile.delete(file);
  }

  private retargetSession(oldFile: string, newFile: string): void {
    const session = this.sessionByFile.get(oldFile);
    this.movedSessionFiles.delete(newFile);
    this.movedSessionFiles.set(oldFile, newFile);
    this.sessionReadEpoch.set(oldFile, (this.sessionReadEpoch.get(oldFile) ?? 0) + 1);
    this.invalidatedSessions.delete(oldFile);
    this.sessionByFile.delete(oldFile);
    if (session) this.cacheSession(newFile, session);
    const translations = this.translationsBySessionFile.get(oldFile);
    this.translationsBySessionFile.delete(oldFile);
    if (translations) this.cacheTranslations(newFile, translations);
    const summaries = this.summariesBySessionFile.get(oldFile);
    this.summariesBySessionFile.delete(oldFile);
    if (summaries) this.summariesBySessionFile.set(newFile, summaries);
    // 손상 판정은 파일과 함께 이동한다. 새 경로에서 저장 보호가 풀리면 깨진 원본을 덮는다.
    const oldFolder = sessionFolderOfSessionFilePath(oldFile), newFolder = sessionFolderOfSessionFilePath(newFile);
    if (oldFolder && newFolder) for (const path of [...this.unreadableAddons]) {
      if (!path.startsWith(oldFolder + "/")) continue;
      this.unreadableAddons.delete(path);
      this.unreadableAddons.add(newFolder + path.slice(oldFolder.length));
    }
  }

  getSessionRuntimeState(session: StellaSession): SessionRuntimeState {
    return this.sessionRuntime.read(session);
  }

  getSessionDocument(session: StellaSession, leafId = session.meta.activeLeafId) {
    this.sessionRuntime.assertAvailable(session);
    return this.sessionDocuments.read(session, this.sessionRuntime.read(session).revision, leafId);
  }

  getSessionText(session: StellaSession, leafId = session.meta.activeLeafId): string {
    return this.getSessionDocument(session, leafId).text;
  }

  getSessionSpans(session: StellaSession, leafId = session.meta.activeLeafId) {
    return this.getSessionDocument(session, leafId).spans.map(span => ({ ...span }));
  }

  getSessionSnapshot(session: StellaSession) {
    return this.sessionRuntime.snapshot(session);
  }

  captureSessionRangeSource(session: StellaSession, expectedText: string): SessionRangeSource | null {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return null;
    const document = this.getSessionDocument(session);
    if (document.text !== expectedText) return null;
    return this.sessionRanges.capture(session, document);
  }

  createSessionRangeAnchor(session: StellaSession, from: number, to: number, affinity: "before" | "after" = "after") {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return null;
    return createRangeAnchor(session, this.getSessionDocument(session), from, to, affinity);
  }

  resolveSessionRangeAnchor(session: StellaSession, anchor: unknown) {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return { ok: false, reason: "busy" } as const;
    return resolveRangeAnchor(session, anchor, leaf => this.getSessionDocument(session, leaf));
  }

  resolveSessionRange(session: StellaSession, source: SessionRangeSource, from: number, to: number, expected: string) {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return { ok: false, reason: "busy" } as const;
    return this.sessionRanges.resolve(session, source, from, to, expected, leaf => this.getSessionDocument(session, leaf));
  }

  subscribeSession(session: StellaSession, listener: (state: SessionRuntimeState) => void): () => void {
    return this.sessionRuntime.subscribe(session, listener);
  }

  private touchSession(session: StellaSession, change: DocumentChange = "retain", nodeId?: string): void {
    this.sessionRuntime.assertAvailable(session);
    const previous = this.sessionRuntime.read(session).revision;
    session.meta.modifiedAt = Math.max(Date.now(), session.meta.modifiedAt + 1);
    this.sessionRuntime.changed(session);
    this.sessionDocuments.transition(session, previous, this.sessionRuntime.read(session).revision, change, nodeId);
  }

  acquireSessionWork(session: StellaSession): SessionWorkLease | null {
    if (this.sessionRuntime.read(session).deleted) return null;
    if (this.sessionGenerations.isActive(session)) return null;
    return this.sessionWork.acquire(session);
  }

  ownsSessionWork(session: StellaSession, lease: SessionWorkLease): boolean {
    return this.sessionWork.owns(session, lease);
  }

  beginSessionGeneration(session: StellaSession, input: BeginSessionGeneration, lease?: SessionWorkLease) {
    this.sessionRuntime.assertAvailable(session);
    if (!this.sessionWork.permits(session, lease)) return { ok: false, reason: "busy" } as const;
    const result = this.sessionGenerations.begin(session, input, leafId => this.getSessionText(session, leafId));
    if (result.ok) {
      this.clearSessionHistory(session);
      this.touchSession(session);
    }
    return result;
  }

  updateSessionGeneration(session: StellaSession, nodeId: string, text: string) {
    this.sessionRuntime.assertAvailable(session);
    const result = this.sessionGenerations.update(session, nodeId, text);
    if (result.ok) this.touchSession(session, "node", nodeId);
    return result;
  }

  finishSessionGeneration(session: StellaSession, nodeId: string, input: FinishSessionGeneration) {
    this.sessionRuntime.assertAvailable(session);
    const result = this.sessionGenerations.finish(session, nodeId, input);
    if (result.ok) this.touchSession(session, input.keep ? "retain" : "drop", nodeId);
    return result;
  }

  finalizeSessionContinuation(session: StellaSession, nodeId: string, anchor: string, rawText: string) {
    this.sessionRuntime.assertAvailable(session);
    const result = this.sessionGenerations.finalizeContinuation(session, nodeId, anchor, rawText);
    if (result.ok) this.touchSession(session, "node", nodeId);
    return result;
  }

  releaseSessionGeneration(session: StellaSession, nodeId: string): void {
    this.sessionGenerations.release(session, nodeId);
  }

  clearSessionHistory(session: StellaSession | null): void {
    if (session) this.sessionNavigation.clear(session);
  }

  getSessionRedoStack(session: StellaSession): readonly string[] {
    return this.sessionNavigation.redoCandidates(session);
  }

  navigateSession(session: StellaSession, command: SessionNavigationCommand): SessionNavigationResult {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return { ok: false, reason: "busy" };
    const result = this.sessionNavigation.apply(session, command);
    if (result.ok) this.touchSession(session);
    return result;
  }
  private readonly sessionFiles = new WeakMap<StellaSession, string>();
  private readonly translationFiles = new WeakMap<SessionTranslations, string>();

  private cacheSession(file: string, session: StellaSession, persisted = true): void {
    const existing = this.sessionByFile.get(file);
    if (existing && existing !== session) throw new Error("같은 파일의 다른 세션 객체로 덮어쓸 수 없습니다.");
    // 이 경로에 세션이 (다시) 생겼으면 더 이상 옛 경로가 아니다.
    this.movedSessionFiles.delete(file);
    // 목록 스캔으로 들어온 세션은 parseSession 을 거치지 않는다 — 캐시에 넣는 여기서 맞춘다.
    if (!existing) this.hydrateSessionSettings(session);
    const previous = this.sessionRuntime.read(session).revision;
    this.sessionRuntime.attach(session, file, persisted);
    const revision = this.sessionRuntime.read(session).revision;
    if (revision !== previous) this.sessionDocuments.transition(session, previous, revision, "retain");
    this.sessionByFile.set(file, session);
    this.sessionFiles.set(session, file);
  }

  private cacheTranslations(file: string, translations: SessionTranslations): void {
    this.translationsBySessionFile.set(file, translations);
    this.translationFiles.set(translations, file);
  }

  private readonly sessionWrites = new WriteQueue();
  private readonly sessionRenames = new Map<
    string,
    Promise<{
      oldFolder: string;
      newFolder: string;
      oldSessionFile: string;
      newSessionFile: string;
    }>
  >();

  hasPendingSessionWrites(file: string): boolean {
    return (
      this.sessionWrites.hasPending(file) ||
      this.sessionWrites.hasPending(translationsFileOfSessionFile(file) ?? "")
    );
  }

  async retrySessionWrites(file: string): Promise<void> {
    const pending = this.hasPendingSessionWrites(file);
    await this.sessionWrites.retry(file);
    const translations = translationsFileOfSessionFile(file);
    if (translations) await this.sessionWrites.retry(translations);
    if (pending) {
      this.trigger("session-save-recovered", file);
    }
  }
  private scenariosCache: ScenarioListItem[] | null = null;
  private sessionsByFolder = new Map<string, SessionListItem[]>();
  private sessionByFile = new Map<string, StellaSession>();

  /** 세션 번역 (translations.json) 캐시 — key 는 sessionFile 경로. */
  private translationsBySessionFile = new Map<string, SessionTranslations>();
  private translationReadEpoch = new Map<string, number>();

  /** 세션 요약 (summaries.json) 캐시 — key 는 sessionFile 경로. */
  private summariesBySessionFile = new Map<string, SessionSummaries>();

  /** prompt preset 캐시 — list 와 file 단위 둘 다. file 캐시는 list 와 같은 객체 참조 공유. */
  private promptsCache: PromptListItem[] | null = null;
  private promptByFile = new Map<string, StellaPromptPreset>();

  /** 빠른 답장(QR) 세트 캐시 — list + file 단위. */
  private quickRepliesCache: QuickReplyListItem[] | null = null;
  private quickReplyByFile = new Map<string, StellaQuickReplySet>();

  /** preset (북마크) 캐시. */
  private presetsCache: PresetListItem[] | null = null;
  private presetByFile = new Map<string, StellaPreset>();

  /** lorebook 캐시 — list + file 단위. */
  private lorebooksCache: LorebookListItem[] | null = null;
  private lorebookByFile = new Map<string, StellaLorebook>();

  /** group 캐시 — list + file 단위 (G1). */
  private groupsCache: GroupListItem[] | null = null;
  private groupByFile = new Map<string, StellaGroup>();
  private defaultUserProfile: StellaUserProfile | null = null;
  private usersCache: UserListItem[] | null = null;
  private userByFile = new Map<string, StellaUserProfile>();

  /** 스텔라 폰 문자 (PHONE/<personaId>/messages.json) 캐시 — key 는 페르소나 profile.id. */
  private phoneMessagesByPersona = new Map<string, PhoneMessagesFile>();

  /** 스텔라 폰 SNS 피드 (PHONE/sns.json — 볼트 공용) 캐시. */
  private snsFeedCache: SnsFeedFile | null = null;

  /** 스텔라 폰 SNS 계정 DB (PHONE/accounts.json — 볼트 공용, v2) 캐시. */
  private phoneAccountsCache: PhoneAccountsFile | null = null;

  /** 스텔라 폰 갤러리 (PHONE/gallery.json — 볼트 공용) 캐시. */
  private phoneGalleryCache: PhoneGalleryFile | null = null;

  /** path → 마지막 자기 write 시각 (ms). grace 기간 내면 vault.modify skip. */
  private selfWriteTimes = new Map<string, number>();

  constructor(private vault: Vault) {
    super();
  }

  private async writeBinaryFile(path: string, bytes: ArrayBuffer): Promise<void> {
    this.markSelfWrite(path);
    const file = this.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      await this.vault.modifyBinary(file, bytes);
    } else {
      await this.vault.createBinary(path, bytes);
    }
  }

  /**
   * 플러그인 onload 에서 호출. vault 이벤트를 plugin.registerEvent 와 묶어 unload 시 자동 해제.
   */
  bindVaultEvents(register: (ref: EventRef) => void): void {
    register(
      this.vault.on("create", (f) => this.onVaultChange(f.path, "create"))
    );
    register(
      this.vault.on("delete", (f) => this.onVaultChange(f.path, "delete"))
    );
    register(
      this.vault.on("modify", (f) => this.onVaultChange(f.path, "modify"))
    );
    register(
      this.vault.on("rename", (f, oldPath) => {
        this.onVaultChange(oldPath, "delete");
        this.onVaultChange(f.path, "create");
      })
    );
  }

  // ─────────────────────────── scenarios ───────────────────────────

  async getScenarios(): Promise<ScenarioListItem[]> {
    if (this.scenariosCache) return this.scenariosCache;
    this.scenariosCache = await scanScenarios(this.vault);
    return this.scenariosCache;
  }

  async refreshScenarios(): Promise<ScenarioListItem[]> {
    this.scenariosCache = await scanScenarios(this.vault);
    return this.scenariosCache;
  }

  async createScenario(
    name: string
  ): Promise<{ folder: string; scenarioFile: string }> {
    const result = await diskCreateScenario(this.vault, name);
    this.markSelfWrite(result.scenarioFile);
    this.scenariosCache = null;
    this.trigger("scenarios-changed");
    return result;
  }

  async deleteScenario(folder: string): Promise<void> {
    return this.runSessionFileOperation(() => this.deleteScenarioInner(folder));
  }

  private async deleteScenarioInner(folder: string): Promise<void> {
    const deletedSessionFiles = (await scanSessions(this.vault, folder)).map(
      (item) => item.sessionFile
    );
    for (const file of this.sessionByFile.keys()) {
      if (file.startsWith(folder + "/SESSIONS/") && !deletedSessionFiles.includes(file)) deletedSessionFiles.push(file);
    }
    for (const file of deletedSessionFiles) {
      await this.retrySessionWrites(file);
      this.markTopologyPath(file);
    }
    this.markTopologyPath(folder);
    await diskTrashScenario(this.vault, folder);
    this.scenariosCache = null;
    this.sessionsByFolder.delete(folder);
    for (const file of Array.from(this.sessionByFile.keys())) {
      if (file.startsWith(`${folder}/SESSIONS/`)) {
        this.forgetSession(file);
        if (!deletedSessionFiles.includes(file)) deletedSessionFiles.push(file);
      }
    }
    for (const file of deletedSessionFiles) {
      this.forgetSession(file);
      this.translationsBySessionFile.delete(file);
      this.summariesBySessionFile.delete(file);
      this.trigger("session-deleted", file);
    }
    this.trigger("sessions-changed", folder);
    this.trigger("scenarios-changed");
  }

  async saveScenario(file: string, scenario: StellaScenario): Promise<void> {
    this.markSelfWrite(file);
    await diskSaveScenario(this.vault, file, scenario);
    if (this.scenariosCache) {
      const item = this.scenariosCache.find((i) => i.scenarioFile === file);
      if (item) item.scenario = scenario;
    }
    this.trigger("scenarios-changed");
  }

  /** 시나리오의 ST 호환 캐릭터 에셋 목록. 저장 위치는 시나리오 `assets/` 루트다. */
  resolveCharacterAssetResource(folders: readonly string[], name: string): string | null {
    const clean = name.trim().replace(/^[/\\\\]+/, "");
    if (!safeRelativeAssetPath(clean)) return null;
    const key = clean.toLowerCase(), base = key.replace(/\.[^.]+$/, "");
    for (const root of folders) for (const folder of [root, `${root}/assets`]) {
      const exact = this.vault.getAbstractFileByPath(`${folder}/${clean}`);
      if (exact instanceof TFile && isCharacterAssetFilename(exact.name)) return this.vault.getResourcePath(exact);
      if (clean.includes("/")) continue;
      const dir = this.vault.getAbstractFileByPath(folder);
      if (!(dir instanceof TFolder)) continue;
      for (const child of dir.children) if (child instanceof TFile && isCharacterAssetFilename(child.name) &&
        (child.basename.toLowerCase() === base || characterAssetLabel(child.name) === key)) {
        return this.vault.getResourcePath(child);
      }
    }
    return null;
  }

  getSessionAssetResource(sessionFile: string, path: string): string | null {
    const folder = sessionFolderOfSessionFilePath(sessionFile);
    if (!folder || !safeRelativeAssetPath(path)) return null;
    const file = this.vault.getAbstractFileByPath(`${folder}/${path}`);
    return file instanceof TFile ? this.vault.getResourcePath(file) : null;
  }

  /** 시나리오의 ST 호환 캐릭터 에셋 목록. 저장 위치는 시나리오 `assets/` 루트다. */
  async listScenarioCharacterAssets(
    scenarioFile: string
  ): Promise<Array<{ filename: string; path: string }>> {
    const folder = scenarioFolderOfScenarioFile(scenarioFile);
    if (!folder) return [];
    const assets = this.vault.getAbstractFileByPath(`${folder}/assets`);
    if (!(assets instanceof TFolder)) return [];
    return assets.children
      .filter(
        (child): child is TFile =>
          child instanceof TFile && isCharacterAssetFilename(child.name)
      )
      .map((file) => ({ filename: file.name, path: file.path }))
      .sort((a, b) => a.filename.localeCompare(b.filename));
  }

  /**
   * ST sprite ZIP과 같은 덮어쓰기 규칙으로 시나리오 에셋을 저장한다.
   * 같은 basename의 기존 파일은 확장자가 달라도 새 파일로 교체된다.
   */
  async importScenarioCharacterAssets(
    scenarioFile: string,
    files: readonly CharacterAssetFile[]
  ): Promise<number> {
    const folder = scenarioFolderOfScenarioFile(scenarioFile);
    if (!folder) throw new Error("Invalid scenario path");
    const assetsFolder = normalizePath(`${folder}/assets`);
    if (!(await this.vault.adapter.exists(assetsFolder))) {
      await this.vault.createFolder(assetsFolder);
    }

    for (const input of files) {
      const filename = input.filename.replace(/\\/g, "/").split("/").pop() ?? "";
      if (!filename || !isCharacterAssetFilename(filename)) continue;
      const base = filename.replace(/\.[^.]+$/, "");
      const dir = this.vault.getAbstractFileByPath(assetsFolder);
      if (dir instanceof TFolder) {
        for (const child of [...dir.children]) {
          if (child instanceof TFile && child.basename === base && child.name !== filename) {
            this.markSelfWrite(child.path);
            await this.vault.trash(child, false);
          }
        }
      }
      await this.writeBinaryFile(
        normalizePath(`${assetsFolder}/${filename}`),
        input.data
      );
    }
    this.trigger("scenario-assets-changed", scenarioFile);
    return files.length;
  }

  async renameScenario(
    scenarioFile: string,
    name: string
  ): Promise<{
    oldFolder: string;
    newFolder: string;
    oldScenarioFile: string;
    newScenarioFile: string;
    sessionPathMap: Array<{ oldFile: string; newFile: string }>;
  }> {
    return this.runSessionFileOperation(() => this.renameScenarioInner(scenarioFile, name));
  }

  private async renameScenarioInner(
    scenarioFile: string,
    name: string
  ): Promise<{
    oldFolder: string;
    newFolder: string;
    oldScenarioFile: string;
    newScenarioFile: string;
    sessionPathMap: Array<{ oldFile: string; newFile: string }>;
  }> {
    const cleanName = name.trim();
    if (!cleanName) throw new Error("Scenario name is empty");

    const list = await this.getScenarios();
    const item = list.find((i) => i.scenarioFile === scenarioFile);
    if (!item) throw new Error("Scenario not found");

    const oldFolder = item.folder;
    const oldScenarioFile = item.scenarioFile;
    const folderObj = this.vault.getAbstractFileByPath(oldFolder);
    if (!(folderObj instanceof TFolder)) {
      throw new Error(`Scenario folder not found: ${oldFolder}`);
    }

    const scenario = item.scenario;
    scenario.data.name = cleanName;
    const parent = parentFolderPath(oldFolder);
    const safe = sanitizeFolderName(cleanName) || item.folderName;
    const targetBase = normalizePath(`${parent}/${safe}`);
    const newFolder =
      targetBase === oldFolder ? oldFolder : await uniquePath(this.vault, targetBase);
    const newScenarioFile = `${newFolder}/scenario.json`;

    const oldSessionFiles = collectSessionFiles(
      item.folder,
      await this.getSessions(item.folder),
      Array.from(this.sessionByFile.keys())
    );
    for (const file of oldSessionFiles) await this.retrySessionWrites(file);
    this.markTopologyPath(oldScenarioFile);
    this.markTopologyPath(newScenarioFile);
    await diskSaveScenario(this.vault, oldScenarioFile, scenario);

    if (newFolder !== oldFolder) {
      this.markTopologyPath(oldFolder);
      this.markTopologyPath(newFolder);
      for (const oldFile of oldSessionFiles) {
        const newFile = oldFile.replace(`${oldFolder}/`, `${newFolder}/`);
        this.markTopologyPath(oldFile);
        this.markTopologyPath(newFile);
      }
      await this.vault.rename(folderObj, newFolder);
    }

    const sessionPathMap = oldSessionFiles.map((oldFile) => ({
      oldFile,
      newFile: oldFile.replace(`${oldFolder}/`, `${newFolder}/`),
    }));

    this.scenariosCache = null;
    this.sessionsByFolder.delete(oldFolder);
    this.sessionsByFolder.delete(newFolder);
    for (const { oldFile, newFile } of sessionPathMap) {
      this.retargetSession(oldFile, newFile);
    }
    this.trigger("scenarios-changed");
    this.trigger("sessions-changed", oldFolder);
    this.trigger("sessions-changed", newFolder);
    this.trigger("scenario-renamed", oldScenarioFile, newScenarioFile);
    for (const { oldFile, newFile } of sessionPathMap) {
      this.trigger("session-renamed", oldFile, newFile);
    }

    return {
      oldFolder,
      newFolder,
      oldScenarioFile,
      newScenarioFile,
      sessionPathMap,
    };
  }

  async copyScenario(
    scenarioFile: string,
    sessionFiles: string[] = []
  ): Promise<{
    newFolder: string;
    newScenarioFile: string;
    copiedSessions: Array<{ oldFile: string; newFile: string }>;
  }> {
    const list = await this.getScenarios();
    const item = list.find((i) => i.scenarioFile === scenarioFile);
    if (!item) throw new Error("Scenario not found");

    const sourceFolder = item.folder;
    const newName = `${item.scenario.data.name || item.folderName} Copy`;
    const newFolder = await uniquePath(
      this.vault,
      normalizePath(`${BASE_FOLDER}/SCENARIOS/${sanitizeFolderName(newName) || "Scenario Copy"}`)
    );
    await this.vault.createFolder(newFolder);
    await this.vault.createFolder(`${newFolder}/SESSIONS`);

    const { newScenarioFile, newScenarioId } = await this.writeScenarioClone(
      { folder: sourceFolder, scenario: item.scenario }, newFolder, newName, (p) => this.markSelfWrite(p));

    const copiedSessions: Array<{ oldFile: string; newFile: string }> = [];
    for (const oldFile of sessionFiles) {
      const session = await this.getSession(oldFile);
      const oldSessionFolder = sessionFolderOfSessionFilePath(oldFile);
      if (!session || !oldSessionFolder) continue;
      const folderName = oldSessionFolder.split("/").pop() ?? "Session";
      const targetFolder = await uniquePath(
        this.vault,
        normalizePath(`${newFolder}/SESSIONS/${folderName}`)
      );
      await this.vault.createFolder(targetFolder);
      const oldFolderObj = this.vault.getAbstractFileByPath(oldSessionFolder);
      const newSessionFile = `${targetFolder}/session.json`;
      if (oldFolderObj instanceof TFolder) {
        await copyFolderChildren(this.vault, oldFolderObj, targetFolder, ["session.json"]);
      }
      const clonedSession: StellaSession = JSON.parse(JSON.stringify(session));
      clonedSession.meta.id = uuidv4();
      clonedSession.meta.scenarioId = newScenarioId;
      clonedSession.meta.createdAt = Date.now();
      clonedSession.meta.modifiedAt = Date.now();
      clonedSession.meta.lastPlayedAt = 0;
      clonedSession.meta.favorite = false;
      this.markSelfWrite(newSessionFile);
      await this.vault.create(newSessionFile, JSON.stringify(clonedSession, null, 2));
      this.cacheSession(newSessionFile, clonedSession);
      copiedSessions.push({ oldFile, newFile: newSessionFile });
    }

    this.scenariosCache = null;
    this.sessionsByFolder.delete(newFolder);
    this.trigger("scenarios-changed");
    this.trigger("sessions-changed", newFolder);
    return { newFolder, newScenarioFile, copiedSessions };
  }

  /**
   * 시나리오 익스포트 재료 — 카드 조립(CCv3/PNG)은 호출부가 `export/` 순수 함수로 한다.
   * 연결 로어북(기본 + 추가)은 카드의 character_book 으로 들어갈 수 있게 함께 읽는다.
   */
  async buildScenarioExportSource(scenarioFile: string): Promise<{
    name: string;
    scenario: StellaScenario;
    books: StellaLorebook[];
    thumbnail: { bytes: ArrayBuffer; ext: string } | null;
  }> {
    const list = await this.getScenarios();
    const item = list.find((i) => i.scenarioFile === scenarioFile);
    if (!item) throw new Error("시나리오를 찾을 수 없습니다.");

    const stella = item.scenario.data?.extensions?.stella;
    const ids = [
      ...(stella?.defaultLorebookId ? [stella.defaultLorebookId] : []),
      ...(stella?.extraLorebookIds ?? []),
    ];
    const books: StellaLorebook[] = [];
    for (const id of Array.from(new Set(ids))) {
      const found = await this.getLorebookById(id);
      if (found) books.push(found.lorebook);
    }

    let thumbnail: { bytes: ArrayBuffer; ext: string } | null = null;
    if (item.thumbnailPath) {
      const ext = (item.thumbnailPath.split(".").pop() ?? "").toLowerCase();
      try {
        thumbnail = {
          bytes: await this.vault.adapter.readBinary(item.thumbnailPath),
          ext,
        };
      } catch {
        thumbnail = null;
      }
    }

    return {
      name: sanitizeFolderName(item.scenario.data?.name || item.folderName) || "시나리오",
      scenario: item.scenario,
      books,
      thumbnail,
    };
  }

  async setScenarioThumbnail(
    scenarioFile: string,
    bytes: ArrayBuffer,
    ext: string
  ): Promise<string> {
    const list = await this.getScenarios();
    const item = list.find((i) => i.scenarioFile === scenarioFile);
    if (!item) throw new Error("Scenario not found");
    ensureStellaExt(item.scenario);
    const folder = parentFolderPath(scenarioFile);
    const filename = `thumbnail.${sanitizeImageExt(ext)}`;
    const target = `${folder}/${filename}`;
    await this.writeBinaryFile(target, bytes);
    item.scenario.data.extensions.stella!.thumbnail = filename;
    await this.saveScenario(scenarioFile, item.scenario);
    return target;
  }

  async toggleScenarioFavorite(file: string): Promise<void> {
    const list = await this.getScenarios();
    const item = list.find((i) => i.scenarioFile === file);
    if (!item) return;
    ensureStellaExt(item.scenario);
    const ext = item.scenario.data.extensions.stella!;
    ext.favorite = !ext.favorite;
    await this.saveScenario(file, item.scenario);
  }

  /** 시나리오의 stella.id 를 보장(없으면 생성+저장)하고 반환. 세션 생성 직전 호출. */
  async ensureScenarioId(file: string): Promise<string | null> {
    const list = await this.getScenarios();
    const item = list.find((i) => i.scenarioFile === file);
    if (!item) return null;
    ensureStellaExt(item.scenario);
    const ext = item.scenario.data.extensions.stella!;
    if (!ext.id) {
      ext.id = uuidv4();
      await this.saveScenario(file, item.scenario);
    }
    return ext.id;
  }

  async touchSessionPlayed(sessionFile: string): Promise<void> {
    const now = Date.now();
    const session = await this.getSession(sessionFile);
    if (session) {
      this.sessionRuntime.assertAvailable(session);
      session.meta.lastPlayedAt = now;
      await this.saveSession(sessionFile, session);
    }

    const scenarioFile = scenarioFileOfSessionFile(sessionFile);
    if (!scenarioFile) return;
    const list = await this.getScenarios();
    const item = list.find((i) => i.scenarioFile === scenarioFile);
    if (!item) return;
    ensureStellaExt(item.scenario);
    const ext = item.scenario.data.extensions.stella!;
    ext.lastPlayedAt = now;
    ext.playCount = (ext.playCount ?? 0) + 1;
    await this.saveScenario(scenarioFile, item.scenario);
  }

  // ─────────────────────────── groups (G1) ─────────────────────────

  async getGroups(): Promise<GroupListItem[]> {
    if (this.groupsCache) return this.groupsCache;
    this.groupsCache = await scanGroups(this.vault);
    for (const item of this.groupsCache) {
      this.groupByFile.set(item.groupFile, item.group);
    }
    return this.groupsCache;
  }

  async refreshGroups(): Promise<GroupListItem[]> {
    this.groupsCache = await scanGroups(this.vault);
    this.groupByFile.clear();
    for (const item of this.groupsCache) {
      this.groupByFile.set(item.groupFile, item.group);
    }
    return this.groupsCache;
  }

  /** 단일 그룹 조회 (캐시 우선). */
  async getGroup(groupFile: string): Promise<StellaGroup | null> {
    const cached = this.groupByFile.get(groupFile);
    if (cached) return cached;
    const group = await readGroup(this.vault, groupFile);
    if (group) this.groupByFile.set(groupFile, group);
    return group;
  }

  /** id(StellaGroup.id) 로 그룹 목록 항목을 찾는다 — 세션 meta.groupId 해석용. */
  async getGroupById(groupId: string): Promise<GroupListItem | null> {
    const list = await this.getGroups();
    return list.find((i) => i.group.id === groupId) ?? null;
  }

  async createGroup(
    name: string,
    memberScenarioIds: string[] = []
  ): Promise<{ folder: string; groupFile: string; group: StellaGroup }> {
    const result = await diskCreateGroup(this.vault, name, memberScenarioIds);
    this.markSelfWrite(result.groupFile);
    this.groupByFile.set(result.groupFile, result.group);
    this.groupsCache = null;
    this.trigger("groups-changed");
    return result;
  }

  async saveGroup(groupFile: string, group: StellaGroup): Promise<void> {
    this.markSelfWrite(groupFile);
    await diskSaveGroup(this.vault, groupFile, group);
    this.groupByFile.set(groupFile, group);
    if (this.groupsCache) {
      const item = this.groupsCache.find((i) => i.groupFile === groupFile);
      if (item) item.group = group;
    }
    this.trigger("groups-changed");
  }

  async deleteGroup(folder: string): Promise<void> {
    await diskTrashGroup(this.vault, folder);
    this.groupByFile.delete(`${folder}/group.json`);
    this.groupsCache = null;
    this.trigger("groups-changed");
  }

  // ─────────────────────────── sessions ───────────────────────────

  async getSessions(scenarioFolder: string): Promise<SessionListItem[]> {
    let list = this.sessionsByFolder.get(scenarioFolder);
    if (list) return list;
    const epochs = new Map(this.sessionReadEpoch);
    list = await scanSessions(this.vault, scenarioFolder);
    // 세션 객체도 file-cache 에 채워두되, 이미 있는 건 덮어쓰지 않는다 (다른 view 가 들고 있는 참조 보호).
    list = await this.acceptSessionList(list, epochs);
    this.sessionsByFolder.set(scenarioFolder, list);
    return list;
  }

  /**
   * 목록 표시용 재스캔. **이미 캐시에 있는(=세션창/디테일 뷰가 편집·생성 중인) 세션
   * 객체는 절대 건드리지 않는다** — 목록은 그 최신 객체를 그대로 쓴다. 디스크본으로
   * 덮어쓰면 아직 저장이 디스크에 반영되기 전인 생성 노드/편집이 리셋돼 사라진다
   * (좌측 목록 재스캔이 세션창의 활성 세션 데이터를 삭제하던 사고). 목록 표시엔
   * meta(이름/즐겨찾기/시각)만 쓰므로 캐시 객체가 오히려 항상 같거나 더 최신이다.
   * getSessions 의 "이미 있으면 안 덮어씀" 과 동일한 참조 보호 정책.
   *
   * 그래서 캐시에 있는 세션은 `reuse` 로 **파일을 읽지도 않는다** — 어차피 버릴 내용을
   * 세션 저장마다(좌측 목록이 펼쳐져 있으면 매번) 파싱하던 낭비를 없앤 것으로, 동작은
   * 아래 루프가 하던 것과 동일하다.
   */
  async refreshSessions(scenarioFolder: string): Promise<SessionListItem[]> {
    const epochs = new Map(this.sessionReadEpoch);
    let list = await scanSessions(this.vault, scenarioFolder, {
      reuse: (file) => this.sessionByFile.get(file),
    });
    list = await this.acceptSessionList(list, epochs);
    this.sessionsByFolder.set(scenarioFolder, list);
    return list;
  }

  /**
   * 스캔 결과를 공유 세션 객체 기준으로 확정한다. 스캔 도중 파일이 바뀐(epoch 변경)
   * 항목은 옛 스캔본을 버리되 목록에서 빼지 않고 최신 파일로 다시 읽는다 — 빼면
   * 그 세션이 다음 변경 전까지 목록 캐시에서 사라진다.
   */
  private async acceptSessionList(list: SessionListItem[], epochs: Map<string, number>): Promise<SessionListItem[]> {
    const accepted: SessionListItem[] = [];
    for (const item of list) {
      const existing = this.sessionByFile.get(item.sessionFile);
      if (existing) { item.session = existing; accepted.push(item); continue; }
      if (!(this.vault.getAbstractFileByPath(item.sessionFile) instanceof TFile)) continue;
      if ((this.sessionReadEpoch.get(item.sessionFile) ?? 0) !== (epochs.get(item.sessionFile) ?? 0)) {
        const current = await this.getSession(item.sessionFile);
        if (current) { item.session = current; accepted.push(item); }
        continue;
      }
      this.cacheSession(item.sessionFile, item.session);
      accepted.push(item);
    }
    return accepted;
  }

  async getSession(file: string): Promise<StellaSession | null> {
    const cached = this.sessionByFile.get(file);
    if (cached) return this.invalidatedSessions.has(file) ? this.refreshSession(file) : cached;
    const f = this.vault.getAbstractFileByPath(file);
    if (!(f instanceof TFile)) return null;
    const epoch = this.sessionReadEpoch.get(file) ?? 0;
    try {
      const text = await this.vault.read(f);
      const session = this.parseSession(text);
      if ((this.sessionReadEpoch.get(file) ?? 0) !== epoch) return this.sessionByFile.get(file) ?? null;
      const shared = this.sessionByFile.get(file);
      if (shared) return shared;
      this.cacheSession(file, session);
      return session;
    } catch (err) {
      console.error("[GGAI Stella] session 로드 실패:", err);
      return null;
    }
  }

  async refreshSession(file: string): Promise<StellaSession | null> {
    const cached = this.sessionByFile.get(file);
    const state = cached ? this.sessionRuntime.read(cached) : null;
    if (cached && (this.hasPendingSessionWrites(file) || this.isRecentSelfWrite(file) ||
      state?.persistence === "dirty" || state?.persistence === "saving" || state?.persistence === "failed")) return cached;
    const f = this.vault.getAbstractFileByPath(file);
    if (!(f instanceof TFile)) return null;
    const epoch = this.sessionReadEpoch.get(file) ?? 0;
    try {
      const fresh = this.parseSession(await this.vault.read(f));
      // Recheck AFTER the await: a command, save, move, delete or another read may have won.
      const existing = this.sessionByFile.get(file);
      if ((this.sessionReadEpoch.get(file) ?? 0) !== epoch) return existing ?? null;
      if (existing !== cached) return existing ?? null;
      if (existing) {
        if (this.sessionRuntime.read(existing) !== state || this.hasPendingSessionWrites(file) ||
          this.isRecentSelfWrite(file)) return existing;
        const invalidated = this.invalidatedSessions.has(file);
        const diskAt = fresh.meta?.modifiedAt ?? 0;
        const memAt = existing.meta?.modifiedAt ?? 0;
        // 외부 modify인데 디스크가 메모리보다 오래됐으면, 동기화 도구가 옛 사본을 되돌렸는지
        // 사용자가 버전 기록·백업으로 일부러 되돌렸는지 파일만으로는 구분할 수 없다.
        // 최신 메모리를 유지하고 디스크는 건드리지 않은 채 사용자에게 고르게 한다
        // (adoptDiskSessionVersion / keepSessionVersion). 같은 시각이면 내용이 다를 때만(직접 편집) 반영한다.
        const adopt = invalidated
          ? diskAt > memAt || (diskAt === memAt && JSON.stringify(fresh) !== JSON.stringify(existing))
          : diskAt > memAt;
        if (!adopt) {
          this.invalidatedSessions.delete(file);
          if (invalidated && diskAt < memAt) this.trigger("session-older-disk-version", file);
          return existing;
        }
        assignSessionInPlace(existing, fresh);
        this.clearSessionHistory(existing);
        this.sessionRuntime.reloaded(existing);
        this.invalidatedSessions.delete(file);
        return existing;
      }
      this.cacheSession(file, fresh);
      this.invalidatedSessions.delete(file);
      return fresh;
    } catch (err) {
      console.error("[GGAI Stella] session 로드 실패:", err);
      // 손상된 외부 사본은 한 번만 알리고 메모리본을 유지한다. 무효화 표시를 남겨 두면
      // 이후 모든 getSession 이 같은 깨진 파일을 다시 읽는다.
      if (cached && this.invalidatedSessions.delete(file)) this.trigger("session-file-unreadable", file, "session.json");
      return cached ?? null;
    }
  }

  /**
   * 디스크에 들어온 더 오래된 세션 버전을 사용자가 고른 경우에만 반영한다.
   * 저장 대기·생성 중이면 반영하지 않는다 — 그 메모리 변경을 조용히 버리게 된다.
   */
  async adoptDiskSessionVersion(file: string): Promise<"adopted" | "busy" | "missing" | "unreadable"> {
    const existing = this.sessionByFile.get(file);
    const f = this.vault.getAbstractFileByPath(file);
    if (!existing || !(f instanceof TFile)) return "missing";
    const busy = () => {
      const persistence = this.sessionRuntime.read(existing).persistence;
      return this.hasPendingSessionWrites(file) || this.sessionGenerations.isActive(existing) ||
        persistence === "dirty" || persistence === "saving" || persistence === "failed";
    };
    if (busy()) return "busy";
    const state = this.sessionRuntime.read(existing);
    let fresh: StellaSession;
    try { fresh = this.parseSession(await this.vault.read(f)); } catch { return "unreadable"; }
    if (this.sessionByFile.get(file) !== existing || this.sessionRuntime.read(existing) !== state || busy()) return "busy";
    assignSessionInPlace(existing, fresh);
    this.clearSessionHistory(existing);
    this.sessionRuntime.reloaded(existing);
    this.invalidatedSessions.delete(file);
    this.scenariosCache = null;
    this.trigger("session-changed", file);
    const scenarioFolder = scenarioFolderOfSessionFile(file);
    if (scenarioFolder) {
      this.sessionsByFolder.delete(scenarioFolder);
      this.trigger("sessions-changed", scenarioFolder);
    }
    return "adopted";
  }

  /** 디스크의 더 오래된 버전 대신 지금 화면의 최신 내용을 디스크에 다시 저장한다. */
  async keepSessionVersion(file: string): Promise<void> {
    const session = this.sessionByFile.get(file);
    if (session) await this.saveSession(file, session);
  }

  async createSession(
    scenarioFolder: string,
    scenarioId: string,
    name: string,
    seed: import("../util/new-session").SessionSeed = "",
    initial?: import("../types/preset").ActiveSettings,
    mode: import("../types/session").SessionMode = "novel",
    prefill?: import("../util/session-ops").SessionPrefill,
    creationMeta?: import("../util/new-session").SessionCreationMeta
  ): Promise<{ folder: string; sessionFile: string; session: StellaSession }> {
    const result = await diskCreateSession(
      this.vault,
      scenarioFolder,
      scenarioId,
      name,
      seed,
      initial,
      mode,
      prefill,
      creationMeta
    );
    this.markSelfWrite(result.sessionFile);
    this.cacheSession(result.sessionFile, result.session);
    this.sessionsByFolder.delete(scenarioFolder);
    // 세션 수/최근 시각이 바뀌므로 시나리오 목록 캐시 갱신 (구현은 saveSession 의
    // 캐시 파기에 무임승차했었다 — saveSession 이 더는 파기하지 않으므로 여기서).
    this.scenariosCache = null;
    this.trigger("sessions-changed", scenarioFolder);
    this.trigger("session-changed", result.sessionFile);
    this.trigger("scenarios-changed");
    return result;
  }

  async deleteSession(folder: string): Promise<void> {
    return this.runSessionFileOperation(() => this.deleteSessionInner(folder));
  }

  private async deleteSessionInner(folder: string): Promise<void> {
    const sessionFile = `${folder}/session.json`;
    // 저장 실패나 진행 중 쓰기를 휴지통 이동과 경합시키지 않는다. 실패하면 삭제도 멈춘다.
    await this.retrySessionWrites(sessionFile);
    this.markTopologyPath(sessionFile);
    this.markTopologyPath(folder);
    await diskTrashSession(this.vault, folder);
    this.forgetSession(sessionFile);
    this.translationsBySessionFile.delete(sessionFile);
    this.summariesBySessionFile.delete(sessionFile);
    const scenarioFolder = scenarioFolderOfSessionFolder(folder);
    this.scenariosCache = null;
    if (scenarioFolder) {
      this.sessionsByFolder.delete(scenarioFolder);
      this.trigger("sessions-changed", scenarioFolder);
    }
    this.trigger("session-deleted", sessionFile);
    this.trigger("scenarios-changed");
  }

  setSessionPresentation(session: StellaSession, expectedViewId: string | undefined, viewId: string | undefined): boolean {
    this.sessionRuntime.assertAvailable(session);
    if (session.meta.presentation?.viewId !== expectedViewId) return false;
    if (viewId !== undefined && (typeof viewId !== "string" || !/^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*$/i.test(viewId)))
      throw new Error("잘못된 세션 화면 식별자입니다.");
    // Selection is metadata only; retain unknown presentation options and interaction policy.
    const presentation = { ...session.meta.presentation };
    if (viewId === undefined) delete presentation.viewId; else presentation.viewId = viewId;
    if (viewId !== undefined) session.meta.presentation = { ...presentation, viewId };
    else if (Object.keys(presentation).length) session.meta.presentation = presentation;
    else delete session.meta.presentation;
    this.touchSession(session);
    return true;
  }

  patchSessionMetadata(session: StellaSession, patch: SessionMetadataPatch): void {
    this.sessionRuntime.assertAvailable(session);
    patchSessionMetadata(session, patch);
    this.touchSession(session);
  }

  selectSessionPersona(session: StellaSession, file: string | undefined, id?: string): boolean {
    this.sessionRuntime.assertAvailable(session);
    const changed = selectSessionPersona(session, file, id);
    if (changed) this.touchSession(session);
    return changed;
  }

  patchSessionActiveSettings(session: StellaSession, patch: Partial<ActiveSettings>): void {
    this.patchSessionMetadata(session, activeSessionSettingsPatch(patch));
  }

  // ─── 공통값과 세션 고정(핀) — 설정 스펙.md ─────────────────────────────

  /** 공통값(`PluginData.current`)과 옛 세션 분류용 기준값을 주는 곳. 플러그인이 시작할 때 한 번 건다. */
  setSessionSettingsSource(source: () => { common: ActiveSettings; baseline?: ActiveSettings }): void {
    this.sessionSettingsSource = source;
  }
  private sessionSettingsSource: (() => { common: ActiveSettings; baseline?: ActiveSettings }) | null = null;

  /** 디스크에서 읽은 세션 — 핀이 없는 설정 항목을 지금 공통값으로 맞춘 뒤 돌려준다. */
  private parseSession(text: string): StellaSession {
    const session = parseSessionDocument(text);
    this.hydrateSessionSettings(session);
    return session;
  }

  /**
   * 세션 메타에 실제로 쓰이는 설정값을 채운다(고정 안 한 항목 = 공통값, 옛 세션은 고정 분류부터).
   * 세션이 공유 캐시에 들어오는 모든 길(직접 읽기·목록 스캔·새로 만들기)이 여기를 지난다 —
   * 한 길이라도 빠지면 그 세션은 공통값을 따라가지 않고, 옛 세션이면 분류 없이 덮인다.
   */
  private hydrateSessionSettings(session: StellaSession): void {
    const source = this.sessionSettingsSource?.();
    if (!source || !session.meta) return;
    hydrateSessionSettings(session.meta as unknown as Record<string, unknown>, source.common, source.baseline);
  }

  /** 세션의 설정 항목을 경로 단위로 써 넣는다(undefined = 지우기). 저장은 호출자가 한다. */
  writeSessionSettingLeaves(session: StellaSession, leaves: ReadonlyMap<string, unknown>): void {
    this.sessionRuntime.assertAvailable(session);
    if (leaves.size === 0) return;
    for (const [path, value] of leaves) writeSettingLeaf(session.meta as ActiveSettings, path, value);
    this.touchSession(session);
  }

  /** 세션의 고정 항목을 바꾼다. 핀이 빠진 항목은 바로 공통값을 따라간다. 저장은 호출자가 한다. */
  setSessionSettingPins(session: StellaSession, pins: readonly string[]): void {
    this.sessionRuntime.assertAvailable(session);
    const next = normalizeSettingPins(pins);
    session.meta.pinnedSettings = next;
    const common = this.sessionSettingsSource?.().common;
    if (common) followCommonSettings(session.meta as unknown as Record<string, unknown>, common, next);
    this.touchSession(session);
  }

  /**
   * 공통값이 바뀐 뒤 — 메모리에 올라온 모든 세션의 핀 없는 항목을 새 공통값으로 맞추고
   * 바뀐 세션마다 설정 변경을 알린다. 세션 없이 공통값을 보는 화면에는 따로 알린다. 디스크에는 쓰지 않는다(다음에 불러올 때 같은 계산을 한다).
   */
  syncCommonSettings(detail?: SessionChangeDetail): void {
    const common = this.sessionSettingsSource?.().common;
    if (!common) return;
    for (const [file, session] of this.sessionByFile) {
      if (this.sessionRuntime.read(session).deleted) continue;
      const changed = followCommonSettings(
        session.meta as unknown as Record<string, unknown>,
        common,
        normalizeSettingPins(session.meta.pinnedSettings)
      );
      if (changed) this.trigger("session-changed", file, { ...detail, kinds: ["settings"] });
    }
    this.trigger("common-settings-changed", { ...detail, kinds: ["settings"] });
  }

  /** Synchronous control changes preserve optimistic UI and text undo history. */
  patchSessionControls(session: StellaSession, patch: SessionControlPatch): void {
    this.sessionRuntime.assertAvailable(session);
    patchSessionControls(session, patch);
    this.touchSession(session);
  }

  setSessionNodeFavorite(session: StellaSession, nodeId: string, favorite: boolean): boolean {
    this.sessionRuntime.assertAvailable(session);
    if (!setSessionNodeFavorite(session, nodeId, favorite)) return false;
    this.touchSession(session);
    return true;
  }

  /** Confirmation scope is revalidated before any destructive tree change. */
  pruneSessionTree(session: StellaSession, command: PruneSessionTree): PruneSessionTreeResult {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return { ok: false, reason: "busy" };
    const result = pruneSessionTree(session, command);
    if (result.ok) {
      this.clearSessionHistory(session);
      this.touchSession(session, "reset");
    }
    return result;
  }

  /** Newly created episode body is accepted as one chain, not incremental writes. */
  seedSessionTail(session: StellaSession, command: SeedSessionTail): SeedSessionTailResult {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return { ok: false, reason: "busy" };
    const result = seedSessionTail(session, command);
    if (result.ok) {
      this.clearSessionHistory(session);
      this.touchSession(session, "reset");
    }
    return result;
  }

  /** Speaker metadata does not invalidate text navigation history. */
  setSessionNodeSpeaker(session: StellaSession, command: SetSessionNodeSpeaker): SetSessionNodeSpeakerResult {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return { ok: false, reason: "busy" };
    const result = setSessionNodeSpeaker(session, command);
    if (result.ok) this.touchSession(session);
    return result;
  }

  /** Completed messages share acceptance and history invalidation across all hosts. */
  appendSessionMessage(session: StellaSession, command: AppendSessionMessage): AppendSessionMessageResult {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return { ok: false, reason: "busy" };
    const result = appendSessionMessage(session, command, () => this.getSessionText(session, command.expectedLeafId));
    if (result.ok) {
      this.clearSessionHistory(session);
      this.touchSession(session);
    }
    return result;
  }

  /**
   * Synchronous acceptance lets editors update their baseline before save events fire.
   * `carry`: 이 수정으로 번역 키만 달라진 문단을 받아 번역을 잇는 처리. 기본은 즉시 잇기이고,
   * 같은 경계에서 자기 번역 명령을 함께 반영하는 `applyTranslationCommand` 만 순서를 늦추려고 넘긴다.
   */
  applySessionEdit(session: StellaSession, command: SessionEditCommand,
    carry: (rekeyed: ParagraphRekey[]) => void = rekeyed => this.carryTranslations(session, rekeyed)): SessionEditResult {
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionGenerations.isActive(session)) return { ok: false, reason: "busy" };
    // 번역이 하나도 없는 세션은 문단 목록을 만들지 않는다(긴 원고의 입력 확정마다 전체 토큰화 방지).
    const before = this.sessionMayHaveTranslations(session) ? this.getSessionDocument(session).paragraphs : null;
    const result = applySessionEdit(session, command, () => this.getSessionDocument(session));
    if (result.ok) {
      this.clearSessionHistory(session);
      this.touchSession(session);
      if (before) carry(rekeyedParagraphs(before, this.getSessionDocument(session).paragraphs));
    }
    return result;
  }

  private sessionMayHaveTranslations(session: StellaSession): boolean {
    const file = this.sessionRuntime.read(session).file;
    if (!file) return false;
    const cached = this.translationsBySessionFile.get(file);
    if (cached) {
      for (const _ in cached.paragraphs) return true;
      return !!cached.pendingReflections;
    }
    const path = translationsFileOfSessionFile(file);
    return !!path && this.vault.getAbstractFileByPath(path) instanceof TFile;
  }

  /**
   * 원문 수정으로 키만 달라진 문단의 번역을 새 키에 잇는다 — 모든 원문 수정(문단 재생성 적용, 손 수정,
   * 외부 SDK)의 공용 처리. 번역 문서가 메모리에 있으면 즉시 반영해 직후 화면 갱신에 보이고, 없으면 읽어서 반영한다.
   */
  private carryTranslations(session: StellaSession, rekeyed: ParagraphRekey[]): void {
    const file = this.sessionRuntime.read(session).file;
    if (!file || !rekeyed.length) return;
    const apply = (translations: SessionTranslations): void => {
      const target = this.translationFiles.get(translations);
      if (!target || this.translationsBySessionFile.get(target) !== translations) return;
      const prepared = prepareTranslationCommand(translations, { operations: [{ type: "carry", pairs: rekeyed }] });
      if (!prepared.ok || !prepared.value.carried) return;
      publishTranslationCommand(translations, prepared);
      // 저장 실패는 saveSessionTranslations 가 session-save-failed 로 알린다. 메모리 반영은 유지되어 다음 저장에 함께 쓰인다.
      void this.saveSessionTranslations(target, translations).catch(() => {});
    };
    const cached = this.translationsBySessionFile.get(file);
    if (cached) apply(cached);
    else void this.getSessionTranslations(file).then(apply, () => {});
  }

  async saveSession(
    file: string,
    session: StellaSession,
    detail?: SessionChangeDetail
  ): Promise<void> {
    // Invalidate immediately, even when a path operation delays the physical write.
    this.touchSession(session);
    await this.waitForSessionFileOperations();
    file = this.sessionFiles.get(session) ?? file;
    return this.persistSession(file, session, detail);
  }

  private async persistSession(file: string, session: StellaSession, detail?: SessionChangeDetail): Promise<void> {
    this.sessionRuntime.assertAvailable(session);
    this.markSelfWrite(file);
    this.cacheSession(file, session, false);
    await this.sessionWrites.run(file, async () => {
      this.markSelfWrite(file);
      await this.sessionRuntime.write(session, () => diskSaveSession(this.vault, file, session));
      this.markSelfWrite(file);
      this.trigger("session-changed", file, detail);
    }).catch((err) => {
      this.trigger("session-save-failed", file, err);
      throw err;
    });
    if (!this.hasPendingSessionWrites(file)) this.trigger("session-save-recovered", file);
    // 시나리오 목록의 "최근 플레이" 정렬 재료(lastSessionAt)만 캐시 제자리 갱신.
    // 캐시 무효화 + scenarios-changed 방송(구 동작)은 세션 저장마다 전 뷰를
    // 재렌더시키던 원흉 — 실제 시나리오 변경(이름/표지 등)은 saveScenario 가 쏜다.
    if (this.scenariosCache) {
      const sessionFolder = sessionFolderOfSessionFilePath(file);
      const scenarioFolder = sessionFolder
        ? scenarioFolderOfSessionFolder(sessionFolder)
        : null;
      const item = scenarioFolder
        ? this.scenariosCache.find((i) => i.folder === scenarioFolder)
        : undefined;
      if (item) {
        item.lastSessionAt = Math.max(
          item.lastSessionAt,
          session.meta.lastPlayedAt ?? 0,
          session.meta.modifiedAt ?? 0
        );
      }
    }

  }

  async renameSession(
    sessionFile: string,
    name: string
  ): Promise<{
    oldFolder: string;
    newFolder: string;
    oldSessionFile: string;
    newSessionFile: string;
  }> {
    const existing = this.sessionRenames.get(sessionFile);
    if (existing) return existing;
    const run = this.runSessionFileOperation(() => this.renameSessionInner(sessionFile, name));
    this.sessionRenames.set(sessionFile, run);
    try {
      return await run;
    } finally {
      this.sessionRenames.delete(sessionFile);
    }
  }

  private async renameSessionInner(
    sessionFile: string,
    name: string
  ): Promise<{
    oldFolder: string;
    newFolder: string;
    oldSessionFile: string;
    newSessionFile: string;
  }> {
    await this.retrySessionWrites(sessionFile);
    const cleanName = name.trim();
    if (!cleanName) throw new Error("Session name is empty");

    const session = await this.getSession(sessionFile);
    if (!session) throw new Error("Session not found");

    const oldFolder = sessionFolderOfSessionFilePath(sessionFile);
    if (!oldFolder) throw new Error("Invalid session path");
    const folderObj = this.vault.getAbstractFileByPath(oldFolder);
    if (!(folderObj instanceof TFolder)) {
      throw new Error(`Session folder not found: ${oldFolder}`);
    }

    const sessionsRoot = parentFolderPath(oldFolder);
    const safe = sanitizeFolderName(cleanName) || oldFolder.split("/").pop() || "Session";
    const targetBase = normalizePath(`${sessionsRoot}/${safe}`);
    const newFolder =
      targetBase === oldFolder ? oldFolder : await uniquePath(this.vault, targetBase);
    const newSessionFile = `${newFolder}/session.json`;

    this.sessionRuntime.assertAvailable(session);
    session.meta.name = cleanName;
    this.touchSession(session);
    this.markTopologyPath(sessionFile);
    this.markTopologyPath(newSessionFile);
    await this.persistSession(sessionFile, session);

    if (newFolder !== oldFolder) {
      this.markTopologyPath(oldFolder);
      this.markTopologyPath(newFolder);
      await this.vault.rename(folderObj, newFolder);
    }

    this.retargetSession(sessionFile, newSessionFile);
    const scenarioFolder = scenarioFolderOfSessionFile(sessionFile);
    if (scenarioFolder) {
      this.sessionsByFolder.delete(scenarioFolder);
      this.trigger("sessions-changed", scenarioFolder);
    }
    this.trigger("session-renamed", sessionFile, newSessionFile);
    this.trigger("session-changed", newSessionFile);

    return {
      oldFolder,
      newFolder,
      oldSessionFile: sessionFile,
      newSessionFile,
    };
  }

  async copySession(
    sessionFile: string
  ): Promise<{ folder: string; sessionFile: string; session: StellaSession }> {
    const session = await this.getSession(sessionFile);
    if (!session) throw new Error("Session not found");
    const oldFolder = sessionFolderOfSessionFilePath(sessionFile);
    if (!oldFolder) throw new Error("Invalid session path");
    const oldFolderObj = this.vault.getAbstractFileByPath(oldFolder);
    if (!(oldFolderObj instanceof TFolder)) {
      throw new Error(`Session folder not found: ${oldFolder}`);
    }

    const parent = parentFolderPath(oldFolder);
    const copyName = `${session.meta.name || oldFolder.split("/").pop() || "Session"} Copy`;
    const folder = await uniquePath(
      this.vault,
      normalizePath(`${parent}/${sanitizeFolderName(copyName) || "Session Copy"}`)
    );
    await this.vault.createFolder(folder);
    await copyFolderChildren(this.vault, oldFolderObj, folder, ["session.json"]);

    const cloned: StellaSession = JSON.parse(JSON.stringify(session));
    cloned.meta.id = uuidv4();
    cloned.meta.name = copyName;
    cloned.meta.createdAt = Date.now();
    cloned.meta.modifiedAt = Date.now();
    cloned.meta.lastPlayedAt = 0;
    cloned.meta.favorite = false;
    // 복제본은 시리즈에서 분리한다 — 같은 시리즈 id+index 를 그대로 두면 "N화"가
    // 중복돼 화 목록과 다음화 index 계산이 꼬인다. 실험용 독립 사본으로 만든다.
    delete cloned.meta.series;
    const newFile = `${folder}/session.json`;
    this.markSelfWrite(newFile);
    await this.vault.create(newFile, JSON.stringify(cloned, null, 2));
    this.cacheSession(newFile, cloned);
    const scenarioFolder = scenarioFolderOfSessionFile(sessionFile);
    this.scenariosCache = null;
    if (scenarioFolder) {
      this.sessionsByFolder.delete(scenarioFolder);
      this.trigger("sessions-changed", scenarioFolder);
    }
    this.trigger("session-changed", newFile);
    this.trigger("scenarios-changed");
    return { folder, sessionFile: newFile, session: cloned };
  }

  /** Copy retained media after preflight; never mutate the source episode. */
  /**
   * 다음화 미디어 인계의 사전 검사 — 새 화를 만들기 **전에** 아직 저장되지 않은 미리보기 세션으로
   * 경로·스키마·원본 에셋 존재를 확인한다. 쓰기는 하지 않는다. 실패하면 새 화를 만들지 않는다.
   */
  async preflightSessionMediaInheritance(sourceFile: string, previewTarget: StellaSession, nodeMap: Record<string, string>): Promise<void> {
    const source = await this.getSession(sourceFile);
    if (!source || source === previewTarget) throw new Error("다음화 인계 대상을 확인할 수 없습니다.");
    const sourceFolder = sessionFolderOfSessionFilePath(sourceFile);
    if (!sourceFolder) throw new Error("잘못된 인계 경로입니다.");
    const snapshot = await this.getSessionAddons(sourceFile);
    this.resolveEpisodeMediaAssets(sourceFolder, planEpisodeMedia(source, previewTarget, nodeMap, snapshot.documents));
  }

  private resolveEpisodeMediaAssets(sourceFolder: string, plan: ReturnType<typeof planEpisodeMedia>): { path: string; file: TFile }[] {
    return plan.assets.map(path => {
      const file = this.vault.getAbstractFileByPath(`${sourceFolder}/${path}`);
      if (!(file instanceof TFile)) throw new Error(`인계할 에셋 파일이 없습니다: ${path}`);
      return { path, file };
    });
  }

  async inheritSessionMedia(sourceFile: string, targetFile: string, nodeMap: Record<string, string>, expectedCheckpoint: string): Promise<void> {
    const source = await this.getSession(sourceFile), target = await this.getSession(targetFile);
    if (!source || !target || source === target) throw new Error("다음화 인계 대상을 확인할 수 없습니다.");
    const snapshot = await this.getSessionAddons(sourceFile);
    const targetState = this.sessionRuntime.read(target);
    const sourceFolder = sessionFolderOfSessionFilePath(sourceFile), targetFolder = sessionFolderOfSessionFilePath(targetFile);
    if (!sourceFolder || !targetFolder || sourceFolder === targetFolder) throw new Error("잘못된 인계 경로입니다.");
    const check = () => {
      this.sessionRuntime.assertAvailable(source); this.sessionRuntime.assertAvailable(target);
      if (this.sessionFiles.get(source) !== sourceFile || this.sessionFiles.get(target) !== targetFile ||
          this.getSessionDocument(source).checkpoint !== expectedCheckpoint ||
          this.sessionRuntime.read(source).revision !== snapshot.observed.revision ||
          this.sessionRuntime.read(target) !== targetState) throw new Error("인계 중 세션이 변경되었습니다. 원본은 보존되어 있습니다.");
    };
    check();
    const plan = planEpisodeMedia(source, target, nodeMap, snapshot.documents);
    // Validate everything before the first write; never overwrite existing target media.
    const assetFiles = this.resolveEpisodeMediaAssets(sourceFolder, plan);
    return this.runSessionFileOperation(async () => {
      check();
      for (const path of [...plan.assets, ...Object.keys(plan.files)]) {
        if (this.vault.getAbstractFileByPath(`${targetFolder}/${path}`)) throw new Error(`새 화에 이미 파일이 있습니다: ${path}`);
      }
      for (const { path, file } of assetFiles) {
        check();
        await this.ensureFolderPath(parentFolderPath(`${targetFolder}/${path}`));
        check();
        await this.vault.copy(file, `${targetFolder}/${path}`);
      }
      for (const [name, value] of Object.entries(plan.files)) {
        check();
        const path = `${targetFolder}/${name}`;
        this.markSelfWrite(path);
        await this.vault.create(path, JSON.stringify(value, null, 2));
      }
      check();
      this.translationsBySessionFile.delete(targetFile);
    });
  }

  /** Fresh derived applicability; raw addon payloads remain unchanged. */
  async getSessionAddonState(sessionFile: string) {
    const session = await this.getSession(sessionFile);
    if (!session) throw new Error("세션을 찾을 수 없습니다.");
    const snapshot = await this.getSessionAddons(sessionFile);
    if (this.sessionByFile.get(sessionFile) !== session) throw new Error("세션이 이동되거나 삭제되었습니다.");
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionRuntime.read(session).revision !== snapshot.observed.revision ||
        session.meta.activeLeafId !== snapshot.observed.leafId) throw new Error("세션이 변경되었습니다. 다시 조회해 주세요.");
    const assessments = assessSessionAddons(session, snapshot, leaf => this.getSessionDocument(session, leaf), this.sessionGenerations.isActive(session));
    return Object.freeze({ snapshot, assessments });
  }

  /** Read-only common addon snapshot. No normalization or write; only the retired draft field name is read as its current name. */
  async getSessionAddons(sessionFile: string) {
    await this.waitForSessionFileOperations();
    const session = await this.getSession(sessionFile);
    if (!session) throw new Error("세션을 찾을 수 없습니다.");
    this.sessionRuntime.assertAvailable(session);
    const state = this.sessionRuntime.read(session);
    const folder = sessionFolderOfSessionFilePath(sessionFile);
    if (!folder) throw new Error("Invalid session path");
    const documents: Record<string, AddonDocument> = {};
    await Promise.all(ADDON_FILES.map(async name => {
      const file = this.vault.getAbstractFileByPath(`${folder}/${name}`);
      let doc: AddonDocument = { status: "missing" };
      if (file instanceof TFile) {
        try {
          const raw = JSON.parse(await this.vault.read(file));
          doc = { status: "loaded", value: name === "translations.json" ? renameLegacyTranslations(raw) : raw, source: "disk" };
        }
        catch (error) { doc = { status: "error", message: String(error) }; }
      }
      // Pending user edits take priority, but never reinterpret an unsupported disk version.
      const cached = name === "translations.json" ? this.translationsBySessionFile.get(sessionFile)
        : name === "summaries.json" ? this.summariesBySessionFile.get(sessionFile) : undefined;
      if (cached && (doc.status === "missing" || (doc.status === "loaded" &&
        (doc.value as { schemaVersion?: unknown } | null)?.schemaVersion === 1))) {
        doc = { status: "loaded", value: copyAddonJson(cached), source: "memory" };
      }
      documents[name] = doc;
    }));
    this.sessionRuntime.assertAvailable(session);
    if (this.sessionRuntime.read(session) !== state || this.sessionFiles.get(session) !== sessionFile ||
      !(this.vault.getAbstractFileByPath(sessionFile) instanceof TFile)) {
      throw new Error("읽는 동안 세션이 변경되었습니다. 다시 조회해 주세요.");
    }
    return projectSessionAddons(session, state.revision,
      Object.fromEntries(ADDON_FILES.map(name => [name, documents[name]])));
  }

  // ─────────────────────────── session translations (translations.json) ───────────────────────────

  /**
   * 세션 폴더의 translations.json. 파일이 없으면 빈 구조를 반환한다 (디스크에 만들지 않음).
   * 이벤트: "session-translations-changed" (sessionFile).
   */
  async getSessionTranslations(sessionFile: string): Promise<SessionTranslations> {
    const cached = this.translationsBySessionFile.get(sessionFile);
    if (cached) return cached;
    const readEpoch = this.translationReadEpoch.get(sessionFile) ?? 0;
    const owner = this.vault.getAbstractFileByPath(sessionFile);
    if (!(owner instanceof TFile)) throw new Error("세션이 삭제되거나 이동되어 번역을 불러올 수 없습니다.");
    const path = translationsFileOfSessionFile(sessionFile);
    let translations = createEmptySessionTranslations();
    if (path) {
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) {
        try {
          translations = normalizeSessionTranslations(
            parseSessionAddonDocument(await this.vault.read(f), "paragraphs")
          );
        } catch (err) {
          throw this.addonReadFailed(path, "번역", err);
        }
      }
    }
    const newer = this.translationsBySessionFile.get(sessionFile);
    if (newer) return newer;
    if ((this.translationReadEpoch.get(sessionFile) ?? 0) !== readEpoch) throw new Error("번역을 읽는 동안 파일이 바뀌었습니다. 다시 불러와 주세요.");
    if (this.vault.getAbstractFileByPath(sessionFile) !== owner) throw new Error("번역을 읽는 동안 세션이 이동되거나 삭제되었습니다.");
    this.cacheTranslations(sessionFile, translations);
    return translations;
  }

  /** Synchronous memory command; callers retain the existing retryable save/origin path. */
  setSessionTranslationDraft(sessionFile: string, translations: SessionTranslations, command: SetTranslationDraft): TranslationDraftResult {
    if (this.translationFiles.get(translations) !== sessionFile
      || this.translationsBySessionFile.get(sessionFile) !== translations
      || !(this.vault.getAbstractFileByPath(sessionFile) instanceof TFile))
      return { ok: false, reason: "detached-document" };
    return setTranslationDraft(translations, command);
  }

  /** Validate both documents before publishing either. No await is allowed in this boundary. */
  /** 이 번역 문서가 지금 속한 세션 파일. 세션 이름이 바뀌면 새 경로를 돌려준다. */
  sessionFileOfTranslations(translations: SessionTranslations): string | undefined {
    return this.translationFiles.get(translations);
  }

  applyTranslationCommand(sessionFile: string, translations: SessionTranslations, command: TranslationCommand,
    source?: { session: StellaSession; command: SessionEditCommand }): TranslationCommandResult {
    if (this.translationFiles.get(translations) !== sessionFile
      || this.translationsBySessionFile.get(sessionFile) !== translations
      || !(this.vault.getAbstractFileByPath(sessionFile) instanceof TFile))
      return { ok: false, reason: "detached-document" };
    if (!command) return { ok: false, reason: "invalid-command" };
    if (command.source) {
      const session = this.sessionByFile.get(sessionFile);
      if (!session || session.meta.activeLeafId !== command.source.expectedLeafId
        || this.getSessionText(session) !== command.source.expectedText) return { ok: false, reason: "stale-source" };
    }
    const prepared = prepareTranslationCommand(translations, command);
    if (!prepared.ok) return prepared;
    if (source) {
      if (this.sessionByFile.get(sessionFile) !== source.session) return { ok: false, reason: "detached-source" };
      // 번역 잇기는 아래 publish 뒤로 늦춘다 — 먼저 이으면 준비해 둔 명령의 반영이 그 결과를 덮는다.
      let rekeyed: ParagraphRekey[] = [];
      const accepted = this.applySessionEdit(source.session, source.command, pairs => { rekeyed = pairs; });
      if (!accepted.ok) return { ok: false, reason: "stale-source" };
      publishTranslationCommand(translations, prepared);
      this.carryTranslations(source.session, rekeyed);
      return { ok: true, value: prepared.value };
    }
    publishTranslationCommand(translations, prepared);
    return { ok: true, value: prepared.value };
  }

  /** UI/service adapter: rejection aborts the caller before it clears local edits. */
  requireTranslationCommand(sessionFile: string, translations: SessionTranslations, command: TranslationCommand): TranslationOutcome {
    const result = this.applyTranslationCommand(sessionFile, translations, command);
    if (!result.ok) throw new Error("번역이 변경되었거나 세션 연결이 바뀌어 반영하지 않았습니다. 입력을 보관한 뒤 최신 내용과 비교해 주세요. (" + result.reason + ")");
    return result.value;
  }

  async saveSessionTranslations(
    sessionFile: string,
    translations: SessionTranslations,
    detail?: SessionChangeDetail
  ): Promise<void> {
    await this.waitForSessionFileOperations();
    sessionFile = this.translationFiles.get(translations) ?? sessionFile;
    const path = translationsFileOfSessionFile(sessionFile);
    if (!path) throw new Error("Invalid session path");
    this.assertAddonWritable(path, "번역");
    // Legacy import/new-document writers may register a fresh object only into an empty cache.
    if (!this.translationFiles.has(translations) && !this.translationsBySessionFile.has(sessionFile)) this.cacheTranslations(sessionFile, translations);
    if (this.translationFiles.get(translations) !== sessionFile || this.translationsBySessionFile.get(sessionFile) !== translations)
      throw new Error("오래된 번역 사본을 저장하지 않았습니다. 작성 중인 내용을 보관해 주세요.");
    await this.sessionWrites.run(path, async () => {
      if (!(this.vault.getAbstractFileByPath(sessionFile) instanceof TFile)) {
        throw new Error("세션이 삭제되거나 이동되어 번역을 저장할 수 없습니다.");
      }
      if (this.translationsBySessionFile.get(sessionFile) !== translations) throw new Error("번역 저장 중 외부 사본이 변경되었습니다.");
      this.markSelfWrite(path);
      const body = JSON.stringify(translations, null, 2);
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) await this.vault.modify(f, body);
      else await this.vault.create(path, body);
      this.markSelfWrite(path);
      this.trigger("session-translations-changed", sessionFile, detail);
    }).catch((err) => {
      this.trigger("session-save-failed", sessionFile, err);
      throw err;
    });
    if (!this.hasPendingSessionWrites(sessionFile)) this.trigger("session-save-recovered", sessionFile);

  }

  // ─────────────────────────── phone messages (PHONE/<personaId>/messages.json) ───────────────────────────

  /**
   * 스텔라 폰 문자함 (PH1). 파일이 없으면 빈 구조 반환 (디스크에 만들지 않음).
   * 이벤트: "phone-messages-changed" (personaId).
   */
  async getPhoneMessages(personaId: string): Promise<PhoneMessagesFile> {
    const cached = this.phoneMessagesByPersona.get(personaId);
    if (cached) return cached;
    const path = phoneMessagesPath(personaId);
    let messages = createEmptyPhoneMessages();
    const f = this.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) {
      try {
        messages = normalizePhoneMessages(JSON.parse(await this.vault.read(f)));
      } catch (err) {
        // 화면은 빈 문자함으로 열되, 이 파일로의 저장은 막는다(빈 내용이 원본을 덮지 않게).
        this.addonReadFailed(path, "폰 문자함", err);
      }
    }
    this.phoneMessagesByPersona.set(personaId, messages);
    return messages;
  }

  async savePhoneMessages(
    personaId: string,
    messages: PhoneMessagesFile
  ): Promise<void> {
    const path = phoneMessagesPath(personaId);
    this.assertAddonWritable(path, "폰 문자함");
    this.phoneMessagesByPersona.set(personaId, messages);
    await this.ensureFolderPath(`${BASE_FOLDER}/PHONE/${personaId}`);
    this.markSelfWrite(path);
    const body = JSON.stringify(messages, null, 2);
    const f = this.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) await this.vault.modify(f, body);
    else await this.vault.create(path, body);
    this.trigger("phone-messages-changed", personaId);
  }

  /**
   * 스텔라 폰 SNS 피드 (PH3) — 볼트 공용. 없으면 빈 구조 반환.
   * 이벤트: "sns-feed-changed".
   */
  async getSnsFeed(): Promise<SnsFeedFile> {
    if (this.snsFeedCache) return this.snsFeedCache;
    const path = SNS_FEED_PATH;
    let feed = createEmptySnsFeed();
    const f = this.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) {
      try {
        feed = normalizeSnsFeed(JSON.parse(await this.vault.read(f)));
      } catch (err) {
        this.addonReadFailed(path, "SNS 피드", err);
      }
    }
    this.snsFeedCache = feed;
    return feed;
  }

  async saveSnsFeed(feed: SnsFeedFile): Promise<void> {
    this.assertAddonWritable(SNS_FEED_PATH, "SNS 피드");
    // 피드 비대 방지 — **서버(리스트)마다** 최신 게시글만 유지한다. 볼트 전체
    // 200개로 자르면 활발한 서버가 조용한 서버의 글을 밀어내 버린다.
    if (feed.posts.length > 200) {
      const byList = new Map<string, SnsPost[]>();
      for (const p of feed.posts) {
        const key = p.listId ?? "";
        const arr = byList.get(key);
        if (arr) arr.push(p);
        else byList.set(key, [p]);
      }
      const kept = new Set<string>();
      for (const posts of byList.values()) {
        posts.sort((a, b) => a.createdAt - b.createdAt);
        for (const p of posts.slice(-200)) kept.add(p.id);
      }
      if (kept.size !== feed.posts.length) {
        feed.posts = feed.posts.filter((p) => kept.has(p.id));
      }
    }
    this.snsFeedCache = feed;
    await this.ensureFolderPath(`${BASE_FOLDER}/PHONE`);
    this.markSelfWrite(SNS_FEED_PATH);
    const body = JSON.stringify(feed, null, 2);
    const f = this.vault.getAbstractFileByPath(SNS_FEED_PATH);
    if (f instanceof TFile) await this.vault.modify(f, body);
    else await this.vault.create(SNS_FEED_PATH, body);
    this.trigger("sns-feed-changed");
  }

  /**
   * 스텔라 폰 SNS 계정 DB (v2) — 볼트 공용. 파일이 없으면 기존 sns.json 작성자를
   * 스캔해 백필한 구조를 반환한다 (디스크 쓰기는 다음 save 때 자연 발생).
   * 이벤트: "phone-accounts-changed".
   */
  async getPhoneAccounts(): Promise<PhoneAccountsFile> {
    if (this.phoneAccountsCache) return this.phoneAccountsCache;
    let accounts: PhoneAccountsFile | null = null;
    const f = this.vault.getAbstractFileByPath(PHONE_ACCOUNTS_PATH);
    if (f instanceof TFile) {
      try {
        accounts = normalizePhoneAccounts(JSON.parse(await this.vault.read(f)));
      } catch (err) {
        // 백필한 구조로 화면은 열되 저장은 막는다 — 백필본이 손상된 원본 계정 DB 를 덮지 않게.
        this.addonReadFailed(PHONE_ACCOUNTS_PATH, "SNS 계정", err);
      }
    }
    if (!accounts) {
      accounts = backfillAccountsFromSnsFeed(await this.getSnsFeed(), uuidv4);
    }
    this.phoneAccountsCache = accounts;
    return accounts;
  }

  async savePhoneAccounts(accounts: PhoneAccountsFile): Promise<void> {
    this.assertAddonWritable(PHONE_ACCOUNTS_PATH, "SNS 계정");
    this.phoneAccountsCache = accounts;
    await this.ensureFolderPath(`${BASE_FOLDER}/PHONE`);
    this.markSelfWrite(PHONE_ACCOUNTS_PATH);
    const body = JSON.stringify(accounts, null, 2);
    const f = this.vault.getAbstractFileByPath(PHONE_ACCOUNTS_PATH);
    if (f instanceof TFile) await this.vault.modify(f, body);
    else await this.vault.create(PHONE_ACCOUNTS_PATH, body);
    this.trigger("phone-accounts-changed");
  }

  /**
   * 스텔라 폰 갤러리 (PH5) — 카메라/업로드/SNS 사진 목록. 없으면 빈 구조 반환.
   * 이벤트: "phone-gallery-changed".
   */
  async getPhoneGallery(): Promise<PhoneGalleryFile> {
    if (this.phoneGalleryCache) return this.phoneGalleryCache;
    let gallery = createEmptyPhoneGallery();
    const f = this.vault.getAbstractFileByPath(PHONE_GALLERY_PATH);
    if (f instanceof TFile) {
      try {
        gallery = normalizePhoneGallery(JSON.parse(await this.vault.read(f)));
      } catch (err) {
        this.addonReadFailed(PHONE_GALLERY_PATH, "폰 갤러리", err);
      }
    }
    this.phoneGalleryCache = gallery;
    return gallery;
  }

  async savePhoneGallery(gallery: PhoneGalleryFile): Promise<void> {
    this.assertAddonWritable(PHONE_GALLERY_PATH, "폰 갤러리");
    this.phoneGalleryCache = gallery;
    await this.ensureFolderPath(`${BASE_FOLDER}/PHONE`);
    this.markSelfWrite(PHONE_GALLERY_PATH);
    const body = JSON.stringify(gallery, null, 2);
    const f = this.vault.getAbstractFileByPath(PHONE_GALLERY_PATH);
    if (f instanceof TFile) await this.vault.modify(f, body);
    else await this.vault.create(PHONE_GALLERY_PATH, body);
    this.trigger("phone-gallery-changed");
  }

  /** 폰 갤러리 항목 즐겨찾기 토글 — 새 상태 반환. 없는 id 면 false. */
  async togglePhoneGalleryFavorite(id: string): Promise<boolean> {
    const gallery = await this.getPhoneGallery();
    const item = gallery.items.find((i) => i.id === id);
    if (!item) return false;
    item.favorite = !item.favorite;
    await this.savePhoneGallery(gallery);
    return !!item.favorite;
  }

  /** 폰 갤러리 항목 삭제 — 목록에서 제거 + 이미지 파일 휴지통. */
  async deletePhoneGalleryItem(id: string): Promise<void> {
    const gallery = await this.getPhoneGallery();
    const item = gallery.items.find((i) => i.id === id);
    if (!item) return;
    gallery.items = gallery.items.filter((i) => i.id !== id);
    await this.savePhoneGallery(gallery);
    const f = this.vault.getAbstractFileByPath(item.file);
    if (f instanceof TFile) {
      this.markSelfWrite(item.file);
      await this.vault.trash(f, false);
    }
  }

  // ─────────────────────────── 스텔라튜브 방송 (stream.json, v2 §7) ───────────────────────────

  /**
   * 세션 폴더의 stream.json (스텔라튜브 방송). 없으면 null.
   * 캐시 없이 매번 읽는다 (반응 생성/뷰 표시 시점에만 접근).
   * 이벤트: "session-stream-changed" (sessionFile).
   */
  async getSessionStream(sessionFile: string): Promise<SessionStreamFile | null> {
    const path = streamFileOfSessionFile(sessionFile);
    if (!path) return null;
    const f = this.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) return null;
    try {
      return normalizeSessionStream(JSON.parse(await this.vault.read(f)));
    } catch (err) {
      console.warn("[GGAI Stella] stream.json 로드 실패:", err);
      return null;
    }
  }

  async saveSessionStream(
    sessionFile: string,
    stream: SessionStreamFile
  ): Promise<void> {
    const path = streamFileOfSessionFile(sessionFile);
    if (!path) throw new Error("Invalid session path");
    this.markSelfWrite(path);
    const body = JSON.stringify(stream, null, 2);
    const f = this.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) await this.vault.modify(f, body);
    else await this.vault.create(path, body);
    this.trigger("session-stream-changed", sessionFile);
  }

  /** 방송 기록(다시보기) 삭제 — stream.json 휴지통. */
  async deleteSessionStream(sessionFile: string): Promise<void> {
    const path = streamFileOfSessionFile(sessionFile);
    if (!path) return;
    const f = this.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) {
      this.markSelfWrite(path);
      await this.vault.trash(f, false);
      this.trigger("session-stream-changed", sessionFile);
    }
  }

  /** 볼트 전체 방송 목록 (라이브 판정 + 다시보기 목록용). */
  async listSessionStreams(): Promise<
    { sessionFile: string; stream: SessionStreamFile }[]
  > {
    const out: { sessionFile: string; stream: SessionStreamFile }[] = [];
    for (const f of this.vault.getFiles()) {
      if (
        !f.path.startsWith(`${BASE_FOLDER}/SCENARIOS/`) ||
        !f.path.endsWith("/stream.json")
      ) {
        continue;
      }
      try {
        const stream = normalizeSessionStream(
          JSON.parse(await this.vault.read(f))
        );
        if (stream) {
          out.push({
            sessionFile: `${f.path.slice(0, -"/stream.json".length)}/session.json`,
            stream,
          });
        }
      } catch {
        /* 깨진 파일 스킵 */
      }
    }
    return out;
  }

  /** 폰 이미지 바이너리 저장 (PHONE/assets/) — vault 전체 경로를 반환. */
  async savePhoneAsset(filename: string, data: ArrayBuffer): Promise<string> {
    const folder = `${BASE_FOLDER}/PHONE/assets`;
    await this.ensureFolderPath(folder);
    const path = normalizePath(`${folder}/${filename}`);
    await this.writeBinaryFile(path, data);
    return path;
  }

  // ─────────────────────────── reading export (.md) ───────────────────────────

  /**
   * 현재 활성 분기를 읽기 모드 마크다운으로 내보낸다(삽화 인라인 포함).
   * mode="translated" 면 번역된 문단은 번역으로, 미번역은 원문으로. 생성한 파일 경로 반환.
   * folder 가 없으면 vault 루트에 만든다.
   */
  async exportSessionReading(
    sessionFile: string,
    mode: ReadingExportMode,
    folder?: string
  ): Promise<string> {
    const session = await this.getSession(sessionFile);
    if (!session) throw new Error("세션을 불러올 수 없습니다.");
    const sessionFolder = sessionFolderOfSessionFilePath(sessionFile);
    if (!sessionFolder) throw new Error("세션 폴더를 찾을 수 없습니다.");

    const [translations, illustrations] = await Promise.all([
      this.getSessionTranslations(sessionFile).catch(() => null),
      this.getSessionIllustrations(sessionFile).catch(() => null),
    ]);
    const title = session.meta.name || "세션";
    // 챗 세션 대화록용 화자 이름 — AI = 시나리오 이름, 유저 = 세션이 기억하는 페르소나.
    let chatNames: { char: string; user: string } | undefined;
    if (session.meta.mode === "chat") {
      const scenarioJson = `${sessionFile.split("/SESSIONS/")[0]}/scenario.json`;
      const scenarios = await this.getScenarios().catch(
        (): ScenarioListItem[] => []
      );
      const char = scenarios.find((i) => i.scenarioFile === scenarioJson)
        ?.scenario.data.name;
      const user = session.meta.personaFile
        ? (await this.getUserProfile(session.meta.personaFile).catch(() => null))
            ?.name
        : undefined;
      chatNames = { char: char || "AI", user: user || "User" };
    }
    const content = buildReadingMarkdown({
      session,
      sessionFolder,
      illustrations,
      translations,
      mode,
      title,
      chatNames,
    });

    let dir = "";
    if (folder && folder.trim()) {
      dir = normalizePath(folder.trim());
      await this.ensureFolderPath(dir);
    }
    const suffix = mode === "translated" ? " (번역)" : "";
    const base = sanitizeFolderName(`${title}${suffix}`) || "세션 내보내기";
    const target = await uniqueMarkdownPath(
      this.vault,
      dir ? `${dir}/${base}` : base
    );
    await this.vault.create(target, content);
    return target;
  }

  /** 중간 경로까지 만들며 폴더를 보장한다. */
  private async ensureFolderPath(folder: string): Promise<void> {
    const norm = normalizePath(folder);
    if (!norm || norm === "/" || (await this.vault.adapter.exists(norm))) return;
    const parent = parentFolderPath(norm);
    if (parent) await this.ensureFolderPath(parent);
    if (!(await this.vault.adapter.exists(norm))) {
      await this.vault.createFolder(norm);
    }
  }

  // ─────────────────────────── session summaries (summaries.json) ───────────────────────────

  /**
   * 세션 폴더의 summaries.json. 없으면 빈 구조 반환 (디스크에 만들지 않음).
   * 이벤트: "session-summaries-changed" (sessionFile).
   */
  async getSessionSummaries(sessionFile: string): Promise<SessionSummaries> {
    sessionFile = this.currentSessionFile(sessionFile);
    const cached = this.summariesBySessionFile.get(sessionFile);
    if (cached) return cached;
    const path = summariesFileOfSessionFile(sessionFile);
    let summaries = createEmptySessionSummaries();
    if (path) {
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) {
        try {
          summaries = normalizeSessionSummaries(
            parseSessionAddonDocument(await this.vault.read(f), "anchors")
          );
        } catch (err) {
          throw this.addonReadFailed(path, "요약", err);
        }
      }
    }
    this.summariesBySessionFile.set(sessionFile, summaries);
    return summaries;
  }

  async saveSessionSummaries(
    sessionFile: string,
    summaries: SessionSummaries
  ): Promise<void> {
    return this.writeSessionAddon(sessionFile, async (sessionFile) => {
      const path = summariesFileOfSessionFile(sessionFile);
      if (!path) throw new Error("Invalid session path");
      this.assertAddonWritable(path, "요약");
      this.summariesBySessionFile.set(sessionFile, summaries);
      this.markSelfWrite(path);
      const body = JSON.stringify(summaries, null, 2);
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) await this.vault.modify(f, body);
      else await this.vault.create(path, body);
      this.trigger("session-summaries-changed", sessionFile);
    });
  }

  // ─────────────────────────── session notes (notes.json) ───────────────────────────

  /**
   * 세션 폴더의 notes.json (레거시 QR `/comment` 노트 — **더 이상 새로 쓰지 않는다**,
   * `/comment` 는 본문 노드 + `node-meta.json` 숨김으로 바뀌었다). 이미 쌓인 노트를
   * 계속 보여주고 지울 수 있게 읽기·삭제만 남는다. 이벤트: "session-notes-changed".
   */
  async getSessionNotes(sessionFile: string): Promise<SessionNotes> {
    sessionFile = this.currentSessionFile(sessionFile);
    const path = notesFileOfSessionFile(sessionFile);
    if (path) {
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) {
        try {
          return normalizeSessionNotes(parseSessionAddonDocument(await this.vault.read(f), "notes", true));
        } catch (err) {
          throw this.addonReadFailed(path, "노트", err);
        }
      }
    }
    return createEmptySessionNotes();
  }

  async saveSessionNotes(
    sessionFile: string,
    notes: SessionNotes
  ): Promise<void> {
    return this.writeSessionAddon(sessionFile, async (sessionFile) => {
      const path = notesFileOfSessionFile(sessionFile);
      if (!path) throw new Error("Invalid session path");
      this.assertAddonWritable(path, "노트");
      this.markSelfWrite(path);
      const body = JSON.stringify(notes, null, 2);
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) await this.vault.modify(f, body);
      else await this.vault.create(path, body);
      this.trigger("session-notes-changed", sessionFile);
    });
  }

  async deleteSessionNote(sessionFile: string, noteId: string): Promise<void> {
    const notes = await this.getSessionNotes(sessionFile);
    const next = notes.notes.filter((n) => n.id !== noteId);
    if (next.length === notes.notes.length) return;
    await this.saveSessionNotes(sessionFile, { ...notes, notes: next });
  }

  // ─────────────────────── session node meta (node-meta.json) ───────────────────────

  /**
   * 세션 폴더의 node-meta.json (노드별 AI 숨김 / 익명 발화자 이름표).
   * 없으면 빈 구조 반환 (디스크에 만들지 않음). 이벤트: "session-node-meta-changed".
   *
   * `session.json` 은 건드리지 않는다 — 이 파일만 지우면 도입 전과 완전히 같아진다.
   */
  async getSessionNodeMeta(sessionFile: string): Promise<SessionNodeMetaMap> {
    sessionFile = this.currentSessionFile(sessionFile);
    const path = nodeMetaFileOfSessionFile(sessionFile);
    if (path) {
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) {
        try {
          return normalizeNodeMetaMap(parseSessionAddonDocument(await this.vault.read(f), "nodes"));
        } catch (err) {
          throw this.addonReadFailed(path, "노드 부가정보", err);
        }
      }
    }
    return createEmptyNodeMetaMap();
  }

  async saveSessionNodeMeta(
    sessionFile: string,
    map: SessionNodeMetaMap
  ): Promise<void> {
    return this.writeSessionAddon(sessionFile, async (sessionFile) => {
      const path = nodeMetaFileOfSessionFile(sessionFile);
      if (!path) throw new Error("Invalid session path");
      this.assertAddonWritable(path, "노드 부가정보");
      this.markSelfWrite(path);
      const body = JSON.stringify(map, null, 2);
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) await this.vault.modify(f, body);
      else await this.vault.create(path, body);
      this.trigger("session-node-meta-changed", sessionFile);
    });
  }

  /** 노드 하나의 값 변경. 실제로 달라질 때만 저장·방송한다. */
  async patchSessionNodeMeta(
    sessionFile: string,
    nodeId: string,
    patch: SessionNodeMeta
  ): Promise<void> {
    const map = await this.getSessionNodeMeta(sessionFile);
    const next = patchNodeMeta(map, nodeId, patch);
    if (JSON.stringify(next.nodes) === JSON.stringify(map.nodes)) return;
    await this.saveSessionNodeMeta(sessionFile, next);
  }

  // ─────────────────────────── session illustrations (illustrations.json) ───────────────────────────

  /**
   * 세션 폴더의 illustrations.json. 없으면 빈 구조 반환 (디스크에 만들지 않음).
   * 캐시 없이 매번 읽는다 (삽화는 표시/생성 시점에만 접근). 이벤트: "session-illustrations-changed".
   */
  async getSessionIllustrations(sessionFile: string): Promise<SessionIllustrations> {
    sessionFile = this.currentSessionFile(sessionFile);
    const path = illustrationsFileOfSessionFile(sessionFile);
    if (path) {
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) {
        try {
          return normalizeSessionIllustrations(parseSessionAddonDocument(await this.vault.read(f), "nodes"));
        } catch (err) {
          throw this.addonReadFailed(path, "삽화", err);
        }
      }
    }
    return createEmptySessionIllustrations();
  }

  /** 같은 세션 삽화 파일의 읽기-수정-쓰기를 한 줄로 세운다(겹치면 늦게 끝난 쪽이 앞 변경을 덮는다). */
  private readonly illustrationEdits = new Map<string, Promise<unknown>>();

  /**
   * illustrations.json 을 **저장 직전의 최신 내용**으로 읽어 고치고 저장한다. 화면이 열 때 읽어 둔
   * 사본을 통째로 저장하면 그 사이 지운 삽화가 되살아나고 새로 만든 삽화 기록이 사라진다.
   * `mutate` 가 false 를 돌려주면 저장하지 않는다. 결과값은 그대로 돌려준다.
   */
  async updateSessionIllustrations<T>(
    sessionFile: string,
    mutate: (doc: SessionIllustrations) => T | false,
    detail?: SessionChangeDetail
  ): Promise<T | false> {
    const previous = this.illustrationEdits.get(sessionFile) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      const doc = await this.getSessionIllustrations(sessionFile);
      const result = mutate(doc);
      if (result !== false) await this.saveSessionIllustrations(sessionFile, doc, detail);
      return result;
    });
    this.illustrationEdits.set(sessionFile, run);
    void run.finally(() => { if (this.illustrationEdits.get(sessionFile) === run) this.illustrationEdits.delete(sessionFile); }).catch(() => undefined);
    return run;
  }

  async saveSessionIllustrations(
    sessionFile: string,
    illustrations: SessionIllustrations,
    detail?: SessionChangeDetail
  ): Promise<void> {
    return this.writeSessionAddon(sessionFile, async (sessionFile) => {
      const path = illustrationsFileOfSessionFile(sessionFile);
      if (!path) throw new Error("Invalid session path");
      this.assertAddonWritable(path, "삽화");
      this.markSelfWrite(path);
      const body = JSON.stringify(illustrations, null, 2);
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) await this.vault.modify(f, body);
      else await this.vault.create(path, body);
      this.trigger("session-illustrations-changed", sessionFile, detail);
    });
  }

  // ─────────────────────── session variables (variables.json) ───────────────────────

  /**
   * 세션 폴더의 variables.json (게임형 카드 변수 — 가지별 변화 기록).
   * 없으면 빈 기록 반환 (디스크에 만들지 않음). 캐시 없이 매번 읽는다.
   *
   * 현재 값은 여전히 `session.meta.variables` 에 있다 — 이 파일은 "어느 지점에서
   * 무엇이 바뀌었나"만 담는다(`게임형 카드 지원 스펙.md` U1). 파일을 지우면
   * 되짚기만 사라지고 세션은 무손상.
   */
  async getSessionVariableLog(sessionFile: string): Promise<SessionVariableLog> {
    sessionFile = this.currentSessionFile(sessionFile);
    const path = variablesFileOfSessionFile(sessionFile);
    if (path) {
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) {
        try {
          return normalizeVariableLog(JSON.parse(await this.vault.read(f)));
        } catch (err) {
          this.addonReadFailed(path, "변수 기록", err);
        }
      }
    }
    return createEmptyVariableLog();
  }

  async saveSessionVariableLog(
    sessionFile: string,
    log: SessionVariableLog
  ): Promise<void> {
    return this.writeSessionAddon(sessionFile, async (sessionFile) => {
      const path = variablesFileOfSessionFile(sessionFile);
      if (!path) throw new Error("Invalid session path");
      this.assertAddonWritable(path, "변수 기록");
      this.markSelfWrite(path);
      const body = JSON.stringify(log, null, 2);
      const f = this.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) await this.vault.modify(f, body);
      else await this.vault.create(path, body);
    });
  }

  /**
   * 세션 폴더 assets/ 아래에 바이너리 파일 저장. 세션 폴더 기준 상대 경로(assets/...)를 반환.
   * 미디어 생성물(삽화 PNG 등) 저장 진입점 — View/서비스는 이 메서드를 경유한다.
   */
  async saveSessionAsset(
    sessionFile: string,
    filename: string,
    data: ArrayBuffer
  ): Promise<string> {
    return this.writeSessionAddon(sessionFile, async (sessionFile) => {
      const folder = sessionFolderOfSessionFilePath(sessionFile);
      if (!folder) throw new Error("Invalid session path");
      const assetsFolder = `${folder}/assets`;
      if (!(await this.vault.adapter.exists(assetsFolder))) {
        await this.vault.createFolder(assetsFolder);
      }
      const path = normalizePath(`${assetsFolder}/${filename}`);
      this.markSelfWrite(path);
      const existing = this.vault.getAbstractFileByPath(path);
      if (existing instanceof TFile) await this.vault.modifyBinary(existing, data);
      else await this.vault.createBinary(path, data);
      return `assets/${filename}`;
    });
  }

  /** 폴더 기준 상대 경로의 바이너리 에셋(표지 등)을 읽는다. 없으면 null. */
  async readAssetBytes(
    folder: string,
    relativePath: string
  ): Promise<Uint8Array | null> {
    if (!safeRelativeAssetPath(relativePath)) return null;
    const f = this.vault.getAbstractFileByPath(
      normalizePath(`${folder}/${relativePath}`)
    );
    if (!(f instanceof TFile)) return null;
    return new Uint8Array(await this.vault.readBinary(f));
  }

  /** 세션 폴더 기준 상대 경로(assets/...)의 에셋 파일을 휴지통으로. 없으면 무시. */
  async deleteSessionAsset(sessionFile: string, relativePath: string): Promise<void> {
    const folder = sessionFolderOfSessionFilePath(sessionFile);
    if (!folder) return;
    const path = normalizePath(`${folder}/${relativePath}`);
    const f = this.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) {
      this.markSelfWrite(path);
      await this.vault.trash(f, false);
    }
  }

  async toggleSessionFavorite(file: string): Promise<void> {
    const session = await this.getSession(file);
    if (!session) return;
    this.sessionRuntime.assertAvailable(session);
    session.meta.favorite = !session.meta.favorite;
    await this.saveSession(file, session);
  }

  async toggleNodeFavorite(file: string, nodeId: string): Promise<void> {
    const session = await this.getSession(file);
    if (!session) return;
    const node = session.nodes[nodeId];
    if (!node) return;
    this.setSessionNodeFavorite(session, nodeId, !node.favorite);
    await this.saveSession(file, session);
  }

  // ─────────────────────────── prompt presets ───────────────────────────

  async getPromptPresets(): Promise<PromptListItem[]> {
    if (this.promptsCache) return this.promptsCache;
    const list = await scanPrompts(this.vault);
    this.promptsCache = list;
    for (const item of list) {
      this.promptByFile.set(item.presetFile, item.preset);
    }
    return list;
  }

  async getPromptPreset(presetFile: string): Promise<StellaPromptPreset | null> {
    const cached = this.promptByFile.get(presetFile);
    if (cached) return cached;
    const preset = await readPromptPreset(this.vault, presetFile);
    if (preset) this.promptByFile.set(presetFile, preset);
    return preset;
  }

  /** id (preset.meta.id) 로 검색. 캐시 우선, 없으면 list 스캔 후 재시도. */
  async getPromptPresetById(id: string): Promise<PromptListItem | null> {
    const list = await this.getPromptPresets();
    return list.find((p) => p.preset.meta.id === id) ?? null;
  }

  async savePromptPreset(
    presetFile: string,
    preset: StellaPromptPreset
  ): Promise<void> {
    this.markSelfWrite(presetFile);
    this.promptByFile.set(presetFile, preset);
    if (this.promptsCache) {
      const item = this.promptsCache.find((p) => p.presetFile === presetFile);
      if (item) item.preset = preset;
    }
    await writePromptPresetFile(this.vault, presetFile, preset);
    this.trigger("prompt-preset-changed", presetFile);
    this.trigger("prompt-presets-changed");
  }

  /** 새 프리셋 생성. 같은 이름이 이미 있으면 -2, -3 접미사. 반환 = 새 presetFile. */
  async createPromptPreset(
    name: string,
    init: StellaPromptPreset
  ): Promise<{ presetFile: string; preset: StellaPromptPreset }> {
    if (!(await this.vault.adapter.exists(`${BASE_FOLDER}/PROMPTS`))) {
      await this.vault.createFolder(`${BASE_FOLDER}/PROMPTS`);
    }
    const target = await resolveUniquePromptFile(this.vault, name);
    this.markSelfWrite(target);
    await writePromptPresetFile(this.vault, target, init);
    this.promptByFile.set(target, init);
    this.promptsCache = null;
    this.trigger("prompt-presets-changed");
    return { presetFile: target, preset: init };
  }

  async deletePromptPreset(presetFile: string): Promise<void> {
    const f = this.vault.getAbstractFileByPath(presetFile);
    if (f instanceof TFile) {
      await this.vault.trash(f, true);
    } else if (f instanceof TFolder) {
      // 레거시 폴더 형식 호환.
      await this.vault.trash(f, true);
    } else {
      // 레거시: 파일 경로가 ../<X>/preset.json 일 수 있다 → 부모 폴더 휴지통.
      const parent = this.vault.getAbstractFileByPath(parentFolderPath(presetFile));
      if (parent instanceof TFolder) {
        await this.vault.trash(parent, true);
      }
    }
    this.promptByFile.delete(presetFile);
    this.promptsCache = null;
    this.trigger("prompt-presets-changed");
  }

  // ────────────────────── 빠른 답장 (QR) 세트 ──────────────────────

  async getQuickReplySets(): Promise<QuickReplyListItem[]> {
    if (this.quickRepliesCache) return this.quickRepliesCache;
    const list = await scanQuickReplies(this.vault);
    this.quickRepliesCache = list;
    for (const item of list) {
      this.quickReplyByFile.set(item.setFile, item.set);
    }
    return list;
  }

  async getQuickReplySet(setFile: string): Promise<StellaQuickReplySet | null> {
    const cached = this.quickReplyByFile.get(setFile);
    if (cached) return cached;
    const set = await readQuickReplySet(this.vault, setFile);
    if (set) this.quickReplyByFile.set(setFile, set);
    return set;
  }

  /** stella 메타 id 로 검색 — 활성 설정(setIds)이 참조하는 방식. */
  async getQuickReplySetById(id: string): Promise<QuickReplyListItem | null> {
    const list = await this.getQuickReplySets();
    return list.find((q) => q.set.meta.id === id) ?? null;
  }

  async saveQuickReplySet(
    setFile: string,
    set: StellaQuickReplySet
  ): Promise<void> {
    this.markSelfWrite(setFile);
    this.quickReplyByFile.set(setFile, set);
    if (this.quickRepliesCache) {
      const item = this.quickRepliesCache.find((q) => q.setFile === setFile);
      if (item) item.set = set;
    }
    await writeQuickReplySetFile(this.vault, setFile, set);
    this.trigger("quick-reply-changed", setFile);
    this.trigger("quick-replies-changed");
  }

  /** 새 세트 생성. 같은 이름이 있으면 -2, -3 접미사. */
  async createQuickReplySet(
    name: string
  ): Promise<{ setFile: string; set: StellaQuickReplySet }> {
    // 이름도 파일명과 함께 고유하게 — 하위 메뉴가 세트를 이름으로 참조하므로.
    const existing = await this.getQuickReplySets();
    const clean = uniqueQuickReplySetName(
      name,
      existing.map((i) => i.set.name)
    );
    const target = await resolveUniqueQuickReplyFile(this.vault, clean);
    const set = createEmptyQuickReplySet(clean);
    this.markSelfWrite(target);
    await writeQuickReplySetFile(this.vault, target, set);
    this.quickReplyByFile.set(target, set);
    this.quickRepliesCache = null;
    this.trigger("quick-replies-changed");
    return { setFile: target, set };
  }

  async deleteQuickReplySet(setFile: string): Promise<void> {
    const f = this.vault.getAbstractFileByPath(setFile);
    if (f instanceof TFile) await this.vault.trash(f, true);
    this.quickReplyByFile.delete(setFile);
    this.quickRepliesCache = null;
    this.trigger("quick-replies-changed");
  }

  /**
   * 세트 이름 변경 — 파일도 함께 옮긴다(파일명 = 표시 이름).
   * 하위 메뉴(contextList)는 세트를 **이름으로** 참조하므로(ST 규칙),
   * 다른 세트들의 참조도 같이 고쳐야 링크가 끊기지 않는다.
   */
  async renameQuickReplySet(setFile: string, nextName: string): Promise<string> {
    const set = await this.getQuickReplySet(setFile);
    if (!set) throw new Error("QR 세트를 찾을 수 없습니다");
    const raw = (nextName ?? "").trim();
    if (!raw || raw === set.name) return setFile;
    // 다른 세트와 이름이 겹치면 -2, -3 — 하위 메뉴 링크가 엉키지 않게.
    const others = (await this.getQuickReplySets()).filter(
      (i) => i.setFile !== setFile
    );
    const clean = uniqueQuickReplySetName(
      raw,
      others.map((i) => i.set.name)
    );

    const prevName = set.name;
    const target = await resolveUniqueQuickReplyFile(this.vault, clean);
    set.name = clean;

    // 새 경로에 쓰고 옛 파일 제거 (rename 은 view 금지 규칙과 무관하게 store 소관).
    this.markSelfWrite(target);
    await writeQuickReplySetFile(this.vault, target, set);
    const old = this.vault.getAbstractFileByPath(setFile);
    if (old instanceof TFile) await this.vault.trash(old, true);
    this.quickReplyByFile.delete(setFile);
    this.quickReplyByFile.set(target, set);
    this.quickRepliesCache = null;

    // 다른 세트의 하위 메뉴 참조 갱신.
    for (const item of await this.getQuickReplySets()) {
      if (item.setFile === target) continue;
      let touched = false;
      for (const qr of item.set.qrList) {
        for (const link of qr.contextList) {
          if (link.set === prevName) {
            link.set = clean;
            touched = true;
          }
        }
      }
      if (touched) await this.saveQuickReplySet(item.setFile, item.set);
    }

    this.trigger("quick-replies-changed");
    return target;
  }

  async toggleQuickReplyFavorite(setFile: string): Promise<void> {
    const set = await this.getQuickReplySet(setFile);
    if (!set) return;
    set.meta.favorite = !set.meta.favorite;
    await this.saveQuickReplySet(setFile, set);
  }

  /** 익스포트용 JSON 문자열 — stella 메타를 뺀 순수 ST QR v2 파일. */
  async buildQuickReplyExportJson(setFile: string): Promise<string | null> {
    const set = await this.getQuickReplySet(setFile);
    if (!set) return null;
    return JSON.stringify(serializeQuickReplySet(set, { forExport: true }), null, 2);
  }

  async togglePromptFavorite(presetFile: string): Promise<void> {
    const preset = await this.getPromptPreset(presetFile);
    if (!preset) return;
    preset.meta.favorite = !preset.meta.favorite;
    await this.savePromptPreset(presetFile, preset);
  }

  /**
   * 프롬프트 세트를 SillyTavern 호환 JSON 문자열로 만든다 (디스크 파일이 이미 ST raw 형태).
   * stella 전용 메타는 제거해 깨끗한 공유용 프리셋으로 만들고(재임포트 id 충돌 방지),
   * `chat_completion_source` 가 없으면(스텔라에서 새로 만든/구조가 크게 바뀐 세트)
   * ST 가 완성된 프리셋으로 인식하도록 기본값을 채운다.
   * vault 에는 쓰지 않는다 — 실제 파일 저장(OS 다운로드 폴더)은 호출부가 브라우저
   * 다운로드로 처리한다. 반환 = 내보낼 파일 이름(확장자 제외) + JSON 본문.
   */
  async buildPromptPresetExportJson(
    presetFile: string
  ): Promise<{ name: string; json: string }> {
    const f = this.vault.getAbstractFileByPath(presetFile);
    if (!(f instanceof TFile)) throw new Error("프롬프트 파일을 찾을 수 없습니다.");
    const text = await this.vault.read(f);
    let out = text;
    try {
      const raw = JSON.parse(text);
      if (raw && typeof raw === "object") {
        delete (raw as any).stella;
        if (typeof raw.chat_completion_source !== "string") {
          raw.chat_completion_source = "openai";
        }
        out = JSON.stringify(raw, null, 2);
      }
    } catch {
      // 파싱 실패 시 원문 그대로 내보낸다.
    }
    return { name: sanitizeFolderName(f.basename) || "프롬프트", json: out };
  }

  // ─────────────────────────── presets (PRESETS/<이름>.json) ───────────────────────────

  async getPresets(): Promise<PresetListItem[]> {
    if (this.presetsCache) return this.presetsCache;
    const list = await scanPresets(this.vault);
    this.presetsCache = list;
    for (const item of list) this.presetByFile.set(item.presetFile, item.preset);
    return list;
  }

  async getPreset(presetFile: string): Promise<StellaPreset | null> {
    const cached = this.presetByFile.get(presetFile);
    if (cached) return cached;
    const preset = await readPreset(this.vault, presetFile);
    if (preset) this.presetByFile.set(presetFile, preset);
    return preset;
  }

  async getPresetById(id: string): Promise<PresetListItem | null> {
    const list = await this.getPresets();
    return list.find((p) => p.preset.id === id) ?? null;
  }

  async savePreset(presetFile: string, preset: StellaPreset): Promise<void> {
    this.markSelfWrite(presetFile);
    this.presetByFile.set(presetFile, preset);
    if (this.presetsCache) {
      const item = this.presetsCache.find((p) => p.presetFile === presetFile);
      if (item) item.preset = preset;
    }
    const f = this.vault.getAbstractFileByPath(presetFile);
    const body = JSON.stringify(preset, null, 2);
    if (f instanceof TFile) {
      await this.vault.modify(f, body);
    } else {
      await this.vault.create(presetFile, body);
      this.presetsCache = null;
    }
    this.trigger("preset-changed", presetFile);
    this.trigger("presets-changed");
  }

  /** 새 프리셋 생성. 이름 충돌 시 -2, -3 접미사. 반환 = 새 presetFile. */
  async createPreset(
    name: string,
    init: StellaPreset
  ): Promise<{ presetFile: string; preset: StellaPreset }> {
    const safeName = sanitizeFolderName(name) || "프리셋";
    const baseFile = normalizePath(`${BASE_FOLDER}/PRESETS/${safeName}.json`);
    let target = baseFile;
    if (await this.vault.adapter.exists(target)) {
      for (let i = 2; i < 1000; i++) {
        const p = normalizePath(`${BASE_FOLDER}/PRESETS/${safeName}-${i}.json`);
        if (!(await this.vault.adapter.exists(p))) {
          target = p;
          break;
        }
      }
    }
    // PRESETS 폴더 자체 보장
    if (!(await this.vault.adapter.exists(`${BASE_FOLDER}/PRESETS`))) {
      await this.vault.createFolder(`${BASE_FOLDER}/PRESETS`);
    }
    this.markSelfWrite(target);
    await this.vault.create(target, JSON.stringify(init, null, 2));
    this.presetByFile.set(target, init);
    this.presetsCache = null;
    this.trigger("presets-changed");
    return { presetFile: target, preset: init };
  }

  async deletePreset(presetFile: string): Promise<void> {
    const f = this.vault.getAbstractFileByPath(presetFile);
    if (f instanceof TFile) await this.vault.trash(f, true);
    this.presetByFile.delete(presetFile);
    this.presetsCache = null;
    this.trigger("presets-changed");
  }

  async togglePresetFavorite(presetFile: string): Promise<void> {
    const preset = await this.getPreset(presetFile);
    if (!preset) return;
    preset.favorite = !preset.favorite;
    await this.savePreset(presetFile, preset);
  }

  // ─────────────────────────── lorebooks ───────────────────────────

  async getLorebooks(): Promise<LorebookListItem[]> {
    if (this.lorebooksCache) return this.lorebooksCache;
    const list = await scanLorebooks(this.vault);
    this.lorebooksCache = list;
    for (const item of list) this.lorebookByFile.set(item.lorebookFile, item.lorebook);
    return list;
  }

  async refreshLorebooks(): Promise<LorebookListItem[]> {
    const list = await scanLorebooks(this.vault);
    this.lorebooksCache = list;
    this.lorebookByFile.clear();
    for (const item of list) this.lorebookByFile.set(item.lorebookFile, item.lorebook);
    return list;
  }

  async getLorebook(lorebookFile: string): Promise<StellaLorebook | null> {
    const cached = this.lorebookByFile.get(lorebookFile);
    if (cached) return cached;
    // 파일 경로로 직접 read — readLorebook 은 폴더를 받으니 부모 폴더 해석 후 호출.
    const folderPath = parentFolderPath(lorebookFile);
    const folder = this.vault.getAbstractFileByPath(folderPath);
    if (!(folder instanceof TFolder)) return null;
    const book = await readLorebook(this.vault, folder);
    if (book) this.lorebookByFile.set(lorebookFile, book);
    return book;
  }

  async refreshLorebook(lorebookFile: string): Promise<StellaLorebook | null> {
    this.lorebookByFile.delete(lorebookFile);
    return this.getLorebook(lorebookFile);
  }

  /**
   * 로어북을 SillyTavern 월드인포 JSON 문자열로 만든다 (vault 에는 쓰지 않는다 —
   * 실제 파일 저장은 호출부의 브라우저 다운로드). 반환 = 파일 이름(확장자 제외) + 본문.
   */
  async buildLorebookExportJson(
    lorebookFile: string
  ): Promise<{ name: string; json: string }> {
    const book = await this.getLorebook(lorebookFile);
    if (!book) throw new Error("로어북을 찾을 수 없습니다.");
    return {
      name: sanitizeFolderName(book.meta.name) || "로어북",
      json: JSON.stringify(lorebookToSillyTavern(book), null, 2),
    };
  }

  /** 책 단위 id (StellaLorebookMeta.id) 로 검색. */
  async getLorebookById(id: string): Promise<LorebookListItem | null> {
    const list = await this.getLorebooks();
    return list.find((l) => l.lorebook.meta.id === id) ?? null;
  }

  async saveLorebook(lorebookFile: string, book: StellaLorebook): Promise<void> {
    this.markSelfWrite(lorebookFile);
    this.lorebookByFile.set(lorebookFile, book);
    if (this.lorebooksCache) {
      const item = this.lorebooksCache.find((l) => l.lorebookFile === lorebookFile);
      if (item) item.lorebook = book;
    }
    const f = this.vault.getAbstractFileByPath(lorebookFile);
    const body = JSON.stringify(book, null, 2);
    if (f instanceof TFile) {
      await this.vault.modify(f, body);
    } else {
      await this.vault.create(lorebookFile, body);
      this.lorebooksCache = null;
    }
    this.trigger("lorebook-changed", lorebookFile);
    this.trigger("lorebooks-changed");
  }

  async setLorebookThumbnail(
    lorebookFile: string,
    bytes: ArrayBuffer,
    ext: string
  ): Promise<string> {
    const book = await this.getLorebook(lorebookFile);
    if (!book) throw new Error("Lorebook not found");
    const folder = parentFolderPath(lorebookFile);
    const filename = `thumbnail.${sanitizeImageExt(ext)}`;
    const target = `${folder}/${filename}`;
    await this.writeBinaryFile(target, bytes);
    book.meta.thumbnail = filename;
    await this.saveLorebook(lorebookFile, book);
    return target;
  }

  /**
   * 새 빈 로어북을 만든다. 폴더 충돌 시 -2, -3 접미사.
   * 반환값으로 새 lorebookFile 경로를 주므로 호출부가 바로 편집기를 열 수 있다.
   */
  async createLorebook(
    name: string,
    thumbnail?: LorebookThumbnailInput
  ): Promise<{ lorebookFile: string; folder: string }> {
    const cleanName = (name ?? "").trim() || "새 로어북";
    const book: StellaLorebook = {
      meta: defaultLorebookMeta("sillytavern", cleanName),
      entries: [],
    };
    const result = await writeLorebook(this.vault, book, thumbnail);
    if (!result.ok) {
      throw new Error(result.reason);
    }
    this.markSelfWrite(result.file);
    this.lorebookByFile.set(result.file, book);
    this.lorebooksCache = null;
    this.trigger("lorebooks-changed");
    return { lorebookFile: result.file, folder: result.folder };
  }

  async copyLorebook(
    lorebookFile: string
  ): Promise<{ lorebookFile: string; folder: string }> {
    const book = await this.getLorebook(lorebookFile);
    if (!book) throw new Error("Lorebook not found");
    const sourceFolder = parentFolderPath(lorebookFile);
    const cloned: StellaLorebook = JSON.parse(JSON.stringify(book));
    cloned.meta.id = uuidv4();
    cloned.meta.name = `${book.meta.name || "Lorebook"} Copy`;
    const thumbName = book.meta.thumbnail;
    let thumbnail:
      | { bytes: Uint8Array; ext: "png" | "apng" | "jpg" | "jpeg" | "webp" }
      | undefined;
    if (typeof thumbName === "string" && thumbName) {
      const thumbFile = this.vault.getAbstractFileByPath(`${sourceFolder}/${thumbName}`);
      if (thumbFile instanceof TFile) {
        const ext = sanitizeImageExt(thumbName.split(".").pop() ?? "png") as
          | "png"
          | "apng"
          | "jpg"
          | "jpeg"
          | "webp";
        thumbnail = {
          bytes: new Uint8Array(await this.vault.readBinary(thumbFile)),
          ext,
        };
      }
    }
    if (!thumbnail) cloned.meta.thumbnail = null;
    const result = await writeLorebook(this.vault, cloned, thumbnail);
    if (!result.ok) throw new Error(result.reason);
    this.markSelfWrite(result.file);
    this.lorebookByFile.set(result.file, cloned);
    this.lorebooksCache = null;
    this.trigger("lorebooks-changed");
    return { lorebookFile: result.file, folder: result.folder };
  }

  async deleteLorebook(folder: string): Promise<void> {
    const f = this.vault.getAbstractFileByPath(folder);
    if (f instanceof TFolder) await this.vault.trash(f, true);
    // 캐시 정리
    const lorebookFile = `${folder}/lorebook.json`;
    this.lorebookByFile.delete(lorebookFile);
    this.lorebooksCache = null;
    this.trigger("lorebooks-changed");
  }

  async getDefaultUserProfile(): Promise<StellaUserProfile> {
    if (this.defaultUserProfile) return this.defaultUserProfile;
    const path = defaultUserProfilePath();
    const file = this.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      try {
        const raw = JSON.parse(await this.vault.read(file)) as Partial<StellaUserProfile>;
        this.defaultUserProfile = normalizeUserProfile(raw);
        return this.defaultUserProfile;
      } catch (err) {
        // 손상된 기본 페르소나를 새 기본값으로 덮지 않는다 — 화면용 기본값만 돌려준다.
        this.addonReadFailed(path, "기본 페르소나", err);
        return createDefaultUserProfile();
      }
    }
    const profile = createDefaultUserProfile();
    await this.saveDefaultUserProfile(profile);
    return profile;
  }

  async getUsers(): Promise<UserListItem[]> {
    if (this.usersCache) return this.usersCache;
    const users = await scanUsers(this.vault);
    if (users.length === 0) {
      await this.getDefaultUserProfile();
      this.usersCache = await scanUsers(this.vault);
    } else {
      this.usersCache = users;
    }
    this.userByFile.clear();
    for (const item of this.usersCache) this.userByFile.set(item.userFile, item.profile);
    return this.usersCache;
  }

  async refreshUsers(): Promise<UserListItem[]> {
    let users = await scanUsers(this.vault);
    if (users.length === 0) {
      this.defaultUserProfile = null;
      await this.getDefaultUserProfile();
      users = await scanUsers(this.vault);
    }
    this.usersCache = users;
    this.userByFile.clear();
    for (const item of users) this.userByFile.set(item.userFile, item.profile);
    return users;
  }

  async getUserProfile(userFile: string): Promise<StellaUserProfile | null> {
    const cached = this.userByFile.get(userFile);
    if (cached) return cached;
    const file = this.vault.getAbstractFileByPath(userFile);
    if (!(file instanceof TFile)) return null;
    try {
      const profile = normalizeScannedUserProfile(JSON.parse(await this.vault.read(file)));
      this.userByFile.set(userFile, profile);
      return profile;
    } catch (err) {
      console.warn("[GGAI Stella] user profile load failed:", err);
      return null;
    }
  }

  async refreshUserProfile(userFile: string): Promise<StellaUserProfile | null> {
    this.userByFile.delete(userFile);
    return this.getUserProfile(userFile);
  }

  async createUserProfile(name: string): Promise<{ userFile: string; profile: StellaUserProfile }> {
    if (!(await this.vault.adapter.exists(`${BASE_FOLDER}/USERS`))) {
      await this.vault.createFolder(`${BASE_FOLDER}/USERS`);
    }
    const now = Date.now();
    const profile: StellaUserProfile = {
      id: uuidv4(),
      name: name.trim() || "User",
      description: "",
      aliases: [],
      createdAt: now,
      modifiedAt: now,
    };
    const baseName = sanitizeFolderName(profile.name) || "User";
    const userFile = await uniquePath(this.vault, `${BASE_FOLDER}/USERS/${baseName}.json`);
    this.markSelfWrite(userFile);
    await this.vault.create(userFile, JSON.stringify(profile, null, 2));
    this.userByFile.set(userFile, profile);
    this.usersCache = null;
    this.trigger("users-changed");
    this.trigger("user-profile-changed", userFile);
    return { userFile, profile };
  }

  async copyUserProfile(
    userFile: string
  ): Promise<{ userFile: string; profile: StellaUserProfile }> {
    const profile = await this.getUserProfile(userFile);
    if (!profile) throw new Error("User not found");
    if (!(await this.vault.adapter.exists(`${BASE_FOLDER}/USERS`))) {
      await this.vault.createFolder(`${BASE_FOLDER}/USERS`);
    }
    const now = Date.now();
    const cloned: StellaUserProfile = {
      ...JSON.parse(JSON.stringify(profile)),
      id: uuidv4(),
      name: `${profile.name || "User"} Copy`,
      createdAt: now,
      modifiedAt: now,
    };
    const baseName = sanitizeFolderName(cloned.name) || "User Copy";
    const targetFile = await uniquePath(this.vault, `${BASE_FOLDER}/USERS/${baseName}.json`);
    const sourceFolder = parentFolderPath(userFile);
    const targetBase = targetFile.split("/").pop()?.replace(/\.json$/i, "") ?? baseName;
    if (typeof profile.thumbnail === "string" && profile.thumbnail) {
      const sourceThumb = this.vault.getAbstractFileByPath(`${sourceFolder}/${profile.thumbnail}`);
      if (sourceThumb instanceof TFile) {
        const ext = sanitizeImageExt(profile.thumbnail.split(".").pop() ?? "png");
        const thumbName = `${targetBase}.thumbnail.${ext}`;
        const targetThumb = `${BASE_FOLDER}/USERS/${thumbName}`;
        this.markSelfWrite(targetThumb);
        await this.vault.copy(sourceThumb, targetThumb);
        cloned.thumbnail = thumbName;
      }
    }
    this.markSelfWrite(targetFile);
    await this.vault.create(targetFile, JSON.stringify(cloned, null, 2));
    this.userByFile.set(targetFile, cloned);
    this.usersCache = null;
    this.trigger("users-changed");
    this.trigger("user-profile-changed", targetFile);
    return { userFile: targetFile, profile: cloned };
  }

  async saveUserProfile(userFile: string, profile: StellaUserProfile): Promise<void> {
    const next = normalizeScannedUserProfile({ ...profile, modifiedAt: Date.now() });
    this.markSelfWrite(userFile);
    const file = this.vault.getAbstractFileByPath(userFile);
    const body = JSON.stringify(next, null, 2);
    if (file instanceof TFile) await this.vault.modify(file, body);
    else await this.vault.create(userFile, body);
    this.userByFile.set(userFile, next);
    this.usersCache = null;
    if (next.id === "default" || userFile === defaultUserProfilePath()) {
      this.defaultUserProfile = next;
    }
    this.trigger("users-changed");
    this.trigger("user-profile-changed", userFile);
  }

  async setUserThumbnail(
    userFile: string,
    bytes: ArrayBuffer,
    ext: string
  ): Promise<string> {
    const profile = await this.getUserProfile(userFile);
    if (!profile) throw new Error("User not found");
    const folder = parentFolderPath(userFile);
    const base = userFile.split("/").pop()?.replace(/\.json$/i, "") || "user";
    const filename = `${base}.thumbnail.${sanitizeImageExt(ext)}`;
    const target = `${folder}/${filename}`;
    await this.writeBinaryFile(target, bytes);
    profile.thumbnail = filename;
    await this.saveUserProfile(userFile, profile);
    return target;
  }

  async toggleUserFavorite(userFile: string): Promise<void> {
    const profile = await this.getUserProfile(userFile);
    if (!profile) return;
    profile.favorite = !profile.favorite;
    await this.saveUserProfile(userFile, profile);
  }

  async deleteUserProfile(userFile: string): Promise<void> {
    const profile = await this.getUserProfile(userFile);
    if (profile?.id === "default") throw new Error("기본 페르소나는 삭제할 수 없습니다");
    const file = this.vault.getAbstractFileByPath(userFile);
    if (file instanceof TFile) await this.vault.trash(file, true);
    this.userByFile.delete(userFile);
    this.usersCache = null;
    this.trigger("users-changed");
  }

  async saveDefaultUserProfile(profile: StellaUserProfile): Promise<void> {
    const path = defaultUserProfilePath();
    this.assertAddonWritable(path, "기본 페르소나");
    const next = normalizeUserProfile({ ...profile, modifiedAt: Date.now() });
    if (!(await this.vault.adapter.exists(`${BASE_FOLDER}/USERS`))) {
      await this.vault.createFolder(`${BASE_FOLDER}/USERS`);
    }
    this.markSelfWrite(path);
    this.defaultUserProfile = next;
    const file = this.vault.getAbstractFileByPath(path);
    const body = JSON.stringify(next, null, 2);
    if (file instanceof TFile) await this.vault.modify(file, body);
    else await this.vault.create(path, body);
    this.usersCache = null;
    this.userByFile.set(path, next);
    this.trigger("users-changed");
    this.trigger("user-profile-changed", path);
  }

  // ─────────────────────────── cross-domain mutations ───────────────────────────

  /**
   * 사용자 파일 임포트의 유일한 진입점.
   * 실제 포맷 판별/쓰기 파이프라인은 import/ 아래 순수한 하위 함수가 맡고,
   * Store 는 쓰기 이후 캐시 무효화와 이벤트 전파를 책임진다.
   */
  /**
   * QR `/download` 가 만든 파일을 **볼트 안**에 저장한다 (`GGAI/DOWNLOADS/`).
   *
   * 브라우저 다운로드는 모바일 옵시디언 웹뷰에서 막히므로, 저장은 언제나 볼트가
   * 기본이다 — 볼트에 있으면 어느 기기에서든 열고 옮길 수 있고, 그 파일을 그대로
   * 임포트에 넘길 수도 있다. 폴더는 처음 쓸 때 만든다(안 쓰는 볼트에 빈 폴더를
   * 만들지 않는다).
   *
   * 같은 이름이 있으면 덮어쓰지 않고 ` (2)` 를 붙인다 — 내보낸 결과물은 사용자가
   * 아직 확인하지 않은 산출물이라 조용히 사라지면 안 된다.
   *
   * @returns 저장한 볼트 경로.
   */
  async saveDownloadFile(
    baseName: string,
    ext: string,
    text: string
  ): Promise<string> {
    const folder = `${BASE_FOLDER}/DOWNLOADS`;
    await this.ensureFolderPath(folder);
    const safeBase = baseName.trim() || "download";
    const suffix = ext.trim() || "txt";
    let path = normalizePath(`${folder}/${safeBase}.${suffix}`);
    for (let n = 2; await this.vault.adapter.exists(path); n++) {
      path = normalizePath(`${folder}/${safeBase} (${n}).${suffix}`);
    }
    await this.vault.create(path, text);
    return path;
  }

  async importFile(bytes: Uint8Array, filename: string): Promise<ImportResult> {
    const result = await importVaultFile(bytes, filename, this.vault);
    this.afterImport(result);
    return result;
  }

  /**
   * 시나리오를 깊은 복사하고 현재 세션 폴더를 새 시나리오 아래로 이동한다.
   * 우측 시나리오 탭의 `복사` 버튼이 호출하는 공식 mutation.
   */
  async copyScenarioForSession(
    sourceScenarioFile: string,
    sessionFile: string
  ): Promise<{
    newFolder: string;
    newScenarioFile: string;
    oldSessionFile: string;
    newSessionFile: string;
  }> {
    return this.runSessionFileOperation(() => this.copyScenarioForSessionInner(sourceScenarioFile, sessionFile));
  }

  /**
   * 시나리오 깊은 복제의 단일 경로. 스텔라 확장 설정(로어북·번역·삽화 연결 등)은 그대로 두고
   * 식별자·통계만 새로 매기며, scenario.json·SESSIONS 를 뺀 폴더 내용(썸네일·캐릭터 에셋)을 복사한다.
   */
  private async writeScenarioClone(
    source: { folder: string; scenario: StellaScenario },
    newFolder: string,
    name: string | null,
    mark: (path: string) => void
  ): Promise<{ newScenarioFile: string; newScenarioId: string }> {
    const cloned: StellaScenario = JSON.parse(JSON.stringify(source.scenario));
    if (name) cloned.data.name = name;
    const extensions = (cloned.data.extensions = cloned.data.extensions ?? {});
    const thumbnail = extensions.stella?.thumbnail ?? null;
    const newScenarioId = uuidv4();
    extensions.stella = {
      ...(extensions.stella ?? {}),
      id: newScenarioId,
      favorite: false,
      lastPlayedAt: 0,
      playCount: 0,
      thumbnail,
    };
    const newScenarioFile = `${newFolder}/scenario.json`;
    mark(newScenarioFile);
    await this.vault.create(newScenarioFile, JSON.stringify(cloned, null, 2));
    const sourceFolderObj = this.vault.getAbstractFileByPath(source.folder);
    if (sourceFolderObj instanceof TFolder) {
      await copyFolderChildren(this.vault, sourceFolderObj, newFolder, ["scenario.json", "SESSIONS"]);
    } else {
      await copyNamedFileIfExists(this.vault, source.folder, newFolder, thumbnail);
    }
    return { newScenarioFile, newScenarioId };
  }

  private async copyScenarioForSessionInner(
    sourceScenarioFile: string,
    sessionFile: string
  ): Promise<{
    newFolder: string;
    newScenarioFile: string;
    oldSessionFile: string;
    newSessionFile: string;
  }> {
    await this.retrySessionWrites(sessionFile);
    const scenarios = await this.getScenarios();
    const item = scenarios.find((s) => s.scenarioFile === sourceScenarioFile);
    if (!item) throw new Error("원본 시나리오를 찾을 수 없습니다.");

    const sourceFolder = sourceScenarioFile.replace(/\/scenario\.json$/, "");
    const sessionFolder = sessionFolderOfSessionFilePath(sessionFile);
    if (!sessionFolder) throw new Error("세션 경로 해석 실패");

    const sessionFolderObj = this.vault.getAbstractFileByPath(sessionFolder);
    if (!(sessionFolderObj instanceof TFolder)) {
      throw new Error(`세션 폴더를 찾을 수 없음: ${sessionFolder}`);
    }

    const session = await this.getSession(sessionFile);
    if (!session) throw new Error("세션을 불러올 수 없습니다.");

    const newFolder = await uniquePath(this.vault, sourceFolder);
    await this.vault.createFolder(newFolder);
    await this.vault.createFolder(`${newFolder}/SESSIONS`);

    // 일반 '시나리오 복사'와 같은 복제 경로 — 로어북·용어집 연결 등 확장 설정과 캐릭터 에셋을 보존한다.
    const { newScenarioFile, newScenarioId } = await this.writeScenarioClone(
      { folder: sourceFolder, scenario: item.scenario }, newFolder, null, (p) => this.markTopologyPath(p));

    const sessionFolderName = sessionFolder.split("/").pop()!;
    const newSessionFolder = `${newFolder}/SESSIONS/${sessionFolderName}`;
    const newSessionFile = `${newSessionFolder}/session.json`;
    this.markTopologyPath(sessionFile);
    this.markTopologyPath(newSessionFile);
    this.markTopologyPath(sessionFolder);
    this.markTopologyPath(newSessionFolder);
    await this.vault.rename(sessionFolderObj, newSessionFolder);

    this.retargetSession(sessionFile, newSessionFile);
    this.trigger("session-renamed", sessionFile, newSessionFile);
    this.sessionRuntime.assertAvailable(session);
    session.meta.scenarioId = newScenarioId;
    this.touchSession(session);
    await this.persistSession(newSessionFile, session);

    this.scenariosCache = null;
    const oldScenarioFolder = scenarioFolderOfSessionFile(sessionFile);
    if (oldScenarioFolder) {
      this.sessionsByFolder.delete(oldScenarioFolder);
      this.trigger("sessions-changed", oldScenarioFolder);
    }
    this.sessionsByFolder.delete(newFolder);
    this.trigger("scenarios-changed");
    this.trigger("sessions-changed", newFolder);

    return {
      newFolder,
      newScenarioFile,
      oldSessionFile: sessionFile,
      newSessionFile,
    };
  }

  // ─────────────────────────── vault → cache invalidation ───────────────────────────

  private onVaultChange(
    path: string,
    kind: "create" | "delete" | "modify"
  ): void {
    // 우리 이동·삭제·복사 작업이 표시한 폴더 안의 생성·삭제 알림은 그 작업이 캐시를 직접
    // 옮긴다. 옵시디언은 폴더 이름 변경 때 안의 파일마다 알림을 보내므로, 여기서 걸러내지
    // 않으면 번역 캐시·손상 판정이 재지정 전에 지워져 열린 화면의 번역 편집이 고아가 된다.
    if (kind !== "modify" && this.isOwnTopologyPath(path)) return;
    // 손상 판정은 그 파일 내용에 대한 것이다. 파일이 바뀌거나 사라지면 다음 읽기에서 다시 판정한다.
    this.unreadableAddons.delete(path);
    // External deletion is terminal even inside the self-write grace period.
    // Our own topology operations mark paths before moving/deleting them.
    if (kind === "delete") {
      for (const file of [...this.sessionByFile.keys()]) {
        if (file.startsWith(path + "/")) {
          this.forgetSession(file);
          this.trigger("session-deleted", file);
          const scenarioFolder = scenarioFolderOfSessionFile(file);
          if (scenarioFolder) {
            this.sessionsByFolder.delete(scenarioFolder);
            this.trigger("sessions-changed", scenarioFolder);
          }
          this.scenariosCache = null;
        }
      }
    } else if (this.sessionWrites.hasPending(path) || this.isRecentSelfWrite(path)) return;

    // 시나리오 공용 캐릭터 에셋. 세션 assets/와 구분해 해당 시나리오 화면만 갱신한다.
    const assetsAt = path.lastIndexOf("/assets/");
    if (assetsAt > 0) {
      const folder = path.slice(0, assetsAt);
      if (!folder.includes("/SESSIONS/")) {
        this.trigger("scenario-assets-changed", `${folder}/scenario.json`);
        return;
      }
    }

    // scenario.json 변경
    if (path.endsWith("/scenario.json")) {
      this.scenariosCache = null;
      this.trigger("scenarios-changed");
      return;
    }
    // translations.json 변경 (문단 번역)
    if (path.endsWith("/translations.json")) {
      const sessionFile = `${path.slice(0, -"/translations.json".length)}/session.json`;
      this.translationReadEpoch.set(sessionFile, (this.translationReadEpoch.get(sessionFile) ?? 0) + 1);
      this.translationsBySessionFile.delete(sessionFile);
      this.trigger("session-translations-changed", sessionFile);
      return;
    }
    // summaries.json 변경 (노드 앵커 요약)
    if (path.endsWith("/summaries.json")) {
      const sessionFile = `${path.slice(0, -"/summaries.json".length)}/session.json`;
      this.summariesBySessionFile.delete(sessionFile);
      this.trigger("session-summaries-changed", sessionFile);
      return;
    }
    // stream.json 변경 (스텔라튜브 방송, v2)
    if (path.endsWith("/stream.json")) {
      const sessionFile = `${path.slice(0, -"/stream.json".length)}/session.json`;
      this.trigger("session-stream-changed", sessionFile);
      return;
    }
    // notes.json 변경 (QR /comment 노트)
    if (path.endsWith("/notes.json")) {
      const sessionFile = `${path.slice(0, -"/notes.json".length)}/session.json`;
      this.trigger("session-notes-changed", sessionFile);
      return;
    }
    // node-meta.json 변경 (노드 AI 숨김 / 익명 발화자 이름표)
    if (path.endsWith("/node-meta.json")) {
      const sessionFile = `${path.slice(0, -"/node-meta.json".length)}/session.json`;
      this.trigger("session-node-meta-changed", sessionFile);
      return;
    }
    // illustrations.json 변경 (노드 삽화)
    if (path.endsWith("/illustrations.json")) {
      const sessionFile = `${path.slice(0, -"/illustrations.json".length)}/session.json`;
      this.trigger("session-illustrations-changed", sessionFile);
      return;
    }
    // session.json 변경
    if (path.endsWith("/session.json")) {
      if (kind === "delete") this.forgetSession(path);
      else {
        this.invalidatedSessions.add(path);
        this.sessionReadEpoch.set(path, (this.sessionReadEpoch.get(path) ?? 0) + 1);
        // Preserve identity even if no native view is open to request a refresh.
        void this.refreshSession(path);
      }
      this.scenariosCache = null;
      this.trigger(kind === "delete" ? "session-deleted" : "session-changed", path);
      const scenarioFolder = scenarioFolderOfSessionFile(path);
      if (scenarioFolder) {
        this.sessionsByFolder.delete(scenarioFolder);
        this.trigger("sessions-changed", scenarioFolder);
      }
      this.trigger("scenarios-changed");
      return;
    }
    // PROMPTS/<X>.json (신규) 또는 PROMPTS/<X>/preset.json (레거시)
    if (
      path.startsWith(`${BASE_FOLDER}/PROMPTS/`) &&
      (path.endsWith(".json") || path.endsWith("/preset.json"))
    ) {
      this.promptByFile.delete(path);
      this.promptsCache = null;
      this.trigger("prompt-preset-changed", path);
      this.trigger("prompt-presets-changed");
      return;
    }
    // QUICKREPLIES/<이름>.json 변경 (빠른 답장 세트)
    if (
      path.startsWith(`${BASE_FOLDER}/QUICKREPLIES/`) &&
      path.endsWith(".json")
    ) {
      this.quickReplyByFile.delete(path);
      this.quickRepliesCache = null;
      this.trigger("quick-reply-changed", path);
      this.trigger("quick-replies-changed");
      return;
    }
    // PRESETS/<이름>.json 변경 (프리셋 북마크)
    if (
      path.startsWith(`${BASE_FOLDER}/PRESETS/`) &&
      path.endsWith(".json")
    ) {
      this.presetByFile.delete(path);
      this.presetsCache = null;
      this.trigger("preset-changed", path);
      this.trigger("presets-changed");
      return;
    }
    // LOREBOOKS/<X>/lorebook.json 변경
    if (
      path.startsWith(`${BASE_FOLDER}/LOREBOOKS/`) &&
      path.endsWith("/lorebook.json")
    ) {
      this.lorebookByFile.delete(path);
      this.lorebooksCache = null;
      this.trigger("lorebook-changed", path);
      this.trigger("lorebooks-changed");
      return;
    }
    // PHONE/sns.json 변경 (스텔라 폰 SNS 피드, PH3)
    if (path === SNS_FEED_PATH) {
      this.snsFeedCache = null;
      this.trigger("sns-feed-changed");
      return;
    }
    // PHONE/accounts.json 변경 (스텔라 폰 SNS 계정 DB, v2)
    if (path === PHONE_ACCOUNTS_PATH) {
      this.phoneAccountsCache = null;
      this.trigger("phone-accounts-changed");
      return;
    }
    // PHONE/gallery.json 변경 (스텔라 폰 갤러리, PH5)
    if (path === PHONE_GALLERY_PATH) {
      this.phoneGalleryCache = null;
      this.trigger("phone-gallery-changed");
      return;
    }
    // PHONE/<personaId>/messages.json 변경 (스텔라 폰 문자, PH1)
    if (
      path.startsWith(`${BASE_FOLDER}/PHONE/`) &&
      path.endsWith("/messages.json")
    ) {
      const personaId = path.split("/")[2] ?? "";
      if (personaId) {
        this.phoneMessagesByPersona.delete(personaId);
        this.trigger("phone-messages-changed", personaId);
      }
      return;
    }
    // GROUPS/<X>/group.json 변경 (G1)
    if (
      path.startsWith(`${BASE_FOLDER}/GROUPS/`) &&
      path.endsWith("/group.json")
    ) {
      this.groupByFile.delete(path);
      this.groupsCache = null;
      this.trigger("groups-changed");
      return;
    }
    // 폴더 create/delete (시나리오 폴더 또는 세션 폴더)
    if (
      path.startsWith(`${BASE_FOLDER}/USERS/`) &&
      path.endsWith(".json")
    ) {
      this.defaultUserProfile = null;
      this.userByFile.delete(path);
      this.usersCache = null;
      this.trigger("users-changed");
      this.trigger("user-profile-changed", path);
      return;
    }
    if (kind === "create" || kind === "delete") {
      const segments = path.split("/");
      if (path.startsWith(`${BASE_FOLDER}/SCENARIOS/`)) {
        // GGAI/SCENARIOS/<scenario>
        if (segments.length === 3) {
          this.scenariosCache = null;
          this.trigger("scenarios-changed");
          return;
        }
        // GGAI/SCENARIOS/<scenario>/SESSIONS/<session>
        if (segments.length === 5 && segments[3] === "SESSIONS") {
          const scenarioFolder = segments.slice(0, 3).join("/");
          this.sessionsByFolder.delete(scenarioFolder);
          this.trigger("sessions-changed", scenarioFolder);
        }
        return;
      }
      // GGAI/GROUPS/<group> 폴더 추가/삭제 (G1)
      if (
        path.startsWith(`${BASE_FOLDER}/GROUPS/`) &&
        segments.length === 3
      ) {
        this.groupsCache = null;
        this.trigger("groups-changed");
        return;
      }
      // GGAI/PROMPTS/<preset>
      if (
        path.startsWith(`${BASE_FOLDER}/PROMPTS/`) &&
        segments.length === 3
      ) {
        this.promptsCache = null;
        this.trigger("prompt-presets-changed");
      }
      // GGAI/LOREBOOKS/<book> (폴더 자체 추가/삭제)
      if (
        path.startsWith(`${BASE_FOLDER}/LOREBOOKS/`) &&
        segments.length === 3
      ) {
        this.lorebooksCache = null;
        this.trigger("lorebooks-changed");
      }
    }
  }

  private markSelfWrite(path: string): void {
    this.selfWriteTimes.set(path, Date.now());
  }

  private isRecentSelfWrite(path: string): boolean {
    const t = this.selfWriteTimes.get(path);
    if (t == null) return false;
    if (Date.now() - t < SELF_WRITE_GRACE_MS) return true;
    this.selfWriteTimes.delete(path);
    return false;
  }

  private afterImport(result: ImportResult): void {
    if (result.kind === "error") return;
    if (result.kind === "prompt") {
      if (result.write.ok) {
        this.markSelfWrite(result.write.file);
        this.promptByFile.delete(result.write.file);
      }
      this.promptsCache = null;
      this.trigger("prompt-presets-changed");
      return;
    }
    if (result.kind === "lorebook") {
      if (result.write.ok) {
        this.markSelfWrite(result.write.file);
        this.lorebookByFile.delete(result.write.file);
      }
      this.lorebooksCache = null;
      this.trigger("lorebooks-changed");
      return;
    }
    if (result.kind === "scenario") {
      this.markSelfWrite(result.write.scenarioFile);
      this.scenariosCache = null;
      this.trigger("scenarios-changed");
      if (result.write.lorebook?.ok) {
        this.markSelfWrite(result.write.lorebook.file);
        this.lorebookByFile.delete(result.write.lorebook.file);
        this.lorebooksCache = null;
        this.trigger("lorebooks-changed");
      }
    }
  }
}

// ─────────────────────────── helpers ───────────────────────────

function ensureStellaExt(scenario: StellaScenario): void {
  const data: any = scenario.data;
  if (!data.extensions) data.extensions = {};
  if (!data.extensions.stella) {
    data.extensions.stella = {
      id: uuidv4(),
      favorite: false,
      lastPlayedAt: 0,
      playCount: 0,
      thumbnail: null,
    };
  }
}

/** GGAI/SCENARIOS/X/SESSIONS/Y/session.json → GGAI/SCENARIOS/X */
function scenarioFolderOfSessionFile(sessionFile: string): string | null {
  const parts = sessionFile.split("/");
  if (parts.length < 6 || parts[parts.length - 3] !== "SESSIONS") return null;
  return parts.slice(0, parts.length - 3).join("/");
}

function scenarioFileOfSessionFile(sessionFile: string): string | null {
  const folder = scenarioFolderOfSessionFile(sessionFile);
  return folder ? `${folder}/scenario.json` : null;
}

/** GGAI/SCENARIOS/X/SESSIONS/Y → GGAI/SCENARIOS/X */
function scenarioFolderOfSessionFolder(sessionFolder: string): string | null {
  const parts = sessionFolder.split("/");
  if (parts.length < 5 || parts[parts.length - 2] !== "SESSIONS") return null;
  return parts.slice(0, parts.length - 2).join("/");
}

function sessionFolderOfSessionFilePath(sessionFile: string): string | null {
  if (!sessionFile.endsWith("/session.json")) return null;
  return sessionFile.slice(0, -"/session.json".length);
}

/** .../session.json → .../translations.json */
function translationsFileOfSessionFile(sessionFile: string): string | null {
  const folder = sessionFolderOfSessionFilePath(sessionFile);
  return folder ? `${folder}/translations.json` : null;
}

/** 페르소나 profile.id → 폰 문자함 파일 경로 (PH1). */
function phoneMessagesPath(personaId: string): string {
  return `${BASE_FOLDER}/PHONE/${personaId}/messages.json`;
}

/** SNS 피드 파일 경로 (PH3) — 볼트 공용 단일 파일. */
const SNS_FEED_PATH = `${BASE_FOLDER}/PHONE/sns.json`;

/** 폰 갤러리 파일 경로 (PH5) — 볼트 공용 단일 파일. */
const PHONE_GALLERY_PATH = `${BASE_FOLDER}/PHONE/gallery.json`;

/** SNS 계정 DB 파일 경로 (v2) — 볼트 공용 단일 파일. */
const PHONE_ACCOUNTS_PATH = `${BASE_FOLDER}/PHONE/accounts.json`;

/** .../session.json → .../summaries.json */
function summariesFileOfSessionFile(sessionFile: string): string | null {
  const folder = sessionFolderOfSessionFilePath(sessionFile);
  return folder ? `${folder}/summaries.json` : null;
}

/** .../session.json → .../notes.json (QR /comment 노트) */
function notesFileOfSessionFile(sessionFile: string): string | null {
  const folder = sessionFolderOfSessionFilePath(sessionFile);
  return folder ? `${folder}/notes.json` : null;
}

/** .../session.json → .../node-meta.json (노드 AI 숨김 / 익명 발화자 이름표) */
function nodeMetaFileOfSessionFile(sessionFile: string): string | null {
  const folder = sessionFolderOfSessionFilePath(sessionFile);
  return folder ? `${folder}/node-meta.json` : null;
}

/** .../session.json → .../illustrations.json */
function illustrationsFileOfSessionFile(sessionFile: string): string | null {
  const folder = sessionFolderOfSessionFilePath(sessionFile);
  return folder ? `${folder}/illustrations.json` : null;
}

/** .../session.json → .../stream.json (스텔라튜브 방송, v2) */
function streamFileOfSessionFile(sessionFile: string): string | null {
  const folder = sessionFolderOfSessionFilePath(sessionFile);
  return folder ? `${folder}/stream.json` : null;
}

/** .../session.json → .../variables.json (게임형 카드 변수 — 가지별 변화 기록) */
function variablesFileOfSessionFile(sessionFile: string): string | null {
  const folder = sessionFolderOfSessionFilePath(sessionFile);
  return folder ? `${folder}/variables.json` : null;
}

async function uniquePath(vault: Vault, basePath: string): Promise<string> {
  if (!(await vault.adapter.exists(basePath))) return basePath;
  for (let i = 2; i < 1000; i++) {
    const p = normalizePath(`${basePath}-${i}`);
    if (!(await vault.adapter.exists(p))) return p;
  }
  throw new Error("폴더 경로 충돌 해결 실패");
}

/** 확장자(.md)를 보존하며 충돌 없는 경로를 찾는다 ("base 2.md" 식). */
async function uniqueMarkdownPath(
  vault: Vault,
  baseNoExt: string
): Promise<string> {
  const first = normalizePath(`${baseNoExt}.md`);
  if (!(await vault.adapter.exists(first))) return first;
  for (let i = 2; i < 1000; i++) {
    const p = normalizePath(`${baseNoExt} ${i}.md`);
    if (!(await vault.adapter.exists(p))) return p;
  }
  throw new Error("내보내기 경로 충돌 해결 실패");
}

async function copyNamedFileIfExists(
  vault: Vault,
  sourceFolder: string,
  targetFolder: string,
  filename: string | null | undefined
): Promise<void> {
  if (!filename) return;
  const source = vault.getAbstractFileByPath(`${sourceFolder}/${filename}`);
  if (source instanceof TFile) {
    await vault.copy(source, `${targetFolder}/${filename}`);
  }
}

async function copyFolderChildren(
  vault: Vault,
  sourceFolder: TFolder,
  targetFolder: string,
  skipNames: string[] = []
): Promise<void> {
  for (const child of sourceFolder.children) {
    if (skipNames.includes(child.name)) continue;
    const target = normalizePath(`${targetFolder}/${child.name}`);
    if (child instanceof TFile) {
      await vault.copy(child, await uniquePath(vault, target));
    } else if (child instanceof TFolder) {
      const folder = await uniquePath(vault, target);
      await vault.createFolder(folder);
      await copyFolderChildren(vault, child, folder);
    }
  }
}

function parentFolderPath(filePath: string): string {
  const idx = filePath.lastIndexOf("/");
  return idx < 0 ? "" : filePath.slice(0, idx);
}

function scenarioFolderOfScenarioFile(filePath: string): string | null {
  const normalized = normalizePath(filePath);
  return normalized.endsWith("/scenario.json")
    ? normalized.slice(0, -"/scenario.json".length)
    : null;
}

function sanitizeFolderName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|\n\r]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function collectSessionFiles(
  scenarioFolder: string,
  sessions: SessionListItem[],
  cachedFiles: string[]
): string[] {
  const files = sessions.map((item) => item.sessionFile);
  for (const file of cachedFiles) {
    if (file.startsWith(`${scenarioFolder}/SESSIONS/`) && !files.includes(file)) {
      files.push(file);
    }
  }
  return files;
}

function sanitizeImageExt(ext: string): string {
  const clean = ext.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (clean === "jpg" || clean === "jpeg") return "jpg";
  if (clean === "webp") return "webp";
  if (clean === "gif") return "gif";
  if (clean === "avif") return "avif";
  return "png";
}

function defaultUserProfilePath(): string {
  return `${BASE_FOLDER}/USERS/default.json`;
}

function normalizeUserProfile(raw: Partial<StellaUserProfile>): StellaUserProfile {
  const fallback = createDefaultUserProfile();
  const name = typeof raw.name === "string" && raw.name.trim()
    ? raw.name.trim()
    : fallback.name;
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id : fallback.id,
    name,
    description: typeof raw.description === "string" ? raw.description : "",
    thumbnail: typeof raw.thumbnail === "string" && raw.thumbnail ? raw.thumbnail : null,
    aliases: Array.isArray(raw.aliases)
      ? raw.aliases.filter((a): a is string => typeof a === "string")
      : [],
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : fallback.createdAt,
    modifiedAt: typeof raw.modifiedAt === "number" ? raw.modifiedAt : fallback.modifiedAt,
  };
}

/**
 * 세션 객체를 제자리에서 갈아끼운다 (참조 identity 보존).
 * 뷰가 들고 있는 참조가 고아가 되면 그 뷰의 다음 저장이 옛 사본을 디스크에
 * 덮어쓴다 — 목록 재스캔/파일 재읽기 경로는 반드시 이 함수를 쓴다.
 */
function parseSessionAddonDocument(text: string, collection: string, array = false): unknown {
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      (raw.schemaVersion !== undefined && raw.schemaVersion !== 1))
    throw new Error("지원하지 않는 부가 문서 버전 또는 구조입니다.");
  const value = raw[collection];
  if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value) !== array))
    throw new Error("손상된 부가 문서 목록입니다.");
  return raw;
}

function assignSessionInPlace(target: StellaSession, fresh: StellaSession): void {
  for (const key of Object.keys(target)) {
    delete (target as unknown as Record<string, unknown>)[key];
  }
  for (const [key, value] of Object.entries(fresh)) {
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
  }
}

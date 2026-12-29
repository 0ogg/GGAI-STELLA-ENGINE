import { bindIllustrationControls } from "./illustration-carousel";
import { isSessionGenerating } from "./session-host";
import { nodeImageAttachments } from "../session/media-contributions";
import { createSessionImageWidget } from "./session-image-widget";
/**
 * 챗 세션 뷰 (M6/C2) — 소설 세션뷰와 **완전 별도**의 뷰.
 *
 * 대전제 (챗 모드 스펙.md):
 *  - 노드 1개 = 메시지 1개. 역할은 노드 kind (root/ai-* = assistant, user-write = user).
 *  - 말풍선 직접 편집 = user-edit replace 노드 파생 (제자리 수정 금지).
 *  - 전송본은 planSessionRequest 단일 경로 (소설과 공유 — 미리보기 = 전송본).
 *  - 데이터 변경은 전부 store 경유, IME 조합 중 DOM 갱신은 runWhenImeIdle 게이트.
 *  - meta.mode !== "chat" 세션이 들어오면 소설 뷰로 즉시 넘긴다 (뷰 혼입 방지).
 */

import {
  ItemView,
  Menu,
  MenuItem,
  Notice,
  Platform,
  TFile,
  TFolder,
  WorkspaceLeaf,
  setIcon,
} from "obsidian";
import {
  VIEW_TYPE_CHAT_SESSION,
  VIEW_TYPE_DASHBOARD,
  VIEW_TYPE_SESSION,
} from "../constants";
import type StellaEnginePlugin from "../main";
import type { SessionChangeDetail, StellaStore } from "../state/store";
import type { AIService } from "../services/ai-service";
import type {
  IllustrationVariant,
  SessionIllustrations,
  SessionTranslations,
} from "../types/media";
import type {
  Patch,
  SessionImageAttachment,
  SessionNode,
  StellaSession,
} from "../types/session";
import type { StellaGroup } from "../types/group";
import {
  parseTalkativeness,
  pickNextSpeaker,
  type GroupSpeakerCandidate,
} from "../util/group-speaker";
import { planSessionRequest } from "../util/build-session-context";
import { presetToGenerationOverride } from "../types/preset";
import { applyRawRegexToGeneration } from "../util/session-regex";
import type { SessionWorkLease } from "../session/work-coordinator";
import { prepareSessionGeneration } from "../session/generation-preparation";
import { runSessionGeneration } from "../session/generation-execution";
import {
  buildChatMessages,
  CHAT_MESSAGE_SEPARATOR,
  type ChatSessionMessage,
} from "../util/chat-messages";
import {
  getActiveIllustration,
  listIllustrationVariants,
  setActiveIllustrationVariant,
  toggleIllustrationFavorite,
} from "../util/illustrations";
import { formatMessageHtml } from "../util/message-format";
import { HelperRuntime } from "../services/helper-runtime";
import { reconcileHelperRows } from "../util/helper-rows";
import { planSessionRender } from "../session/render-plan";
import { projectTranslationDocument } from "../session/translation-document";
import { translationStamp } from "../session/translation-command";
import { openTranslationEdit, buildTranslationEditCommand, acceptTranslationEdits, type LinkedTranslationEdit } from "../session/translation-editor";
import { splitHelperHtml, type HelperMessage } from "../util/helper-frame";
import { runQuickReplyScript } from "../services/qr-runner";
import { attachCodeCopyButtons } from "../util/code-copy";
import {
  hasCardImageTag,
  hasHtmlMarkup,
  renderSafeHtml,
  replaceCardImageTagsDeferred,
} from "../util/safe-html";
import { applyMacros, type MacroContext } from "../util/macros";
import { REGEX_PLACEMENT, type RegexScript } from "../types/regex";
import { getRegexedString } from "../util/regex-engine";
import { readScenarioRegexScripts } from "../util/regex-scripts";
import { isBidirectionalActive, isIllustrationActive, isRegexActive, isTranslationActive } from "../util/extension-gates";
import { listParagraphRanges } from "../util/paragraph-regen";
import { attachLongPress } from "../util/long-press";
import { SessionTopBar, type TopBarButtonSpec } from "./session-top-bar";
import { refreshNativeTitle } from "./native-title";
import { PressMenuController } from "../util/press-menu";
import { renderHeaderCommandBar } from "./session-command-bar";
import {
  SESSION_BAR_CHANGED,
  SessionBottomBar,
  authorNoteBarButton,
  extensionBarButtons,
  type BarButtonSpec,
} from "./session-bottom-bar";
import {
  BAR_ILLUSTRATE,
  BAR_PARA_REGEN,
  BAR_PROACTIVE,
  BAR_SAVE,
  BAR_TRANSLATE,
} from "../util/session-bar-layout";
import { SessionQuickReplyBar } from "./session-quick-reply-bar";
import type { AutoExecuteFlagKey } from "../types/quick-reply";
import { trimChatCompletionOutput } from "../util/text-completion-prompt";
import {
  getChildren,
  getDeepestLatestDescendant,
  getSiblings,
} from "../util/session-tree";
import {
  collectUntranslatedParagraphs,
  lastParagraphSource,
  tokenizeParagraphs,
} from "../util/translate-paragraphs";
import { showReflectionFailure } from "./reflection-failure";
import type { SpliceOp } from "../services/bidirectional-service";
import {
  collectChatReflectionOps,
} from "../util/bidirectional-convert";
import { uuidv4 } from "../util/uuid";
import { clampSessionViewStyle, type SessionViewStyle } from "../util/view-style";
import { removeIllustrationVariant } from "../util/illustrations";
import { renderThumb } from "../util/render-thumb";
import { EditGuard, isImeComposing, runWhenImeIdle } from "./edit-guard";
import {
  IllustrationGalleryModal,
  illustrationCaption,
  shareGalleryImageToNetwork,
  type GalleryItem,
} from "./gallery-modal";
import { IllustrationCarousel } from "./illustration-carousel";
import { createNoteWidgetEl, updateNoteWidgetEl } from "./note-widget";
import { notesOfNode, type SessionNotes } from "../types/note";
import {
  isNodeHidden,
  nodeSpeakerName,
  type SessionNodeMetaMap,
} from "../types/node-meta";
import { IllustrationRegenModal } from "./illustration-regen-modal";
import { ParagraphRegenModal } from "./paragraph-regen-modal";
import type { SessionRangeSource } from "../session/range-anchor";
import { ViewStylePopover } from "./view-style-popover";
import { buildSessionMenu, sessionListItemOf } from "./session-menu";
import { removeGroupMember, setGroupMemberMuted } from "./entity-actions";
import { parseGeneratedImageMeta } from "../util/image-meta";
import { openImageLightbox } from "./image-lightbox";
import {
  buildCharacterAssetMacros,
  characterAssetLabel,
} from "../util/character-assets";

interface ChatSessionViewState {
  sessionFile: string;
  stellaPanel?: boolean;
}

interface ChatGenerationState {
  nodeId: string;
  abort: AbortController;
  accumulatedText: string;
}

interface PendingChatImage {
  id: string;
  name: string;
  mediaType: string;
  bytes: ArrayBuffer;
  caption: string;
  objectUrl: string;
}

const EDIT_COMMIT_DEBOUNCE_MS = 800;
/** 생성 중인 답변의 첫 줄을 화면 맨 위에 세울 때 위에 남기는 여백(px). */
const CHAT_FOLLOW_CAP_MARGIN_PX = 8;
const MAX_CHAT_IMAGES = 4;
const MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024;

/** 카드 이미지 태그가 확장자만 다르게 저장돼 있어도 찾아줄 형식들. */
const CARD_IMAGE_EXTS: ReadonlySet<string> = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "apng",
  "avif",
  "bmp",
]);

export class ChatSessionView extends ItemView {
  private readonly plugin: StellaEnginePlugin;
  private readonly store: StellaStore;
  private readonly ai: AIService;

  private sessionFile: string | null = null;
  private session: StellaSession | null = null;
  private stellaPanel = false;

  /** 현재 렌더된 메시지 목록 (활성 경로 기준 캐시 — 편집 오프셋 계산용). */
  private messages: ChatSessionMessage[] = [];
  private generation: ChatGenerationState | null = null;
  /** 발신자 토큰 — 이 뷰의 저장이 쏜 session-changed 를 detail.origin 으로 구분. */
  private readonly storeOrigin = `chat-view:${uuidv4()}`;

  /** 양방향 번역 — 입력 변환이 진행 중인 동안 재전송 방지. */
  private bidiSending = false;
  private bidiReflecting: Promise<boolean> | null = null;
  private readonly guard = new EditGuard();
  /** 말풍선 편집 중 미뤄진 재렌더 — 편집이 끝나면(blur) 반영. */
  private renderPending = false;
  private messageRenderState = new WeakMap<HTMLElement, Map<string, string>>();
  /** 표시용 매크로 컨텍스트 ({{char}}/{{user}} 등 — 전송본과 별개, 표시 전용). */
  private displayMacroCtx: MacroContext = { user: "User" };
  /** 그룹이면 멤버 전부를 포함한 에셋 탐색 루트. */
  private characterAssetFolders: string[] = [];
  /** 전체 로그의 이미지 생성을 피하고 화면 근처 슬롯만 활성화한다. */
  private characterAssetObserver: IntersectionObserver | null = null;
  /** 다른 창의 한글 조합이 끝난 뒤로 미룬 재렌더가 이미 예약됐는가. */
  private renderAfterIme = false;

  // ── 미디어/보기 (C3) ──
  private translations: SessionTranslations | null = null;
  private illustrations: SessionIllustrations | null = null;
  /** 세션 노트 (notes.json — 레거시 QR /comment 노트). 말풍선 밑 접이식 위젯으로 표시. */
  private notes: SessionNotes | null = null;
  /** 노드 부가 정보 (node-meta.json — AI 숨김 / 익명 발화자 이름표). */
  private nodeMeta: SessionNodeMetaMap | null = null;
  /** 노트 위젯 풀 (note.id → 위젯) — 재렌더 때 재사용해야 펼쳐 둔 노트가 안 접힌다. */
  private noteWidgetPool = new Map<string, HTMLElement>();
  private translationViewActive = false;
  private translating = false;
  private illustrating = false;
  private viewStyle: SessionViewStyle = clampSessionViewStyle(undefined);
  private viewStylePopover: ViewStylePopover | null = null;
  /** 콕핏 날개 — 입력창 좌/우에 하단 막대 버튼을 접어 넣는다. */
  /** 하단 막대 윗줄의 왼쪽·오른쪽 버튼 자리. */
  private barLeftEl: HTMLElement | null = null;
  private barRightEl: HTMLElement | null = null;
  /** 하단 막대 아랫줄(공용 버튼 줄). */
  private bottomBar: SessionBottomBar | null = null;
  /** 문단 재생성 선택 모드 — 말풍선(또는 입력창)을 탭해 대상을 고른다. */
  private paraSelectMode = false;
  /**
   * 되돌리기 띠 — 선택 모드에서만 말풍선 왼쪽 모서리에 뜬다(메시지 1개 = 생성 턴 1개).
   * 누르면 그 메시지로 activeLeaf 를 옮긴다(뒤 메시지는 지우지 않고 가지로 남는다).
   */
  private rewindTargetId: string | null = null;
  private rewindConfirmEl: HTMLElement | null = null;
  /** 입력바 — 되돌리기 확인 바를 그 바로 위에 끼워 넣을 기준. */
  private inputBarEl: HTMLElement | null = null;
  private viewToggleBtn: HTMLElement | null = null;
  private galleryToolBtn: HTMLElement | null = null;
  private topBar = new SessionTopBar(this, () => this.topBarSpecs());
  /** undo 로 되돌린 리프 스택 — 새 커밋(전송/편집/생성)이 생기면 비운다. */
  private get redoStack(): readonly string[] {
    return this.session ? this.store.getSessionRedoStack(this.session) : [];
  }
  /** 말풍선 우클릭(모바일: 꾹) 메뉴 부착기. */
  private readonly pressMenu = new PressMenuController();
  // 하단 막대 버튼 refs (소설 툴바와 같은 구성, 가운데 이어쓰기만 없음)
  private undoBtn: HTMLButtonElement | null = null;
  private redoBtn: HTMLButtonElement | null = null;
  private jumpEndBtn: HTMLButtonElement | null = null;
  /** 아바타 재료 — refreshMacroContext 에서 함께 갱신. */
  private scenarioThumbPath: string | null = null;
  private personaThumbPath: string | null = null;
  /** 표시 시점 정규식 재료 — refreshMacroContext 에서 함께 갱신. */
  private scopedRegexScripts: RegexScript[] = [];
  private scenarioStellaId: string | null = null;

  // ── 그룹 챗 (G2) — 발화자 시스템 ──
  /** 세션의 그룹 (meta.groupId) — refreshMacroContext 에서 갱신. */
  private group: StellaGroup | null = null;
  /** 멤버 표시 재료 — 발화자 결정/라벨/아바타 공용. */
  private groupMembers: {
    scenarioId: string;
    name: string;
    thumbPath: string | null;
    talkativeness: number;
    /** 뮤트 — 자동 발화자 판결에서 제외 (지목하면 말한다). */
    muted: boolean;
  }[] = [];
  /** 발화자 지목 (입력창 옆 버튼). null = 자동 결정. 세션에 저장하지 않는다. */
  private pinnedSpeakerId: string | null = null;
  private speakerBtn: HTMLButtonElement | null = null;
  /** 자동 연쇄 — 이번 라운드 남은 AI 발화 수. 타이핑 시작 시 즉시 0. */
  private autoChainRemaining = 0;
  private autoChainTimer: number | null = null;

  private messagesEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private fileInputEl: HTMLInputElement | null = null;
  /** 작성 중인 글은 DOM 재생성보다 오래 살아야 한다(첨부 미리보기/외부 갱신 보존). */
  private inputDraft = "";
  private pendingImages: PendingChatImage[] = [];
  private attachmentPreviewEl: HTMLElement | null = null;
  private attachmentProcessing = false;
  private sendBtn: HTMLButtonElement | null = null;
  /** 빠른 답장(QR) 바 — 입력바 바로 위. */
  private qrBar: SessionQuickReplyBar | null = null;
  private streamBubbleEl: HTMLElement | null = null;
  private streamPaintQueued = false;

  private editCommitTimer: number | null = null;
  private pendingEditBubble: HTMLElement | null = null;
  /**
   * 지금 수정 중인 메시지 — 수정 버튼으로만 열린다(말풍선 클릭 = 편집 진입은 폐지).
   * `target` 은 번역 보기에서 무엇을 고치는지: 번역문(translation) / 원문(source).
   * 열려 있는 동안 그 말풍선 하나만 편집칸이고 나머지는 읽기 상태 그대로다.
   */
  private editing: { index: number; target: "source" | "translation" } | null =
    null;
  private followTail = true;
  /**
   * 이번에 생성한 답변 노드(생성 시작 ~ 마무리 해제까지). 그 말풍선의 첫 줄이 화면 맨 위에 닿으면 따라가기를 거기서 멈춘다
   * (소설 세션창과 같은 규칙) — 긴 답변이 끝난 뒤 처음부터 읽으려고 위로 되올리지 않게.
   * null = 상한 없음(멈춘 뒤 사용자가 직접 바닥으로 내려와 따라가기를 다시 켠 경우).
   */
  private followCapNodeId: string | null = null;
  /** 상한에 닿아 멈춘 상태 — 이후 사용자가 바닥으로 내려오면 상한 없이 다시 따라간다. */
  private followParked = false;
  /** 따라가기가 마지막으로 대입한 scrollTop — 그 대입이 일으킨 scroll 이벤트를 사용자 스크롤과 구분. */
  private followAutoTop: number | null = null;
  /** 번역 보기 수정 상태 — 수정칸이 열린 말풍선 하나만 (닫을 때 커밋 후 해제). */
  private trEdit: {
    source?: { expectedLeafId: string; expectedText: string };
    bubble: HTMLElement;
    blocks: { hash: string; source: string; stamp: string; edit: LinkedTranslationEdit; baseline: string; el: HTMLElement }[];
    timer: number | null;
  } | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: StellaEnginePlugin) {
    super(leaf);
    this.plugin = plugin;
    this.store = plugin.store;
    this.ai = plugin.ai;
  }

  getViewType(): string {
    return VIEW_TYPE_CHAT_SESSION;
  }
  getDisplayText(): string {
    return this.session?.meta.name ?? "Chat";
  }
  getIcon(): string {
    return "message-circle";
  }

  async setState(state: unknown, result: any): Promise<void> {
    const s = state as Partial<ChatSessionViewState> | null;
    this.stellaPanel = s?.stellaPanel === true;
    const next = s && typeof s.sessionFile === "string" ? s.sessionFile : null;
    if (next && next !== this.sessionFile) {
      // 생성 중 재타게팅 방지는 openStellaSession 이 담당하지만, 예상 밖 경로
      // (레이아웃 복원 등)로 여기 오면 생성을 중단해 잠금·스트리밍이 새 세션에
      // 새어들지 않게 한다.
      if (this.isGenerating()) throw new Error("작업 중인 세션은 다른 세션으로 전환할 수 없습니다.");
      this.cancelAutoChain();
      this.pinnedSpeakerId = null;
      await this.flushPendingEdits({ convert: false });
      this.clearPendingImages();
      this.inputDraft = "";
      this.sessionFile = next;
      this.plugin.rememberActiveSessionFile(next);
      await this.loadSession();
      this.render();
      refreshNativeTitle(this);
      // "세션을 열 때" 자동 실행 QR — 화면이 다 그려진 뒤에 돈다(기다리지 않는다).
      void this.qrBar?.runAuto("executeOnChatChange");
    }
    return super.setState(state, result);
  }

  getState(): Record<string, unknown> {
    return { sessionFile: this.sessionFile, stellaPanel: this.stellaPanel };
  }

  // ── 세션 호스트 공통 창구 (session-host.ts) ──────────────────────

  retargetSessionFile(oldFile: string, newFile: string): void {
    if (this.sessionFile !== oldFile) return;
    this.sessionFile = newFile;
    refreshNativeTitle(this);
    this.app.workspace.requestSaveLayout();
  }

  getSessionFile(): string | null {
    return this.sessionFile;
  }

  /** AI 생성(스트리밍) 진행 중 — 이 탭은 다른 세션으로 갈아끼우면 안 된다 (session-host 규약). */
  isGenerating(): boolean {
    return !!(this.sessionFile && this.plugin.isSessionChanging?.(this.sessionFile)) || this.generation != null || this.preparing || this.sending || this.bidiSending || this.bidiReflecting != null || this.translating || this.illustrating || this.attachmentProcessing;
  }

  /**
   * 사용자가 지금 말풍선에 손대고 있는가 (session-host 규약).
   * 포커스/조합 중이거나, 아직 노드로 커밋되지 않은 편집(디바운스 대기·번역 편집·
   * 양방향 반영 대기)이 남아 있으면 true. 백그라운드 쓰기(선채팅)가 이 순간을
   * 피하는 데 쓴다 — 편집이 커밋되는 중간에 다른 쓰기가 끼어들면 안 된다.
   */
  isBusyEditing(): boolean {
    return (
      this.isBubbleEditing() ||
      this.editing != null ||
      this.pendingEditBubble != null ||
      this.editCommitTimer != null ||
      this.trEdit != null ||
      (this.bidirectional() && !!this.translations?.pendingReflections && this.collectBidiOps().length > 0) ||
      this.pendingImages.length > 0
    );
  }

  /** 자동 실행 QR (session-host 규약) — 판단·실행은 전부 바가 소유한다. */
  async runAutoQuickReplies(trigger: AutoExecuteFlagKey): Promise<void> {
    await this.qrBar?.runAuto(trigger);
  }

  async flushPendingEdits(opts?: {
    convert?: boolean;
    allowEmptyBubbleDelete?: boolean;
  }): Promise<void> {
    if (this.editCommitTimer != null) {
      window.clearTimeout(this.editCommitTimer);
      this.editCommitTimer = null;
    }
    const bubble = this.pendingEditBubble;
    this.pendingEditBubble = null;
    // 열려 있던 수정칸은 여기서 닫는다 — 전송·재생성·undo 같은 명시적 액션은
    // 편집을 확정하고 진행한다(회귀금지: 미커밋 편집을 안은 채 생성 금지).
    const wasEditing = this.editing != null;
    const allowEmptyBubbleDelete =
      opts?.allowEmptyBubbleDelete === true && this.editing?.target === "source";
    const editingBeforeFlush = this.editing;
    this.editing = null;
    if (bubble) {
      try {
        await this.commitBubbleEdit(bubble, { allowEmpty: allowEmptyBubbleDelete });
      } catch (error) {
        this.editing = editingBeforeFlush;
        this.pendingEditBubble = bubble;
        throw error;
      }
    }
    // 번역 보기에서 편집 중인 말풍선도 커밋 (translations.json 에만 저장). 거절되면 편집 상태를
    // 되돌린다 — 비운 채 두면 다음 재렌더가 쓰던 번역을 원문으로 덮는다.
    if (this.trEdit) {
      try {
        await this.endTranslationBubbleEdit(this.trEdit.bubble);
      } catch (error) {
        this.editing = editingBeforeFlush;
        throw error;
      }
    }
    // 일반 편집 확정은 저장만 한다. 명시적 미리보기만 여기서 변환한다.
    if (opts?.convert === true && this.bidirectional() &&
        (!(await this.runBidiReflect()) || this.collectBidiOps().length > 0)) {
      throw new Error("수정본을 원문에 반영하지 못했습니다.");
    }
    if (this.sessionFile) await this.store.retrySessionWrites(this.sessionFile);
    // 수정칸을 닫았으면 표시본으로 되돌려 그린다 (호출자가 재렌더하지 않는
    // 경로 — 백그라운드 쓰기 직전 flush 등 — 에서도 화면이 편집칸으로 남지 않게).
    if (wasEditing) {
      if (this.renderPending) await this.reloadFromStore();
      else this.renderMessages();
    }
  }

  scrollToNode(nodeId: string): boolean {
    const el = this.messagesEl?.querySelector(
      `.ggai-chat-msg[data-node-id="${nodeId}"]`
    );
    if (!(el instanceof HTMLElement)) return false;
    el.scrollIntoView({ block: "center" });
    return true;
  }

  // ── 라이프사이클 ─────────────────────────────────────────────────

  private closed = false;
  private helperRuntime = new HelperRuntime();
  private helperRowSignatures = new WeakMap<Element, string>();
  private helperBubbleSources = new WeakMap<Element, string>();

  async onOpen(): Promise<void> {
    bindIllustrationControls(this, this.plugin);
    this.registerEvent(this.store.on("view-style-changed", () => {
      this.viewStyle = this.plugin.getViewStyle();
      this.applyViewStyle();
    }));
    this.closed = false;
    this.registerEvent(
      this.store.on(
        "session-changed",
        (file: string, detail?: SessionChangeDetail) => {
          if (file !== this.sessionFile) return;
          if (detail?.origin === this.storeOrigin) return; // 자기 저장 에코
          if (this.guard.isSavingSelf) return;
          if (detail?.kinds?.every((k) => k === "settings")) {
            // 활성 설정만 바뀜 (프리셋/모델/미디어 토글 등) — 본문을 다시 읽지 않는다.
            // 세션 객체는 store 캐시 공유라 이미 최신, 하단 막대 상태와 번역 보기만 동기화.
            this.updateToolbar();
            runWhenImeIdle(() => void this.syncTranslationView());
            return;
          }
          if (this.generation) return; // 생성 중 외부 변경은 생성 종료 후 재로드
          runWhenImeIdle(() => void this.reloadFromStore());
        }
      )
    );
    // 표시 매크로 재료 변경 — 페르소나/시나리오 이름 등.
    this.registerEvent(
      this.store.on("user-profile-changed", () => {
        void this.refreshMacroContext().then(() => this.renderMessages());
      })
    );
    this.registerEvent(
      this.store.on("scenarios-changed", () => {
        void this.refreshMacroContext().then(() => this.renderMessages());
      })
    );
    // 하단 막대 아랫줄 구성(순서·폴더)이 바뀌면 줄을 다시 그린다 — 다른 세션창에서 고쳐도 따라온다.
    this.registerEvent(
      this.store.on(SESSION_BAR_CHANGED, () => this.bottomBar?.render())
    );
    // 확장 켜기/끄기 → 번역/삽화 버튼 노출을 즉시 반영.
    this.registerEvent(
      this.store.on("extensions-changed", (id: string) => {
        if (id === "stella:quick-reply") void this.qrBar?.refresh();
        // 꺼진 확장의 버튼은 줄에서 빠지고, 켜면 원래 자리로 돌아온다.
        this.bottomBar?.render();
        this.updateToolbar();
        if (id === "stella:translation") runWhenImeIdle(() => void this.syncTranslationView());
        if (id === "stella:helper-runtime") {
          this.helperRuntime.dispose(); this.helperRuntime = new HelperRuntime();
        }
        if (id === "stella:character-assets" || id === "stella:card-display" || id === "stella:helper-runtime") {
          void this.refreshMacroContext().then(() => this.renderMessages());
        }
      })
    );
    this.registerEvent(
      this.store.on("scenario-assets-changed", () => {
        void this.refreshMacroContext().then(() => this.renderMessages());
      })
    );
    // 그룹 멤버 변경 (초대/내보내기) — 발화자 후보/라벨 재료 갱신.
    this.registerEvent(
      this.store.on("groups-changed", () => {
        void this.refreshMacroContext().then(() => {
          this.updateSpeakerBtn();
          this.renderMessages();
        });
      })
    );
    this.registerEvent(
      this.store.on("session-deleted", (file: string) => {
        if (file !== this.sessionFile) return;
        this.generation?.abort.abort();
        this.generation = null;
        this.cancelAutoChain();
        this.cancelStreamPaint();
        this.sessionFile = null;
        this.session = null;
        this.plugin.rememberActiveSessionFile(null);
        this.render();
      })
    );
    // 대시보드에서 QR 세트를 고치면 열려 있는 세션 바도 즉시 따라간다.
    this.registerEvent(
      this.store.on("quick-replies-changed", () => void this.qrBar?.refresh())
    );
    this.registerEvent(
      this.store.on(
        "session-translations-changed",
        (file: string, detail?: SessionChangeDetail) => {
          if (file !== this.sessionFile) return;
          if (detail?.origin === this.storeOrigin) return; // 자기 저장 에코
          void this.store.getSessionTranslations(file).then((t) => {
            this.translations = t;
            this.translationViewActive = this.resolveTranslationView();
            runWhenImeIdle(() => {
              this.renderMessages();
              this.updateViewToggleBtn();
            });
          }, (err) => {
            // 손상·이동은 store 가 알리고 저장을 막는다. 화면은 마지막으로 읽은 상태를 유지한다.
            console.warn("[GGAI Stella] 번역 다시 읽기 실패:", err);
          });
        }
      )
    );
    this.registerEvent(
      this.store.on(
        "session-illustrations-changed",
        (file: string, detail?: SessionChangeDetail) => {
          if (file !== this.sessionFile) return;
          if (detail?.origin === this.storeOrigin) return; // 자기 저장 에코
          void this.store.getSessionIllustrations(file).then((i) => {
            this.illustrations = i;
            runWhenImeIdle(() => {
              this.renderMessages();
              this.updateViewToggleBtn(); // 첫 그림이 생기면 갤러리 버튼이 나타난다
            });
          });
        }
      )
    );
    this.registerEvent(
      this.store.on("session-notes-changed", (file: string) => {
        if (file !== this.sessionFile) return;
        void this.store.getSessionNotes(file).then((n) => {
          this.setNotes(n);
          runWhenImeIdle(() => this.renderMessages());
        });
      })
    );
    this.registerEvent(
      this.store.on("session-node-meta-changed", (file: string) => {
        if (file !== this.sessionFile) return;
        void this.store.getSessionNodeMeta(file).then((m) => {
          this.nodeMeta = m;
          runWhenImeIdle(() => this.renderMessages());
        });
      })
    );
    this.render();
    // 상단 버튼 줄 — 폰은 여기서 뷰 헤더에 한 번 등록하고, PC 는 render() 가
    // 본문 위에 같은 모양의 떠 있는 바를 그린다 (session-top-bar.ts).
    this.topBar.mountInHeader();
    this.bindTopBarButtons();
  }

  async onClose(): Promise<void> {
    this.closed = true;
    this.bottomBar?.destroy();
    this.bottomBar = null;
    this.helperRuntime.dispose();
    this.characterAssetObserver?.disconnect();
    this.characterAssetObserver = null;
    this.cancelStreamPaint();
    this.cancelAutoChain();
    this.viewStylePopover?.close();
    this.viewStylePopover = null;
    this.generation?.abort.abort();
    await this.flushPendingEdits({ convert: false });
    this.clearPendingImages();
  }

  private async loadSession(): Promise<void> {
    this.messages = [];
    if (!this.sessionFile) {
      this.session = null;
      return;
    }
    this.session = await this.store.getSession(this.sessionFile);

    // 내장/확장 화면 모두 같은 표시 레지스트리로 복원한다.
    const presentationType = this.plugin.getSessionPresentationType(this.session?.meta);
    if (this.session && presentationType !== this.getViewType()) {
      const file = this.sessionFile;
      const panel = this.stellaPanel;
      this.session = null;
      window.setTimeout(() => {
        void this.leaf.setViewState({
          type: presentationType,
          active: true,
          state: { sessionFile: file, stellaPanel: panel },
        });
      }, 0);
      return;
    }
    // 부가 파일 하나가 손상돼도 대화는 연다 — 손상 항목은 표시 전용 빈 문서, 저장은 store 가 막는다.
    const addons = await this.store.loadSessionAddonsForView(this.sessionFile);
    this.translations = addons.translations;
    this.illustrations = addons.illustrations;
    this.setNotes(addons.notes);
    this.nodeMeta = addons.nodeMeta;
    this.translationViewActive = this.resolveTranslationView();
    this.viewStyle = this.plugin.getViewStyle();
    await this.refreshMacroContext();
  }

  /** 표시용 매크로 컨텍스트 재구성 — 시나리오/페르소나 이름 + 아바타 재료. */
  private async refreshMacroContext(): Promise<void> {
    this.macroTextCache.clear();
    const { profile: user, userFile } = await this.plugin.resolveActiveUserProfile();
    let scenarioData: any = null;
    this.scenarioThumbPath = null;
    this.personaThumbPath = null;
    this.group = null;
    this.groupMembers = [];
    this.scopedRegexScripts = [];
    this.scenarioStellaId = null;
    this.characterAssetFolders = [];
    let assetFilenames: string[] = [];
    if (this.sessionFile) {
      const scenarios = await this.store.getScenarios().catch((): Awaited<ReturnType<typeof this.store.getScenarios>> => []);
      const scenarioFile = scenarioFileOfSessionFile(this.sessionFile);
      if (scenarioFile) {
        const item = scenarios.find((i) => i.scenarioFile === scenarioFile);
        scenarioData = item?.scenario.data ?? null;
        this.scenarioThumbPath = item?.thumbnailPath ?? null;
        // 표시 시점 정규식 재료 — 시나리오 전용 스크립트 + 허용 판정용 id.
        this.scopedRegexScripts = readScenarioRegexScripts(item?.scenario);
        this.scenarioStellaId = item?.scenario.data?.extensions?.stella?.id ?? null;
        if (item) this.characterAssetFolders.push(item.folder);
      }
      // 그룹 챗 (G2) — 멤버 이름/표지/수다스러움(ST talkativeness) 재료.
      const groupId = this.session?.meta.groupId;
      if (groupId) {
        const gi = await this.store.getGroupById(groupId).catch(() => null);
        if (gi) {
          this.group = gi.group;
          const byId = new Map(
            scenarios.map(
              (i) => [i.scenario.data?.extensions?.stella?.id, i] as const
            )
          );
          this.groupMembers = gi.group.members.flatMap((m) => {
            const sc = byId.get(m.scenarioId);
            const name = sc?.scenario.data?.name?.trim();
            if (!name) return [];
            return [
              {
                scenarioId: m.scenarioId,
                name,
                thumbPath: sc?.thumbnailPath ?? null,
                talkativeness: parseTalkativeness(
                  (sc?.scenario.data as any)?.extensions?.talkativeness
                ),
                muted: m.muted === true,
              },
            ];
          });
          this.characterAssetFolders = gi.group.members.flatMap((member) => {
            const sc = byId.get(member.scenarioId);
            return sc ? [sc.folder] : [];
          });
          // 지목했던 발화자가 내보내졌으면 자동으로 복귀.
          if (
            this.pinnedSpeakerId &&
            !this.groupMembers.some((m) => m.scenarioId === this.pinnedSpeakerId)
          ) {
            this.pinnedSpeakerId = null;
          }
        }
      }
      this.characterAssetFolders = [...new Set(this.characterAssetFolders)];
      if (this.plugin.isExtensionEnabled("stella:character-assets")) {
        const assetLists = await Promise.all(
          this.characterAssetFolders.map((folder) =>
            this.store.listScenarioCharacterAssets(`${folder}/scenario.json`)
          )
        );
        assetFilenames = assetLists.flat().map((asset) => asset.filename);
      }
    }
    if (userFile) {
      const users = await this.store.getUsers().catch((): Awaited<ReturnType<typeof this.store.getUsers>> => []);
      this.personaThumbPath =
        users.find((u) => u.userFile === userFile)?.thumbnailPath ?? null;
    }
    const assetMacros = buildCharacterAssetMacros(
      assetFilenames,
      this.characterAssetFolders[0]?.split("/").pop() ?? ""
    );
    this.displayMacroCtx = {
      char: scenarioData?.name ?? "(unknown)",
      user: user.name || "User",
      persona: user.description,
      scenario: scenarioData?.scenario,
      description: scenarioData?.description,
      personality: scenarioData?.personality,
      first_message: scenarioData?.first_mes,
      charFirstMessage: scenarioData?.first_mes,
      ...(this.plugin.isExtensionEnabled("stella:character-assets")
        ? assetMacros
        : {}),
      imgResolve: (name) => this.resolveCardImageSrc(name) ?? "",
      imgRandom: (prefix) => this.resolveRandomCardImageSrc(prefix) ?? "",
    };
  }

  /** 표시 전용 매크로 적용 — 변수는 복사본 (표시 중 setvar 가 세션에 영속되지 않게). */
  private macroText(text: string): string {
    return applyMacros(text, {
      ...this.displayMacroCtx,
      variables: { ...(this.session?.meta.variables ?? {}) },
    });
  }

  /** 표시 시점 정규식 재료 — 전역(라이브) + 허용된 시나리오 전용(캐시). */
  private displayRegexScripts(): RegexScript[] {
    const global = this.plugin.data.regexScripts ?? [];
    const allowed =
      this.scenarioStellaId != null &&
      (this.plugin.data.regexScriptsAllowedScenarios ?? []).includes(
        this.scenarioStellaId
      );
    return allowed ? [...global, ...this.scopedRegexScripts] : global;
  }

  /**
   * 표시 시점(markdownOnly) 정규식 — 말풍선에 보일 때만 치환한다. 저장 원문과
   * 전송본은 불변(편집 진입 시 raw 로 스왑되는 구조라 편집에도 안전).
   */
  private displayRegexText(text: string, index: number): string {
    // 정규식 후처리 확장이 꺼져 있으면 표시 치환도 하지 않는다(완전 비활성화).
    if (!isRegexActive(this.plugin)) return text;
    const scripts = this.displayRegexScripts();
    const msg = this.messages[index];
    if (scripts.length === 0 || !msg || !text) return text;
    return getRegexedString(
      text,
      msg.role === "user" ? REGEX_PLACEMENT.USER_INPUT : REGEX_PLACEMENT.AI_OUTPUT,
      scripts,
      {
        isMarkdown: true,
        depth: this.messages.length - 1 - index,
        substitute: (s) => this.macroText(s),
      }
    );
  }

  private async reloadFromStore(): Promise<void> {
    if (!this.sessionFile) return;
    if (this.isBubbleEditing()) {
      this.renderPending = true; // 편집 중 외부 재렌더 금지 — blur 시 반영
      return;
    }
    this.session = await this.store.getSession(this.sessionFile);
    // 그룹 링크가 생기거나 사라졌으면 (플레이 중 초대 등) 멤버 재료도 갱신.
    if ((this.session?.meta.groupId ?? null) !== (this.group?.id ?? null)) {
      await this.refreshMacroContext();
      this.updateSpeakerBtn();
    }
    this.renderMessages();
  }

  /**
   * 말풍선 안에서 실제로 편집(포커스/조합) 중인가 — 버튼 포커스는 편집이 아니다.
   * 수정칸이 닫혀 있으면(editing==null) 지킬 것이 없으므로 재렌더를 막지 않는다
   * — 방금 닫은 편집칸에 포커스가 남아 갱신이 통째로 미뤄지는 것을 막는다.
   */
  private isBubbleEditing(): boolean {
    if (this.guard.isComposing) return true;
    if (this.editing == null) return false;
    const active = document.activeElement;
    return (
      active instanceof HTMLElement &&
      this.messagesEl?.contains(active) === true &&
      active.closest(".ggai-chat-bubble[contenteditable]") != null
    );
  }

  // ── 렌더 ────────────────────────────────────────────────────────

  // ── 그룹 챗 (G2) — 발화자 결정/지목/자동 연쇄 ────────────────────

  private isGroupChat(): boolean {
    return (
      this.group != null &&
      this.groupMembers.length > 1 &&
      this.session?.meta.mode === "chat"
    );
  }

  private memberOf(scenarioId: string | undefined | null) {
    if (!scenarioId) return null;
    return this.groupMembers.find((m) => m.scenarioId === scenarioId) ?? null;
  }

  /** 노드의 발화자 표시 재료 — speaker 없는 노드(그룹 이전/일반)는 호스트. */
  private speakerDisplayOf(nodeId: string): {
    name: string;
    thumbPath: string | null;
    colorIndex: number;
  } {
    const hostId = this.session?.meta.scenarioId ?? "";
    const speakerId = this.session?.nodes[nodeId]?.speaker ?? hostId;
    const member = this.memberOf(speakerId) ?? this.memberOf(hostId);
    const idx = this.groupMembers.findIndex(
      (m) => m.scenarioId === (member?.scenarioId ?? hostId)
    );
    return {
      name: member?.name ?? this.displayMacroCtx.char ?? "AI",
      thumbPath: member ? member.thumbPath : this.scenarioThumbPath,
      colorIndex: idx >= 0 ? idx : 0,
    };
  }

  /**
   * 다음 발화자 결정 — 지목(핀) > 이름 불림 > 가중 랜덤(수다스러움+미발화 보정).
   * 그룹 챗이 아니면 undefined (일반 단일 캐릭터 생성).
   */
  private chooseSpeakerForNext(): string | undefined {
    if (!this.session) return undefined;
    return this.chooseSpeaker(buildChatMessages(this.session));
  }

  /**
   * 주어진 대화 이력을 기준으로 다음 발화자를 판결한다 (지목 > 이름 불림 > 가중 랜덤).
   * 재생성은 갈아끼울 메시지를 뺀 이력을 넘겨 "누가 답할지"부터 다시 정한다.
   */
  private chooseSpeaker(all: ChatSessionMessage[]): string | undefined {
    if (!this.session || !this.isGroupChat()) return undefined;
    if (this.pinnedSpeakerId && this.memberOf(this.pinnedSpeakerId)) {
      return this.pinnedSpeakerId;
    }
    // 익명 발화자(`/sendas` 로 넣은 신문·안내방송 등)는 순번 계산에서 뺀다 —
    // 멤버가 아니므로 "직전에 누가 말했나 / 연속 몇 번인가"의 대상이 아니다.
    const msgs = all.filter(
      (m) => m.role !== "assistant" || !nodeSpeakerName(this.nodeMeta, m.nodeId)
    );
    const hostId = this.session.meta.scenarioId;
    const last = msgs[msgs.length - 1];
    const speakerOf = (nodeId: string) =>
      this.session!.nodes[nodeId]?.speaker ?? hostId;
    const lastSpeakerId =
      last?.role === "assistant" ? speakerOf(last.nodeId) : null;
    // 직전 발화자가 끝에서 연속으로 몇 번 말했는지 (중복 발화 상한 판정).
    let lastSpeakerStreak = 0;
    if (lastSpeakerId) {
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role !== "assistant") break;
        if (speakerOf(msgs[i].nodeId) !== lastSpeakerId) break;
        lastSpeakerStreak++;
      }
    }
    const recentSpeakerIds = msgs
      .filter((m) => m.role === "assistant")
      .slice(-4)
      .map((m) => speakerOf(m.nodeId));
    // 뮤트된 멤버는 자동 판결에서 뺀다 (지목은 위에서 이미 통과). 전원 뮤트면
    // 대화가 멈추므로 그때만 전원을 후보로 되돌린다.
    const unmuted = this.groupMembers.filter((m) => !m.muted);
    const candidates: GroupSpeakerCandidate[] =
      unmuted.length > 0 ? unmuted : this.groupMembers;
    return (
      pickNextSpeaker({
        candidates,
        lastMessageText: last ? this.displayTextOf(last) : "",
        lastSpeakerId,
        lastSpeakerStreak,
        maxConsecutiveSame: this.group?.maxConsecutiveSpeaker,
        recentSpeakerIds,
      }) ?? hostId
    );
  }

  /** 한 라운드(유저 발화 뒤)의 최대 연속 AI 발화 수 — 그룹 설정, 없으면 멤버 수(상한 3). */
  private maxAutoReplies(): number {
    const configured = this.group?.autoChainMax;
    if (configured && configured > 0) return Math.max(1, Math.floor(configured));
    // 뮤트된 멤버는 자동으로 말하지 않으므로 기본 라운드 길이에서도 뺀다.
    const active = this.groupMembers.filter((m) => !m.muted).length;
    return Math.min(3, Math.max(1, active));
  }

  /** 발화자 선택 버튼 표시 — 자동(users 아이콘) 또는 지목 멤버 아바타. */
  private updateSpeakerBtn(): void {
    const btn = this.speakerBtn;
    if (!btn) return;
    btn.toggleClass("is-hidden", !this.isGroupChat());
    btn.empty();
    const pinned = this.memberOf(this.pinnedSpeakerId);
    btn.toggleClass("is-pinned", pinned != null);
    if (pinned) {
      const avatar = btn.createDiv({ cls: "ggai-chat-speaker-avatar" });
      renderThumb(this.app, avatar, pinned.thumbPath, pinned.name, "user");
      btn.setAttr("aria-label", `발화자: ${pinned.name} (탭해서 변경)`);
    } else {
      setIcon(btn, "users");
      btn.setAttr("aria-label", "발화자: 자동 (탭해서 지목)");
    }
    btn.setAttr("data-tooltip-position", "top");
  }

  /**
   * 발화자 버튼 = 멤버 목록. 이름 좌클릭 = 다음 발화자 지목,
   * 이름 우클릭·꾹 = 그 캐릭터의 메뉴(지목/뮤트/내보내기).
   */
  private openSpeakerMenu(pos: { x: number; y: number }): void {
    if (!this.isGroupChat()) return;
    const menu = new Menu();
    // 줄마다 우클릭·꾹 메뉴를 붙이므로 네이티브 메뉴로 새지 않게 DOM 메뉴로 고정.
    menu.setUseNativeMenu(false);
    menu.addItem((item) =>
      item
        .setTitle("자동 (다음 발화자 추천)")
        .setIcon("users")
        .setChecked(this.pinnedSpeakerId == null)
        .onClick(() => {
          this.pinnedSpeakerId = null;
          this.updateSpeakerBtn();
        })
    );
    menu.addSeparator();
    for (const m of this.groupMembers) {
      menu.addItem((item) => {
        item
          .setTitle(m.muted ? `${m.name} (뮤트)` : m.name)
          .setIcon(m.muted ? "volume-x" : "user")
          .setChecked(this.pinnedSpeakerId === m.scenarioId)
          .onClick(() => {
            this.pinnedSpeakerId = m.scenarioId;
            this.updateSpeakerBtn();
          });
        this.attachMemberRowMenu(item, menu, m.scenarioId);
      });
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("이름 우클릭·꾹 = 뮤트 · 내보내기")
        .setIsLabel(true)
    );
    menu.showAtPosition(pos);
  }

  /**
   * 멤버 줄에 2단 메뉴를 붙인다 — 우클릭(데스크톱) / 꾹 누르기(모바일).
   * 줄의 DOM 은 공개 타입에 없어 있으면 붙이고 없으면 조용히 건너뛴다
   * (좌클릭 지목은 그대로 동작한다).
   */
  private attachMemberRowMenu(
    item: MenuItem,
    parent: Menu,
    scenarioId: string
  ): void {
    const dom = (item as MenuItem & { dom?: HTMLElement }).dom;
    if (!dom) return;
    const open = (x: number, y: number) => {
      parent.close();
      // 이 클릭/탭이 아직 문서로 퍼지는 중이라 같은 틱에 열면 곧바로 닫힌다.
      window.setTimeout(() => this.openSpeakerMemberMenu(scenarioId, { x, y }), 0);
    };
    dom.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      open(e.clientX, e.clientY);
    });
    // 꾹 누르기가 발동하면 뒤따르는 click(=지목)은 헬퍼가 삼킨다.
    attachLongPress(dom, { durationMs: 650, onLongPress: open });
  }

  /** 멤버 하나의 동작 메뉴 — 지목 / 뮤트 / 그룹에서 내보내기. */
  private openSpeakerMemberMenu(
    scenarioId: string,
    pos: { x: number; y: number }
  ): void {
    const member = this.memberOf(scenarioId);
    const groupId = this.group?.id;
    if (!member || !groupId) return;
    const hostId = this.session?.meta.scenarioId ?? "";
    const isHost = scenarioId === hostId;
    const pinned = this.pinnedSpeakerId === scenarioId;

    const menu = new Menu();
    // 누구 메뉴인지 — 이름을 맨 위에 이름표로 박는다(2단 메뉴는 눌린 줄과 떨어져 뜬다).
    menu.addItem((item) =>
      item
        .setTitle(
          `${member.name}${member.muted ? " (뮤트)" : ""}${isHost ? " · 주인공" : ""}`
        )
        .setIcon(member.muted ? "volume-x" : "user")
        .setIsLabel(true)
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(pinned ? "지목 해제 (자동으로)" : "다음 발화자로 지목")
        .setIcon(pinned ? "users" : "mic")
        .onClick(() => {
          this.pinnedSpeakerId = pinned ? null : scenarioId;
          this.updateSpeakerBtn();
        })
    );
    menu.addItem((item) =>
      item
        .setTitle(member.muted ? "뮤트 해제" : "뮤트 (자동으로는 말하지 않음)")
        .setIcon(member.muted ? "volume-2" : "volume-x")
        .onClick(() =>
          void setGroupMemberMuted(
            this.plugin,
            groupId,
            scenarioId,
            !member.muted
          )
        )
    );
    menu.addSeparator();
    menu.addItem((item) => {
      item
        .setTitle(isHost ? "내보내기 (주인공은 불가)" : "그룹에서 내보내기")
        .setIcon("user-minus")
        .onClick(() =>
          removeGroupMember(
            this.plugin,
            groupId,
            scenarioId,
            hostId,
            member.name
          )
        );
      if (isHost) item.setDisabled(true);
    });
    menu.showAtPosition(pos);
  }

  /** 자동 연쇄 중단 — 타이핑/이동/재생성 등 사용자 개입 시 즉시. */
  private cancelAutoChain(): void {
    this.autoChainRemaining = 0;
    if (this.autoChainTimer != null) {
      window.clearTimeout(this.autoChainTimer);
      this.autoChainTimer = null;
    }
  }

  /** 생성 완료 후 다음 발화자 자동 이어가기 예약 (남은 횟수 있을 때만). */
  private scheduleAutoChain(): void {
    if (!this.isGroupChat() || this.autoChainRemaining <= 0) return;
    if (this.autoChainTimer != null) window.clearTimeout(this.autoChainTimer);
    this.autoChainTimer = window.setTimeout(() => {
      this.autoChainTimer = null;
      void this.runAutoChainStep();
    }, 700);
  }

  private async runAutoChainStep(): Promise<void> {
    if (!this.session || !this.sessionFile || this.isGenerating()) return;
    if (!this.isGroupChat() || this.autoChainRemaining <= 0) return;
    // 사용자가 입력 중이거나 메시지를 고치는 중이면 연쇄를 조용히 멈춘다 (타이핑 인터럽트).
    if ((this.inputEl?.value ?? "").trim() !== "" || this.isBusyEditing()) {
      this.cancelAutoChain();
      return;
    }
    this.autoChainRemaining--;
    await this.runGeneration(this.session.meta.activeLeafId, "ai-continue", {
      speakerId: this.chooseSpeakerForNext(),
      chain: true,
    });
  }

  /** [계속 진행] — 자동 연쇄 한 라운드를 다시 연다 (상한 도달/중단 후 이어가기). */
  private async continueGroupRound(): Promise<void> {
    if (!this.session || this.isGenerating()) return;
    await this.flushPendingEdits();
    this.autoChainRemaining = this.maxAutoReplies();
    await this.runAutoChainStep();
  }

  private render(): void {
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass("ggai-chat-view");

    if (!this.session || !this.sessionFile) {
      root.createDiv({
        cls: "ggai-chat-empty",
        text: "세션이 없습니다. 로비나 사이드바에서 채팅 세션을 여세요.",
      });
      return;
    }

    // 상단 버튼 줄 — PC 는 본문 위에 떠 있는 바로 그린다. 폰은 onOpen 에서 뷰 헤더에 등록했다.
    this.topBar.renderOver(root);
    this.bindTopBarButtons();
    // PC(제목줄 꺼짐): Commander 페이지 헤더 버튼을 상단 좌측에 대신 그린다
    // — 모바일 제목줄에서 보이는 버튼과 동기.
    renderHeaderCommandBar(this.app, root);

    // 에셋 관찰자는 옛 메시지 영역을 root 로 잡고 있다 — 새 영역에선 다시 만들어야 그림이 뜬다.
    this.characterAssetObserver?.disconnect();
    this.characterAssetObserver = null;
    this.messagesEl = root.createDiv({ cls: "ggai-chat-messages" });
    this.guard.attach(this.messagesEl);
    this.messagesEl.addEventListener("scroll", () => {
      const el = this.messagesEl;
      if (!el) return;
      // 따라가기가 방금 대입한 값의 메아리 — 사용자 스크롤이 아니므로 상태를 바꾸지 않는다.
      if (this.followAutoTop != null && Math.abs(el.scrollTop - this.followAutoTop) < 2) return;
      this.followAutoTop = null;
      this.followTail = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      // 첫 줄에서 멈춘 뒤 사용자가 직접 바닥까지 내려왔다 = 끝을 보겠다는 뜻. 상한을 푼다.
      if (this.followTail && this.followParked) this.followCapNodeId = null;
    });
    // 문단 재생성 선택 모드 — 말풍선 탭으로 대상 문단을 고른다 (캡처 단계).
    this.messagesEl.addEventListener(
      "click",
      (e) => {
        if (!this.paraSelectMode) return;
        const target = e.target as HTMLElement;
        // 왼쪽 되돌리기 띠 = 문단 재생성이 아니라 그 메시지로 이동.
        const rewindBar = target.closest?.(".ggai-rewind-bar");
        if (rewindBar instanceof HTMLElement) {
          e.preventDefault();
          e.stopPropagation();
          const nodeId = rewindBar.dataset.rewindNode;
          if (nodeId) this.selectRewindTarget(nodeId);
          return;
        }
        const bubble = target.closest?.(".ggai-chat-bubble");
        if (!(bubble instanceof HTMLElement)) return;
        e.preventDefault();
        e.stopPropagation();
        const anchor = this.paragraphIndexFromBubbleClick(bubble, e);
        this.exitParaSelectMode();
        if (anchor != null) this.openParagraphRegen(anchor);
      },
      true
    );
    // 카드가 낸 선택지 버튼 — 누르면 그 글자를 그대로 보낸다.
    // (원본 실리태번은 카드 버튼을 장식으로만 그린다 — 여기는 우리 추가다.)
    this.messagesEl.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      const btn = target?.closest?.(".ggai-card-btn");
      if (!(btn instanceof HTMLElement)) return;
      e.preventDefault();
      if (this.paraSelectMode || this.editing || this.isGenerating()) return;
      const label = (btn.textContent ?? btn.getAttribute("value") ?? "").trim();
      if (!label) return;
      // 선택지 버튼은 입력창을 거쳐 보낸다. 쓰던 글이나 붙인 사진이 있으면 덮지 않는다
      // (덮으면 쓰던 글은 사라지고 사진은 선택지와 함께 전송된다).
      if ((this.inputEl?.value ?? this.inputDraft).trim() || this.pendingImages.length > 0) {
        new Notice("입력창에 쓰던 글이나 붙인 사진이 있어 선택지를 보내지 않았습니다. 먼저 보내거나 지워 주세요.");
        return;
      }
      void this.applyQuickReplyText(label, true);
    });
    this.applyViewStyle();

    // 빠른 답장(QR) 바 — 입력바 바로 위 좌측. 열림/닫힘은 전역 영속.
    this.qrBar = new SessionQuickReplyBar(root, this.plugin, {
      sessionFile: () => this.sessionFile,
      currentInput: () => this.inputEl?.value ?? "",
      runText: (text, send) => this.applyQuickReplyText(text, send),
      triggerGeneration: (speaker) => this.triggerGeneration(speaker),
    });
    void this.qrBar.refresh();

    // 하단 막대 — 소설과 같은 틀(하단 막대 스펙.md).
    // 윗줄: 되돌리기·다시·끝으로 | 입력창(안 왼쪽 사진 첨부, 오른쪽 전송) | 발화자(그룹 챗)·세션 메뉴.
    // 아랫줄: 공용 버튼 줄(session-bottom-bar.ts).
    // 재생성·형제이동은 마지막 말풍선 아래(renderTailControls)가 담당한다.
    this.bottomBar?.destroy();
    this.bottomBar = null;
    const bar = root.createDiv({ cls: "ggai-chat-inputbar ggai-bar ggai-bar-chat" });
    this.inputBarEl = bar;
    const top = bar.createDiv({ cls: "ggai-bar-top" });
    this.barLeftEl = top.createDiv({ cls: "ggai-bar-side ggai-bar-left" });
    const center = top.createDiv({ cls: "ggai-bar-composer" });
    // 사진 첨부 — 입력창 안 왼쪽.
    const attachBtn = center.createEl("button", {
      cls: "clickable-icon ggai-chat-attach-btn",
    });
    setIcon(attachBtn, "paperclip");
    attachBtn.setAttr("aria-label", "사진 첨부");
    attachBtn.setAttr("data-tooltip-position", "top");
    attachBtn.addEventListener("click", () => this.fileInputEl?.click());
    this.inputEl = center.createEl("textarea", {
      cls: "ggai-chat-input",
      attr: { rows: "1", placeholder: "메시지를 입력하세요…" },
    });
    this.inputEl.value = this.inputDraft;
    this.inputEl.addEventListener("keydown", (e) => {
      // 모바일은 Enter = 줄바꿈 (Shift 키가 사실상 없다) — 전송은 버튼으로.
      // PC 는 Enter = 전송, Shift+Enter = 줄바꿈 (채팅 앱 관례).
      if (Platform.isMobile) return;
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.handleSend();
      }
    });
    this.inputEl.addEventListener("input", () => {
      this.inputDraft = this.inputEl?.value ?? "";
      // 타이핑 인터럽트 — 사용자가 쓰기 시작하면 자동 연쇄를 즉시 멈춘다 (G2).
      if ((this.inputEl?.value ?? "") !== "") this.cancelAutoChain();
      this.autosizeInput();
    });
    this.inputEl.addEventListener("paste", (e) => {
      const images = Array.from(e.clipboardData?.files ?? []).filter((file) =>
        file.type.startsWith("image/")
      );
      if (!images.length) return;
      e.preventDefault();
      void this.addPendingImageFiles(images);
    });
    center.addEventListener("dragover", (e) => {
      if (Array.from(e.dataTransfer?.items ?? []).some((item) => item.type.startsWith("image/"))) {
        e.preventDefault();
        center.addClass("is-image-dragover");
      }
    });
    center.addEventListener("dragleave", () => center.removeClass("is-image-dragover"));
    center.addEventListener("drop", (e) => {
      center.removeClass("is-image-dragover");
      const images = Array.from(e.dataTransfer?.files ?? []).filter((file) =>
        file.type.startsWith("image/")
      );
      if (!images.length) return;
      e.preventDefault();
      void this.addPendingImageFiles(images);
    });
    // 선택 모드에서 입력창을 탭하면 입력창 텍스트가 재생성 대상이 된다.
    this.inputEl.addEventListener(
      "mousedown",
      (e) => {
        if (!this.paraSelectMode) return;
        const text = this.inputEl?.value ?? "";
        if (!text.trim()) return;
        e.preventDefault();
        this.exitParaSelectMode();
        this.openInputRegen();
      },
      true
    );

    this.attachmentPreviewEl = center.createDiv({ cls: "ggai-chat-attach-preview" });
    this.renderAttachmentPreview();

    const fileInput = center.createEl("input", {
      cls: "ggai-chat-file-input",
      type: "file",
    });
    this.fileInputEl = fileInput;
    fileInput.accept = "image/png,image/jpeg,image/webp,image/gif,image/avif";
    fileInput.multiple = true;
    fileInput.addEventListener("change", () => {
      const files = Array.from(fileInput.files ?? []);
      fileInput.value = "";
      void this.addPendingImageFiles(files);
    });

    // 색은 옵시디언의 주 버튼 클래스(mod-cta)로 테마 강조색을 받는다.
    this.sendBtn = center.createEl("button", { cls: "mod-cta ggai-chat-send" });
    this.sendBtn.addEventListener("click", () => void this.handleSend());

    this.barRightEl = top.createDiv({ cls: "ggai-bar-side ggai-bar-right" });
    this.renderToolbar();
    this.bottomBar = new SessionBottomBar(this.plugin, bar, {
      buttons: () => this.barButtons(),
    });

    this.renderMessages();
    this.updateSendButton();
    this.scrollToBottom();
  }

  /** 상단 버튼 줄의 정의 — 왼쪽 → 오른쪽 표시 순서. 폰(뷰 헤더)과 PC(떠 있는 바)가 이 한 벌을 쓴다. */
  private topBarSpecs(): TopBarButtonSpec[] {
    return [
      {
        id: "lobby",
        icon: "log-out",
        label: "세션 나가기 (로비로)",
        onClick: () => void this.goToLobby(),
      },
      {
        id: "settings",
        icon: "settings",
        label: "스텔라 설정 열기",
        onClick: () => this.plugin.openStellaSettings(),
      },
      {
        id: "gallery",
        icon: "images",
        label: "삽화 갤러리",
        cls: "ggai-gallery-btn",
        onClick: () => this.openGallery(),
      },
      {
        id: "view-toggle",
        icon: "languages",
        label: "원문/번역 전환",
        cls: "ggai-translation-toggle",
        onClick: () => void this.setTranslationView(!this.translationViewActive),
      },
    ];
  }

  /** 상단 버튼을 붙인 뒤 상태 갱신 로직이 쓰는 참조를 다시 잡는다. */
  private bindTopBarButtons(): void {
    this.viewToggleBtn = this.topBar.get("view-toggle");
    this.galleryToolBtn = this.topBar.get("gallery");
    this.updateViewToggleBtn();
  }

  /** 로비(대시보드)로 — 미저장 편집을 커밋한 뒤 같은 탭에서 전환 (소설과 동일). */
  private async goToLobby(): Promise<void> {
    this.cancelAutoChain();
    await this.flushPendingEdits();
    await this.leaf.setViewState({
      type: VIEW_TYPE_DASHBOARD,
      active: true,
      state: { stellaPanel: this.stellaPanel },
    });
  }

  /**
   * 상단 버튼의 보임·켜짐 표시 — 소설 세션창과 같은 규칙.
   * 전환 버튼은 번역 확장이, 갤러리는 삽화 확장이 켜져 있을 때만 보인다.
   */
  private updateViewToggleBtn(): void {
    const translationOn = !!this.session && isTranslationActive(this.plugin);
    if (this.viewToggleBtn) {
      this.viewToggleBtn.toggleClass("is-hidden", !translationOn);
      this.viewToggleBtn.toggleClass("is-active", this.translationViewActive);
    }
    if (this.galleryToolBtn) {
      this.galleryToolBtn.toggleClass("is-hidden", !this.session || !isIllustrationActive(this.plugin));
    }
  }

  /** 세션 전체 삽화 갤러리 (소설과 같은 모달 재사용). */
  private openGallery(): void {
    const items: GalleryItem[] = [];
    const nodes = this.illustrations?.nodes ?? {};
    const folder = this.sessionFile
      ? this.sessionFile.slice(0, -"/session.json".length)
      : "";
    for (const [nodeId, entry] of Object.entries(nodes)) {
      for (const v of Object.values(entry.variants)) {
        const src = this.resolveIllustrationSrc(v);
        if (src)
          items.push({
            src,
            nodeId,
            variantId: v.id,
            createdAt: v.createdAt,
            favorite: v.favorite,
            path: `${folder}/${v.path}`,
            caption: illustrationCaption(v.prompt),
          });
      }
    }
    if (items.length === 0) {
      new Notice("이 세션에 생성된 삽화가 없습니다.");
      return;
    }
    new IllustrationGalleryModal(this.app, {
      items,
      onJump: (nodeId) => void this.jumpToIllustrationNode(nodeId),
      onDelete: (nodeId, variantId) => this.deleteIllustration(nodeId, variantId),
      onToggleFavorite: (nodeId, variantId) =>
        this.toggleIllustrationFavorite(nodeId, variantId),
      ...(this.plugin.phone.isPhoneInUse()
        ? {
            onShareToNetwork: (item: GalleryItem) =>
              shareGalleryImageToNetwork(this.plugin, item.path!, item.caption),
          }
        : {}),
    }).open();
  }

  /** 갤러리에서 고른 삽화의 메시지로 이동 — 그 노드의 최신 분기로 전환 후 스크롤. */
  private async jumpToIllustrationNode(nodeId: string): Promise<void> {
    if (!this.session || !this.sessionFile || this.isGenerating()) return;
    if (!this.session.nodes[nodeId]) return;
    await this.flushPendingEdits();
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "select", nodeId, latestDescendant: true,
    });
    if (!result.ok) return;
    await this.persistSession("분기 이동 저장 실패");
    this.renderMessages();
    window.requestAnimationFrame(() => this.scrollToNode(nodeId));
  }

  /** 갤러리에서 삽화 variant 삭제 (asset PNG 도 휴지통으로). */
  private async deleteIllustration(nodeId: string, variantId: string): Promise<void> {
    if (!this.sessionFile || !this.illustrations) return;
    const removed = removeIllustrationVariant(this.illustrations, nodeId, variantId);
    if (!removed) return;
    await this.store.saveSessionIllustrations(this.sessionFile, this.illustrations, {
      origin: this.storeOrigin,
    });
    await this.store.deleteSessionAsset(this.sessionFile, removed.path);
    this.renderMessages();
  }

  private renderMessages(): void {
    const host = this.messagesEl;
    if (!host || !this.session) return;
    // 다른 창(시나리오·페르소나 편집 등)에서 한글을 조합하는 중이면 배경에서 다시 그리지 않는다 —
    // 배경 뷰의 DOM 개입이 그 조합을 얼린다(회귀 규칙: 입력 마비). 조합이 끝나면 한 번만 그린다.
    if (isImeComposing() && !this.guard.isComposing) {
      if (!this.renderAfterIme) {
        this.renderAfterIme = true;
        runWhenImeIdle(() => { this.renderAfterIme = false; this.renderMessages(); });
      }
      return;
    }
    if (this.isBubbleEditing()) {
      // 말풍선 편집 중에만 재렌더를 미룬다 (버튼 포커스는 막지 않는다) —
      // blur 시점에 renderPending 을 반영. 광역 가드는 "갱신이 한참 미뤄지다
      // 한꺼번에 나타나는" 문제의 원인이었다.
      this.renderPending = true;
      return;
    }
    this.renderPending = false;
    this.characterAssetObserver?.disconnect();

    // 읽던 위치 보존 — 바닥 따라가기 중이 아니면(위로 스크롤해 옛 대화를 읽는
    // 중이면) 재렌더 후 스크롤 위치를 복원한다. 자동 번역/삽화 완료 같은 외부
    // 갱신이 읽던 화면을 맨 아래로 끌어내리는 회귀 방지 (소설 뷰의 보던 위치
    // 보존 원칙과 동일).
    const savedScrollTop = this.followTail ? null : host.scrollTop;
    const bounds = savedScrollTop == null ? null : host.getBoundingClientRect();
    const readingRow = bounds && host.ownerDocument.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 8)
      ?.closest<HTMLElement>(".ggai-chat-msg");
    const readingTop = readingRow && host.contains(readingRow) ? readingRow.getBoundingClientRect().top : null;

    this.cancelStreamPaint();
    const helperEnabled = this.plugin.isExtensionEnabled("stella:helper-runtime");
    const target = host.ownerDocument.createElement("div");
    const order: (Element | string)[] = [];
    this.streamBubbleEl = null;
    this.messages = buildChatMessages(this.session);
    // Compare presentation inputs before creating DOM. Never move a live row into the draft.
    const display = this.messages.map((msg, index) => this.bubbleDisplayText(msg, index));
    const context = JSON.stringify([this.sessionFile, this.session.meta.id, this.session.meta.rootId,
      helperEnabled, this.plugin.isExtensionEnabled("stella:card-display"),
      this.plugin.isExtensionEnabled("stella:character-assets"), this.characterAssetFolders,
      this.personaThumbPath, this.scenarioThumbPath, this.displayMacroCtx.user, this.displayMacroCtx.char,
      this.isGroupChat(), this.translationViewActive, this.paraSelectMode, !!this.generation,
      this.plugin.phone.isPhoneInUse()]);
    const noteInputs = new Map<string, string[]>();
    for (const note of this.notes?.notes ?? []) {
      const values = noteInputs.get(note.nodeId) ?? [];
      values.push(JSON.stringify(note)); noteInputs.set(note.nodeId, values);
    }
    const keys = this.messages.map((msg, index) => `${index}:${msg.nodeId}`);
    const plan = planSessionRender(this.messageRenderState.get(host) ?? new Map<string, string>(),
      this.messages.map((msg, index) => ({ key: keys[index], value: JSON.stringify([
        context, msg.role, display[index], nodeSpeakerName(this.nodeMeta, msg.nodeId),
        isNodeHidden(this.nodeMeta, msg.nodeId), this.isGroupChat() ? this.speakerDisplayOf(msg.nodeId) : null,
        this.session!.nodes[msg.nodeId]?.attachments, this.illustrations?.nodes[msg.nodeId],
        noteInputs.get(msg.nodeId), this.editing?.index === index ? this.editing.target : null,
        this.generation?.nodeId === msg.nodeId ? this.generation.accumulatedText : null,
      ]) })));
    const existing = new Set(Array.from(host.children).map(row => (row as HTMLElement).dataset.renderKey));
    const reuse = new Set(keys.filter(key => !plan.changed.has(key) && existing.has(key)));

    if (this.messages.length === 0 && !this.generation) {
      target.createDiv({
        cls: "ggai-chat-empty",
        text: "메시지를 입력해 대화를 시작하세요.",
      });
      reconcileHelperRows(host, target, this.helperRowSignatures, this.helperBubbleSources);
      this.messageRenderState.set(host, plan.snapshot);
      this.helperRuntime.sweep();
      return;
    }

    host.toggleClass("is-para-select", this.paraSelectMode);

    // 날짜가 바뀌는 지점에만 구분선 — 현실 시각(노드 createdAt) 기준.
    let prevDayKey: string | null = null;
    this.messages.forEach((msg, index) => {
      const ts = this.session?.nodes[msg.nodeId]?.createdAt;
      if (ts) {
        const key = dayKeyOf(ts);
        if (key !== prevDayKey) {
          const label = formatDateDivider(ts);
          const dividerKey = `date:${keys[index]}:${key}:${label}`;
          if (existing.has(dividerKey)) order.push(dividerKey);
          else {
            const divider = target.createDiv({ cls: "ggai-chat-date-divider" });
            divider.dataset.renderKey = dividerKey;
            divider.createSpan({ cls: "ggai-chat-date-label", text: label });
            order.push(divider);
          }
          prevDayKey = key;
        }
      }

      if (reuse.has(keys[index])) {
        order.push(keys[index]);
        // Streaming nodes are painted separately; recover their live target after reconciliation.
        return;
      }
      const row = target.createDiv({
        cls: `ggai-chat-msg ${msg.role === "user" ? "is-user" : "is-assistant"}`,
      });
      row.dataset.nodeId = msg.nodeId;
      row.dataset.renderKey = keys[index];
      order.push(row);

      // 발화자 표시 재료. 우선순위:
      //  ① 익명 발화자 이름표 (`/sendas name=` 이 멤버가 아닌 이름을 준 경우) —
      //     그룹이 아니어도 그 이름 그대로 뜬다(예전엔 이름이 버려져 캐릭터 본인의
      //     말풍선으로 보였다). 아바타는 이니셜.
      //  ② 그룹 챗의 발화자 멤버 (G2)
      //  ③ 시나리오(호스트)
      const groupChat = this.isGroupChat();
      const anonName =
        msg.role === "assistant"
          ? nodeSpeakerName(this.nodeMeta, msg.nodeId)
          : null;
      const speaker =
        msg.role === "assistant" && groupChat && !anonName
          ? this.speakerDisplayOf(msg.nodeId)
          : null;
      const hidden = isNodeHidden(this.nodeMeta, msg.nodeId);
      row.toggleClass("is-nosend", hidden);

      // 아바타 — AI 는 발화자(시나리오) 표지, 유저는 페르소나 썸네일 (말풍선 옆).
      const avatar = row.createDiv({ cls: "ggai-chat-avatar" });
      if (anonName) {
        avatar
          .createDiv({ cls: "ggai-chat-avatar-initial" })
          .setText([...anonName][0] ?? "?");
      } else {
        renderThumb(
          this.app,
          avatar,
          msg.role === "user"
            ? this.personaThumbPath
            : speaker?.thumbPath ?? this.scenarioThumbPath,
          msg.role === "user"
            ? this.displayMacroCtx.user ?? "User"
            : speaker?.name ?? this.displayMacroCtx.char ?? "AI",
          msg.role === "user" ? "user" : "book-open"
        );
      }

      const stack = row.createDiv({ cls: "ggai-chat-stack" });
      // 이름 라벨 — AI = 발화자(시나리오) 이름, 유저 = 페르소나 이름.
      const nameEl = stack.createDiv({
        cls: "ggai-chat-name",
        text:
          msg.role === "user"
            ? this.displayMacroCtx.user ?? "User"
            : anonName ?? speaker?.name ?? this.displayMacroCtx.char ?? "AI",
      });
      if (anonName) nameEl.addClass("is-anon-speaker");
      else if (speaker) nameEl.addClass(`is-speaker-${speaker.colorIndex % 6}`);
      // 아바타·이름줄 꾹/우클릭 = 같은 메시지 메뉴 (글자가 없는 자리라 OS 선택과
      // 겹치지 않는다 — 말풍선이 글자로 꽉 차 있어도 메뉴를 부를 곳이 있다).
      for (const handle of [avatar, nameEl]) {
        this.pressMenu.attachContextMenu(
          handle,
          (e) => this.openMessageMenu(index, e.clientX, e.clientY),
          (x, y) => this.openMessageMenu(index, x, y)
        );
      }
      // AI 에 안 가는 메시지 표시 — ST 의 "눈감기기"와 같은 자리.
      if (hidden) {
        const mark = nameEl.createSpan({ cls: "ggai-chat-nosend-mark" });
        setIcon(mark, "eye-off");
        mark.setAttr("aria-label", "AI 에게 보내지 않음");
      }
      if (msg.role === "user") this.renderMessageAttachments(stack, msg.nodeId);
      const bubble = stack.createDiv({ cls: "ggai-chat-bubble" });
      bubble.dataset.index = String(index);
      // 말풍선 우클릭(모바일: 꾹) = 메시지 메뉴. 끝 메시지가 아니어도 지울 수 있다.
      // 모바일에서 글자 위 꾹은 OS 몫 — 단어 선택 → 사전(조회)/웹 검색이 살아야
      // 한다. 그래서 메뉴는 여백·아바타·이름줄에서 부른다(아래).
      this.pressMenu.attachContextMenu(
        bubble,
        (e) => this.openMessageMenu(index, e.clientX, e.clientY),
        (x, y) => this.openMessageMenu(index, x, y),
        { yieldToTextSelection: true }
      );

      const generatingThis =
        this.generation != null && this.generation.nodeId === msg.nodeId;
      if (generatingThis) {
        bubble.setText(this.generation?.accumulatedText ?? "");
        this.streamBubbleEl = bubble;
        row.addClass("is-generating");
      } else {
        if (this.translationViewActive) row.addClass("is-translated");
        if (this.editing?.index === index) {
          // 수정 중인 메시지 하나만 편집칸이 된다 — 내용은 꾸미지 않은 원문.
          this.openBubbleEditor(bubble, index, this.editing.target);
        } else {
          // 표시 = 매크로 적용본에 표기(기울임/대사/문단) 반영. 읽기 상태라
          // 말풍선을 눌러도 편집이 열리지 않는다 — 편집은 수정 버튼 몫.
          this.setBubbleDisplay(bubble, display[index]);
        }
      }
      // 수정 버튼 — 이름줄 끝. 생성 중이거나 문단 선택 모드에서는 안 그린다.
      if (!this.generation && !this.preparing && !this.sending && !this.paraSelectMode) {
        this.renderMessageEditButtons(nameEl, index);
      }
      // 되돌리기 띠는 표시 텍스트를 채운 **뒤에** 얹는다 — setBubbleDisplay 가
      // 말풍선 안을 다시 그리므로 먼저 붙이면 그때 날아간다.
      if (this.paraSelectMode) this.renderRewindBar(bubble, msg.nodeId);

      // AI 말풍선 밑 삽화 캐러셀 (노드 기준 illustrations.json 그대로).
      if (msg.role === "assistant" && !generatingThis) {
        this.renderBubbleIllustrations(stack, msg.nodeId);
      }
      // 말풍선 밑 노트(QR /comment) — 노드 기준, 같은 노드에 여러 개.
      // Pooled notes are attached only after reconciliation; moving them into a draft
      // could steal a widget from a live row which the reconciler subsequently retains.
    });

    // 생성 중인데 노드 텍스트가 아직 비어 메시지로 안 잡히면 자리 말풍선을 만든다
    // (첫 델타부터 바로 보이게).
    if (this.generation && !this.streamBubbleEl && !this.messages.some(msg => msg.nodeId === this.generation?.nodeId)) {
      const row = target.createDiv({ cls: "ggai-chat-msg is-assistant is-generating" });
      order.push(row);
      row.dataset.nodeId = this.generation.nodeId;
      // 그룹 챗 — 누가 말하는 중인지 아바타+이름 라벨을 먼저 보여준다.
      if (this.isGroupChat()) {
        const speaker = this.speakerDisplayOf(this.generation.nodeId);
        const avatar = row.createDiv({ cls: "ggai-chat-avatar" });
        renderThumb(this.app, avatar, speaker.thumbPath, speaker.name, "book-open");
        const stack = row.createDiv({ cls: "ggai-chat-stack" });
        stack
          .createDiv({ cls: "ggai-chat-name", text: speaker.name })
          .addClass(`is-speaker-${speaker.colorIndex % 6}`);
        const bubble = stack.createDiv({ cls: "ggai-chat-bubble" });
        bubble.setText(this.generation.accumulatedText);
        this.streamBubbleEl = bubble;
      } else {
        const bubble = row.createDiv({ cls: "ggai-chat-bubble" });
        bubble.setText(this.generation.accumulatedText);
        this.streamBubbleEl = bubble;
      }
    }

    // 마지막 메시지 컨트롤 — 스와이프(형제 이동) + 재생성.
    if (!this.generation) {
      const controls = host.ownerDocument.createElement("div");
      this.renderTailControls(controls); order.push(...Array.from(controls.children));
    }
    reconcileHelperRows(host, order, this.helperRowSignatures, this.helperBubbleSources, helperEnabled && !this.translationViewActive);
    for (const row of Array.from(host.children) as HTMLElement[]) {
      const nodeId = row.dataset.nodeId;
      if (!nodeId || reuse.has(row.dataset.renderKey ?? "") || this.generation?.nodeId === nodeId) continue;
      const stack = row.querySelector<HTMLElement>(".ggai-chat-stack");
      if (stack) this.renderBubbleNotes(stack, nodeId);
    }
    this.messageRenderState.set(host, plan.snapshot);
    if (this.generation) this.streamBubbleEl = host.querySelector<HTMLElement>(".is-generating .ggai-chat-bubble");
    if (helperEnabled) {
      const snapshot = this.helperMessages();
      host.querySelectorAll<HTMLElement>(".ggai-chat-bubble[data-index]").forEach(bubble => {
        const index = Number(bubble.dataset.index);
        const message = this.messages[index];
        if (message && this.generation?.nodeId !== message.nodeId) this.mountHelperBubble(bubble, display[index], snapshot);
      });
    }
    this.helperRuntime.sweep();
    if (this.plugin.isExtensionEnabled("stella:character-assets")) this.observeCharacterAssetSlots(host);
    // 되돌리기 지점을 고른 상태로 재렌더가 돌면(외부 변경 등) 흐림 표시를 다시 입힌다.
    if (this.rewindTargetId) this.applyRewindDim();
    this.updateToolbar();
    // 끝으로 보낼 때도 상한(생성 중인 답변의 첫 줄)을 넘기지 않는 따라가기 경로를 쓴다.
    if (savedScrollTop == null) this.scrollTailIfFollowing();
    else this.restoreScrollTop(host, readingTop != null && readingRow?.parentElement === host
      ? Math.max(0, host.scrollTop + readingRow.getBoundingClientRect().top - readingTop) : savedScrollTop);
  }

  /** 사용자 말풍선 위 첨부 이미지. 세션 assets 참조만 읽고 본문 DOM에는 넣지 않는다. */
  private renderMessageAttachments(stack: HTMLElement, nodeId: string): void {
    if (!this.session || !this.sessionFile) return;
    const attachments = nodeImageAttachments(this.session, nodeId);
    if (!attachments.length) return;
    const items = attachments.flatMap((attachment) => {
      const src = this.store.getSessionAssetResource(this.sessionFile!, attachment.path);
      return src ? [{ src, caption: attachment.caption }] : [];
    });
    if (!items.length) return;
    stack.appendChild(createSessionImageWidget(items));
  }

  /**
   * 재렌더 후 스크롤 복원. 화면이 숨어 있거나(백그라운드 탭) 아직 높이가 안 잡힌
   * 순간에는 대입 자체가 무효라 맨 위에 방치되므로, 값이 실제로 들어갈 때까지
   * 몇 프레임 재시도한다 (회귀금지: 복원 실패의 폴백은 맨 위 금지).
   */
  private restoreScrollTop(host: HTMLElement, top: number): void {
    if (top <= 0) return;
    let tries = 0;
    const apply = () => {
      host.scrollTop = top;
      // 값이 들어갔으면 끝. 0 그대로면 아직 높이가 없다는 뜻 — 다음 프레임에 다시.
      if (host.scrollTop > 0) return;
      if (++tries < 5) window.requestAnimationFrame(apply);
    };
    apply();
  }

  /**
   * 이 메시지 바로 앞 문단의 원문 — 문단 키(내용 + 앞 문단)의 씨앗.
   *
   * 챗은 본문을 말풍선 단위로 토큰화하는데, 번역 대상은 평탄화 본문 전체 기준으로
   * 잡힌다. 앞 메시지의 마지막 문단을 이어 넘겨야 두 경로의 키가 같아진다 —
   * 어긋나면 번역이 다 되고도 화면에 안 나온다(조용한 실패).
   */
  private prevTailOf(index: number): string {
    for (let i = index - 1; i >= 0; i--) {
      const msg = this.messages[i];
      if (!msg) continue;
      const tail = lastParagraphSource(this.displayTextOf(msg));
      if (tail) return tail;
    }
    return "";
  }

  /** 번역 보기 텍스트 — 문단 토큰의 번역 슬롯 치환 (미번역 문단은 원문 유지). */
  private translatedTextOf(text: string, prevSource: string): string {
    const tr = this.translations;
    if (!tr) return text;
    return projectTranslationDocument(tokenizeParagraphs(text, prevSource), tr).text;
  }

  /** notes.json 교체 — 없어진 노트의 위젯은 풀에서 버린다(세션 전환 포함). */
  private setNotes(notes: SessionNotes | null): void {
    this.notes = notes;
    const alive = new Set((notes?.notes ?? []).map((n) => n.id));
    for (const id of [...this.noteWidgetPool.keys()]) {
      if (!alive.has(id)) this.noteWidgetPool.delete(id);
    }
  }

  /** AI 말풍선 밑 삽화 캐러셀 — variant 가 있을 때만. */
  /** 말풍선 밑 노트(QR `/comment`) — 노드 귀속, 접이식 위젯(소설 뷰와 같은 위젯). */
  private renderBubbleNotes(stack: HTMLElement, nodeId: string): void {
    if (!this.sessionFile) return;
    const notes = this.notes ? notesOfNode(this.notes, nodeId) : [];
    const alive = new Set(notes.map(note => note.id));
    for (const el of Array.from(stack.querySelectorAll<HTMLElement>(".ggai-note-block"))) {
      if (!alive.has(el.dataset.noteId ?? "")) el.remove();
    }
    for (const note of notes) {
      // 풀에서 꺼내 다시 꽂는다 — 새로 만들면 펼쳐 둔 노트가 재렌더마다 도로 접힌다.
      let el = this.noteWidgetPool.get(note.id);
      if (!el) {
        el = createNoteWidgetEl(note, {
          onDelete: (n) => {
            const file = this.sessionFile;
            if (file) void this.store.deleteSessionNote(file, n.id);
          },
        });
        this.noteWidgetPool.set(note.id, el);
      }
      // External edits may keep the same note ID. Refresh content without resetting open state.
      if (el.parentElement !== stack) stack.appendChild(el);
      updateNoteWidgetEl(el, note);
    }
    let ref: ChildNode | null = null;
    for (const note of [...notes].reverse()) {
      const el = this.noteWidgetPool.get(note.id)!;
      if (el.nextSibling !== ref) stack.insertBefore(el, ref);
      ref = el;
    }
  }

  private renderBubbleIllustrations(stack: HTMLElement, nodeId: string): void {
    const ill = this.illustrations;
    if (!ill || !this.sessionFile) return;
    if (listIllustrationVariants(ill, nodeId).length === 0) return;
    const carEl = stack.createDiv({ cls: "ggai-chat-illus" });
    new IllustrationCarousel(carEl, {
      resolveSrc: (v) => this.resolveIllustrationSrc(v),
      getVariants: () =>
        this.illustrations ? listIllustrationVariants(this.illustrations, nodeId) : [],
      getActiveId: () =>
        this.illustrations
          ? getActiveIllustration(this.illustrations, nodeId)?.id ?? null
          : null,
      onSelect: (variantId) => void this.selectIllustrationVariant(nodeId, variantId),
      onRegen: () => this.openIllustrationRegen(nodeId),
      isBusy: () => this.illustrating,
      isFavorite: (v) => !!v.favorite,
      onToggleFavorite: (variantId) =>
        this.toggleIllustrationFavorite(nodeId, variantId),
      onDelete: (variantId) => void this.deleteIllustration(nodeId, variantId),
      ...(this.plugin.phone.isPhoneInUse()
        ? {
            onShare: (v: IllustrationVariant) =>
              shareGalleryImageToNetwork(
                this.plugin,
                `${this.sessionFile?.slice(0, -"/session.json".length) ?? ""}/${v.path}`,
                illustrationCaption(v.prompt)
              ),
          }
        : {}),
    });
  }

  private resolveIllustrationSrc(v: IllustrationVariant): string | null {
    return this.sessionFile ? this.store.getSessionAssetResource(this.sessionFile, v.path) : null;
  }

  private async selectIllustrationVariant(
    nodeId: string,
    variantId: string
  ): Promise<void> {
    if (!this.sessionFile || !this.illustrations) return;
    if (!setActiveIllustrationVariant(this.illustrations, nodeId, variantId)) return;
    await this.store.saveSessionIllustrations(this.sessionFile, this.illustrations, {
      origin: this.storeOrigin,
    });
  }

  private toggleIllustrationFavorite(nodeId: string, variantId: string): boolean {
    if (!this.sessionFile || !this.illustrations) return false;
    const next = toggleIllustrationFavorite(this.illustrations, nodeId, variantId);
    void this.store.saveSessionIllustrations(this.sessionFile, this.illustrations, {
      origin: this.storeOrigin,
    });
    return next;
  }

  private openIllustrationRegen(nodeId: string): void {
    const active = this.illustrations
      ? getActiveIllustration(this.illustrations, nodeId)
      : null;
    new IllustrationRegenModal(this.app, {
      prompt: active?.prompt ?? "",
      negativePrompt: active?.negativePrompt ?? "",
      onSubmit: (prompt, negativePrompt) =>
        void this.runIllustrationRegen(nodeId, prompt, negativePrompt),
    }).open();
  }

  private async runIllustrationRegen(
    nodeId: string,
    prompt: string,
    negativePrompt: string
  ): Promise<void> {
    if (!this.sessionFile || this.illustrating) return;
    this.illustrating = true;
    this.updateToolbar();
    try {
      const result = await this.plugin.illustration.regenWithPrompt(
        this.sessionFile,
        nodeId,
        { prompt, negativePrompt }
      );
      if (!result.ok) {
        new Notice("삽화 생성 실패: " + (result.errors[0] ?? "알 수 없는 오류"));
      }
    } finally {
      this.illustrating = false;
      this.updateToolbar();
    }
  }

  // ── 하단 막대 윗줄·아랫줄 버튼 ────────────────────────────────────

  /** 윗줄 양옆 — 왼쪽 되돌리기·다시·끝으로, 오른쪽 발화자(그룹 챗만)·세션 메뉴. */
  private renderToolbar(): void {
    const left = this.barLeftEl;
    const right = this.barRightEl;
    if (!left || !right || !this.session) return;
    left.empty();
    right.empty();

    const mkIconBtn = (
      parent: HTMLElement,
      icon: string,
      label: string,
      onClick: () => void
    ): HTMLButtonElement => {
      const btn = parent.createEl("button", { cls: "ggai-btn ggai-icon-btn" });
      setIcon(btn, icon);
      btn.setAttr("aria-label", label);
      btn.setAttr("data-tooltip-position", "top");
      btn.addEventListener("click", () => onClick());
      return btn;
    };

    this.undoBtn = mkIconBtn(left, "rewind", "Undo (마지막 메시지 접기)", () =>
      void this.handleUndo()
    );
    this.redoBtn = mkIconBtn(left, "fast-forward", "Redo", () =>
      void this.handleRedo()
    );
    this.jumpEndBtn = mkIconBtn(left, "skip-forward", "끝으로", () =>
      void this.handleJumpEnd()
    );

    // 그룹 챗 — 발화자 선택 (자동 / 멤버 지목). 일반 세션에선 숨김(플레이 중
    // 초대로 그룹이 되는 순간 바로 보이도록 항상 만들어 두고 is-hidden 으로 토글).
    this.speakerBtn = right.createEl("button", {
      cls: "ggai-btn ggai-icon-btn ggai-chat-speaker-btn",
    });
    this.speakerBtn.setAttr("data-tooltip-position", "top");
    // 클릭 = 멤버 목록 (이름 좌클릭 지목 / 우클릭·꾹 = 그 캐릭터 메뉴).
    this.speakerBtn.addEventListener("click", (e) =>
      this.openSpeakerMenu({ x: e.clientX, y: e.clientY })
    );
    this.speakerBtn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.openSpeakerMenu({ x: e.clientX, y: e.clientY });
    });
    this.updateSpeakerBtn();
    // 세션 메뉴 — 사이드바 우클릭과 같은 항목(그룹 채팅 관리·제목·복제·선채팅…)을
    // 세션창 안에서 바로. 목록 구성은 session-menu.ts 한 곳에서만 관리한다.
    // 보기 스타일도 이 메뉴 안에 있다(팝오버는 이 버튼 위에 뜬다).
    const menuBtn = right.createEl("button", {
      cls: "ggai-btn ggai-icon-btn",
    });
    setIcon(menuBtn, "more-vertical");
    menuBtn.setAttr("aria-label", "세션 메뉴");
    menuBtn.setAttr("data-tooltip-position", "top");
    menuBtn.addEventListener("click", (e) => {
      if (!this.sessionFile || !this.session) return;
      buildSessionMenu(
        this.plugin,
        sessionListItemOf(this.sessionFile, this.session),
        {
          omitOpen: true,
          onViewStyle: () => this.toggleViewStylePopover(menuBtn),
        }
      ).showAtMouseEvent(e);
    });

    this.updateToolbar();
  }

  /**
   * 아랫줄에 놓을 수 있는 버튼 — 이 화면에서 지금 쓸 수 있는 것만.
   * 번역·삽화는 해당 확장이 꺼지면 목록에서 빠져 줄에서 사라지고, 켜면 원래 자리로 돌아온다.
   */
  private barButtons(): BarButtonSpec[] {
    const out: BarButtonSpec[] = [];
    if (this.plugin.isExtensionEnabled("stella:translation")) {
      out.push({
        id: BAR_TRANSLATE,
        icon: "languages",
        label: "번역",
        cls: "ggai-media-trigger-btn",
        onTap: () => void this.handleTranslateTap(),
        onLongPress: () => void this.handleAutoTranslateToggle(),
        sync: (btn) => {
          const t = this.session?.meta.translation;
          btn.disabled =
            this.generation != null || this.translating || !this.session;
          btn.toggleClass("is-auto-on", t?.auto === true);
          btn.toggleClass("is-busy", this.translating);
          btn.setAttr(
            "aria-label",
            "번역 — 입력창에 글이 있으면 입력창 번역 (꾹: 자동 번역 on/off)"
          );
        },
      });
    }
    if (this.plugin.isExtensionEnabled("stella:illustration")) {
      out.push({
        id: BAR_ILLUSTRATE,
        icon: "image",
        label: "삽화",
        cls: "ggai-media-trigger-btn",
        onTap: () => void this.handleIllustrateTap(),
        onLongPress: () => void this.handleAutoIllustrateToggle(),
        sync: (btn) => {
          const i = this.session?.meta.illustration;
          btn.disabled =
            this.generation != null || this.illustrating || !this.session;
          btn.toggleClass("is-auto-on", i?.auto === true);
          btn.toggleClass("is-busy", this.illustrating);
          btn.setAttr("aria-label", "삽화 (꾹: 자동 삽화 on/off)");
        },
      });
    }
    out.push({
      id: BAR_PARA_REGEN,
      icon: "wand-2",
      label: "문단 재생성",
      cls: "ggai-media-trigger-btn",
      onTap: () => this.toggleParaSelectMode(),
      sync: (btn) => {
        btn.disabled = this.generation != null;
        btn.toggleClass("is-select-on", this.paraSelectMode);
        btn.setAttr(
          "aria-label",
          "문단 재생성 — 켠 뒤 말풍선(또는 입력창)을 탭해 대상 선택"
        );
      },
    });
    out.push({
      id: BAR_SAVE,
      icon: "save",
      label: "이 지점 저장",
      onTap: () => void this.toggleNodeFavorite(),
      sync: (btn) => {
        const cur = this.session?.nodes[this.session.meta.activeLeafId];
        btn.toggleClass("is-active", cur?.favorite === true);
        btn.setAttr("aria-label", "세이브 (노드 즐겨찾기)");
      },
    });
    out.push(authorNoteBarButton(this.plugin, () => this.sessionFile));
    // 선채팅 — 탭: 이 세션 온오프 / 꾹: 실시간 채팅(시간 인지) 온오프. 챗 전용.
    if (this.plugin.isExtensionEnabled("stella:proactive")) out.push({
      id: BAR_PROACTIVE,
      icon: "bell",
      label: "선채팅",
      cls: "ggai-media-trigger-btn",
      onTap: () => void this.toggleProactive(),
      onLongPress: () => void this.toggleProactiveRealtime(),
      sync: (btn) => {
        const pa = this.session?.meta.proactive;
        btn.toggleClass("is-active", pa?.enabled === true);
        btn.toggleClass("is-auto-on", pa?.realtime === true);
        btn.setAttr(
          "aria-label",
          "선채팅 on/off — 캐릭터가 먼저 말 걸기 (꾹: 실시간 채팅 on/off)"
        );
      },
    });
    out.push(...extensionBarButtons(this.plugin, () => this.sessionFile));
    return out;
  }

  /** 막대 상태 갱신 — 비활성/토글 표시 (소설 updateToolbar 대응). */
  private updateToolbar(): void {
    if (!this.session) return;
    const cur = this.session.nodes[this.session.meta.activeLeafId];
    if (!cur) return;
    const generating = this.generation != null;

    if (this.undoBtn) this.undoBtn.disabled = generating || cur.parent == null;
    const hasRedoTarget =
      this.redoStack.length > 0 || getChildren(this.session, cur.id).length > 0;
    if (this.redoBtn) this.redoBtn.disabled = generating || !hasRedoTarget;
    const hasDeeper =
      getDeepestLatestDescendant(this.session, cur.id)?.id !== cur.id;
    if (this.jumpEndBtn) this.jumpEndBtn.disabled = generating || !hasDeeper;

    // 아랫줄(번역·삽화·문단 재생성·저장·선채팅…)의 비활성·켜짐 표시·툴팁.
    this.bottomBar?.sync();

    // 상단 버튼 줄 — 세션 설정·확장 켜짐에 따라 보임이 바뀐다 (소설과 같은 자리에서 갱신).
    this.updateViewToggleBtn();
  }

  /** undo — 활성 리프를 부모로 (마지막 메시지/편집 접기). redo 스택에 쌓는다. */
  private async handleUndo(): Promise<void> {
    if (!this.session || this.isGenerating()) return;
    this.cancelAutoChain();
    await this.flushPendingEdits();
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "undo",
    });
    if (!result.ok) return;
    await this.persistSession("Undo 저장 실패");
    this.followTail = true; // 결과(접힌 꼬리)가 보이게
    this.renderMessages();
  }

  /** redo — undo 스택 우선, 없으면 최근 자식으로 전진. */
  private async handleRedo(): Promise<void> {
    if (!this.session || this.isGenerating()) return;
    this.cancelAutoChain();
    await this.flushPendingEdits();
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "redo",
    });
    if (!result.ok) return;
    await this.persistSession("Redo 저장 실패");
    this.followTail = true;
    this.renderMessages();
  }

  /** 끝으로 — 현재 리프에서 가장 깊은 최신 후손으로. */
  private async handleJumpEnd(): Promise<void> {
    if (!this.session || this.isGenerating()) return;
    this.cancelAutoChain();
    await this.flushPendingEdits();
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "end",
    });
    if (!result.ok) return;
    await this.persistSession("이동 저장 실패");
    this.followTail = true;
    this.renderMessages();
  }

  /** ◀ ▶ — 활성 리프의 형제 분기 이동 (스와이프와 동일). */
  /** 꾹 — 자동 번역 on/off (소설과 같은 낙관적 갱신). */
  private async handleAutoTranslateToggle(): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    const current = this.session.meta.translation ?? {};
    if (!isTranslationActive(this.plugin)) return;
    const translation = { ...current, auto: current.auto !== true };
    this.store.patchSessionControls(this.session, { translation });
    this.updateToolbar();
    new Notice(translation.auto ? "자동 번역 켜짐" : "자동 번역 꺼짐");
    await this.plugin.patchActiveSettings({ translation }, this.sessionFile, {
      origin: this.storeOrigin,
    });
  }

  /** 탭 — 이 세션의 선채팅(캐릭터 선발화) on/off. */
  private async toggleProactive(): Promise<void> {
    if (!this.plugin.isExtensionEnabled("stella:proactive")) return;
    if (!this.session) return;
    const next = this.session.meta.proactive?.enabled !== true;
    this.store.patchSessionControls(this.session, { proactive: {
      ...(this.session.meta.proactive ?? {}),
      enabled: next,
    } });
    this.updateToolbar();
    new Notice(
      next
        ? "선채팅 켜짐 — 이 세션의 캐릭터가 먼저 말을 걸 수 있습니다."
        : "선채팅 꺼짐"
    );
    await this.persistSession("선채팅 설정 저장 실패");
  }

  /** 꾹 — 실시간 채팅 on/off (선채팅에 현재 시간·경과 반영). */
  private async toggleProactiveRealtime(): Promise<void> {
    if (!this.plugin.isExtensionEnabled("stella:proactive")) return;
    if (!this.session) return;
    const next = this.session.meta.proactive?.realtime !== true;
    this.store.patchSessionControls(this.session, { proactive: {
      ...(this.session.meta.proactive ?? {}),
      realtime: next,
    } });
    this.updateToolbar();
    new Notice(
      next
        ? "실시간 채팅 켜짐 — 선채팅이 현재 시간과 지난 시간을 인지합니다."
        : "실시간 채팅 꺼짐"
    );
    await this.persistSession("선채팅 설정 저장 실패");
  }

  /** 꾹 — 자동 삽화 on/off. */
  private async handleAutoIllustrateToggle(): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    const current = this.session.meta.illustration ?? {};
    if (!isIllustrationActive(this.plugin)) return;
    const illustration = { ...current, auto: current.auto !== true };
    this.store.patchSessionControls(this.session, { illustration });
    this.updateToolbar();
    new Notice(illustration.auto ? "자동 삽화 켜짐" : "자동 삽화 꺼짐");
    await this.plugin.patchActiveSettings({ illustration }, this.sessionFile, {
      origin: this.storeOrigin,
    });
  }

  // ── 문단 재생성 선택 모드 ────────────────────────────────────────

  private toggleParaSelectMode(): void {
    if (this.paraSelectMode) {
      this.exitParaSelectMode();
      return;
    }
    if (!this.session || this.generation) return;
    void this.flushPendingEdits().then(() => {
      this.paraSelectMode = true;
      this.renderMessages(); // updateToolbar 가 is-select-on 표시를 겸한다
      new Notice(
        "말풍선을 탭하면 다시 씁니다. 왼쪽 띠를 누르면 그 지점으로 돌아갑니다."
      );
    });
  }

  private exitParaSelectMode(): void {
    if (!this.paraSelectMode) return;
    this.paraSelectMode = false;
    this.clearRewindSelection();
    this.renderMessages();
  }

  // ── 되돌리기 띠 (선택 모드에서만 뜨는 편의 UI) ──────────────────

  /**
   * 말풍선 왼쪽 모서리에 얹는 띠 — 메시지 1개 = 생성 턴 1개라 그 메시지의 노드가
   * 곧 착지점이다(`buildChatMessages` 의 nodeId 는 나중에 편집해도 원래 노드를 유지).
   * 말풍선 안여백 위에 겹쳐 그리므로 줄바꿈·스크롤이 밀리지 않는다.
   */
  private renderRewindBar(bubble: HTMLElement, nodeId: string): void {
    const bar = bubble.createDiv({ cls: "ggai-rewind-bar" });
    bar.dataset.rewindNode = nodeId;
    const current = nodeId === this.session?.meta.activeLeafId;
    if (current) bar.addClass("is-current");
    if (this.rewindTargetId === nodeId) bar.addClass("is-picked");
    bar.setAttr("aria-label", current ? "지금 지점" : "이 지점으로 돌아가기");
  }

  /**
   * 띠를 누른 순간 — 바로 옮기지 않고 빠질 메시지를 흐리게 + 확인 바를 띄운다.
   * 다른 띠를 누르면 지점만 바뀐다(모바일 오탭 방지).
   */
  private selectRewindTarget(nodeId: string): void {
    if (!this.session) return;
    if (nodeId === this.session.meta.activeLeafId) {
      new Notice("지금 보고 있는 지점입니다.");
      return;
    }
    if (!this.session.nodes[nodeId]) return;

    this.rewindTargetId = nodeId;
    const host = this.messagesEl;
    if (host) {
      for (const el of Array.from(
        host.querySelectorAll<HTMLElement>(".ggai-rewind-bar")
      )) {
        el.toggleClass("is-picked", el.dataset.rewindNode === nodeId);
      }
    }
    this.applyRewindDim();

    // 돌아간 뒤 본문과 지금 본문의 공통 앞부분 뒤 = 현재 줄기에서 빠지는 분량.
    const nextText = this.store.getSessionText(this.session, nodeId);
    const nowText = this.store.getSessionText(this.session);
    const max = Math.min(nextText.length, nowText.length);
    let cut = 0;
    while (cut < max && nextText[cut] === nowText[cut]) cut++;
    this.showRewindConfirm(nowText.length - cut);
  }

  /** 되돌리면 현재 줄기에서 빠질 메시지(고른 지점 뒤)를 흐리게. */
  private applyRewindDim(): void {
    const host = this.messagesEl;
    const targetId = this.rewindTargetId;
    if (!host || !targetId) return;
    let past = false;
    for (const row of Array.from(
      host.querySelectorAll<HTMLElement>(".ggai-chat-msg")
    )) {
      row.toggleClass("is-rewind-cut", past);
      if (row.dataset.nodeId === targetId) past = true;
    }
  }

  private showRewindConfirm(removed: number): void {
    this.rewindConfirmEl?.remove();
    const bar = this.contentEl.createDiv({ cls: "ggai-rewind-confirm" });
    if (this.inputBarEl) this.contentEl.insertBefore(bar, this.inputBarEl);
    this.rewindConfirmEl = bar;

    bar.createEl("span", {
      cls: "ggai-rewind-confirm-text",
      text:
        removed > 0
          ? `이 지점으로 돌아갑니다 · 뒤 ${removed.toLocaleString()}자는 가지에 남아요`
          : "이 지점으로 돌아갑니다",
    });
    const cancel = bar.createEl("button", { text: "취소" });
    cancel.addEventListener("click", () => {
      this.clearRewindSelection();
    });
    const ok = bar.createEl("button", { cls: "mod-cta", text: "돌아가기" });
    ok.addEventListener("click", () => void this.confirmRewind());
  }

  private clearRewindSelection(): void {
    this.rewindTargetId = null;
    this.rewindConfirmEl?.remove();
    this.rewindConfirmEl = null;
    const host = this.messagesEl;
    if (!host) return;
    for (const row of Array.from(
      host.querySelectorAll<HTMLElement>(".ggai-chat-msg.is-rewind-cut")
    )) {
      row.removeClass("is-rewind-cut");
    }
    for (const el of Array.from(
      host.querySelectorAll<HTMLElement>(".ggai-rewind-bar.is-picked")
    )) {
      el.removeClass("is-picked");
    }
  }

  /** 확정 — 메시지를 지우지 않고 activeLeaf 만 그 턴으로 옮긴다(뒤는 가지로 생존). */
  private async confirmRewind(): Promise<void> {
    const targetId = this.rewindTargetId;
    if (!this.session || !this.sessionFile || !targetId || this.isGenerating()) return;
    if (!this.session.nodes[targetId]) return;
    this.cancelAutoChain();
    await this.flushPendingEdits({ convert: false });
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "select", nodeId: targetId,
    });
    if (!result.ok) return;
    this.exitParaSelectMode();
    await this.persistSession("되돌리기 저장 실패");
    this.followTail = true; // 새 끝(고른 메시지)이 보이게
    this.renderMessages();
  }

  /**
   * 말풍선 클릭 → 본문 전체 기준 문단 인덱스.
   * 전역 인덱스 = 앞 메시지들의 문단 수 합 + 말풍선 안 클릭 문단 순번.
   *
   * 말풍선 표시는 <p>(빈 줄 경계) 안에 <br>(단일 줄바꿈)로
   * 그려지고, textContent 에는 그 경계가 남지 않는다 — 그래서 글자 오프셋 역산이
   * 아니라 **클릭한 <p> 블록 + 그 안의 줄(<br>) 순번**을 직접 센다. 재생성 문단
   * 단위(tokenizeParagraphs = 줄 단위)와 1:1 로 맞는 계산이다.
   * (표시는 매크로 적용본이라 원문 문단 수로 클램프 — 드문 불일치 방어.)
   */
  private paragraphIndexFromBubbleClick(
    bubble: HTMLElement,
    e: MouseEvent
  ): number | null {
    const idx = Number(bubble.dataset.index);
    const msg = this.messages[idx];
    if (!msg) return null;
    const paraCount = (text: string): number =>
      tokenizeParagraphs(text).filter((t) => t.kind === "paragraph").length;

    let base = 0;
    for (let i = 0; i < idx; i++) base += paraCount(this.messages[i].text);
    const total = paraCount(msg.text);
    if (total <= 0) return null;

    let within = total - 1; // 폴백: 여백/경계 클릭은 마지막 문단
    const blocks = Array.from(
      bubble.querySelectorAll<HTMLElement>(":scope > p")
    );
    const clickedBlock =
      e.target instanceof HTMLElement ? e.target.closest("p") : null;
    if (blocks.length > 0 && clickedBlock instanceof HTMLElement) {
      const bIdx = blocks.indexOf(clickedBlock);
      if (bIdx >= 0) {
        let lines = 0;
        for (let i = 0; i < bIdx; i++) {
          lines += blocks[i].querySelectorAll("br").length + 1;
        }
        lines += lineIndexInBlock(clickedBlock, e);
        within = Math.min(lines, total - 1);
      }
    }
    return base + within;
  }

  /** 선택 모드에서 입력창을 탭 — 입력창 텍스트를 재생성 대상으로 모달 오픈. */
  private openInputRegen(): void {
    const ta = this.inputEl;
    if (!ta || !this.sessionFile) return;
    const baselineText = ta.value;
    const ranges = listParagraphRanges(baselineText);
    if (ranges.length === 0) return;
    new ParagraphRegenModal(this.plugin, {
      sessionFile: this.sessionFile,
      baselineText,
      anchorIndex: ranges.length - 1,
      onApply: async (from, to, expected, text) => {
        const input = this.inputEl;
        if (!input) return false;
        if (input.value.slice(from, to) !== expected) {
          new Notice("입력창 내용이 바뀌어 적용할 수 없습니다.");
          return false;
        }
        input.value = input.value.slice(0, from) + text + input.value.slice(to);
        this.autosizeInput();
        input.focus();
        return true;
      },
    }).open();
  }

  private async toggleNodeFavorite(): Promise<void> {
    if (!this.session) return;
    const cur = this.session.nodes[this.session.meta.activeLeafId];
    if (!cur) return;
    this.store.setSessionNodeFavorite(this.session, cur.id, !cur.favorite);
    await this.persistSession("노드 즐겨찾기 저장 실패");
    this.updateToolbar();
  }

  /** 번역 버튼 — 입력창에 글이 있으면 입력창 번역(전송 전 확인), 없으면 일괄 번역. */
  private async handleTranslateTap(): Promise<void> {
    if (!this.session || !this.sessionFile || this.translating) return;
    const inputText = this.inputEl?.value.trim() ?? "";
    this.translating = true;
    this.updateToolbar();
    try {
      if (inputText) {
        const r = await this.plugin.translation.translateText(
          this.sessionFile,
          inputText
        );
        if (!r.ok) {
          new Notice("입력 번역 실패: " + (r.error ?? "알 수 없는 오류"));
          return;
        }
        if (this.inputEl) {
          this.inputEl.value = r.text;
          this.inputDraft = r.text;
          this.autosizeInput();
          this.inputEl.focus();
        }
        return;
      }
      await this.flushPendingEdits();
      const flat = this.store.getSessionText(this.session);
      const translations = await this.store.getSessionTranslations(this.sessionFile);
      const targets = collectUntranslatedParagraphs(flat, translations);
      if (targets.length === 0) {
        new Notice("번역할 문단이 없습니다.");
        return;
      }
      const r = await this.plugin.translation.translateParagraphs(this.sessionFile, {
        hashes: targets.map((p) => p.hash),
      });
      if (!r.ok) {
        // 실패했으면 원문 보기를 유지한다 — 번역 안 된 화면으로 전환하지 않는다.
        new Notice("번역 실패: " + (r.errors[0] ?? "알 수 없는 오류"));
        return;
      }
      if (!this.translationViewActive) await this.setTranslationView(true);
    } finally {
      this.translating = false;
      this.updateToolbar();
    }
  }

  /**
   * 지금 보여 줄 보기 — 저장된 보기(displayMode)가 번역이어도 번역이 꺼져 있으면 원문이다.
   * 저장값은 건드리지 않아, 번역을 다시 켜면 보던 보기로 돌아온다.
   */
  private resolveTranslationView(): boolean {
    return (
      isTranslationActive(this.plugin) &&
      this.translations?.displayMode === "translation"
    );
  }

  /** 번역 확장을 켜고 껐을 때 보기를 맞춘다 (바뀐 게 없으면 아무것도 하지 않는다). */
  private async syncTranslationView(): Promise<void> {
    if (this.resolveTranslationView() === this.translationViewActive) return;
    try {
      // 열려 있던 수정칸은 보기 전환 버튼과 같이 확정하고 닫는다. 설정을 바꾼 것뿐이라 AI 는 부르지 않는다.
      await this.flushPendingEdits({ convert: false });
    } catch (err) {
      new Notice("번역 보기 전환 실패: " + (err instanceof Error ? err.message : String(err)));
      return;
    }
    if (this.closed) return;
    this.translationViewActive = this.resolveTranslationView();
    this.updateViewToggleBtn();
    this.renderMessages();
  }

  /** 원문↔번역 보기 토글 — displayMode 는 translations.json 에 세션별 영속. */
  private async setTranslationView(active: boolean): Promise<void> {
    if (!this.sessionFile) return;
    await this.flushPendingEdits();
    try {
      // 뷰가 쥔 사본이 아니라 store 의 현재 문서로 명령한다 — 외부 변경으로 캐시가 교체된
      // 직후에도 전환이 조용히 실패하지 않는다.
      const translations = await this.store.getSessionTranslations(this.sessionFile);
      this.store.requireTranslationCommand(this.sessionFile, translations, { operations: [{ type: "display", mode: active ? "translation" : "source" }] });
      this.translations = translations;
      this.translationViewActive = this.resolveTranslationView();
      await this.store.saveSessionTranslations(this.sessionFile, translations, {
        origin: this.storeOrigin,
      });
    } catch (err) {
      new Notice("번역 보기 전환 실패: " + (err instanceof Error ? err.message : String(err)));
      return;
    }
    this.updateViewToggleBtn();
    this.renderMessages();
  }

  /** 삽화 버튼 — 마지막 AI 메시지에 삽화 생성. */
  private async handleIllustrateTap(): Promise<void> {
    if (!this.session || !this.sessionFile || this.illustrating) return;
    const nodeId = this.lastAssistantNodeId();
    if (!nodeId) {
      new Notice("삽화를 붙일 AI 메시지가 없습니다.");
      return;
    }
    this.illustrating = true;
    this.updateToolbar();
    try {
      const r = await this.plugin.illustration.generateForNode(
        this.sessionFile,
        nodeId
      );
      if (!r.ok) new Notice("삽화 생성 실패: " + (r.errors[0] ?? "알 수 없는 오류"));
    } finally {
      this.illustrating = false;
      this.updateToolbar();
    }
  }

  private lastAssistantNodeId(): string | null {
    if (!this.session) return null;
    const msgs = buildChatMessages(this.session);
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === "assistant") return msgs[i].nodeId;
    }
    return null;
  }

  /** 문단 재생성 — 선택 모드에서 탭한 문단을 앵커로 모달 오픈 (범위는 ▲ 로 위로 확장). */
  private openParagraphRegen(anchorIndex: number): void {
    if (!this.session || !this.sessionFile || this.generation) return;
    const session = this.session;
    void this.flushPendingEdits().then(() => {
      if (this.session !== session || !this.sessionFile) return;
      const baselineText = this.store.getSessionText(this.session);
      const source = this.store.captureSessionRangeSource(this.session, baselineText);
      if (!source) { new Notice("본문이 변경되었거나 생성 중입니다. 문단을 다시 선택해주세요."); return; }
      const ranges = listParagraphRanges(baselineText);
      if (ranges.length === 0) return;
      new ParagraphRegenModal(this.plugin, {
        sessionFile: this.sessionFile,
        baselineText,
        anchorIndex: Math.max(0, Math.min(anchorIndex, ranges.length - 1)),
        onApply: (from, to, expected, text) =>
          this.applyRangeReplace(from, to, expected, text, source),
      }).open();
    });
  }

  /** 검증된 구간 replace 를 user-edit 노드로 파생 (원문 불변 원칙). */
  private async applyRangeReplace(
    from: number,
    to: number,
    expected: string,
    text: string,
    source: SessionRangeSource
  ): Promise<boolean> {
    if (!this.session || !this.sessionFile) return false;
    await this.flushPendingEdits();
    if (!this.session || !this.sessionFile) return false;
    const resolved = this.store.resolveSessionRange(this.session, source, from, to, expected);
    if (!resolved.ok) {
      new Notice("본문이 바뀌어 적용할 수 없습니다. 다시 열어주세요.");
      return false;
    }
    ({ from, to } = resolved);
    const node: SessionNode = {
      id: uuidv4(),
      parent: this.session.meta.activeLeafId,
      kind: "user-edit",
      patches: [{ op: "replace", from, to, spans: [{ author: "user", text }] }],
      createdAt: Date.now(),
    };
    const accepted = this.store.applySessionEdit(this.session, {
      id: node.id, expectedLeafId: resolved.projection.leafId, expectedText: resolved.projection.text,
      kind: "user-edit", patches: node.patches, createdAt: node.createdAt,
    });
    if (!accepted.ok) {
      new Notice("본문이 변경되었거나 생성 중이어서 적용할 수 없습니다.");
      return false;
    }
    await this.persistSession("문단 재생성 적용 실패");
    this.renderMessages();
    return true;
  }

  // ── 보기 설정 (소설과 같은 전역 viewStyle 공유) ──────────────────

  private toggleViewStylePopover(anchor: HTMLElement): void {
    if (this.viewStylePopover?.isOpen()) {
      this.viewStylePopover.close();
      this.viewStylePopover = null;
      return;
    }
    this.viewStylePopover = new ViewStylePopover(
      this.plugin,
      this.viewStyle,
      (style) => {
        this.viewStyle = style;
        this.applyViewStyle();
      },
      "chat"
    );
    this.viewStylePopover.open(anchor);
  }

  private applyViewStyle(): void {
    const el = this.messagesEl;
    if (!el) return;
    el.style.setProperty("--ggai-view-font-scale", String(this.viewStyle.fontScale));
    el.style.setProperty("--ggai-view-indent", `${this.viewStyle.indent}em`);
    el.style.setProperty("--ggai-view-para-gap", `${this.viewStyle.paragraphGap}px`);
    // 아바타(아이콘) 크기 — 보기 설정에서 조절, 0 이면 숨김.
    el.style.setProperty(
      "--ggai-chat-avatar-size",
      `${this.viewStyle.chatAvatarSize}px`
    );
    el.toggleClass("ggai-chat-no-avatar", this.viewStyle.chatAvatarSize <= 0);
  }

  // 자동 번역/삽화(생성 직후)는 번역·삽화 확장(`extensions/translation-extension.ts`,
  // `extensions/illustration-extension.ts`)이 onGenerationComplete 훅으로 실행한다 —
  // 이 뷰는 store 이벤트로 결과만 반영.

  /**
   * 말풍선 표시본 채우기 — 마크다운 전반(표·목록·인용·코드·링크·강조)을 그린다.
   * 수정칸을 열면 raw 로 스왑되므로 diff/커밋에는 영향이 없다.
   *
   * 카드 표시 확장이 켜져 있고 실제 태그가 섞여 있으면 HTML 도 함께 살려서
   * 화이트리스트로 걸러 그린다 (게임형 카드 지원 스펙.md U4) — 상태창·표·게이지가
   * 글자가 아니라 화면이 된다. 태그가 없으면 태그를 글자로 본다(`3 < 5` 같은 글을
   * 마크업으로 오인하지 않게).
   */
  private setBubbleDisplay(bubble: HTMLElement, text: string): void {
    this.helperRuntime.release(bubble);
    this.helperBubbleSources.set(bubble, JSON.stringify([this.sessionFile, this.session?.meta.id, this.session?.meta.rootId, text]));
    this.renderStaticBubble(bubble, text);
    if (bubble.isConnected) this.mountHelperBubble(bubble, text);
  }

  private helperMessages(): HelperMessage[] {
    return this.messages.map((message, message_id) => ({ message_id, role: message.role,
      name: nodeSpeakerName(this.nodeMeta, message.nodeId) ?? (message.role === "user" ? this.displayMacroCtx.user ?? "User" : this.speakerDisplayOf(message.nodeId).name),
      is_hidden: isNodeHidden(this.nodeMeta, message.nodeId), message: message.text.trim(), data: {}, extra: {},
    }));
  }

  private mountHelperBubble(bubble: HTMLElement, text: string, snapshot?: HelperMessage[]): void {
    if (!this.plugin.isExtensionEnabled("stella:helper-runtime") || !this.sessionFile || this.editing || this.translationViewActive) return;
    if (!splitHelperHtml(text).some(part => part.kind === "html")) return;
    const file = this.sessionFile;
    const index = Number(bubble.dataset.index);
    if (!Number.isInteger(index) || !this.messages[index]) return;
    this.helperRuntime.render(bubble, text, {
      messageId: index, iframeName: "",
      messages: snapshot ?? this.helperMessages(),
    }, {
      canRun: () => !this.closed && this.sessionFile === file && bubble.isConnected && !this.isBubbleEditing()
        && !this.preparing && !this.sending && !this.plugin.isSessionChanging?.(file) && !isSessionGenerating(this.app.workspace, file),
      triggerSlash: async (command, signal) => {
        const result = await runQuickReplyScript(this.plugin, {
          sessionFile: () => file, signal, strictCommands: true,
          runText: (value, send) => this.applyQuickReplyText(value, send),
          triggerGeneration: speaker => this.triggerGeneration(speaker),
        }, command);
        if (result.aborted) return undefined;
        if (typeof result.pipe !== "string") throw new Error("Helper 호출 결과가 문자열이 아닌 클로저입니다.");
        return result.pipe;
      },
      renderText: (section, value) => this.renderStaticBubble(section, value),
    });
  }

  private renderStaticBubble(bubble: HTMLElement, text: string): void {
    const hasAssetTag =
      this.plugin.isExtensionEnabled("stella:character-assets") &&
      hasCardImageTag(text);
    const cardHtml =
      this.plugin.isExtensionEnabled("stella:card-display") && hasHtmlMarkup(text);
    const allowHtml = hasAssetTag || cardHtml;
    // 에셋 슬롯 때문에 HTML 파서를 켜더라도 카드 화면 표시가 꺼져 있으면 카드의
    // 다른 raw HTML까지 함께 살아나면 안 된다. `<`만 엔티티로 바꿔 글자로 둔다.
    const base = hasAssetTag && !cardHtml ? text.replace(/</g, "&lt;") : text;
    const source = hasAssetTag
      ? replaceCardImageTagsDeferred(base, (name) => this.resolveCardImageSrc(name))
      : base;
    renderSafeHtml(bubble, formatMessageHtml(source, { allowHtml }), {
      // 카드 CSS 는 말풍선 안으로 가둔다 — 옵시디언 화면 전체를 망치지 않게.
      styleScope: ".ggai-chat-bubble",
    });
    // 마크다운으로 그려진 본문 표시 — 수정칸/스트리밍(원문 그대로)과 구분한다.
    bubble.addClass("ggai-md");
    attachCodeCopyButtons(bubble);
    if (hasAssetTag) this.observeCharacterAssetSlots(bubble);
  }

  /** 화면 근처에 온 슬롯만 실제 이미지로 바꾼다. */
  private observeCharacterAssetSlots(bubble: HTMLElement): void {
    const slots = Array.from(
      bubble.querySelectorAll<HTMLElement>(".ggai-card-img-slot")
    );
    if (slots.length === 0) return;
    if (typeof IntersectionObserver === "undefined") {
      for (const slot of slots) this.materializeCharacterAsset(slot);
      return;
    }
    if (!this.characterAssetObserver) {
      this.characterAssetObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting || !(entry.target instanceof HTMLElement)) continue;
            this.characterAssetObserver?.unobserve(entry.target);
            this.materializeCharacterAsset(entry.target);
          }
        },
        { root: this.messagesEl, rootMargin: "600px 0px" }
      );
    }
    for (const slot of slots) this.characterAssetObserver.observe(slot);
  }

  private materializeCharacterAsset(slot: HTMLElement): void {
    const src = slot.dataset.assetSrc;
    if (!src) {
      slot.remove();
      return;
    }
    const img = document.createElement("img");
    img.className = "ggai-card-img";
    img.src = src;
    img.alt = slot.dataset.assetName ?? "";
    img.loading = "lazy";
    img.decoding = "async";
    slot.replaceWith(img);
  }

  /**
   * 카드 이미지 태그(`{{img::파일명}}`)의 실제 경로.
   *
   * 원본 확장(tincansimagine/character-assets)의 동작을 따른다: 실리태번의
   * **캐릭터 폴더**에서 파일명을 그대로 찾는다(`/characters/<charkey>/<파일명>`).
   * 우리 대응은 시나리오 폴더 루트다 — 사용자가 그림을 넣는 자리가 거기다.
   *
   * 두 가지 규칙도 원본과 맞춘다:
   *  - **확장자는 느슨하게 본다.** 원본은 WebP 자동 변환 때문에 확장자를 뗀 이름으로도
   *    매칭한다 — `{{img::joy.png}}` 가 저장된 `joy.webp` 를 찾아낸다.
   *  - 못 찾으면 null → 태그를 지운다(원본도 깨진 그림을 감춘다).
   *
   * `assets/` 하위도 함께 보는 건 **우리 쪽 추가**다(CHARX 임포트가 카드 에셋을
   * 풀어놓을 자리). 원본에는 없다.
   */
  private resolveCardImageSrc(name: string): string | null {
    return this.store.resolveCharacterAssetResource(this.characterAssetFolders, name);
  }

  private resolveRandomCardImageSrc(prefix: string): string | null {
    const key = prefix.trim().toLowerCase();
    if (!key) return null;
    const matches: string[] = [];
    for (const root of this.characterAssetFolders) {
      const dir = this.app.vault.getAbstractFileByPath(`${root}/assets`);
      if (!(dir instanceof TFolder)) continue;
      for (const child of dir.children) {
        if (
          child instanceof TFile &&
          CARD_IMAGE_EXTS.has(child.extension.toLowerCase()) &&
          child.basename.toLowerCase().startsWith(key)
        ) {
          matches.push(this.app.vault.getResourcePath(child));
        }
      }
    }
    return matches.length > 0
      ? matches[Math.floor(Math.random() * matches.length)]
      : null;
  }

  /**
   * 말풍선에 보이는 그대로의 텍스트 — 번역 보기면 번역본, 아니면 원문에
   * 매크로/표시 정규식까지 적용한 결과. 렌더와 복사가 같은 값을 쓴다.
   */
  private bubbleDisplayText(msg: ChatSessionMessage, index: number): string {
    const base = this.displayTextOf(msg);
    const text = this.translationViewActive
      ? this.translatedTextOf(base, this.prevTailOf(index))
      : base;
    // 랜덤 그림·주사위 같은 표시 매크로는 메시지마다 한 번만 굴린다 — 재렌더마다 다시 굴리면
    // 그림이 바뀌고, 행이 매번 '바뀜'으로 판정돼 실행형 카드가 재시작되며, 복사본도 화면과 달라진다.
    const key = JSON.stringify([msg.nodeId, text]);
    let expanded = this.macroTextCache.get(key);
    if (expanded === undefined) {
      if (this.macroTextCache.size > 2000) this.macroTextCache.clear();
      expanded = this.macroText(text);
      this.macroTextCache.set(key, expanded);
    }
    return this.displayRegexText(expanded, index);
  }

  /** 메시지별 표시 매크로 결과. 매크로 재료(이름·에셋)가 바뀌면 비운다. */
  private readonly macroTextCache = new Map<string, string>();

  /** 표시 텍스트 — 메시지 앞 구분자만 벗긴다 (원문 그대로, trim 은 안 함). */
  private displayTextOf(msg: ChatSessionMessage): string {
    return msg.text.startsWith(CHAT_MESSAGE_SEPARATOR)
      ? msg.text.slice(CHAT_MESSAGE_SEPARATOR.length)
      : msg.text;
  }

  private renderTailControls(host: HTMLElement): void {
    if (!this.session) return;
    const leafId = this.session.meta.activeLeafId;
    const leafNode = this.session.nodes[leafId];
    if (!leafNode) return;

    // 스와이프는 리프가 메시지 노드일 때만 (편집 노드의 형제는 변형이 아니다).
    const siblings =
      leafNode.kind === "user-edit"
        ? []
        : getSiblings(this.session, leafId).sort(
            (a, b) => a.createdAt - b.createdAt
          );
    // 재생성 = "마지막 AI 메시지 갈아끼우기" — 뒤에 편집 노드가 붙어 있어도 가능.
    const lastMsg = this.messages[this.messages.length - 1];
    const canRegen = lastMsg?.role === "assistant";
    if (siblings.length <= 1 && !canRegen) return;

    const controls = host.createDiv({ cls: "ggai-chat-tail-controls" });

    if (siblings.length > 1) {
      const idx = siblings.findIndex((n) => n.id === leafId);
      const prevBtn = controls.createEl("button", { cls: "clickable-icon" });
      setIcon(prevBtn, "chevron-left");
      prevBtn.disabled = idx <= 0;
      prevBtn.addEventListener("click", () => void this.swipeTo(siblings[idx - 1]));
      controls.createSpan({
        cls: "ggai-chat-swipe-count",
        text: `${idx + 1}/${siblings.length}`,
      });
      const nextBtn = controls.createEl("button", { cls: "clickable-icon" });
      setIcon(nextBtn, "chevron-right");
      nextBtn.disabled = idx >= siblings.length - 1;
      nextBtn.addEventListener("click", () => void this.swipeTo(siblings[idx + 1]));
    }

    if (canRegen) {
      const regenBtn = controls.createEl("button", {
        cls: "clickable-icon",
        attr: { "aria-label": "재생성" },
      });
      setIcon(regenBtn, "rotate-ccw");
      regenBtn.addEventListener("click", () => void this.regenerateLastAssistant());
    }

    // 그룹 챗 — [계속 진행]: 다음 캐릭터가 이어서 말한다 (자동 연쇄 재개, G2).
    if (this.isGroupChat()) {
      const contBtn = controls.createEl("button", {
        cls: "clickable-icon",
        attr: { "aria-label": "계속 진행 — 다음 캐릭터가 이어서 말함" },
      });
      setIcon(contBtn, "play");
      contBtn.addEventListener("click", () => void this.continueGroupRound());
    }
  }

  /**
   * 마지막 AI 메시지 재생성.
   *  - 리프가 그 메시지 노드면: 형제 분기 (기존 변형 보존, 스와이프로 오감).
   *  - 리프 뒤에 편집 노드가 붙어 있으면: **편집을 보존한 채** 마지막 AI 메시지
   *    구간만 delete+append 로 갈아끼운다 (수정 후 재생성 시 수정이 증발하는
   *    문제의 해법 — 컨텍스트에서는 그 메시지를 제외해 자기 답을 다시 보지 않게).
   */
  private async regenerateLastAssistant(): Promise<void> {
    if (!this.session || this.isGenerating()) return;
    if (!(await this.prepareChatGeneration())) return;
    const msgs = buildChatMessages(this.session);
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== "assistant") return;

    // 그룹 챗 재생성 = 발화자부터 다시 판결 — 갈아끼울 메시지를 뺀 이력 기준으로
    // "누가 답할지"를 새로 정한다(지목 중이면 그 캐릭터). 그룹이 아니면 undefined.
    this.cancelAutoChain();
    const speakerId = this.chooseSpeaker(msgs.slice(0, -1));
    const leafId = this.session.meta.activeLeafId;
    if (last.nodeId === leafId) {
      const leaf = this.session.nodes[leafId];
      const parent = leaf?.parent;
      if (!parent) return;
      // 리프가 "편집 뒤 갈아끼우기" 노드(앞 패치가 부모 꼬리의 옛 답을 지움)이면, 형제도 같은
      // 범위를 갈아끼워야 한다. 그냥 부모에서 생성하면 지워 둔 옛 답이 부모 본문에서 되살아나
      // 답이 두 개가 되고, AI 도 옛 답을 보고 이어 쓴다.
      const first = leaf.patches[0];
      const parentLength = this.store.getSessionText(this.session, parent).length;
      const replaceFrom = first?.op === "delete" && first.to === parentLength ? first.from : undefined;
      await this.runGeneration(parent, "ai-regen", replaceFrom == null ? { speakerId } : { replaceFrom, speakerId });
      return;
    }
    // 마지막 AI 메시지 구간 시작 오프셋 (선행 구분자 포함해서 걷어낸다).
    const flatLen = this.store.getSessionText(this.session).length;
    await this.runGeneration(leafId, "ai-regen", {
      replaceFrom: flatLen - last.text.length,
      speakerId,
    });
  }

  private async swipeTo(sibling: SessionNode): Promise<void> {
    if (!this.session || !this.sessionFile || this.isGenerating()) return;
    this.cancelAutoChain();
    await this.flushPendingEdits();
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "select", nodeId: sibling.id, latestDescendant: true,
    });
    if (!result.ok) return;
    await this.persistSession("스와이프 저장 실패");
    this.followTail = true; // 스와이프 결과(바뀐 마지막 메시지)가 보이게
    this.renderMessages();
  }

  // ── 메시지 메뉴 (우클릭/롱프레스) ────────────────────────────────

  private openMessageMenu(index: number, x: number, y: number): void {
    if (!this.session || this.generation) return;
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle("메시지 복사")
        .setIcon("copy")
        .onClick(() => void this.copyMessage(index))
    );
    const nodeId = this.messages[index]?.nodeId;
    if (nodeId) {
      const hidden = isNodeHidden(this.nodeMeta, nodeId);
      menu.addItem((item) =>
        item
          .setTitle(hidden ? "AI 에게 다시 보내기" : "AI 에게 숨기기")
          .setIcon(hidden ? "eye" : "eye-off")
          .onClick(() => void this.setMessageHidden(nodeId, !hidden))
      );
    }
    menu.addItem((item) =>
      item
        .setTitle("메시지 삭제")
        .setIcon("trash-2")
        .onClick(() => void this.deleteMessages(index, false))
    );
    // 여기부터 아래 전부 — 되감기(Undo)가 재생성 분기까지 한 칸씩 되짚어야 하는
    // 걸 대신한다. 마지막 메시지에서는 위 항목과 같아지므로 안 띄운다.
    const below = this.messages.length - index;
    if (below > 1) {
      menu.addItem((item) =>
        item
          .setTitle(`여기부터 아래 전부 삭제 (${below}개)`)
          .setIcon("scissors")
          .onClick(() => void this.deleteMessages(index, true))
      );
    }
    menu.showAtPosition({ x, y });
  }

  /**
   * "AI 에게 숨기기" 토글 — 화면에는 그대로 두고 전송본에서만 뺀다(ST `/hide`).
   * 저장은 `node-meta.json` 이라 본문/노드는 건드리지 않는다.
   */
  private async setMessageHidden(nodeId: string, hidden: boolean): Promise<void> {
    if (!this.sessionFile) return;
    await this.store.patchSessionNodeMeta(this.sessionFile, nodeId, { hidden });
  }

  /** 말풍선에 보이는 그대로(번역 보기면 번역본)를 클립보드에 담는다. */
  private async copyMessage(index: number): Promise<void> {
    const msg = this.messages[index];
    if (!msg) return;
    const text = this.bubbleDisplayText(msg, index).trim();
    if (!text) {
      new Notice("복사할 내용이 없습니다.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      new Notice("메시지를 클립보드에 복사했습니다.");
    } catch {
      new Notice("복사 실패.");
    }
  }

  /**
   * 메시지 삭제 — `toEnd` 면 이 메시지부터 끝까지, 아니면 이 메시지 하나만.
   * 해당 구간을 지우는 user-edit 노드를 파생한다. 원문(노드)은 그대로 남으므로
   * Undo 로 되살아나고, 재생성 변형(형제 분기)도 깨지지 않는다. 삭제된 메시지는
   * 목록에서 빠지고 전송본에서도 제외된다.
   */
  private async deleteMessages(index: number, toEnd: boolean): Promise<void> {
    if (!this.session || !this.sessionFile || this.isGenerating()) return;
    this.cancelAutoChain();
    await this.flushPendingEdits();
    if (!this.session || !this.sessionFile) return;

    // 커밋 직전 세션 기준으로 오프셋 재계산 (편집 flush 로 밀렸을 수 있다).
    const msgs = buildChatMessages(this.session);
    if (!msgs[index]) return;
    const lastIndex = toEnd ? msgs.length - 1 : index;
    if (index === 0 && lastIndex === msgs.length - 1) {
      new Notice("모든 메시지를 지울 수는 없습니다. 최소 한 개는 남겨주세요.");
      return;
    }

    let start = 0;
    for (let i = 0; i < index; i++) start += msgs[i].text.length;
    let expected = msgs
      .slice(index, lastIndex + 1)
      .map((m) => m.text)
      .join("");
    // 첫 메시지를 지울 땐 다음 메시지의 선행 구분자까지 걷어낸다 (본문이 빈 줄로
    // 시작하지 않게 — 두 번째부터는 자기 앞 구분자를 이미 품고 있다).
    if (start === 0 && msgs[lastIndex + 1]?.text.startsWith(CHAT_MESSAGE_SEPARATOR)) {
      expected += CHAT_MESSAGE_SEPARATOR;
    }
    const from = start;
    const to = start + expected.length;

    // 원문 불변 검증 — 구간 원문이 기대와 다르면 지우지 않는다.
    const flat = this.store.getSessionText(this.session);
    if (flat.slice(from, to) !== expected) {
      new Notice("본문이 바뀌어 삭제할 수 없습니다. 다시 시도해주세요.");
      this.renderMessages();
      return;
    }

    const result = this.store.applySessionEdit(this.session, {
      id: uuidv4(), expectedLeafId: this.session.meta.activeLeafId, expectedText: flat,
      kind: "user-edit", patches: [{ op: "delete", from, to }], createdAt: Date.now(),
    });
    if (!result.ok) {
      new Notice("본문이 바뀌어 삭제할 수 없습니다. 다시 시도해주세요.");
      return;
    }
    await this.persistSession("메시지 삭제 저장 실패");
    // 잘라내기는 새 끝을 보여준다. 한 개 삭제는 읽던 위치를 그대로 둔다.
    if (toEnd) this.followTail = true;
    this.renderMessages();
  }

  // ── 말풍선 수정 (수정 버튼 → 편집칸, EditGuard + user-edit 파생 노드) ──
  //
  // 말풍선 클릭 = 편집 진입은 폐지했다. 읽는 중 오탭으로 편집이 열려 표시본이
  // 원문으로 튀어나오고, 링크·접기·이미지 같은 눌러야 하는 것들이 전부 죽었다.
  // 이제 편집은 이름줄 끝 **수정 버튼**으로만 열리고, 열린 말풍선 하나만
  // 편집칸이 된다(나머지는 읽기 상태 그대로 — 표시본 유지).

  /** 이름줄 끝의 수정/완료 버튼. 번역 보기에서는 원문↔번역 전환도 함께. */
  private renderMessageEditButtons(nameEl: HTMLElement, index: number): void {
    const actions = nameEl.createSpan({ cls: "ggai-chat-msg-actions" });
    const editing = this.editing?.index === index ? this.editing : null;
    // 번역문을 고치다 원문으로 (또는 그 반대로) — 같은 자리에서 갈아탄다.
    if (editing && this.translationViewActive) {
      const toSource = editing.target === "translation";
      const swap = actions.createEl("button", {
        cls: "clickable-icon ggai-chat-msg-action",
        attr: {
          "aria-label": toSource ? "원문 수정" : "번역문 수정",
          "data-tooltip-position": "top",
        },
      });
      setIcon(swap, toSource ? "file-text" : "languages");
      swap.addEventListener("click", () => {
        void this.startBubbleEdit(index, toSource ? "source" : "translation");
      });
    }
    const btn = actions.createEl("button", {
      cls: "clickable-icon ggai-chat-msg-action",
      attr: {
        "aria-label": editing ? "수정 완료" : "메시지 수정",
        "data-tooltip-position": "top",
      },
    });
    if (editing) btn.addClass("is-editing");
    setIcon(btn, editing ? "check" : "pencil");
    btn.addEventListener("click", () => {
      if (editing) {
        void this.flushPendingEdits({ allowEmptyBubbleDelete: true });
      }
      else {
        void this.startBubbleEdit(
          index,
          this.translationViewActive ? "translation" : "source"
        );
      }
    });
  }

  /**
   * 수정 시작 — 다른 메시지를 고치던 중이면 그것부터 확정하고 넘어간다.
   * 편집칸 자체는 재렌더가 만들고(openBubbleEditor), 여기서는 커서만 옮긴다.
   */
  private async startBubbleEdit(
    index: number,
    target: "source" | "translation"
  ): Promise<void> {
    if (this.paraSelectMode) return;
    // 생성 준비·전송 중에도 막는다 — 곧 시작될 생성이 편집 저장을 거절한다.
    if (this.generation || this.preparing || this.sending) {
      new Notice("생성 중에는 메시지를 고칠 수 없습니다. 생성이 끝난 뒤 다시 눌러 주세요.");
      return;
    }
    await this.flushPendingEdits(); // 앞서 열려 있던 수정칸 커밋 + 닫기
    if (!this.session || !this.messages[index]) return;
    this.editing = { index, target };
    this.renderMessages();
    const bubble = this.messagesEl?.querySelector<HTMLElement>(
      `.ggai-chat-bubble[data-index="${index}"]`
    );
    // 조합 중에는 선택영역을 건드리지 않는다(입력 마비 회귀 방어).
    if (!bubble || isImeComposing()) return;
    bubble.focus({ preventScroll: true });
    placeCaretAtEnd(bubble);
  }

  /** 편집칸 열기 — 꾸민 표시본 대신 원문(raw)을 넣고 편집 배선을 붙인다. */
  private sourceEditBaselines = new WeakMap<HTMLElement, { nodeId: string; text: string }>();

  private openBubbleEditor(
    bubble: HTMLElement,
    index: number,
    target: "source" | "translation"
  ): void {
    const msg = this.messages[index];
    if (!msg) return;
    this.helperRuntime.release(bubble);
    bubble.setAttr("contenteditable", "plaintext-only");
    bubble.addClass("is-editing");
    if (target === "translation") {
      this.beginTranslationBubbleEdit(
        bubble,
        this.displayTextOf(msg),
        this.prevTailOf(index)
      );
      this.attachTranslationBubbleEditing(bubble);
      return;
    }
    bubble.setText(this.displayTextOf(msg));
    this.sourceEditBaselines.set(bubble, { nodeId: msg.nodeId, text: this.displayTextOf(msg) });
    this.attachSourceBubbleEditing(bubble);
  }

  /** 원문 편집 배선 — 커밋은 항상 raw 기준이라 diff/offset 이 변하지 않는다. */
  private attachSourceBubbleEditing(bubble: HTMLElement): void {
    bubble.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.isComposing || this.guard.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      this.cancelBubbleEdit();
    });
    bubble.addEventListener("input", () => {
      if (this.guard.isComposing) return; // IME 조합 중 커밋 금지
      this.scheduleBubbleCommit(bubble);
    });
    bubble.addEventListener("compositionend", () => {
      // 조합 확정값 유실 방지 — 조합 끝에서 반드시 커밋 스케줄.
      this.scheduleBubbleCommit(bubble);
    });
    // 다른 곳을 눌러도 수정칸은 열려 있다(닫는 건 완료/Esc 몫) — 다만 지금까지
    // 친 내용은 여기서 확정해 둔다. 미커밋 편집을 안은 채 다른 동작이 돌지 않게.
    bubble.addEventListener("blur", () => {
      if (this.pendingEditBubble !== bubble) return;
      void this.commitPendingBubble().catch((err) => console.warn("[GGAI Stella] 메시지 편집 커밋 보류:", err));
    });
  }

  /** 디바운스 대기 중인 말풍선 커밋만 앞당긴다 (수정칸은 열어 둔다). */
  private async commitPendingBubble(): Promise<void> {
    if (this.editCommitTimer != null) {
      window.clearTimeout(this.editCommitTimer);
      this.editCommitTimer = null;
    }
    const bubble = this.pendingEditBubble;
    this.pendingEditBubble = null;
    if (bubble) await this.commitBubbleEdit(bubble);
  }

  /** Esc = 수정 취소 — 저장 예약을 버리고 표시본으로 되돌린다(커밋 안 함). */
  private cancelBubbleEdit(): void {
    if (this.editCommitTimer != null) {
      window.clearTimeout(this.editCommitTimer);
      this.editCommitTimer = null;
    }
    this.pendingEditBubble = null;
    if (this.trEdit) {
      if (this.trEdit.timer != null) window.clearTimeout(this.trEdit.timer);
      this.trEdit = null;
    }
    this.editing = null;
    // 포커스가 편집칸에 남아 있으면 재렌더가 미뤄진다 — 먼저 놓아준다.
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.messagesEl?.contains(active)) {
      active.blur();
    }
    if (this.renderPending) void this.reloadFromStore();
    else this.renderMessages();
  }

  // ── 번역 보기 직접 편집 (문단별 user-edit variant — 본문 불변) ────────
  //
  // 소설 번역 뷰와 같은 커밋 기계를 말풍선 단위로 축소한 것: 수정칸을 열 때
  // 말풍선을 "문단 스팬 + 원자 구분자(contenteditable=false)" 구조로 스왑해
  // caret 이 항상 문단 안에서만 움직이고, 바뀐 문단만 user-edit variant 로
  // translations.json 에 저장한다. 커밋 방어(회귀 금지): 내용 있던 문단 → 빈 값
  // 커밋 금지, 정규화로 떨어져 나간 스팬 무시.

  private attachTranslationBubbleEditing(bubble: HTMLElement): void {
    bubble.addEventListener("input", () => {
      for (const b of this.trEdit?.blocks ?? []) b.edit.text = b.el.textContent ?? b.edit.text;
      if (this.guard.isComposing) return; // IME 조합 중 커밋 금지
      this.scheduleTranslationBubbleCommit();
    });
    bubble.addEventListener("compositionend", () => {
      this.scheduleTranslationBubbleCommit();
    });
    // Esc = 수정 취소 — 미커밋 편집을 버리고 표시본으로 복귀.
    bubble.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.isComposing || this.guard.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      this.cancelBubbleEdit();
    });
    // 다른 곳을 눌러도 수정칸은 열어 두되, 지금까지 친 내용은 확정해 둔다.
    bubble.addEventListener("blur", () => {
      const st = this.trEdit;
      if (st?.bubble !== bubble) return;
      if (st.timer != null) {
        window.clearTimeout(st.timer);
        st.timer = null;
      }
      void this.commitTranslationBubbleEdit().catch(err => new Notice(err instanceof Error ? err.message : String(err)));
    });
  }

  /** 편집 진입 — 표시본을 "문단 스팬 + 원자 구분자" raw 구조로 스왑. */
  private beginTranslationBubbleEdit(
    bubble: HTMLElement,
    sourceText: string,
    prevSource: string
  ): void {
    bubble.empty();
    const blocks: {
      edit: LinkedTranslationEdit;
      stamp: string;
      hash: string;
      source: string;
      baseline: string;
      el: HTMLElement;
    }[] = [];
    for (const token of projectTranslationDocument(tokenizeParagraphs(sourceText, prevSource), this.translations).segments) {
      if (token.kind === "separator") {
        const sep = bubble.createSpan({ cls: "ggai-chat-tr-sep" });
        sep.setAttr("contenteditable", "false");
        sep.setText(token.text);
        continue;
      }
      const baseline = token.text;
      const span = bubble.createSpan({
        cls: "ggai-chat-tr-para",
        attr: { "data-paragraph-hash": token.hash },
      });
      span.setText(baseline);
      blocks.push({ hash: token.hash, source: token.source, stamp: this.translations ? translationStamp(this.translations, token.hash) : "", edit: openTranslationEdit(token, this.translations), baseline, el: span });
    }
    this.trEdit = { bubble, blocks, timer: null, source: this.session ? {
      expectedLeafId: this.session.meta.activeLeafId, expectedText: this.store.getSessionText(this.session),
    } : undefined };
  }

  private scheduleTranslationBubbleCommit(): void {
    const st = this.trEdit;
    if (!st) return;
    if (st.timer != null) window.clearTimeout(st.timer);
    st.timer = window.setTimeout(() => {
      if (this.trEdit === st) st.timer = null;
      if (this.guard.isComposing) return; // compositionend schedules the completed input.
      void this.commitTranslationBubbleEdit().catch(err => new Notice(err instanceof Error ? err.message : String(err)));
    }, EDIT_COMMIT_DEBOUNCE_MS);
  }

  /** 바뀐 문단만 user-edit variant 로 기록 + 저장 (변경 없으면 no-op). */
  private async commitTranslationBubbleEdit(): Promise<void> {
    const st = this.trEdit;
    if (!st || !this.sessionFile || !this.translations) return;
    const edits: { block: typeof st.blocks[number]; text: string }[] = [];
    for (const b of st.blocks) {
      // 편집 영역에서 떨어져 나간 스팬(브라우저 정규화)은 읽지 않는다.
      if (!st.bubble.contains(b.el)) continue;
      const text = b.el.textContent ?? "";
      if (text === b.baseline) continue;
      // 내용 있던 문단 → 빈 값은 정규화 아티팩트로 보고 저장하지 않는다.
      if (text.trim() === "" && b.baseline.trim() !== "") continue;
      edits.push({ block: b, text });
    }
    if (!edits.length) return;
    for (const { block: b, text } of edits) b.edit.text = text;
    const command = buildTranslationEditCommand(edits.map(e => e.block.edit), this.bidirectional());
    command.source = st.source;
    this.store.requireTranslationCommand(this.sessionFile, this.translations, command);
    acceptTranslationEdits(edits.map(e => e.block.edit), this.translations);
    for (const { block: b, text } of edits) {
      b.baseline = text;
      b.stamp = b.edit.stamp;
    }
    await this.store.saveSessionTranslations(this.sessionFile, this.translations, {
      origin: this.storeOrigin,
    });
  }

  // ── 양방향 번역 — 말풍선 수정 → 원문 메시지 반영 ──────────────────
  //
  // 소설 뷰의 대기 문단 모델과 같은 기계다. 다른 점은 접합 구간이 "메시지 안의
  // 문단"이라는 것뿐 — 오프셋 체계가 같아(buildSpans 평탄화) 같은 프리미티브
  // (convertAndSplice, replace op)를 그대로 쓴다. 상세는 `양방향 번역 스펙.md` §2.5.

  private bidirectional(): boolean {
    return isBidirectionalActive(this.plugin, this.session?.meta);
  }

  private async prepareChatGeneration(): Promise<boolean> {
    const session = this.session;
    const file = this.sessionFile;
    await this.flushPendingEdits();
    if (!session || !file || this.session !== session || this.sessionFile !== file) return false;
    if (this.bidirectional() && !(await this.runBidiReflect())) return false;
    return this.session === session && this.sessionFile === file &&
      (!this.bidirectional() || this.collectBidiOps().length === 0);
  }

  /**
   * 대기함에 쌓인 말풍선 수정을 원문 언어로 변환해 메시지에 반영한다.
   * 실패하면 대기함이 그대로 남아 다음 기회에 다시 시도된다(조용한 유실 없음).
   * 반환 false = 실패(생성 게이트가 이걸 보고 전송을 막는다).
   */
  private async runBidiReflect(): Promise<boolean> {
    if (!this.bidirectional() || !this.session || !this.sessionFile) return true;
    if (this.bidiReflecting) return await this.bidiReflecting;
    if (this.generation) return false; // 생성 중엔 본문 소유권이 생성 플로우에 있다
    const ops = this.collectBidiOps();
    if (ops.length === 0) return true;
    const run = this.performBidiReflect(ops);
    this.bidiReflecting = run;
    return await run.finally(() => {
      this.bidiReflecting = null;
    });
  }

  private async performBidiReflect(ops: SpliceOp[]): Promise<boolean> {
    const sessionFile = this.sessionFile;
    if (!sessionFile) return false;
    const r = await this.plugin.bidirectional.convertAndSplice(sessionFile, ops, {
      origin: this.storeOrigin,
    });
    if (!r.ok) {
      showReflectionFailure(ops, r.errors[0], "전송 또는 재생성");
      return false;
    }
    // 서비스가 세션/번역을 이미 저장했다(origin=이 뷰라 이벤트로 안 돌아온다).
    await this.reloadFromStore();
    return true;
  }

  /** 반영할 구간 수집 — 순수 로직은 util (오프셋 규칙은 commitBubbleEdit 과 동일). */
  private collectBidiOps(): SpliceOp[] {
    if (!this.session) return [];
    return collectChatReflectionOps(
      buildChatMessages(this.session),
      this.translations?.pendingReflections
    );
  }

  /** 편집 종료(blur/flush) — 커밋 후 표시본으로 복귀. */
  private async endTranslationBubbleEdit(bubble: HTMLElement): Promise<void> {
    const st = this.trEdit;
    if (!st || st.bubble !== bubble) return;
    if (st.timer != null) {
      window.clearTimeout(st.timer);
      st.timer = null;
    }
    await this.commitTranslationBubbleEdit();
    this.trEdit = null;
    if (this.renderPending) {
      // 편집 중 미뤄둔 외부 변경 반영.
      await this.reloadFromStore();
      return;
    }
    this.restoreTranslationBubbleDisplay(bubble);
  }

  /** 말풍선을 번역 표시본(표기 반영)으로 되돌린다. */
  private restoreTranslationBubbleDisplay(bubble: HTMLElement): void {
    const idx = Number(bubble.dataset.index);
    const msg = this.messages[idx];
    if (!msg) return;
    this.setBubbleDisplay(
      bubble,
      this.displayRegexText(
        this.macroText(
          this.translatedTextOf(this.displayTextOf(msg), this.prevTailOf(idx))
        ),
        idx
      )
    );
  }

  private scheduleBubbleCommit(bubble: HTMLElement): void {
    this.pendingEditBubble = bubble;
    if (this.editCommitTimer != null) window.clearTimeout(this.editCommitTimer);
    this.editCommitTimer = window.setTimeout(() => {
      this.editCommitTimer = null;
      const target = this.pendingEditBubble;
      this.pendingEditBubble = null;
      // 타이핑 경로의 커밋 — 거절은 commitBubbleEdit 이 이미 알리고 편집을 보존했다.
      if (target) void this.commitBubbleEdit(target).catch((err) => console.warn("[GGAI Stella] 메시지 편집 커밋 보류:", err));
    }, EDIT_COMMIT_DEBOUNCE_MS);
  }

  /** 같은 말풍선의 같은 거절은 한 번만 알린다(타이핑을 멈출 때마다 반복되지 않게). */
  private readonly editKeptNotices = new WeakMap<HTMLElement, string>();
  private noticeEditKept(bubble: HTMLElement, message: string): void {
    if (this.editKeptNotices.get(bubble) === message) return;
    this.editKeptNotices.set(bubble, message);
    new Notice(message);
  }

  private async commitBubbleEdit(
    bubble: HTMLElement,
    opts?: { allowEmpty?: boolean }
  ): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    const index = Number(bubble.dataset.index);
    if (!Number.isFinite(index)) return;

    // 커밋 직전 세션 기준으로 오프셋 재계산 (스테일 캐시 방지).
    const fresh = buildChatMessages(this.session);
    const msg = fresh[index];
    const newText = bubble.textContent ?? "";
    const baseline = this.sourceEditBaselines.get(bubble);
    const oldDisplay = msg ? this.displayTextOf(msg) : "";
    if (!msg || !baseline || baseline.nodeId !== msg.nodeId || baseline.text !== oldDisplay) {
      this.pendingEditBubble = bubble;
      this.noticeEditKept(bubble, "다른 곳에서 메시지가 변경되어 편집을 저장하지 않았습니다. 작성 중인 내용은 화면에 보존했습니다.");
      throw new Error("Session message edit conflict");
    }
    if (newText === oldDisplay) return;
    // 자동 저장 중 빈 DOM 을 바로 저장하면 브라우저 정규화/전체선택 실수로
    // 메시지가 증발할 수 있다. 단, 수정 완료 버튼은 사용자의 명시적 삭제 의도이므로
    // 빈 replace 를 허용한다. 편집칸이 열린 동안에는 빈 DOM 을 그대로 보존해
    // blur 가 완료 버튼보다 먼저 와도 그 의도가 사라지지 않게 한다.
    if (newText.trim() === "" && oldDisplay.trim() !== "") {
      if (opts?.allowEmpty) {
        // '수정 완료'로 비운 말풍선 = 메시지 삭제. 빈 replace 는 앞 구분자를 남겨 빈 말풍선이 되므로
        // 구분자까지 지우는 메시지 삭제 경로로 보낸다.
        await this.deleteMessages(index, false);
        return;
      } else if (this.editing?.index === index) {
        // 편집칸이 열린 동안의 빈 내용은 저장하지 않되, '수정 완료'가 처리할 수 있게 대기로 남긴다
        // (blur·디바운스가 먼저 비워 버리면 완료 버튼이 커밋할 대상이 없다).
        this.pendingEditBubble = bubble;
        return;
      } else {
        bubble.setText(oldDisplay);
        return;
      }
    }

    // 평탄화 본문에서 이 메시지의 표시 구간 [from, to) 계산.
    let start = 0;
    for (let i = 0; i < index; i++) start += fresh[i].text.length;
    const sepLen = msg.text.startsWith(CHAT_MESSAGE_SEPARATOR)
      ? CHAT_MESSAGE_SEPARATOR.length
      : 0;
    const from = start + sepLen;
    const to = start + msg.text.length;

    // 원문 불변 검증 — 구간 원문이 기대와 다르면 커밋하지 않는다.
    const flat = this.store.getSessionText(this.session);
    if (flat.slice(from, to) !== oldDisplay) {
      this.pendingEditBubble = bubble;
      this.noticeEditKept(bubble, "원문 위치가 변경되어 저장을 중단했습니다. 작성 중인 내용은 화면에 보존했습니다.");
      throw new Error("Session message range conflict");
    }

    const result = this.store.applySessionEdit(this.session, {
      id: uuidv4(),
      expectedLeafId: this.session.meta.activeLeafId,
      expectedText: flat,
      kind: "user-edit",
      patches: [
        { op: "replace", from, to, spans: [{ author: "user", text: newText }] },
      ],
      createdAt: Date.now(),
    });
    if (!result.ok) {
      // 거절돼도 고친 내용을 확정 대기로 되돌려 둔다 — 비워 두면 다음 '수정 완료'/blur 가
      // 커밋할 대상이 없어 원문으로 다시 그려지고 고친 내용이 사라진다(생성 중 busy 거절).
      this.pendingEditBubble = bubble;
      this.noticeEditKept(bubble, result.reason === "busy"
        ? "생성 중이라 메시지 수정을 아직 저장하지 않았습니다. 생성이 끝난 뒤 '수정 완료'를 누르면 저장됩니다."
        : "다른 곳에서 메시지가 변경되어 편집을 저장하지 않았습니다. 작성 중인 내용은 화면에 보존했습니다.");
      throw new Error(`Session edit rejected: ${result.reason}`);
    }
    this.editKeptNotices.delete(bubble);
    this.sourceEditBaselines.set(bubble, { nodeId: msg.nodeId, text: newText });
    this.messages = buildChatMessages(this.session);
    await this.guard.runSave(() => this.persistSession("메시지 편집 저장 실패"));
    // 말풍선 내용은 이미 사용자가 친 그대로 — 재렌더 없이 캐시만 갱신됐다.
  }

  // ── 빠른 답장 (QR) ───────────────────────────────────────────────

  /**
   * QR `/trigger` — 유저 메시지 없이 생성 1회. 입력창은 건드리지 않는다
   * (쓰다 만 글이 딸려 나가면 안 된다). 전송 버튼이 "빈 입력"일 때 하는 일과 같다.
   * `speaker` 는 그룹 멤버 이름 또는 순번(1부터) — 맞으면 그 멤버가 답한다.
   */
  private async triggerGeneration(speaker?: string): Promise<void> {
    if (!this.session || !this.sessionFile || this.isGenerating()) return;
    this.cancelAutoChain();
    if (!(await this.prepareChatGeneration())) return;
    if (!this.session || !this.sessionFile) return;
    const pinned = this.resolveSpeakerArg(speaker);
    if (this.isGroupChat() && !pinned && !this.pinnedSpeakerId) {
      this.autoChainRemaining = this.maxAutoReplies() - 1;
    }
    await this.runGeneration(this.session.meta.activeLeafId, "ai-continue", {
      speakerId: pinned ?? this.chooseSpeakerForNext(),
      chain: true,
    });
  }

  /** `/trigger` 인자 → 그룹 멤버 시나리오 id. 이름(대소문자 무시) 또는 1부터의 순번. */
  private resolveSpeakerArg(speaker?: string): string | undefined {
    const raw = speaker?.trim();
    if (!raw || !this.isGroupChat()) return undefined;
    const index = Number.parseInt(raw, 10);
    if (String(index) === raw && index >= 1 && index <= this.groupMembers.length) {
      return this.groupMembers[index - 1].scenarioId;
    }
    const lower = raw.toLowerCase();
    return this.groupMembers.find((m) => m.name.trim().toLowerCase() === lower)
      ?.scenarioId;
  }

  /** QR 버튼 결과를 입력창에 넣고, send 면 그대로 전송한다. */
  private async applyQuickReplyText(text: string, send: boolean): Promise<void> {
    this.inputDraft = text;
    if (this.inputEl) {
      this.inputEl.value = text;
      this.autosizeInput();
      this.updateSendButton();
      if (!send) this.inputEl.focus();
    }
    if (send) await this.handleSend();
  }

  /** 파일 선택/붙여넣기/드롭 공용. 저장은 전송 시점까지 미뤄 취소 에셋을 남기지 않는다. */
  private async addPendingImageFiles(files: File[]): Promise<void> {
    if (this.attachmentProcessing) return;
    const room = MAX_CHAT_IMAGES - this.pendingImages.length;
    if (room <= 0) {
      new Notice(`사진은 한 메시지에 최대 ${MAX_CHAT_IMAGES}장까지 첨부할 수 있습니다.`);
      return;
    }
    const images = files.filter((file) => file.type.startsWith("image/")).slice(0, room);
    if (!images.length) return;
    this.attachmentProcessing = true;
    this.updateSendButton();
    try {
      for (const file of images) {
        if (file.size > MAX_CHAT_IMAGE_BYTES) {
          new Notice(`${file.name}: 20MB보다 큰 이미지는 첨부할 수 없습니다.`);
          continue;
        }
        const bytes = await file.arrayBuffer();
        const meta = parseGeneratedImageMeta(new Uint8Array(bytes));
        // 폰과 같은 1회 비전 캡션 경로를 재사용한다. 설정된 비전 모델이 없거나
        // 실패하면 생성 메타/파일명으로 폴백하고, 비전 지원 본 모델은 원본도 직접 본다.
        const seen = await this.plugin.phone.describeImage(bytes, file.type, {
          hasMeta: !!meta,
        });
        this.pendingImages.push({
          id: uuidv4(),
          name: file.name,
          mediaType: file.type || mediaTypeFromName(file.name),
          bytes,
          caption:
            seen ??
            meta?.description ??
            (file.name.replace(/\.[^.]+$/, "") || "Attached image"),
          objectUrl: URL.createObjectURL(file),
        });
        this.renderAttachmentPreview();
      }
      if (files.length > room) {
        new Notice(`사진은 한 메시지에 최대 ${MAX_CHAT_IMAGES}장까지 첨부할 수 있습니다.`);
      }
      await this.warnIfNoVisionReader();
    } catch (err) {
      new Notice(`사진 첨부 실패: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.attachmentProcessing = false;
      this.updateSendButton();
      this.inputEl?.focus();
    }
  }

  private async warnIfNoVisionReader(): Promise<void> {
    if (!this.sessionFile) return;
    const settings = await this.plugin.resolveActiveSettings(this.sessionFile);
    const active = settings.modelProfileId
      ? this.ai.getProfileById(settings.modelProfileId)
      : this.ai.getDefaultGenerationProfile();
    const fallback = this.ai.getProfileById(this.plugin.data.phone?.visionProfileId);
    if (active?.supportsVision || fallback?.supportsVision) return;
    new Notice(
      "현재 모델은 사진을 직접 볼 수 없고 사진 읽기 모델도 설정되지 않았습니다. 우측 모델 설정에서 비전 지원 챗 모델을 선택하세요."
    );
  }

  private renderAttachmentPreview(): void {
    const host = this.attachmentPreviewEl;
    if (!host) return;
    host.empty();
    for (const item of this.pendingImages) {
      const chip = host.createDiv({ cls: "ggai-chat-attach-chip" });
      const img = chip.createEl("img", { attr: { src: item.objectUrl, alt: item.caption } });
      img.addEventListener("click", () =>
        openImageLightbox([{ src: item.objectUrl, caption: item.caption }])
      );
      const remove = chip.createEl("button", {
        cls: "clickable-icon ggai-chat-attach-remove",
        attr: { "aria-label": "첨부 제거" },
      });
      setIcon(remove, "x");
      remove.addEventListener("click", () => {
        const index = this.pendingImages.findIndex((image) => image.id === item.id);
        if (index < 0) return;
        const [removed] = this.pendingImages.splice(index, 1);
        URL.revokeObjectURL(removed.objectUrl);
        this.renderAttachmentPreview();
        this.updateSendButton();
      });
    }
  }

  private clearPendingImages(): void {
    for (const image of this.pendingImages) URL.revokeObjectURL(image.objectUrl);
    this.pendingImages = [];
    this.attachmentPreviewEl?.empty();
  }

  private async savePendingImages(): Promise<SessionImageAttachment[]> {
    if (!this.sessionFile) return [];
    const saved: SessionImageAttachment[] = [];
    for (const item of this.pendingImages) {
      const ext = safeImageExtension(item.name, item.mediaType);
      const path = await this.store.saveSessionAsset(
        this.sessionFile,
        `chat-${Date.now()}-${item.id}.${ext}`,
        item.bytes
      );
      saved.push({
        id: item.id,
        kind: "image",
        path,
        mediaType: item.mediaType,
        name: item.name,
        caption: item.caption,
        createdAt: Date.now(),
      });
    }
    return saved;
  }

  // ── 전송 / 생성 ──────────────────────────────────────────────────

  private sending = false;
  private preparing = false;

  private async handleSend(): Promise<void> {
    if (this.generation) { this.generation.abort.abort(); return; }
    if (this.sending || this.preparing || this.attachmentProcessing || !this.sessionFile || (this.plugin.isSessionChanging?.(this.sessionFile) || isSessionGenerating(this.app.workspace, this.sessionFile, this))) return;
    if (!this.session) return;
    const work = this.store.acquireSessionWork(this.session);
    if (!work) return;
    this.sending = true;
    try { this.updateSendButton(); await this.sendMessage(work); }
    catch (err) { new Notice("전송 실패: " + (err instanceof Error ? err.message : String(err))); }
    finally { work.release(); this.sending = false; this.updateSendButton(); }
  }

  private async sendMessage(work: SessionWorkLease): Promise<void> {
    if (!this.session || !this.sessionFile || !this.store.ownsSessionWork(this.session, work)) return;
    const session = this.session;
    if (this.generation) {
      this.generation.abort.abort();
      return;
    }
    this.cancelAutoChain();
    if (!(await this.prepareChatGeneration()) || this.session !== session) return;
    if (!this.session || !this.sessionFile) return;

    const text = this.inputEl?.value.trim() ?? this.inputDraft.trim();
    const hasImages = this.pendingImages.length > 0;
    // 양방향 번역 — 내 언어로 친 메시지를 스토리 원문 언어로 변환해 저장한다.
    // 실패/취소 시 전송하지 않고 입력창의 원문을 그대로 남긴다 (조용한 유실 금지).
    let messageText = text;
    if (text && this.bidirectional()) {
      if (this.bidiSending) return; // 변환 대기 중 재전송 방지 (더블 클릭/Enter)
      this.bidiSending = true;
      let conv;
      try {
        conv = await this.plugin.bidirectional.convertChatMessage(this.sessionFile, text, {
          origin: this.storeOrigin,
        });
      } finally {
        this.bidiSending = false;
      }
      if (this.session !== session || !this.sessionFile) return; // 변환 중 세션이 바뀌었을 수 있다
      if (!conv.ok) {
        // 취소도 알린다 — 우리가 취소 신호를 준 적 없는 경로라 사실상 Core 의
        // 요청 시간 초과다. 조용히 넘기면 "전송이 안 됐는데 이유가 없는" 상태가 된다.
        new Notice(
          conv.cancelled
            ? "양방향 변환이 중단됐습니다(요청 시간 초과/취소) — 입력은 그대로 남아 있습니다."
            : "양방향 변환 실패: " +
              (conv.errors[0] ?? "알 수 없는 오류") +
              " — 입력은 그대로 남아 있습니다."
        );
        return;
      }
      messageText = conv.text;
    }
    if (hasImages && !messageText) messageText = "사진을 첨부했습니다.";
    if (messageText) {
      const attachments = hasImages ? await this.savePendingImages() : [];
      if (this.session !== session) return;
      const parentText = this.store.getSessionText(this.session);
      const node: SessionNode = {
        id: uuidv4(),
        parent: this.session.meta.activeLeafId,
        kind: "user-write",
        patches: [
          {
            op: "append",
            spans: [
              {
                author: "user",
                text: (parentText.length > 0 ? CHAT_MESSAGE_SEPARATOR : "") + messageText,
              },
            ],
          },
        ],
        createdAt: Date.now(),
        ...(attachments.length ? { attachments } : {}),
      };
      const accepted = this.store.appendSessionMessage(this.session, {
        expectedLeafId: node.parent!, expectedText: parentText, node,
      });
      if (!accepted.ok) {
        new Notice("메시지를 추가하지 못했습니다. 작성 중인 입력과 첨부는 그대로 남아 있습니다.");
        return;
      }
      if (this.inputEl) {
        this.inputEl.value = "";
        this.inputDraft = "";
        this.autosizeInput();
      }
      if (attachments.length) this.clearPendingImages();
      const saved = await this.persistSession("메시지 저장 실패");
      this.followTail = true;
      this.renderMessages();
      if (!saved) return;
      // 사용자 입력도 서사 진행 — 확장 훅(폰 키워드/방송 감지 등)이 생성과 같은
      // 자격으로 돈다. 전송 흐름을 막지 않게 백그라운드.
      void this.plugin.extensions.runUserText({
        sessionFile: this.sessionFile,
        nodeId: node.id,
        text: messageText,
      });
    }

    // 그룹 챗 — 발화자 결정(지목 > 이름 불림 > 가중 랜덤) + 자동 연쇄 라운드 시작.
    // 지목(핀) 중이면 그 캐릭터 1명만 답한다 (연쇄 없음).
    if (this.isGroupChat() && !this.pinnedSpeakerId) {
      this.autoChainRemaining = this.maxAutoReplies() - 1;
    }
    await this.runGeneration(this.session.meta.activeLeafId, "ai-continue", {
      speakerId: this.chooseSpeakerForNext(),
      chain: true,
    }, work);
  }

  private async runGeneration(
    parentId: string,
    kind: "ai-continue" | "ai-regen",
    opts?: {
      /**
       * 수정 보존 갈아끼우기 — 부모 본문의 이 오프셋부터 끝(=마지막 AI 메시지
       * 구간)을 지우고 새 메시지를 붙인다. 컨텍스트에서도 그 메시지를 제외.
       */
      replaceFrom?: number;
      /** 그룹 챗 발화자 (멤버 시나리오 stella.id) — 노드 귀속 + 전송본 반영. */
      speakerId?: string;
      /** 그룹 챗 자동 연쇄의 한 스텝 — 성공 시 다음 발화자를 예약한다. */
      chain?: boolean;
    },
    inheritedWork?: SessionWorkLease
  ): Promise<void> {
    if (!this.session || !this.sessionFile || this.preparing || this.generation || (this.plugin.isSessionChanging?.(this.sessionFile) || isSessionGenerating(this.app.workspace, this.sessionFile, this))) return;
    const work = inheritedWork ?? this.store.acquireSessionWork(this.session);
    if (!work || !this.store.ownsSessionWork(this.session, work)) return;
    this.preparing = true;
    try { await this.runGenerationInner(parentId, kind, opts, work); }
    catch (err) { new Notice("생성 실패: " + (err instanceof Error ? err.message : String(err))); }
    finally { if (!inheritedWork) work.release(); this.preparing = false; this.updateSendButton(); }
  }

  private async runGenerationInner(
    parentId: string,
    kind: "ai-continue" | "ai-regen",
    opts: {
      /**
       * 수정 보존 갈아끼우기 — 부모 본문의 이 오프셋부터 끝(=마지막 AI 메시지
       * 구간)을 지우고 새 메시지를 붙인다. 컨텍스트에서도 그 메시지를 제외.
       */
      replaceFrom?: number;
      /** 그룹 챗 발화자 (멤버 시나리오 stella.id) — 노드 귀속 + 전송본 반영. */
      speakerId?: string;
      /** 그룹 챗 자동 연쇄의 한 스텝 — 성공 시 다음 발화자를 예약한다. */
      chain?: boolean;
    } | undefined,
    work: SessionWorkLease
  ): Promise<void> {
    if (!this.session || !this.sessionFile || this.generation) return;
    if (!this.store.ownsSessionWork(this.session, work)) return;
    const session = this.session;
    this.exitParaSelectMode();
    if (!this.ai.isAvailable()) {
      new Notice("GGAI Core 가 활성화되어 있지 않습니다.");
      return;
    }

    const sessionFile = this.sessionFile;
    await runSessionGeneration(async () => {
      const preparationIsCurrent = (): boolean =>
        !this.closed && this.session === session && this.sessionFile === sessionFile &&
        this.store.ownsSessionWork(session, work);
      const prepared = await prepareSessionGeneration({
        isCurrent: preparationIsCurrent,
        beforeGeneration: async () => { await this.qrBar?.runAuto("executeBeforeGeneration"); },
        captureDocument: () => ({
          expectedLeafId: session.meta.activeLeafId,
          expectedParentText: this.store.getSessionText(session, parentId),
        }),
        readContext: async () => undefined,
        pickPreset: () => this.plugin.pickRotationPreset(),
        plan: (_context, rotationPreset) => planSessionRequest(this.plugin, sessionFile, {
          leafId: parentId,
          excludeTailAssistant: opts?.replaceFrom != null,
          speakerId: opts?.speakerId,
          settingsOverride: rotationPreset ? presetToGenerationOverride(rotationPreset) : undefined,
        }),
      });
      if (!prepared.ok || !preparationIsCurrent()) return;
      const { plan } = prepared;
      if ("error" in plan) {
        new Notice(plan.error);
        return;
      }
      const expectedGenerationLeaf = prepared.snapshot.expectedLeafId;
      const expectedGenerationParentText = prepared.snapshot.expectedParentText;
      const profile = plan.profile;
      const payload = plan.payload;
      const trimIncomplete = session.meta.trimIncomplete === true;
      // 변수·로어북 진행은 결과가 남았을 때만 확정한다.

      const parentFullText = expectedGenerationParentText;
      // 갈아끼우기면 "지운 뒤" 길이 기준으로 구분자/후처리 기준 텍스트를 잡는다.
      const baseLen = Math.min(
        opts?.replaceFrom ?? parentFullText.length,
        parentFullText.length
      );
      const parentText = parentFullText.slice(0, baseLen);
      const sep = baseLen > 0 ? CHAT_MESSAGE_SEPARATOR : "";

      // 빈 응답으로 무산되면 원래 보던 리프로 복귀 (재생성 변형 선택 보존).
      const nodeId = uuidv4();
      const appendPatch = {
        op: "append" as const,
        spans: [{ author: "ai" as const, text: sep }],
      };
      const patches: Patch[] =
        baseLen < parentFullText.length
          ? [{ op: "delete", from: baseLen, to: parentFullText.length }, appendPatch]
          : [appendPatch];
      const node: SessionNode = {
        id: nodeId,
        parent: parentId,
        kind,
        patches,
        createdAt: Date.now(),
        gen: { model: profile.model, tokensIn: 0, tokensOut: 0, profile: profile.name },
      };
      // 그룹 챗 — 이 메시지의 발화자 귀속 (라벨/재생성/다음 발화자 결정 재료).
      if (this.isGroupChat() && opts?.speakerId && this.memberOf(opts.speakerId)) {
        node.speaker = opts.speakerId;
      }
      return {
        nodeId, ai: this.ai,
        request: { payload, profileId: profile.id, paramsOverride: plan.paramsOverride, label: "대화" },
        canStart: preparationIsCurrent,
        isCurrent: () => this.session === session && !!this.sessionFile &&
          this.generation?.nodeId === nodeId && session.meta.activeLeafId === nodeId,
        begin: () => this.store.beginSessionGeneration(session, {
          expectedLeafId: expectedGenerationLeaf, expectedParentText: expectedGenerationParentText, node,
        }, work),
        update: text => this.store.updateSessionGeneration(session, nodeId, sep + text),
        finish: input => this.store.finishSessionGeneration(session, nodeId, input),
        release: () => this.store.releaseSessionGeneration(session, nodeId),
        consumed: { variables: plan.updatedVariables, timingStates: plan.output.updatedTimingStates },
        responsePolicy: payload.kind === "text" && payload.chatNames ? {
          transformTextResponse: text => trimChatCompletionOutput(text, payload.chatNames!),
        } : undefined,
        normalizeOutput: payload.kind === "chat" && payload.names
          ? text => trimChatCompletionOutput(text, payload.names!, { dropIncompleteTail: false }) : undefined,
        hasContent: text => text.trim().length > 0,
        trimIncomplete,
        applyRegex: text => applyRawRegexToGeneration(this.plugin, sessionFile, text),
        onRejected: () => { new Notice("세션이 변경되었거나 생성 중이어서 새 생성을 시작하지 않았습니다."); },
        onStarted: state => {
          this.generation = state;
          this.followTail = true;
          this.followCapNodeId = nodeId;
          this.followParked = false;
          this.followAutoTop = null;
          this.renderMessages();
          this.updateSendButton();
        },
        onResponse: (_event, state) => this.paintStreamBubble(state.accumulatedText),
        onNormalized: state => this.paintStreamBubble(state.accumulatedText),
        onError: (error, aborted) => {
          if (!aborted) new Notice("생성 실패: " + ((error as Error)?.message ?? String(error)));
        },
        onSettled: ({ blank, aborted }) => {
          if (blank && !aborted) new Notice("AI 응답이 비어 있어 저장하지 않았습니다.");
          // 따라가기 상한은 여기서 풀지 않는다 — 저장 뒤 마지막 다시 그리기(afterSave)까지 살아 있어야
          // 한 번에 도착한 긴 답변도 첫 줄에서 멈춘다. 해제는 onReleased.
          this.generation = null;
        },
        completion: ({ text: generatedText, aborted }) => {
          const completionLeaf = session.meta.activeLeafId;
          const completionNode = session.nodes[completionLeaf];
          const completionIsCurrent = (): boolean =>
            !this.closed && this.session === session && !!this.sessionFile &&
            this.store.ownsSessionWork(session, work) &&
            session.meta.activeLeafId === completionLeaf && session.nodes[completionLeaf] === completionNode;
          return {
            isCurrent: completionIsCurrent,
            // 탭을 닫거나 다른 대화로 바꿔도 받은 글은 그 세션에 저장한다(뷰가 아닌 세션 기준).
            canSave: () => this.store.ownsSessionWork(session, work) && !this.store.getSessionRuntimeState(session).deleted,
            save: () => this.saveGeneratedSession(session, aborted ? "부분 생성 저장 실패" : "생성 결과 저장 실패"),
            afterSave: () => {
              this.renderMessages();
              this.updateSendButton();
            },
            // 저장된 결과의 후처리(자동 번역·삽화·요약)는 결과 노드가 세션에 남아 있으면 실행한다 —
            // 사용자가 곧바로 이어 쓰거나 되돌려 화면 위치가 바뀌어도 빠지지 않게(마무리 파이프 규칙).
            canComplete: () => this.store.ownsSessionWork(session, work) &&
              !this.store.getSessionRuntimeState(session).deleted && !!session.nodes[nodeId],
            complete: () => this.plugin.extensions.runGenerationComplete({
              sessionFile: this.store.getSessionRuntimeState(session).file ?? this.sessionFile!,
              nodeId, generatedText, parentText, profile,
            }),
            afterComplete: () => { if (opts?.chain) this.scheduleAutoChain(); },
          };
        },
        onReleased: () => {
          if (this.followCapNodeId === nodeId) this.clearFollowCap();
          if (this.generation?.nodeId === nodeId) {
            this.cancelStreamPaint();
            this.generation = null;
            this.updateSendButton();
          }
        },
      };
    });
  }

  /** 스트리밍 텍스트 반영 — IME 조합 중에는 화면 갱신을 조합 종료 뒤로 미룬다. */
  private streamPaintRaf: number | null = null;

  private cancelStreamPaint(): void {
    if (this.streamPaintRaf != null) window.cancelAnimationFrame(this.streamPaintRaf);
    this.streamPaintRaf = null;
  }

  private paintStreamBubble(text: string): void {
    if (this.streamPaintRaf != null) return;
    this.streamPaintRaf = window.requestAnimationFrame(() => {
      this.streamPaintRaf = null;
      this.paintStreamBubbleNow(this.generation?.accumulatedText ?? text);
    });
  }

  private paintStreamBubbleNow(text: string): void {
    const bubble = this.streamBubbleEl;
    if (!bubble) return;
    if (isImeComposing()) {
      if (this.streamPaintQueued) return;
      this.streamPaintQueued = true;
      runWhenImeIdle(() => {
        this.streamPaintQueued = false;
        const gen = this.generation;
        if (gen && this.streamBubbleEl) {
          this.streamBubbleEl.setText(gen.accumulatedText);
          this.scrollTailIfFollowing();
        }
      });
      return;
    }
    bubble.setText(text);
    this.scrollTailIfFollowing();
  }

  // ── 저장/보조 ────────────────────────────────────────────────────

  /** 생성 결과 저장 — 화면이 지금 보고 있는 세션이 아니라 생성이 속한 세션 객체를 저장한다. */
  private async saveGeneratedSession(session: StellaSession, errorPrefix: string): Promise<boolean> {
    const file = this.store.getSessionRuntimeState(session).file;
    if (!file) return false;
    try {
      await this.store.saveSession(file, session, { origin: this.storeOrigin });
      return true;
    } catch (err) {
      console.warn("[GGAI Stella] " + errorPrefix + ":", err);
      return false;
    }
  }

  private async persistSession(errorPrefix: string, silent = false): Promise<boolean> {
    if (!this.session || !this.sessionFile) return false;
    try {
      await this.store.saveSession(this.sessionFile, this.session, {
        origin: this.storeOrigin,
      });
      return true;
    } catch (err) {
      console.warn("[GGAI Stella] " + errorPrefix + ":", err);
      return false;
    }
  }

  private updateSendButton(): void {
    const btn = this.sendBtn;
    if (!btn) return;
    btn.disabled =
      !this.generation &&
      (this.preparing || this.sending || this.attachmentProcessing);
    btn.empty();
    setIcon(btn, this.generation ? "square" : "send");
    btn.toggleClass("is-generating", this.generation != null);
    btn.setAttr("aria-label", this.generation ? "생성 중단" : "전송");
  }

  private autosizeInput(): void {
    const ta = this.inputEl;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 160) + "px";
  }

  private scrollToBottom(): void {
    const el = this.messagesEl;
    if (el) el.scrollTop = el.scrollHeight;
  }

  /**
   * 생성 중 꼬리 따라가기. 단, 생성 중인 답변의 첫 줄이 화면 맨 위에 닿으면 거기서 멈춘다
   * (`followCapNodeId`). 그 뒤 글은 화면 아래로 쌓이고, 사용자가 읽으며 내려간다.
   */
  private scrollTailIfFollowing(): void {
    if (!this.followTail) return;
    const el = this.messagesEl;
    if (!el) return;
    const tail = Math.max(0, el.scrollHeight - el.clientHeight);
    const cap = this.followCapScrollTop(el);
    if (cap != null && tail >= cap) {
      this.followAutoTop = cap;
      el.scrollTop = cap;
      this.followTail = false;
      this.followParked = true;
      return;
    }
    this.followAutoTop = tail;
    el.scrollTop = el.scrollHeight;
  }

  /** 생성 중인 답변 줄의 맨 위가 화면 맨 위에 오는 scrollTop. 잴 수 없으면 null(상한 없이 따라감). */
  private followCapScrollTop(el: HTMLElement): number | null {
    if (!this.followCapNodeId || el.clientHeight <= 0) return null;
    // 생성이 끝나 일반 말풍선으로 다시 그려진 뒤에도 같은 답변 줄을 찾는다(노드 기준).
    const row = el.querySelector<HTMLElement>(`.ggai-chat-msg[data-node-id="${this.followCapNodeId}"]`);
    if (!row) return null;
    const top = el.scrollTop + (row.getBoundingClientRect().top - el.getBoundingClientRect().top);
    return Math.max(0, Math.round(top - CHAT_FOLLOW_CAP_MARGIN_PX));
  }

  private clearFollowCap(): void {
    this.followCapNodeId = null;
    this.followParked = false;
    this.followAutoTop = null;
  }
}

/** 현실 시각을 "년-월-일" 로컬 날짜 키로 — 날짜 구분선 경계 판정용. */
function dayKeyOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** 날짜 구분선 라벨 — 오늘/어제는 말로, 그 외는 "M월 D일 (요일)" (다른 해면 연도). */
function formatDateDivider(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const key = dayKeyOf(ts);
  if (key === dayKeyOf(now.getTime())) return "오늘";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key === dayKeyOf(yesterday.getTime())) return "어제";
  const weekday = ["일", "월", "화", "수", "목", "금", "토"][d.getDay()];
  const md = `${d.getMonth() + 1}월 ${d.getDate()}일 (${weekday})`;
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}년 ${md}`;
}

function mediaTypeFromName(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "avif") return "image/avif";
  return "image/png";
}

function safeImageExtension(name: string, mediaType: string): string {
  const fromName = name.split(".").pop()?.toLowerCase();
  if (fromName && ["png", "jpg", "jpeg", "webp", "gif", "avif"].includes(fromName)) {
    return fromName;
  }
  return mediaType === "image/jpeg"
    ? "jpg"
    : mediaType === "image/webp"
      ? "webp"
      : mediaType === "image/gif"
        ? "gif"
        : mediaType === "image/avif"
          ? "avif"
          : "png";
}

/** 글 끝에 caret 배치 — 수정 버튼으로 편집칸을 열었을 때의 커서 자리. */
function placeCaretAtEnd(el: HTMLElement): void {
  const doc = el.ownerDocument;
  const sel = doc.defaultView?.getSelection();
  if (!sel) return;
  const range = doc.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * <p> 블록 안에서 클릭한 줄 순번 — 클릭 지점 앞에 있는 <br> 개수.
 * 단일 줄바꿈은 <br> 로 그려지므로, 줄 = tokenizeParagraphs 의 문단 단위와 같다.
 */
function lineIndexInBlock(block: HTMLElement, e: MouseEvent): number {
  const doc = block.ownerDocument as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const range = doc.caretRangeFromPoint?.(e.clientX, e.clientY) ?? null;
  const node =
    range && block.contains(range.startContainer) ? range.startContainer : null;
  if (!node) return 0;
  let line = 0;
  const walker = doc.createTreeWalker(block, NodeFilter.SHOW_ALL);
  let cur: Node | null;
  while ((cur = walker.nextNode())) {
    if (cur === node || (cur instanceof Element && cur.contains(node))) {
      return line;
    }
    if (cur.nodeName === "BR") line++;
  }
  return line;
}

/** `.../SESSIONS/<세션>/session.json` → 시나리오 폴더의 scenario.json 경로. */
function scenarioFileOfSessionFile(sessionFile: string): string | null {
  const parts = sessionFile.split("/");
  if (parts.length < 6 || parts[parts.length - 3] !== "SESSIONS") return null;
  return parts.slice(0, -3).join("/") + "/scenario.json";
}

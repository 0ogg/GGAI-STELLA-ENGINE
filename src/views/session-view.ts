import { isSessionGenerating } from "./session-host";
import { adoptTranslationBoundaryText } from "./translation-boundary";
import { NovelEditor, type NovelMark, type NovelWidget } from "./novel-editor";
import { nodeImageAttachments } from "../session/media-contributions";
import { buildChatMessages } from "../util/chat-messages";
import { inlineAnchorOffset } from "../util/illustration-anchors";
import { buildCharacterAssetMacros } from "../util/character-assets";
import { createSessionImageWidget, placeSessionImageWidget, type SessionImageItem } from "./session-image-widget";
import { ItemView, Menu, Notice, Platform, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import {
  VIEW_TYPE_CHAT_SESSION,
  VIEW_TYPE_DASHBOARD,
  VIEW_TYPE_SESSION,
} from "../constants";
import type StellaEnginePlugin from "../main";
import { AIService, type GenerationProfileLite } from "../services/ai-service";
import type { ProSpliceOp } from "../services/pro-service";
import { StellaStore, type SessionChangeDetail } from "../state/store";
import { projectTranslationDocument } from "../session/translation-document";
import { openTranslationEdit, buildTranslationEditCommand, acceptTranslationEdits, type LinkedTranslationEdit } from "../session/translation-editor";
import { translationStamp, type TranslationOperation } from "../session/translation-command";
import type {
  Patch,
  SessionNode,
  Span,
  StellaSession,
  TurnKind,
} from "../types/session";
import { paramsToOverride as buildParamsOverride } from "../util/generation-params";
import {
  applyMacros,
  renderMacrosCompact,
  compactDisplayToRaw,
  compactRawToDisplay,
  type MacroContext,
  type CompactMacroRender,
} from "../util/macros";
import { planSessionRequest } from "../util/build-session-context";
import { cardDepthPromptText } from "../util/context-builder";
import { applyRawRegexToGeneration } from "../util/session-regex";
import type { SessionWorkLease } from "../session/work-coordinator";
import { prepareSessionGeneration } from "../session/generation-preparation";
import { runSessionGeneration } from "../session/generation-execution";
import {
  isDefaultDatedSessionName,
  requestSessionTitle,
} from "../util/session-title";
import type { PromptPresetParams } from "../types/prompt";
import type {
  SessionTranslations,
  SessionIllustrations,
  IllustrationVariant,
} from "../types/media";
import type { TranslationOutputMode } from "../types/preset";
import { presetToGenerationOverride } from "../types/preset";
import {
  getActiveIllustration,
  listIllustrationVariants,
  removeIllustrationVariant,
  resolveIllustrationOutput,
  setActiveIllustrationVariant,
  toggleIllustrationFavorite,
} from "../util/illustrations";
import { computeIllustrationAnchors } from "../util/illustration-anchors";
import type { IllustrationAnchor } from "../util/illustration-anchors";
import { computeNoteAnchors, type NoteAnchor } from "../util/note-anchors";
import type { SessionNote, SessionNotes } from "../types/note";
import { createNoteWidgetEl, updateNoteWidgetEl } from "./note-widget";
import { createSpeakerLabelEl } from "./speaker-label-widget";
import type { SessionNodeMetaMap } from "../types/node-meta";
import { hiddenNodeIds } from "../types/node-meta";
import { generatorSpanRanges, nodeSpanRanges } from "../util/node-segments";
import { buildBodyRuns } from "../util/body-runs";
import { inlineMarkdownClass, inlineMarkdownMatches } from "../util/markdown-inline";
import { sendableTextOf } from "../util/ai-body-text";
import { sessionTitleInstruction } from "../services/session-title-service";
import {
  computeSpeakerLabelAnchors,
  type SpeakerLabelAnchor,
} from "../util/speaker-anchors";
import { computeLatestAiMarkerOffset } from "../util/ai-start-marker";
import { isImeComposing, runWhenImeIdle } from "./edit-guard";
import { reportSessionFailure } from "./report-failure";
import { IllustrationCarousel } from "./illustration-carousel";
import {
  IllustrationGalleryModal,
  illustrationCaption,
  shareGalleryImageToNetwork,
  type GalleryItem,
} from "./gallery-modal";
import { IllustrationRegenModal } from "./illustration-regen-modal";
import { ParagraphRegenModal } from "./paragraph-regen-modal";
import type { SessionRangeSource } from "../session/range-anchor";
import { ViewStylePopover } from "./view-style-popover";
import { clampSessionViewStyle, type SessionViewStyle } from "../util/view-style";
import {
  listParagraphRanges,
  paragraphIndexAtOffset,
} from "../util/paragraph-regen";
import {
  nodeAnchorToOffset,
  offsetToNodeAnchor,
  type SessionScrollAnchor,
} from "../util/session-anchor";
import { attachLongPress } from "../util/long-press";
import {
  attachTapToEdit,
  beginEdit,
  setEditAllowed,
} from "../util/tap-to-edit";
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
  BAR_SAVE,
  BAR_TRANSLATE,
} from "../util/session-bar-layout";
import { SessionQuickReplyBar } from "./session-quick-reply-bar";
import type { AutoExecuteFlagKey } from "../types/quick-reply";
import { composeSummaryContextForPath } from "../util/summarize-session";
import {
  collectUntranslatedParagraphs,
  getActiveTranslation,
  getPendingReflection,
  hasTranslation,
  lastParagraphSource,
  takeRecentParagraphsByChars,
  tokenizeParagraphs,
  type ParagraphToken,
} from "../util/translate-paragraphs";
import type {
  TranslatePreviewResult,
  TranslateResult,
} from "../services/translation-service";
import { ChoiceModal, ConfirmModal } from "./modals";
import { buildSessionMenu, sessionListItemOf } from "./session-menu";
import type { ScenarioListItem } from "../util/scan-scenarios";
import { rangePatch, type TextDiff } from "../util/session-diff";
import {
  applyPatch,
  pathToLeaf,
  spansLength,
  spansToText,
} from "../util/session-text";

import {
  getChildren,
  getDeepestLatestDescendant,
  getSiblings,
  isAINode,
} from "../util/session-tree";
import { uuidv4 } from "../util/uuid";

/**
 * SessionView — 소설(novel) 모드 세션창. 본문 직접 편집(B2) + 분기/AI 이어쓰기(B3).
 *
 * ?紐꾩춿 UX (B2):
 *  - `<div contenteditable="plaintext-only">` 로 본문 전체를 직접 편집. AI/사용자 구간은 `<span class>` 로만 구분.
 *  - 타이핑마다 전체를 다시 그리지 않고, baseline 대비 변경분만 `pendingDiff` 로 누적한다(노드는 커밋 시점에만 생성).
 *  - 편집 커밋 판정: caret 이 pending 구간 밖으로 벗어나면 즉시 커밋, 아니면 idle/blur 를 기다린다.
 *  - 1.5s 입력 idle 또는 blur 에서 pending 편집을 커밋한다.
 *  - Ctrl+Z = activeLeaf 를 parent 로(redoStack 에 push). Ctrl+Y / Ctrl+Shift+Z = redoStack pop.
 *  - 커밋(새 편집/분기 이동)이 일어나면 redoStack 을 비운다(되돌리기 이후 다르게 이어쓰면 옛 redo 후보가 무의미해지므로).
 *
 * 분기 UX (B3):
 *  - [이어쓰기] = activeLeaf 의 child + AI append (kind=ai-continue).
 *  - [재생성]   = activeLeaf 의 parent 밑 sibling + AI append (kind=ai-regen). AI 노드에서만 활성.
 *  - [◀ n/m ▶] = 같은 parent 의 형제(자식) 사이 이동.
 *  - [최신]     = activeLeaf 를 이 분기의 가장 최근 leaf 로 이동(더 깊은 자손이 있을 때만 활성).
 *  - AI 스트리밍 중엔 노드 텍스트를 실시간 갱신. 실제 호출은 GGAI Core 경유(B4 참조).
 *
 * B2 편집과 B3 분기는 스펙의 "확정=sibling" 규칙과 B2 의 child 규칙을 함께 지킨다.
 * 두 로직을 뒤섞지 않고 함수 단위로 분리해 UX 일관성을 유지한다.
 */
export interface SessionViewState {
  sessionFile?: string;
  stellaPanel?: boolean;
  /** 세션을 열 때 이 노드의 삽화로 스크롤 포커스 (갤러리 "이 분기로 이동"). */
  focusIllustrationNode?: string;
}

const IDLE_COMMIT_MS = 1500;
/** 새 글의 첫 줄을 화면 맨 위에 세울 때 위에 남기는 여백(px). */
const FOLLOW_CAP_MARGIN_PX = 12;

/** 번역 뷰의 문단 편집 블록 하나 (translationBlocks 항목). */
interface TranslationBlock {
  edit: LinkedTranslationEdit;
  stamp: string;
  hash: string;
  source: string;
  baseline: string;
  /** 이 문단의 baseline 본문 시작 char offset (노드 앵커 계산용). */
  offset: number;
  el: HTMLElement;
  timer: number | null;
}
/**
 * 번역 편집면의 커서 자리 — 재렌더를 사이에 두고 되돌리기 위한 데이터 좌표.
 * `focused` = 재렌더 직전에 편집면이 포커스를 갖고 있었는가(그때만 되돌린다).
 */
type TranslationCaret =
  | ({ focused: boolean } & ({ draft: number } | { hash: string; occurrence: number; element: HTMLElement; offset: number }))
  | null;
/**
 * 일괄 번역이 이 분량을 넘으면 실행 전 확인 다이얼로그 (실수로 전체 텍스트 전송 방지).
 * "최근 분량만" 선택도 같은 글자 수로 끊는다 — 문단 개수로 끊으면 대사가 많은
 * 구간에서 한 번에 몇백 자밖에 안 들어가 같은 생성분을 여러 번 돌려야 했다.
 */
const TRANSLATE_CONFIRM_CHARS = 2000;
/** "전체 번역" 선택이 이 문단 수 이상이면 한 번 더 경고. */
const TRANSLATE_FULL_WARN_PARAGRAPHS = 20;

/**
 * 옵시디언 커맨드 → 세션 액션 (main.ts addCommand 라우팅).
 * 하단 툴바 / 뷰어 바 버튼과 1:1 대응 — 같은 핸들러를 단축키로도 실행한다.
 */
export type SessionViewCommand =
  | "continue"
  | "regenerate"
  | "toggle-translation"
  | "prev-branch"
  | "next-branch"
  | "quicksave"
  | "batch-translate"
  | "illustrate"
  | "gallery"
  | "lobby"
  | "undo"
  | "redo"
  | "jump-end"
  | "para-regen"
  | "auto-translate"
  | "auto-illustrate"
  | "undo-translate"
  | "view-style";

export class SessionView extends ItemView {
  private sessionFile: string | null = null;
  private stellaPanel = false;
  private session: StellaSession | null = null;

  /** 현재 커밋된 본문 스팬/문자열 — pending 편집(diff) 반영 전의 기준선. */
  private baselineSpans: Span[] = [];
  private baselineText = "";
  private displaySpans: Span[] = [];
  private displayText = "";
  private displayRender: CompactMacroRender = {
    text: "",
    runs: [],
    macroRanges: [],
  };
  private displayMacroCtx: MacroContext = { user: "User" };

  private pendingDiff: TextDiff | null = null;
  /**
   * 아직 확장 훅에 흘리지 않은 사용자 작성분 (타이핑 커밋마다 쌓고 이어쓰기
   * 직전에 1회 발송) + 그 마지막 노드 id.
   */
  private pendingUserText = "";
  private pendingUserNodeId: string | null = null;
  /**
   * 실제 사용자 입력으로 본문 DOM 이 바뀌었을 수 있음 표시. 순수 커서 이동
   * (selectionchange 만 발생)에는 false 라, 본문 전체를 문자열화·diff 하는 비용을
   * 건너뛴다. onBodyInput 이 세우고 syncPendingDiff 가 내린다.
   */
  private bodyDirty = false;
  private idleTimer: number | null = null;
  /** 편집 거절을 이미 알린 기준 원문. 같은 충돌 상태에서 멈출 때마다 알림이 반복되지 않게 한다. */
  private rejectedEditBaseline: string | null = null;
  /** 되돌린 노드 id 스택(redo 후보). 새 편집이나 분기 이동이 일어나면 비운다. */
  private get redoStack(): readonly string[] {
    return this.session ? this.store.getSessionRedoStack(this.session) : [];
  }

  private bodyWrapEl: HTMLElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private novelEditor: NovelEditor | null = null;
  private toolbarEl: HTMLElement | null = null;
  /** 빠른 답장(QR) 바 — 하단 툴바 바로 위. */
  private qrBar: SessionQuickReplyBar | null = null;
  /** true 면 DOM 재구성 중 — input/selectionchange 핸들러가 반응하지 않는다. */
  private suppressEvents = false;
  /**
   * IME(한글 등) 조합 진행 중 플래그. 조합 중에는 commitPending()이 body.empty() 로
   * 본문을 재구성하면 안 된다 — 조합이 깨지고 contenteditable 포커스가 풀려 다음
   * 입력이 씹힌다("입력 포커스 소실"). 편집기(user/scenario/lorebook)의 composing
   * 가드와 같은 목적. compositionend 시점에 밀린 편집을 반영한다.
   */
  private composing = false;
  private leafNavigationBusy = false;
  private undoPreviewVisible = false;
  /** 스크롤 위치 영속화 debounce 타이머. */
  private scrollSaveTimer: number | null = null;
  /** 리사이즈 재중앙 debounce 타이머 (슬라이드 애니메이션 중 매 프레임 재계산 방지). */
  private recenterTimer: number | null = null;
  /** 리사이즈 storm 동안 폭을 픽셀로 고정해 둔 요소들 (settle 시 해제). */
  private widthLockedEls: HTMLElement[] = [];
  /** 이번 render 에서 복원할 읽던 노드 앵커. 없으면 null(=끝으로). */
  private pendingAnchorRestore: SessionScrollAnchor | null = null;
  /** 세션을 열 때 이 노드의 삽화로 스크롤 (갤러리 이동). render 후 1회 적용. */
  private pendingIllustrationFocus: string | null = null;
  /** 마지막으로 파악한 읽던 위치(메모리) — 창 크기 변화/보기 전환 시 재중앙 기준. */
  private lastAnchor: SessionScrollAnchor | null = null;
  /**
   * render 후 아직 적용 못 한 복원 목표. 재시작/백그라운드 탭처럼 레이아웃 높이가
   * 0 일 때는 스크롤이 무효(=맨 위 방치)가 되므로, 크기가 실제로 잡히는 순간
   * ResizeObserver 가 재시도한다. "end" = 저장된 위치 없음 → 맨 아래로.
   */
  private restoreTarget: SessionScrollAnchor | "end" | null = null;
  /** 스크롤 → 메모리 앵커 갱신 rAF (디스크 저장과 별개로 즉시 추적). */
  private anchorCaptureRaf: number | null = null;
  /** 편집 중 커서를 키보드 위로 유지하는 rAF 스로틀. */
  private keepCaretRaf: number | null = null;
  /** 생성 중 꼬리 따라가기 — 사용자가 위로 스크롤하면 해제, 바닥으로 돌아오면 재개. */
  private followTail = false;
  /**
   * 이번 생성이 시작된 지점(raw offset). 새 글의 첫 줄이 화면 맨 위에 닿으면 따라가기를
   * 거기서 멈춘다 — 긴 생성이 끝난 뒤 처음부터 읽으려고 위로 되올리지 않게.
   * null = 상한 없음(멈춘 뒤 사용자가 직접 바닥으로 내려와 따라가기를 다시 켠 경우).
   */
  private followCapRaw: number | null = null;
  /** 상한에 닿아 멈춘 상태 — 이후 사용자가 바닥으로 내려오면 상한 없이 다시 따라간다. */
  private followParked = false;
  /** 따라가기가 마지막으로 대입한 scrollTop — 그 대입이 일으킨 scroll 이벤트를 사용자 스크롤과 구분. */
  private followAutoTop: number | null = null;
  /** 본문 영역 크기 변화 감지 — 보류된 복원 재시도 + 보던 노드 재중앙. */
  private resizeObserver: ResizeObserver | null = null;
  /** split 스크롤 체인 on/off (전역 영속, 분할바 사슬 버튼). */
  private chainScroll = true;
  /** 체인 되먹임 방지 — 최근 사용자 스크롤 패널만 sync 소스로 인정. */
  private syncLock: { source: "body" | "translation"; until: number } | null =
    null;
  private syncRafId: number | null = null;

  /** 세션이 속한 시나리오 캐시(표지/이름 등 표시용). loadSession + scenarios-changed 에서 갱신. */
  private cachedScenario: ScenarioListItem | null = null;

  // 하단 툴바 버튼 참조 — updateToolbar() 에서 활성/비활성 등을 갱신한다.
  private undoBtn: HTMLButtonElement | null = null;
  private redoBtn: HTMLButtonElement | null = null;
  private jumpEndBtn: HTMLButtonElement | null = null;
  private continueBtn: HTMLButtonElement | null = null;
  private regenBtn: HTMLButtonElement | null = null;
  private prevSibBtn: HTMLButtonElement | null = null;
  private nextSibBtn: HTMLButtonElement | null = null;
  private siblingIndicator: HTMLElement | null = null;
  /** 세션 메뉴(⋮) 버튼 — 보기 스타일 팝오버가 이 버튼 위에 뜬다. */
  private menuBtn: HTMLButtonElement | null = null;
  /** 하단 막대 아랫줄(공용 버튼 줄). */
  private bottomBar: SessionBottomBar | null = null;
  /** 본문 보기 스타일(문단 간격/들여쓰기/최대폭/폰트 배율) — 전역 PluginData, onOpen/렌더 시 로드. */
  private viewStyle: SessionViewStyle = clampSessionViewStyle(undefined);
  private viewStylePopover: ViewStylePopover | null = null;
  private viewToggleBtn: HTMLElement | null = null;

  // ── 번역 보기 (translations.json — 문단+내용 기준) ──
  /** 세션 번역 — store 캐시와 같은 참조. 저장은 store.saveSessionTranslations 경유. */
  private translations: SessionTranslations | null = null;
  /** 번역 보기 활성 여부 (replace 모드의 원문↔번역 토글). translations.displayMode 와 동기. */
  private translationViewActive = false;
  /** 번역 출력 방식 — session.meta.translation.output. replace=토글, split-h=좌우 2분할. */
  private outputMode: TranslationOutputMode = "replace";
  /** 번역 보기 오버레이 컨테이너 (bodyEl 형제). */
  private translationEl: HTMLElement | null = null;
  /** 2분할 모드의 드래그 분할바 (bodyEl 과 translationEl 사이). */
  private splitHandleEl: HTMLElement | null = null;
  /** 2분할 좌측(원문) 비율 0~1. 드래그로 조절, 뷰 인스턴스 동안 유지. */
  private splitRatio = 0.5;
  /**
   * 문단 편집 블록 — 세션창은 편집기가 기본 모드: 스팬을 그냥 고치면 그 문단의
   * 새 번역 variant 로 저장된다. 같은 내용 문단이 여러 번 나오면 블록도 여러 개
   * (번역은 해시로 공유). 배열 순서 = 문서 순서.
   */
  private translationBlocks: TranslationBlock[] = [];
  /** 번역 뷰 단일 편집 영역 (문단을 넘는 드래그 선택 + 직접 편집). */
  private translationEditEl: HTMLElement | null = null;
  /** 본문·번역 편집면의 편집 허용 상태(생성·준비 중 잠금). 새로 만든 편집면에도 적용한다. */
  private bodyEditable = true;
  /** 번역 편집 커밋 디바운스 타이머 (편집 영역 전체 공용). */
  private translationCommitTimer: number | null = null;
  /** 번역 패널을 다시 만드는 중 — 자기 자신을 재귀 호출하지 않기 위한 표식. */
  private translationRendering = false;

  // ── 집필 프로(PRO) 대기 문단 모델 — proWritingMode() 서브클래스 전용 ──
  /** 번역 뷰 끝의 이어쓰기(초고) 영역 — 아직 영어판에 없는 한국어. */
  private proPendingEl: HTMLElement | null = null;
  /** 이어쓰기 영역 텍스트 (재렌더 생존). */
  private proPendingDraft = "";
  /**
   * 대기함(`translations.proDraft`)에 마지막으로 확정된 초고 — 외부에서 대기함이
   * 바뀌었는지(설정 패널의 '반영 대기 취소') 판별하는 기준선. 뷰가 들고 있는 초고가
   * 이 값과 같으면 미저장 타이핑이 없다는 뜻이라 외부 값을 그대로 받아들인다.
   */
  private proSavedDraft = "";
  /**
   * 지금 화면에 그려져 있는 양방향 상태 — 설정 패널에서 '양방향 번역'을 켜고 끄면
   * kinds=["settings"] 이벤트만 오므로, 이 값과 달라진 순간에 번역 보기를 다시 그려
   * 초고 입력란을 즉시 띄우거나 없앤다 (설정 저장 → 화면 반영 사이의 공백 제거).
   */
  private proRenderedBidirectional = false;
  /** 진행 중 변환 — flush 가 완료를 기다렸다가 잔여분을 이어 변환한다. */
  private proConvertPromise: Promise<boolean> | null = null;
  /** 변환 중 잠근 문단들 — 성공/실패 시 해제. */
  private proLockedBlockEls: HTMLElement[] = [];
  /**
   * 지금 변환에 보낸 초고 프리픽스(원문 그대로). 성공하면 이만큼을 초고에서 덜어낸다.
   *
   * 예전엔 이 구간을 `contenteditable=false` 로 잠갔는데, 초고 전체가 변환에 실려
   * 가는 경우(커서가 초고 밖일 때·이어쓰기 flush) **초고 영역에 커서를 놓을 자리가
   * 없어져** 사용자가 친 글자가 바로 앞 문단 속으로 들어갔다(그 문단이 수정본으로
   * 커밋 → 다음 변환이 그 문단을 통째로 다시 씀 = "사이에 다른 문장이 끼어듦").
   * 변환은 수 초~수십 초라 그동안 글을 못 쓰는 것도 집필 도구로선 치명적이다.
   * → 잠그지 않고, 덜어낼 구간을 이 문자열로 기억한다.
   */
  private proInFlightTailPrefix = "";
  /** 번역 실행 중 — 중복 실행 방지 + 버튼 busy 표시. */
  private translating = false;
  /**
   * 문단 토큰화(=문단별 해시) 캐시 — baselineText 가 안 바뀌면 재계산하지 않는다.
   * 커서 이동/드래그 선택마다 본문 전체를 재해시하던 비용 제거(긴 세션 끊김 방지).
   * baselineText 는 문자열이라 참조 비교(===)가 안 바뀌면 O(1).
   */
  private paraTokenCache: { text: string; tokens: ParagraphToken[] } | null =
    null;

  // ── 삽화 (illustrations.json — 노드 기준, 인라인 표시) ──
  /** 세션 삽화 — store 에서 로드한 참조. */
  private illustrations: SessionIllustrations | null = null;
  private characterAssetFolders: string[] = [];
  private sessionImagePool = new Map<string, { el: HTMLElement; sig: string }>();
  /** 삽화 생성 중 — 중복 방지 + 버튼 busy. */
  private illustrating = false;
  /** 인라인 삽화 위젯들 (원문 본문/번역 편집 영역 안의 원자 블록) — 재배치 시 제거용. */
  private inlineIllusEls: HTMLElement[] = [];
  /**
   * 인라인 삽화 위젯 풀 — key = `b\n<nodeId>`(본문) / `t\n<nodeId>`(번역 편집 영역).
   * 재배치할 때 위젯을 **파괴하지 않고 DOM 이동으로 재사용**한다. 이미 로드된
   * <img> 를 그대로 옮기므로 리로드로 높이가 0으로 접혔다 되돌아오는 출렁임이
   * 없어, 재생성/삭제/자동 삽화 후 스크롤이 최상단으로 튀지 않는다. variant 가
   * 실제로 바뀐 노드의 캐러셀만 제자리에서 다시 그린다(sig 비교).
   */
  private inlineWidgetPool = new Map<
    string,
    { el: HTMLElement; carousel: IllustrationCarousel; sig: string }
  >();

  // ── 세션 노트 (notes.json — QR /comment, 노드 기준 인라인 표시) ──
  /** 세션 노트 — store 에서 로드한 참조. */
  private notes: SessionNotes | null = null;
  /** 인라인 노트 위젯들 (본문/번역 편집 영역 안의 글자 0개 원자 블록). */
  private inlineNoteEls: HTMLElement[] = [];
  /** 노트 위젯 풀 — key = `b\n<noteId>`(본문) / `t\n<noteId>`(번역). 접힘 상태 보존용. */
  private inlineNotePool = new Map<string, HTMLElement>();

  // ── 노드 부가 정보 (node-meta.json — AI 숨김 / 익명 발화자 이름표) ──
  private nodeMeta: SessionNodeMetaMap | null = null;
  /** 익명 발화자 이름표 위젯들 — 재배치마다 만들고 지운다(상태가 없다). */
  private speakerLabelEls: HTMLElement[] = [];
  /** 가장 최근 AI 생성 시작 마커(다섯 잎 꽃) — 재배치 시 제거용. */
  private aiStartMarkerEl: HTMLElement | null = null;
  /** 번역 뷰의 AI 생성 시작 마커 — 원문 패널과 별개로 추적/제거. */
  private aiStartMarkerTrEl: HTMLElement | null = null;
  /** 미번역 문단 일괄 번역 버튼 (뷰 헤더 액션 — PC/모바일 공통). */
  private batchTranslateBtn: HTMLElement | null = null;
  /** 번역 되돌리기 버튼 (탭=되돌리기/꾹=다시 적용, 뷰 헤더 액션 — PC/모바일 공통). */
  private undoTranslateBtn: HTMLElement | null = null;
  /** 삽화 갤러리 버튼 (뷰 헤더 액션 — PC/모바일 공통). */
  private galleryToolBtn: HTMLElement | null = null;
  /** 드래그 선택 변화 → 일괄 번역 버튼 갱신 디바운스 타이머. */
  private selectionUiTimer: number | null = null;
  /** 일괄 번역 버튼이 현재 "선택 영역" 모드인지 (아이콘 교체 최소화용). */
  private batchBtnSelectionMode = false;
  /** 문단 선택 모드 (문단 재생성) — 툴바 버튼 토글, 문단 클릭/탭 시 재생성 패널. */
  private paraSelectMode = false;
  /**
   * 되돌리기 띠 — 문단 선택 모드에서만 나타나는 본문 좌측 세로 띠(생성 턴 하나 = 띠 하나).
   * 띠를 누르면 그 턴으로 activeLeaf 를 옮긴다(글은 지우지 않고 가지로 남는다).
   */
  private rewindLayerEl: HTMLElement | null = null;
  /** 띠를 그릴 때의 본문 스크롤 위치 — split-h(본문이 스스로 스크롤)에서 띠를 따라 밀 기준. */
  private rewindScrollBase = 0;
  /** 현재 고른 되돌리기 지점 (확인 바가 떠 있는 상태). */
  private rewindTarget: { nodeId: string; cutFrom: number; removed: number } | null =
    null;
  private rewindConfirmEl: HTMLElement | null = null;

  /** 발신자 토큰 — 이 뷰의 저장이 쏜 session-changed 를 detail.origin 으로 구분. */
  private readonly storeOrigin = `session-view:${uuidv4()}`;

  // ── B4: AI 스트리밍 관련 상태 ──
  /** 현재 진행 중인 AI 생성 상태 — null 이면 생성 중 아님. */
  private generation: {
    nodeId: string;
    abort: AbortController;
    accumulatedText: string;
    /** 이어쓰기 이음새 보정용 — 앵커 제거 전 원본 응답 누적 (앵커 있을 때만). */
    rawText?: string;
    lastRaw?: unknown;
  } | null = null;
  /**
   * 생성 준비 중(집필 변환 / 자동 QR / 로어북 AI 선별 / 컨텍스트 조립) 여부.
   *
   * `generation` 은 전송본이 확정된 **뒤에야** 세팅되는데, 그 앞의 준비 단계만도
   * AI 호출을 여러 번 한다(수 초~수십 초). 그동안 버튼이 멀쩡히 눌리면 두 번째
   * 이어쓰기가 같은 뷰에서 나란히 돌아 서로의 생성 상태를 덮어쓴다. 준비 시작
   * 시점부터 이 플래그로 잠근다.
   */
  private preparing = false;
  /** 한 프레임에 한 번만 그리기 위한 예약 핸들 (토큰마다 그리지 않는다). */
  private streamPaintRaf: number | null = null;
  /** 예약된 프레임에서 그릴 최신 tail 텍스트 (중간 값들은 건너뛴다). */
  private streamPaintText: string | null = null;
  private readonly selectionChangeHandler = () => this.onSelectionChange();
  private readonly visibilityHandler = () => {
    if (document.visibilityState === "visible") void this.handleExternalChange();
  };

  // 집필 프로 뷰(ProSessionView)가 상속해 쓰므로 protected — 소설 뷰 내부 규약은 동일.
  protected plugin: StellaEnginePlugin;
  private store: StellaStore;
  private ai: AIService;

  constructor(leaf: WorkspaceLeaf, plugin: StellaEnginePlugin) {
    super(leaf);
    this.plugin = plugin;
    this.store = plugin.store;
    this.ai = plugin.ai;
  }

  getViewType(): string {
    return VIEW_TYPE_SESSION;
  }
  getDisplayText(): string {
    const sessionName = this.session?.meta.name ?? "Session";
    const scenarioName =
      this.cachedScenario?.scenario.data.name ?? this.cachedScenario?.folderName;
    return scenarioName ? `${scenarioName} / ${sessionName}` : sessionName;
  }
  getIcon(): string {
    return "book-open";
  }

  async setState(state: unknown, result: any): Promise<void> {
    const s = state as Partial<SessionViewState> | null;
    this.stellaPanel = s?.stellaPanel === true;
    const next = s && typeof s.sessionFile === "string" ? s.sessionFile : null;
    const focus =
      s && typeof s.focusIllustrationNode === "string"
        ? s.focusIllustrationNode
        : null;
    if (next && next !== this.sessionFile) {
      // 생성 중 재타게팅 방지는 openStellaSession 이 담당하지만, 예상 밖 경로
      // (레이아웃 복원 등)로 여기 오면 생성을 중단해 잠금·스트리밍이 새 세션에
      // 새어들지 않게 한다.
      if (this.isGenerating()) throw new Error("작업 중인 세션은 다른 세션으로 전환할 수 없습니다.");
      // 다른 세션으로 갈아탈 때 — 아직 커밋 안 된 pending 편집을 먼저 확정 저장.
      await this.flushPendingEdits({ convert: false });
      this.flushScrollSave(); // 떠나는 세션의 스크롤 위치 저장
      this.sessionFile = next;
      this.plugin.rememberActiveSessionFile(next);
      this.pendingIllustrationFocus = focus;
      await this.loadSession();
      this.render();
      // "세션을 열 때" 자동 실행 QR — 화면이 다 그려진 뒤에 돈다(기다리지 않는다).
      void this.qrBar?.runAuto("executeOnChatChange");
    } else if (focus) {
      // 이미 열려 있는 세션 — 바로 삽화로 스크롤.
      this.focusIllustrationNode(focus);
    }
    return super.setState(state, result);
  }

  getState(): Record<string, unknown> {
    return { sessionFile: this.sessionFile, stellaPanel: this.stellaPanel };
  }

  /** detail view 등 다른 곳에서 이 세션의 파일 경로를 얻어갈 때 쓰는 진입점. */
  retargetSessionFile(oldFile: string, newFile: string): void {
    if (this.sessionFile !== oldFile) return;
    this.sessionFile = newFile;
    this.refreshNativeTitle();
  }

  getSessionFile(): string | null {
    return this.sessionFile;
  }

  /** AI 생성(스트리밍) 진행 중 — 이 탭은 다른 세션으로 갈아끼우면 안 된다 (session-host 규약). */
  isGenerating(): boolean {
    return !!(this.sessionFile && this.plugin.isSessionChanging?.(this.sessionFile)) || this.generation != null || this.preparing || this.proConvertPromise != null || this.translating || this.illustrating;
  }

  /**
   * 사용자가 지금 본문에 손대고 있는가 (session-host 규약).
   * IME 조합 중이거나 아직 노드로 커밋되지 않은 편집이 남아 있으면 true — 포커스만
   * 있고 고친 게 없으면 바쁨이 아니다. 백그라운드 쓰기가 이 순간을 피하는 데 쓴다.
   */
  isBusyEditing(): boolean {
    return this.composing || this.pendingDiff != null;
  }

  /** 자동 실행 QR (session-host 규약) — 판단·실행은 전부 바가 소유한다. */
  async runAutoQuickReplies(trigger: AutoExecuteFlagKey): Promise<void> {
    await this.qrBar?.runAuto(trigger);
  }

  /**
   * 활성 경로 위의 노드로 스크롤만 보낸다 (분기/활성 리프는 바꾸지 않는다).
   * 그 노드가 현재 활성 경로에 없으면(다른 분기) false — 호출측이 안내한다.
   */
  scrollToNode(nodeId: string): boolean {
    if (!this.session) return false;
    const onPath = pathToLeaf(this.session, this.session.meta.activeLeafId).some(
      (n) => n.id === nodeId
    );
    if (!onPath) return false;
    const raw = nodeAnchorToOffset(this.session, { nodeId, charInNode: 0 });
    if (raw == null) return false;
    this.lastAnchor = { nodeId, charInNode: 0 };
    this.scrollAfterLayout((scroller) =>
      this.scrollRawOffsetToCenter(scroller, raw)
    );
    return true;
  }

  /**
   * 미저장(in-progress) 본문 편집을 즉시 노드로 커밋해 store 에 반영한다.
   * 미리보기처럼 외부에서 "지금 전송될 그대로"를 읽기 전에 호출한다 —
   * 그래야 방금 친 문단이 컨텍스트에 포함되고, 미리보기 = 전송본 불변식이 유지된다.
   */
  async flushPendingEdits(opts?: { convert?: boolean }): Promise<void> {
    await this.commitPending({ force: true });
    // 집필 프로 — 대기 초고/문단을 영어판에 반영 (소설 뷰는 no-op). 미리보기 =
    // 전송본 불변식에 초고도 포함되어야 하므로 여기서 함께 flush 한다. 실패해도
    // 여기서는 막지 않는다(호출자 다수) — 생성 시작 차단은 handleContinue 몫.
    this.flushTranslationEdits();
    if (this.sessionFile) await this.store.retrySessionWrites(this.sessionFile);
    if (opts?.convert !== false && this.bidirectionalWriting()) await this.runProConvert();
  }

  /**
   * 옵시디언 커맨드/단축키 → 세션 액션 실행. 하단 툴바·뷰어 바 버튼과 같은
   * 핸들러를 그대로 호출한다 (동작 단일 소스 — 버튼과 커맨드가 안 갈라진다).
   */
  async runSessionCommand(action: SessionViewCommand): Promise<void> {
    switch (action) {
      case "continue":
        await this.handleContinueOrStop();
        break;
      case "regenerate":
        await this.handleRegen();
        break;
      case "toggle-translation":
        await this.handleViewToggle();
        break;
      case "prev-branch":
        await this.handleSiblingNav(-1);
        break;
      case "next-branch":
        await this.handleSiblingNav(1);
        break;
      case "quicksave":
        await this.handleNodeFavorite();
        break;
      case "batch-translate":
        await this.handleBatchTranslateClick();
        break;
      case "illustrate":
        await this.handleIllustrateTap();
        break;
      case "gallery":
        this.openGallery();
        break;
      case "lobby":
        await this.goToLobby();
        break;
      case "undo":
        await this.handleUndo();
        break;
      case "redo":
        await this.handleRedo();
        break;
      case "jump-end":
        await this.handleJumpEnd();
        break;
      case "para-regen":
        await this.toggleParaSelectMode();
        break;
      case "auto-translate":
        await this.handleAutoTranslateToggle();
        break;
      case "auto-illustrate":
        await this.handleAutoIllustrateToggle();
        break;
      case "undo-translate":
        await this.handleUndoTranslate();
        break;
      case "view-style":
        this.handleViewStyle();
        break;
    }
  }

  /**
   * 커맨드가 지금 실행 가능한지 (main.ts checkCallback 게이트).
   * 안 되는 액션은 명령 팔레트/단축키에서 비활성 → 오작동·헛클릭 방지.
   */
  sessionCommandAvailable(action: SessionViewCommand): boolean {
    if (!this.session) return false;
    switch (action) {
      case "regenerate": {
        const cur = this.session.nodes[this.session.meta.activeLeafId];
        return !!cur && isAINode(cur) && cur.parent != null;
      }
      case "toggle-translation":
      case "batch-translate":
      case "auto-translate":
      case "undo-translate":
        return (
          this.plugin.isExtensionEnabled("stella:translation") &&
          this.session.meta.translation?.enabled === true
        );
      case "illustrate":
      case "auto-illustrate":
        return this.plugin.isExtensionEnabled("stella:illustration");
      case "gallery":
        return (
          this.plugin.isExtensionEnabled("stella:illustration") ||
          Object.keys(this.illustrations?.nodes ?? {}).length > 0
        );
      default:
        return true;
    }
  }

  private refreshNativeTitle(): void {
    const title = this.getDisplayText();
    const leaf = this.leaf as WorkspaceLeaf & { updateHeader?: () => void };
    leaf.updateHeader?.();

    window.requestAnimationFrame(() => {
      const leafEl = this.containerEl.closest(".workspace-leaf");
      if (leafEl instanceof HTMLElement) {
        this.setTitleTextIn(leafEl, title);
      }
      if (this.app.workspace.activeLeaf === this.leaf) {
        this.setTitleTextIn(document.body, title, true);
      }
    });
  }

  private setTitleTextIn(root: HTMLElement, title: string, activeOnly = false): void {
    const selectors = activeOnly
      ? [
          ".workspace-leaf.mod-active .view-header-title",
          ".workspace-tab-header.is-active .workspace-tab-header-inner-title",
          ".workspace-tab-header.mod-active .workspace-tab-header-inner-title",
        ]
      : [".view-header-title", ".workspace-tab-header-inner-title"];
    for (const selector of selectors) {
      for (const el of Array.from(root.querySelectorAll(selector))) {
        if (el instanceof HTMLElement) {
          el.setText(title);
          el.setAttr("title", title);
        }
      }
    }
  }

  private closed = false;

  async onOpen(): Promise<void> {
    this.closed = false;
    document.addEventListener("selectionchange", this.selectionChangeHandler);
    document.addEventListener("visibilitychange", this.visibilityHandler);
    this.render();
    // 모바일: 뷰어 도구를 뷰 헤더 액션에 1회 등록 — 본문 위 우측 상단에 둥근
    // 아이콘 줄로 뜬다. PC 는 render() 가 같은 위치·모양의 플로팅 줄을 직접
    // 그린다 (renderViewerBar — 탭 타이틀 바를 꺼도 보임).
    if (Platform.isMobile) this.setupViewerToolActions();

    // 다른 뷰가 이 세션을 저장하면(store.saveSession) session-changed 가 뜬다. 자기 저장 에코는 storeOrigin 으로 걸러낸다.
    this.registerEvent(
      this.store.on(
        "session-changed",
        (file: string, detail?: SessionChangeDetail) => {
          if (file !== this.sessionFile) return;
          if (detail?.origin === this.storeOrigin) return; // 자기 저장 에코
          if (detail?.kinds?.every((k) => k === "settings")) {
            // 활성 설정만 바뀜 — 본문 재구성/비교 없이 국소 반영.
            this.applySettingsOnlyChange();
            return;
          }
          void this.handleExternalChange();
        }
      )
    );
    this.registerEvent(
      this.store.on("session-deleted", (file: string) => {
        if (file !== this.sessionFile) return;
        this.handleDeletedSession();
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
          void this.handleExternalTranslationsChange();
        }
      )
    );
    this.registerEvent(
      this.store.on(
        "session-illustrations-changed",
        (file: string, detail?: SessionChangeDetail) => {
          if (file !== this.sessionFile) return;
          if (detail?.origin === this.storeOrigin) return; // 자기 저장 에코
          void this.refreshIllustrations();
        }
      )
    );
    this.registerEvent(
      this.store.on("session-notes-changed", (file: string) => {
        if (file !== this.sessionFile) return;
        void this.refreshNotes();
      })
    );
    this.registerEvent(
      this.store.on("session-node-meta-changed", (file: string) => {
        if (file !== this.sessionFile) return;
        void this.refreshNodeMeta();
      })
    );

    // 시나리오 정보(표지/이름 등)가 바뀌면 캐시만 다시 읽어 갱신한다.
    this.registerEvent(
      this.store.on("scenarios-changed", () => {
        void this.refreshScenario();
      })
    );
    this.registerEvent(
      this.store.on("user-profile-changed", () => {
        void this.handleMacroContextChanged();
      })
    );
    // 확장 켜기/끄기 → 번역/삽화 버튼 노출과 인라인 삽화 표시를 즉시 반영.
    // 하단 막대 아랫줄 구성(순서·폴더)이 바뀌면 줄을 다시 그린다 — 다른 세션창에서 고쳐도 따라온다.
    this.registerEvent(
      this.store.on(SESSION_BAR_CHANGED, () => this.bottomBar?.render())
    );
    this.registerEvent(
      this.store.on("extensions-changed", () => {
        // 꺼진 확장의 버튼은 줄에서 빠지고, 켜면 원래 자리로 돌아온다.
        this.bottomBar?.render();
        this.updateViewToggleBtn();
        void this.refreshIllustrations();
        void this.handleMacroContextChanged();
      })
    );
    // 요약 앵커 변경 → 본문 {{summary}} 매크로 표시 갱신.
    this.registerEvent(
      this.store.on("session-summaries-changed", (file: string) => {
        if (file !== this.sessionFile) return;
        void this.handleMacroContextChanged();
      })
    );
    this.registerDomEvent(window, "focus", () => void this.handleExternalChange());

    // 모바일 소프트키보드가 뜨거나 움직이면(뷰포트 기하 변화) 편집 중인 커서가 키보드에
    // 가릴 수 있다. visualViewport 기준으로 커서를 딱 키보드 위로만 올려준다.
    const vv = window.visualViewport;
    if (vv) {
      const onVv = () => this.scheduleKeepCaretVisible();
      vv.addEventListener("resize", onVv);
      vv.addEventListener("scroll", onVv);
      this.register(() => {
        vv.removeEventListener("resize", onVv);
        vv.removeEventListener("scroll", onVv);
      });
    }
  }

  private async refreshScenario(): Promise<void> {
    if (this.deferWhileComposing("scenario", () => void this.refreshScenario())) {
      return;
    }
    await this.commitPending();
    await this.resolveScenario();
    await this.refreshMacroContext();
    this.redrawBodyIfDisplayChanged();
    this.refreshNativeTitle();
    this.preserveReadingPosition(() => this.renderSessionImages());
  }

  async onClose(): Promise<void> {
    this.closed = true;
    this.bottomBar?.destroy();
    this.bottomBar = null;
    document.removeEventListener(
      "selectionchange",
      this.selectionChangeHandler
    );
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    if (this.selectionUiTimer != null) {
      window.clearTimeout(this.selectionUiTimer);
      this.selectionUiTimer = null;
    }
    if (this.recenterTimer != null) {
      window.clearTimeout(this.recenterTimer);
      this.recenterTimer = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.viewStylePopover?.close();
    this.viewStylePopover = null;
    this.cancelStreamPaint();
    if (this.anchorCaptureRaf != null) {
      window.cancelAnimationFrame(this.anchorCaptureRaf);
      this.anchorCaptureRaf = null;
    }
    if (this.keepCaretRaf != null) {
      window.cancelAnimationFrame(this.keepCaretRaf);
      this.keepCaretRaf = null;
    }
    if (this.syncRafId != null) {
      window.cancelAnimationFrame(this.syncRafId);
      this.syncRafId = null;
    }
    this.flushScrollSave();
    this.generation?.abort.abort();
    try {
      await this.flushPendingEdits({ convert: false });
    } catch (err) {
      // 닫는 순간 저장이 거절됐다(다른 곳에서 원문이 바뀜 등). 조용히 버리지 않고 쓰던 글을 남긴다.
      console.warn("[GGAI Stella] 닫기 전 편집 확정 실패:", err);
      const draft = this.pendingDiff?.inserted ?? "";
      if (draft.trim()) {
        void navigator.clipboard?.writeText(draft).catch(() => undefined);
        new Notice("닫기 전에 본문 편집을 저장하지 못했습니다. 쓰던 글은 클립보드에 복사해 두었습니다.", 10000);
      } else {
        new Notice("닫기 전에 본문 편집을 저장하지 못했습니다.", 8000);
      }
    } finally {
      // 저장이 실패해도 편집기는 정리한다 — 남으면 문서 전역 이벤트가 떨어진 편집기에 계속 붙어 있다.
      this.novelEditor?.destroy();
      this.novelEditor = null;
    }
  }

  // --- load / render ---

  private async loadSession(): Promise<void> {
    this.pendingDiff = null;

    this.clearIdleTimer();
    this.pendingAnchorRestore = null;
    this.restoreTarget = null;
    this.lastAnchor = null;

    if (!this.sessionFile) {
      this.session = null;
      this.cachedScenario = null;
      this.translations = null;
      this.translationViewActive = false;
      this.proPendingDraft = "";
      this.proRenderedBidirectional = false;
      return;
    }
    // 재실행/세션 전환 시 마지막 읽던 노드 위치 복원 준비 (render 끝에서 적용).
    this.pendingAnchorRestore = this.plugin.getSessionAnchor(this.sessionFile);
    this.lastAnchor = this.pendingAnchorRestore;
    this.followTail = false;
    this.chainScroll = this.plugin.data.translationScrollChain !== false;
    this.session = await this.store.getSession(this.sessionFile);
    // 저장된 표시 선택과 확장 가용성은 공통 라우터가 판단한다.
    // 생성이 아직 뷰에 남아 있으므로 내장 뷰의 정책 호환 제한은 레지스트리에 둔다.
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
    // 부가 파일 하나가 손상돼도 본문은 연다 — 손상 항목은 표시 전용 빈 문서, 저장은 store 가 막는다.
    const addons = await this.store.loadSessionAddonsForView(this.sessionFile);
    this.translations = addons.translations;
    this.illustrations = addons.illustrations;
    this.notes = addons.notes;
    this.nodeMeta = addons.nodeMeta;
    // 집필 — 반영 전에 닫았던 초고를 대기함에서 복원 (재시작 생존).
    this.proPendingDraft = this.bidirectionalWriting()
      ? this.translations.proDraft ?? ""
      : "";
    this.proSavedDraft = this.translations.proDraft ?? "";
    this.proRenderedBidirectional = this.bidirectionalWriting();
    this.translationViewActive = this.translations.displayMode === "translation";
    this.outputMode = this.session?.meta.translation?.output ?? "replace";
    this.splitRatio = this.plugin.data.translationSplitRatio ?? 0.5;
    await this.resolveScenario();
    await this.refreshMacroContext();
    if (this.session) {
      this.baselineSpans = this.store.getSessionSpans(this.session);
      this.baselineText = spansToText(this.baselineSpans);
      this.refreshDisplayBaseline();
    }
  }

  /** 세션이 속한 시나리오를 store 에서 찾아 캐시에 채운다(표지/이름 등 표시용). */
  private async resolveScenario(): Promise<void> {
    this.cachedScenario = null;
    if (!this.sessionFile) return;
    const scenarioFile = scenarioFileOfSessionFile(this.sessionFile);
    if (!scenarioFile) return;
    const list = await this.store.getScenarios();
    this.cachedScenario =
      list.find((i) => i.scenarioFile === scenarioFile) ?? null;
    this.refreshNativeTitle();
  }

  private async refreshMacroContext(): Promise<void> {
    const requestedSession = this.session, requestedFile = this.sessionFile;
    const { profile: user } = await this.plugin.resolveActiveUserProfile();
    const scenario = this.cachedScenario?.scenario.data;
    let assetFolders = this.cachedScenario ? [this.cachedScenario.folder] : [];
    if (this.session?.meta.groupId) {
      const group = await this.store.getGroupById(this.session.meta.groupId).catch(() => null);
      const scenarios = await this.store.getScenarios();
      if (group) assetFolders = group.group.members.flatMap(member => {
        const found = scenarios.find(s => s.scenario.data?.extensions?.stella?.id === member.scenarioId);
        return found ? [found.folder] : [];
      });
    }
    const assetLists = this.plugin.isExtensionEnabled("stella:character-assets")
      ? await Promise.all(assetFolders.map(folder => this.store.listScenarioCharacterAssets(`${folder}/scenario.json`))) : [];
    // {{summary}} 표시용 — 활성 경로 위 요약 앵커 합성 (전송본과 같은 합성 로직).
    let summaryContext = "";
    if (this.session && this.sessionFile) {
      try {
        const summaries = await this.store.getSessionSummaries(this.sessionFile);
        summaryContext = composeSummaryContextForPath(this.session, summaries);
      } catch {
        // 요약 없이 진행
      }
    }
    if (requestedSession !== this.session || requestedFile !== this.sessionFile || this.closed) return;
    this.characterAssetFolders = [...new Set(assetFolders)];
    this.displayMacroCtx = {
      ...(this.plugin.isExtensionEnabled("stella:character-assets")
        ? buildCharacterAssetMacros(assetLists.flat().map(asset => asset.filename), assetFolders[0]?.split("/").pop() ?? "") : {}),
      char: scenario?.name ?? "(unknown)",
      user: user.name || "User",
      scenario: (scenario as any)?.scenario,
      description: (scenario as any)?.description,
      personality: (scenario as any)?.personality,
      first_message: (scenario as any)?.first_mes,
      charFirstMessage: (scenario as any)?.first_mes,
      example_dialogue: (scenario as any)?.mes_example,
      mesExamples: (scenario as any)?.mes_example,
      mesExamplesRaw: (scenario as any)?.mes_example,
      persona: user.description,
      system: (scenario as any)?.system_prompt,
      summary: summaryContext || undefined,
      charPrompt: (scenario as any)?.system_prompt,
      charInstruction: (scenario as any)?.post_history_instructions,
      // 카드 깊이 프롬프트는 ST 에서 `{prompt, depth, role}` 객체다 — 문자열만 꺼낸다.
      charDepthPrompt: cardDepthPromptText((scenario as any)?.extensions?.depth_prompt),
      charCreatorNotes: (scenario as any)?.creator_notes,
      charVersion: (scenario as any)?.character_version,
    };
  }

  private refreshDisplayBaseline(): void {
    this.displayRender = renderMacrosCompact(
      this.baselineText,
      this.displayMacroCtx
    );
    this.displayText = this.displayRender.text;
    this.displaySpans = [];
    let rawOffset = 0;
    for (const span of this.baselineSpans) {
      const rawEnd = rawOffset + span.text.length;
      const displayFrom = this.rawOffsetToDisplayOffset(rawOffset);
      const displayTo = this.rawOffsetToDisplayOffset(rawEnd);
      const text = this.displayText.slice(displayFrom, displayTo);
      if (text.length > 0) this.displaySpans.push({ author: span.author, text });
      rawOffset = rawEnd;
    }
  }

  /**
   * 전역 IME 조합 중이면 배경 갱신을 조합 종료 뒤로 미룬다 (키별 코얼레싱).
   * 조합 중 본문 DOM/문서 선택영역을 건드리면 그 조합이 통째로 얼어붙는
   * "입력 마비"가 난다 (2026-07-06 사고, 회귀 금지 — edit-guard.ts 참조).
   * true = 미뤄짐(호출부는 즉시 return).
   */
  private imeDeferredKeys = new Set<string>();
  private deferWhileComposing(key: string, run: () => void): boolean {
    if (!isImeComposing()) return false;
    if (!this.imeDeferredKeys.has(key)) {
      this.imeDeferredKeys.add(key);
      runWhenImeIdle(() => {
        this.imeDeferredKeys.delete(key);
        run();
      });
    }
    return true;
  }

  private async handleMacroContextChanged(): Promise<void> {
    if (!this.session) return;
    if (
      this.deferWhileComposing("macro", () => void this.handleMacroContextChanged())
    ) {
      return;
    }
    await this.commitPending();
    await this.refreshMacroContext();
    this.redrawBodyIfDisplayChanged();
    this.preserveReadingPosition(() => this.renderSessionImages());
  }

  /** 다른 곳에서 session.json 이 바뀌면(store) pending 편집 없는 상태로 다시 읽어 반영 + 캐럿 복원. */
  private async handleExternalChange(): Promise<void> {
    if (!this.sessionFile) return;
    // 생성(스트리밍) 중에는 본문 소유권이 생성 플로우에 있다 — 외부발 전체 재구성은
    // 건너뛰고 생성 종료 시 rebuildBaselineAndRender 가 한 번에 반영한다.
    // (재구성이 스트리밍 tail 을 지워 중복 렌더되는 것을 막는다.)
    if (this.generation) return;
    // 어딘가에서(우측 메모리/작가노트, 편집기, 이 뷰 자신 포함) 한글 조합 중이면
    // 조합 종료 뒤로 미룬다 — 배경 본문 손질이 그 조합을 얼려버린다 (입력 마비).
    if (
      this.deferWhileComposing("external", () => void this.handleExternalChange())
    ) {
      return;
    }
    // refreshSession 은 같은 객체를 제자리 갱신한다. 분기 패널 등 다른 뷰가
    // session.meta.activeLeafId 를 직접 바꾼 뒤 saveSession 하면, 이 핸들러가
    // 실행될 때쯤 session 객체는 이미 새 값으로 덮여 있다. 따라서 갱신 전후의
    // sessionTextKey 를 비교하면 항상 같다고 나와 본문이 갱신되지 않는다.
    // 대신 "현재 화면에 실제로 그려진 텍스트"와 "갱신 후 그려져야 할 텍스트"를
    // 직접 비교한다.
    const prevBaselineText = this.baselineText;
    const prevActiveLeafId = this.session?.meta.activeLeafId ?? null;
    const nextSession = await this.store.refreshSession(this.sessionFile);
    if (!nextSession) return;
    this.session = nextSession;

    const textUnchanged =
      prevActiveLeafId !== null &&
      nextSession.meta.activeLeafId === prevActiveLeafId &&
      this.store.getSessionText(nextSession) === prevBaselineText;
    if (textUnchanged) {
      this.applySettingsOnlyChange();
      return;
    }

    // 작성 중인 초안은 버리지 않는다. 편집기가 새 본문 위로 초안을 옮겨 얹고(setDocument 의 rebase),
    // 아래에서 새 기준으로 초안을 다시 읽어 저장을 예약한다. 커서도 편집기가 변경에 맞춰 옮긴다.
    const hadDraft = !!this.novelEditor?.dirty;
    this.pendingDiff = null;
    this.clearIdleTimer();
    const shouldRestoreCaret = this.isBodyActive();
    // 재렌더 전 매핑 기준으로 보던 지점을 잡아 둔다 — 분기 패널에서 노드를 옮겨도
    // (본문 DOM 이 통째로 새로 그려져 scrollTop 이 0이 되어도) 맨 위로 튀지 않는다.
    const keepRaw = this.currentViewRawOffset();
    await this.refreshMacroContext();
    this.baselineSpans = this.store.getSessionSpans(this.session);
    this.baselineText = spansToText(this.baselineSpans);
    this.refreshDisplayBaseline();
    this.suppressEvents = true;
    this.preserveReadingPosition(() => this.renderBodySpans(), keepRaw);
    // 편집기가 변경에 맞춰 선택 영역을 옮기므로 옛 좌표로 커서를 다시 심지 않는다
    // (옛 좌표 복원은 바뀐 본문에서 엉뚱한 위치, 위젯 포커스 시엔 문서 맨 앞이 된다).
    if (shouldRestoreCaret && this.novelEditor && !this.novelEditor.view.hasFocus) beginEdit(this.novelEditor.content);
    this.suppressEvents = false;
    if (hadDraft) {
      this.syncPendingDiff();
      if (this.pendingDiff) {
        this.rejectedEditBaseline = null;
        this.scheduleIdleCommit();
      }
    }
    this.updateToolbar();
    this.outputMode = this.session.meta.translation?.output ?? "replace";
    this.applyDisplayMode();
    // 편집 중(caret 복원)이 아니면 보던 노드 위치를 이어준다 — 외부 변경으로
    // 본문이 재구성돼도 읽던 자리가 유지되게. 단 그 노드가 새 활성 경로에서
    // 사라졌으면(다른 가지로 이동) 손대지 않는다 — restoreToAnchor 는 그 경우
    // 무조건 맨 끝으로 보내지만, preserveReadingPosition 이 이미 가장 가까운
    // 지점(대개 분기점)으로 맞춰 뒀다.
    if (
      !shouldRestoreCaret &&
      this.lastAnchor &&
      nodeAnchorToOffset(this.session, this.lastAnchor) != null
    ) {
      this.restoreToAnchor(this.lastAnchor);
    }
  }

  /**
   * 활성 설정만 바뀐 경우의 국소 반영 — 본문 DOM 은 손대지 않는다.
   * (session 객체는 store 캐시 공유라 이미 최신. session-changed 의
   * kinds=["settings"] 경로와 handleExternalChange 의 textUnchanged 분기가 공용.)
   */
  private applySettingsOnlyChange(): void {
    if (!this.session) return;
    const nextMode = this.session.meta.translation?.output ?? "replace";
    // '양방향 번역' 토글 — 번역 보기 끝의 초고 입력란이 생기거나 사라진다.
    const bidiChanged = this.syncBidirectionalDraft();
    if (nextMode !== this.outputMode) {
      // 출력 방식 전환 시 보던 노드를 새 레이아웃에 이어준다.
      const anchor = this.currentAnchor();
      this.outputMode = nextMode;
      this.applyDisplayMode(); // 번역 보기 중이면 블록 재구성까지 포함
      if (anchor) this.restoreToAnchor(anchor);
    } else if (
      bidiChanged &&
      (this.translationViewActive || this.outputMode === "split-h")
    ) {
      this.renderTranslationBlocks();
    }
    this.updateToolbar();
    // 삽화 사용/출력 위치 등 설정 변경 반영.
    this.renderInlineIllustrations();
  }

  /**
   * 양방향 상태가 화면과 달라졌으면 초고(draft)를 맞추고 true 를 돌려준다.
   * 켤 때는 대기함에 남아 있던 초고를 되살리고, 끌 때는 화면에서 사라지기 전에
   * 대기함에 남긴다 — 껐다 켜도 쓰던 글이 그대로 이어진다.
   */
  private syncBidirectionalDraft(): boolean {
    const next = this.bidirectionalWriting();
    if (next === this.proRenderedBidirectional) return false;
    if (next) {
      this.proPendingDraft = this.translations?.proDraft ?? "";
      this.proSavedDraft = this.proPendingDraft;
      this.proRenderedBidirectional = next;
      return true;
    }
    const draft = this.readProPendingText();
    if (this.commitProDraft(draft)) {
      void this.saveTranslationsSuppressed();
    }
    this.proRenderedBidirectional = next;
    this.proPendingDraft = "";
    return true;
  }

  /** 외부(다른 view/편집기)에서 media.json 이 바뀌면 번역 보기 상태/블록을 갱신. */
  private async handleExternalTranslationsChange(): Promise<void> {
    if (!this.sessionFile) return;
    if (
      this.deferWhileComposing("translations", () =>
        void this.handleExternalTranslationsChange()
      )
    ) {
      return;
    }
    try {
      this.translations = await this.store.getSessionTranslations(this.sessionFile);
    } catch (err) {
      // 손상·이동은 store 가 알리고 저장을 막는다. 화면은 마지막으로 읽은 상태를 유지한다.
      console.warn("[GGAI Stella] 번역 다시 읽기 실패:", err);
      return;
    }
    // 외부에서 대기함이 비워졌으면(설정 패널의 '반영 대기 취소') 뷰가 들고 있는 초고도
    // 함께 비운다 — 안 그러면 다음 flush 가 초고를 대기함에 다시 써 넣어 취소가 되살아난다.
    // 미저장 타이핑이 있으면(뷰 초고 ≠ 마지막 확정본) 건드리지 않는다(저자 원고 유실 금지).
    const fileDraft = this.translations.proDraft ?? "";
    const adoptDraft =
      fileDraft !== this.proSavedDraft && this.proPendingDraft === this.proSavedDraft;
    if (adoptDraft) {
      this.proPendingDraft = fileDraft;
      this.proSavedDraft = fileDraft;
    } else if (fileDraft !== this.proSavedDraft && this.proPendingDraft !== this.proSavedDraft) {
      // Keep the original compare-and-set baseline and local text. A later flush
      // must report conflict, not silently adopt a new baseline and overwrite it.
      return;
    }
    const nextActive = this.translations.displayMode === "translation";
    // 보기 상태가 실제로 바뀔 때만 보던 노드를 이어준다 (같은 모드 재렌더는 픽셀 보존).
    const modeChanged = nextActive !== this.translationViewActive;
    const anchor = modeChanged ? this.currentAnchor() : null;
    if (modeChanged) {
      if (!nextActive || !this.generation) {
        await this.commitPending();
        this.translationViewActive = nextActive;
      }
    }
    this.applyDisplayMode();
    // 초고를 외부 값으로 받아들였으면 화면도 그 값으로 — 국소 갱신(syncTranslationBlocks)은
    // 문단 글자만 손대므로 초고 영역의 옛 글자가 그대로 남는다.
    if (adoptDraft) this.renderTranslationBlocks({ force: true });
    if (anchor) this.restoreToAnchor(anchor);
  }

  private handleDeletedSession(): void {
    this.pendingDiff = null;
    this.store.clearSessionHistory(this.session);
    this.clearIdleTimer();
    this.lastAnchor = null;
    this.restoreTarget = null;
    this.followTail = false;
    this.sessionFile = null;
    this.plugin.rememberActiveSessionFile(null);
    this.session = null;
    this.cachedScenario = null;
    this.translations = null;
    this.translationViewActive = false;
    this.proPendingDraft = "";
    this.proRenderedBidirectional = false;
    this.translating = false;
    this.illustrations = null;
    this.illustrating = false;
    this.notes = null;
    this.paraSelectMode = false;
    this.clearTranslationBlocks();
    this.baselineSpans = [];
    this.baselineText = "";
    this.displaySpans = [];
    this.displayText = "";
    this.displayRender = { text: "", runs: [], macroRanges: [] };
    this.generation?.abort.abort();
    this.generation = null;
    // 세션(또는 시나리오)이 삭제되면 빈 안내 대신 대시보드로 전환한다.
    void this.leaf.setViewState({
      type: VIEW_TYPE_DASHBOARD,
      active: true,
      state: { stellaPanel: this.stellaPanel },
    });
  }

  /** 집필 프로 뷰(ProSessionView)가 true 로 오버라이드 — 대기 문단(pending) 모델 게이트. */
  protected proWritingMode(): boolean {
    return false;
  }

  /**
   * 양방향 집필 게이트 — 대기 문단 모델(번역 화면 직접 쓰기/수정 → 원장 반영) 전체가
   * 이 게이트를 본다. 집필 프로 세션(뷰 오버라이드)이거나, 번역 설정의 '양방향 번역'
   * 토글이 켜진 소설 세션이면 참. 상세는 `양방향 번역 스펙.md`.
   */
  protected bidirectionalWriting(): boolean {
    return (
      this.proWritingMode() ||
      this.session?.meta.translation?.bidirectional === true
    );
  }

  /** 로비(대시보드)로 — 미저장 본문 편집을 커밋한 뒤 같은 탭에서 전환. */
  private async goToLobby(): Promise<void> {
    await this.flushPendingEdits();
    await this.leaf.setViewState({
      type: VIEW_TYPE_DASHBOARD,
      active: true,
      state: { stellaPanel: this.stellaPanel },
    });
  }

  /**
   * 3단 구조:
   *   [header]   좌측 시나리오/세션 이름 + 세션명 편집 + 뱃지 + 사이드패널 토글.
   *   [body-wrap] flex:1, 스크롤 담당. 안쪽에 contenteditable body.
   *   [toolbar]  좌측(undo/redo/end) / 가운데(이어쓰기 CTA) / 우측(regen/형제이동/즐겨찾기/사이드패널).
   */
  private render(): void {
    this.novelEditor?.destroy();
    this.novelEditor = null;
    const root = this.contentEl;
    root.empty();
    root.addClass("ggai-stella-session");
    // 일반 Obsidian 테마가 편집창 본문(배경 등)으로 스타일링하도록 기본 편집창 클래스 부여.
    root.addClass("markdown-source-view");
    this.bodyWrapEl = null;
    this.bodyEl = null;
    this.toolbarEl = null;
    this.bottomBar?.destroy();
    this.bottomBar = null;
    this.menuBtn = null;
    this.translationEl = null;
    this.splitHandleEl = null;
    this.inlineIllusEls = [];
    this.inlineNoteEls = [];
    this.speakerLabelEls = [];
    // root.empty() 로 옛 위젯 DOM 이 모두 파괴됐으니 풀도 비운다(죽은 참조 제거).
    this.inlineWidgetPool.clear();
    this.sessionImagePool.clear();
    this.inlineNotePool.clear();
    this.paraSelectMode = false;
    this.rewindLayerEl = null;
    this.rewindConfirmEl = null;
    this.rewindTarget = null;
    this.clearTranslationBlocks();

    if (!this.sessionFile) {
      root.createEl("div", {
        cls: "ggai-session-placeholder",
        text: "Open a Stella session to start.",
      });
      return;
    }
    if (!this.session) {
      root.createEl("div", {
        cls: "ggai-session-placeholder",
        text: "Session file not found: " + this.sessionFile,
      });
      return;
    }

    // 뷰어 도구(원문·번역 전환/일괄 번역/번역 되돌리기/갤러리/로비) —
    // 모바일 = 뷰 헤더 액션(본문 위 우측 상단, setupViewerToolActions) /
    // PC = 같은 위치·모양의 플로팅 줄(renderViewerBar, 0높이 레이어).
    if (!Platform.isMobile) this.renderViewerBar(root);
    // PC(제목줄 꺼짐): Commander 페이지 헤더 버튼을 상단 좌측에 대신 그린다
    // — 모바일 제목줄에서 보이는 버튼과 동기.
    renderHeaderCommandBar(this.app, root);
    this.bodyWrapEl = root.createEl("div", { cls: "ggai-session-body-wrap" });
    this.viewStyle = this.plugin.getViewStyle();
    this.applyViewStyle();
    this.bodyWrapEl.addEventListener("scroll", () => this.onBodyScroll());
    // 문단 선택 모드(문단 재생성): 캡처 단계에서 클릭을 가로채 문단 매핑.
    // mousedown 도 막아 caret 이동/편집 진입을 방지한다.
    this.bodyWrapEl.addEventListener(
      "mousedown",
      (e) => {
        if (this.paraSelectMode) e.preventDefault();
      },
      { capture: true }
    );
    this.bodyWrapEl.addEventListener(
      "click",
      (e) => this.onParaSelectClick(e),
      { capture: true }
    );
    const body = this.bodyWrapEl.createEl("div", { cls: "ggai-session-body" });
    this.bodyEl = body;
    this.novelEditor = new NovelEditor(body, this.displayText, () => this.onBodyInput());
    // 새 본문 DOM = 그려진 계획 없음(증분 렌더가 옛 계획을 믿지 않게 비운다).

    // scroll-owner: render() 끝의 restoreTarget/attemptRestore (최초 그리기)
    this.renderBodySpans();
    // 모바일 — 스크롤 끝에서 편집이 열리지 않도록 제자리 탭에만 반응하게 잠근다.
    attachTapToEdit(this.novelEditor.content);
    this.novelEditor.content.addEventListener("blur", () => this.commitPendingInBackground());
    body.addEventListener("keydown", (e) => this.onKeydown(e));
    // IME(한글) 조합 중에는 커밋/재구성을 미룬다 — 조합 끝나면 밀린 편집을 반영.
    body.addEventListener("compositionstart", () => {
      this.composing = true;
    });
    body.addEventListener("compositionend", () => {
      this.composing = false;
      if (this.suppressEvents) return;
      this.syncPendingDiff();
      this.scheduleIdleCommit();
    });
    // split 모드에선 본문 패널(bodyEl) 자체가 스크롤한다.
    body.addEventListener("scroll", () => {
      this.onBodyScroll();
      this.onSplitPanelScroll("body");
    });

    this.translationEl = this.bodyWrapEl.createEl("div", {
      cls: "ggai-session-translation",
    });
    // split 모드에선 번역 패널도 독립 스크롤 — 스크롤 체인 소스.
    this.translationEl.addEventListener("scroll", () =>
      this.onSplitPanelScroll("translation")
    );

    // 창/패널 크기 변화 감지: 숨김(높이 0) 상태에서 무효가 된 복원을 크기가 잡히는
    // 순간 재시도하고, 이미 읽는 중이면 보던 노드를 다시 화면 중앙에 맞춘다.
    // wrap(뷰포트)만 관찰 — 본문(bodyEl)은 타이핑/스트리밍으로 내용 높이가 계속
    // 변해 편집 흐름과 스크롤이 싸우게 되므로 관찰하지 않는다.
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => this.onViewportResized());
    this.resizeObserver.observe(this.bodyWrapEl);
    this.resizeObserver.observe(this.contentEl);

    // 빠른 답장(QR) 바 — 하단 툴바 바로 위 좌측. 열림/닫힘은 전역 영속.
    this.qrBar = new SessionQuickReplyBar(root, this.plugin, {
      sessionFile: () => this.sessionFile,
      runText: (text, send) => this.applyQuickReplyText(text, send),
      // `/trigger` = 유저 입력 없이 이어쓰기 한 번 — 버튼을 누른 것과 같은 경로.
      triggerGeneration: () => this.handleContinue(),
    });
    void this.qrBar.refresh();

    this.toolbarEl = root.createEl("div", { cls: "ggai-session-toolbar" });
    this.renderToolbarContent();

    this.applyDisplayMode();
    this.updateToolbar();
    // 저장된 노드 위치가 있으면 거기로, 없으면 마지막(끝)으로.
    // 레이아웃이 아직 없으면(재시작 직후/백그라운드 탭) restoreTarget 으로 보류되고
    // ResizeObserver 가 크기가 잡히는 순간 재시도한다 — 맨 위 방치 금지.
    this.restoreTarget = this.pendingAnchorRestore ?? "end";
    this.pendingAnchorRestore = null;
    this.attemptRestore();
  }

  /**
   * 하단 막대 — 윗줄(되돌리기·다시·맨 끝 | 이어쓰기 | 재생성·갈래 이동·세션 메뉴)과
   * 아랫줄(공용 버튼 줄, `session-bottom-bar.ts`). 자리·버튼 목록은 `하단 막대 스펙.md`.
   */
  private renderToolbarContent(): void {
    const toolbar = this.toolbarEl;
    if (!toolbar) return;
    this.bottomBar?.destroy();
    this.bottomBar = null;
    toolbar.empty();
    toolbar.addClass("ggai-bar");

    const top = toolbar.createEl("div", { cls: "ggai-bar-top" });

    // 윗줄 왼쪽: 되돌리기 / 다시 / 맨 끝.
    const left = top.createEl("div", { cls: "ggai-bar-side ggai-bar-left" });
    this.undoBtn = this.makeIconBtn(left, "rewind", "Undo (Ctrl+Z)", () =>
      this.handleUndo()
    );
    this.undoBtn.addEventListener("mouseenter", () =>
      this.showUndoRemovalPreview()
    );
    this.undoBtn.addEventListener("mouseleave", () =>
      this.clearUndoRemovalPreview()
    );
    this.redoBtn = this.makeIconBtn(
      left,
      "fast-forward",
      "Redo (Ctrl+Y)",
      () => this.handleRedo()
    );
    this.jumpEndBtn = this.makeIconBtn(
      left,
      "skip-forward",
      "Jump to end",
      () => this.handleJumpEnd()
    );

    // 가운데: 이어쓰기(메인 CTA). 평소에는 두 줄 높이, 줄을 펼치면 윗줄 높이(CSS).
    // 색은 옵시디언의 주 버튼 클래스(mod-cta)로 테마 강조색을 받는다 — 자체 색을 칠하지 않는다.
    const cont = top.createEl("button", {
      cls: "mod-cta ggai-btn ggai-cta-btn",
    });
    setIcon(cont, "play");
    cont.setAttr("aria-label", "Continue generation");
    cont.setAttr("data-tooltip-position", "top");
    cont.addEventListener("click", () => void this.handleContinueOrStop());
    this.continueBtn = cont;

    // 윗줄 오른쪽: 재생성 / 갈래 이동 / 세션 메뉴.
    const right = top.createEl("div", { cls: "ggai-bar-side ggai-bar-right" });
    this.regenBtn = this.makeIconBtn(
      right,
      "refresh-cw",
      "Regenerate branch",
      () => this.handleRegen()
    );
    // 재생성도 현재 노드의 생성분을 새로 교체하므로, 호버 시 사라질(교체될) 구간을
    // undo 와 동일하게 미리 강조해 준다.
    this.regenBtn.addEventListener("mouseenter", () =>
      this.showUndoRemovalPreview()
    );
    this.regenBtn.addEventListener("mouseleave", () =>
      this.clearUndoRemovalPreview()
    );
    this.prevSibBtn = this.makeIconBtn(
      right,
      "chevron-left",
      "Previous branch",
      () => this.handleSiblingNav(-1)
    );
    this.siblingIndicator = right.createEl("span", {
      cls: "ggai-sibling-indicator",
      text: "1/1",
    });
    this.nextSibBtn = this.makeIconBtn(
      right,
      "chevron-right",
      "Next branch",
      () => this.handleSiblingNav(1)
    );
    // 세션 메뉴 — 사이드바 우클릭과 같은 항목(그룹 채팅 관리·제목·복제·내보내기…)을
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
        { omitOpen: true, onViewStyle: () => this.handleViewStyle() }
      ).showAtMouseEvent(e);
    });
    this.menuBtn = menuBtn;

    // 아랫줄: 번역·삽화·문단 재생성·저장·작가노트 + 사용자가 넣은 버튼·폴더.
    this.bottomBar = new SessionBottomBar(this.plugin, toolbar, {
      buttons: () => this.barButtons(),
    });
  }

  /**
   * 아랫줄에 놓을 수 있는 버튼 — 이 화면에서 지금 쓸 수 있는 것만.
   * 번역·삽화는 해당 확장이 꺼지면 목록에서 빠져 줄에서 사라지고, 켜면 원래 자리로 돌아온다.
   */
  private barButtons(): BarButtonSpec[] {
    const out: BarButtonSpec[] = [];
    // 탭 = 최신 노드 생성, 꾹 = 자동 on/off (미디어 확장 스펙.md 세션 툴바 트리거 버튼 패널).
    if (this.plugin.isExtensionEnabled("stella:translation")) {
      out.push({
        id: BAR_TRANSLATE,
        icon: "languages",
        label: "번역",
        cls: "ggai-media-trigger-btn",
        onTap: () => void this.handleTranslateTap(),
        onLongPress: () => void this.handleAutoTranslateToggle(),
        // 번역 사용(enabled) off 면 비활성 (오작동 방지). 자동 on 은 활성 스타일.
        sync: (btn) => {
          const t = this.session?.meta.translation;
          btn.disabled =
            this.generation != null || this.translating || t?.enabled !== true;
          btn.toggleClass("is-auto-on", t?.auto === true);
          btn.toggleClass("is-busy", this.translating);
          btn.setAttr(
            "aria-label",
            t?.auto === true
              ? "번역 (자동 번역 켜짐 — 꾹: 끄기)"
              : "번역 (꾹: 자동 번역 켜기)"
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
        // 삽화 사용(enabled) off 면 비활성. 자동 on 은 활성 스타일.
        sync: (btn) => {
          const i = this.session?.meta.illustration;
          btn.disabled =
            this.generation != null || this.illustrating || i?.enabled !== true;
          btn.toggleClass("is-auto-on", i?.auto === true);
          btn.toggleClass("is-busy", this.illustrating);
          btn.setAttr(
            "aria-label",
            i?.auto === true
              ? "삽화 (자동 삽화 켜짐 — 꾹: 끄기)"
              : "삽화 (꾹: 자동 삽화 켜기)"
          );
        },
      });
    }
    out.push({
      id: BAR_PARA_REGEN,
      icon: "wand-2",
      label: "문단 재생성",
      cls: "ggai-media-trigger-btn",
      onTap: () => void this.toggleParaSelectMode(),
      // 생성 중에는 비활성. 선택 모드 on 은 활성 스타일.
      sync: (btn) => {
        btn.disabled = this.generation != null;
        btn.toggleClass("is-select-on", this.paraSelectMode);
        btn.setAttr(
          "aria-label",
          this.paraSelectMode
            ? "문단 선택 모드 끄기"
            : "문단 재생성 — 문단 선택 모드"
        );
      },
    });
    out.push({
      id: BAR_SAVE,
      icon: "save",
      label: "이 지점 저장",
      onTap: () => void this.handleNodeFavorite(),
      sync: (btn) => {
        const cur = this.session?.nodes[this.session.meta.activeLeafId];
        const fav = cur?.favorite === true;
        btn.toggleClass("is-favorited", fav);
        btn.disabled = this.generation != null;
        btn.setAttr(
          "aria-label",
          fav ? "Remove quick save" : "Quick save this point"
        );
      },
    });
    out.push(authorNoteBarButton(this.plugin, () => this.sessionFile));
    out.push(...extensionBarButtons(this.plugin, () => this.sessionFile));
    return out;
  }

  /** 공용 하단 툴바 버튼 하나 — setIcon 호출 + aria-label + click 핸들러. */
  private makeIconBtn(
    parent: HTMLElement,
    icon: string,
    label: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = parent.createEl("button", { cls: "ggai-btn ggai-icon-btn" });
    setIcon(btn, icon);
    btn.setAttr("aria-label", label);
    // 하단 툴바 버튼 — 설명이 아래로 뜨면 버튼을 가리므로 위로.
    btn.setAttr("data-tooltip-position", "top");
    btn.addEventListener("click", () => onClick());
    return btn;
  }

  /**
   * 인라인 마크다운(**굵게**, __굵게__, *기울임*, _기울임_, `코드`) 표기를 조각(run)으로
   * 쪼갠다. 마커 문자(*, _, `)는 지우지 않고 별도 span(ggai-md-marker)으로 남겨
   * textContent 총 길이·오프셋 매핑을 그대로 보존한다 — CSS 로만 시각적으로 접는다.
   * (undo/재생성/diff 로직이 전부 문자 오프셋 기반이라 텍스트를 실제로 지우면 깨진다.)
   */
  private tokenizeMarkdownRun(
    text: string,
    baseCls: string
  ): { text: string; cls: string }[] {
    // 표시 규칙은 util/markdown-inline.ts 한 곳 — 스트리밍 중 칠하기와 같은 규칙을 쓴다.
    const tokens: { text: string; cls: string }[] = [];
    let last = 0;
    for (const m of inlineMarkdownMatches(text)) {
      if (m.from > last) tokens.push({ text: text.slice(last, m.from), cls: baseCls });
      tokens.push({ text: text.slice(m.from, m.from + m.markerLength), cls: `${baseCls} ggai-md-marker` });
      tokens.push({ text: text.slice(m.from + m.markerLength, m.to - m.markerLength), cls: `${baseCls} ${inlineMarkdownClass(m.kind)}` });
      tokens.push({ text: text.slice(m.to - m.markerLength, m.to), cls: `${baseCls} ggai-md-marker` });
      last = m.to;
    }
    if (last < text.length) tokens.push({ text: text.slice(last), cls: baseCls });
    return tokens;
  }

  /** 마크다운 조각들을 실제 span 으로 그려 넣는다. 문단 들여쓰기 클래스는 조각 중
   * 첫 비어있지 않은 조각에만 붙인다(전체 buf 를 한 span 으로 그리던 것과 동일 위치). */
  private appendMarkdownRun(
    container: HTMLElement,
    text: string,
    baseCls: string,
    indentFirst: boolean
  ): void {
    if (text.length === 0) return;
    const tokens = this.tokenizeMarkdownRun(text, baseCls).filter(
      (t) => t.text.length > 0
    );
    tokens.forEach((t, i) => {
      const cls = indentFirst && i === 0 ? `${t.cls} ggai-para-indent` : t.cls;
      container.createEl("span", { cls, text: t.text });
    });
  }

  /** Synchronize the presentation model and decorations; CodeMirror owns viewport DOM. */
  private renderBodySpans(): void {
    if (!this.novelEditor) return;
    this.cancelStreamPaint();
    this.clearBodyHighlight();
    this.novelEditor.setDocument(this.displayText);
    const runs = buildBodyRuns(this.displaySpans, this.hiddenDisplayRanges());
    const marks: NovelMark[] = [];
    let at = 0;
    for (const run of runs) {
      if (run.kind === "text") {
        for (const token of this.tokenizeMarkdownRun(run.text, run.cls)) {
          if (token.text.length) marks.push({ from: at, to: at + token.text.length, cls: token.cls });
          at += token.text.length;
        }
      } else at += run.text.length;
    }
    this.novelEditor.setMarks(marks);
    this.renderInlineWidgets();
    this.renderAiStartMarker();
  }



  /** Append streamed model changes; the viewport engine retains the rest of the document. */
  private renderStreamingTail(tailText: string): void {
    this.novelEditor?.setTail(this.displayText.length, tailText);

  }

  /**
   * 스트리밍 화면 갱신 예약 — **토큰마다가 아니라 한 프레임에 한 번만** 그린다.
   * 프로바이더는 초당 수십 개의 조각을 보내는데 화면은 초당 60번밖에 못 바꾼다.
   * 조각마다 그리면 그 사이 화면 크기를 즉시 물어보게 되어(scrollTailIfFollowing),
   * 브라우저가 모아 처리하려던 레이아웃을 매번 강제로 끊어 쓰게 된다.
   * 중간 값은 버리고 마지막 값만 그리므로 보이는 결과는 같다.
   */
  private scheduleStreamPaint(tailText: string): void {
    this.streamPaintText = tailText;
    if (this.streamPaintRaf != null) return;
    this.streamPaintRaf = window.requestAnimationFrame(() => {
      this.streamPaintRaf = null;
      const text = this.streamPaintText;
      this.streamPaintText = null;
      if (text == null || !this.generation) return;
      this.renderStreamingTail(text);
      this.scrollTailIfFollowing();
    });
  }

  /** 예약된 스트리밍 갱신 취소 — 전체 렌더가 이미 맞춘 뒤엔 낡은 값이라 그리면 안 된다. */
  private cancelStreamPaint(): void {
    if (this.streamPaintRaf != null) {
      window.cancelAnimationFrame(this.streamPaintRaf);
    }
    this.streamPaintRaf = null;
    this.streamPaintText = null;
  }

  private scrollBodyToEnd(): void {
    this.scrollAfterLayout((scroller) => {
      scroller.scrollTop = scroller.scrollHeight;
    });
  }

  /** 저장된 노드 앵커로 복원(보던 노드를 화면 중앙에). 노드가 사라졌으면 끝으로. */
  private restoreToAnchor(anchor: SessionScrollAnchor): void {
    if (!this.session) return;
    this.lastAnchor = anchor;
    const raw = nodeAnchorToOffset(this.session, anchor);
    if (raw == null) {
      this.scrollBodyToEnd();
      return;
    }
    this.scrollAfterLayout((scroller) =>
      this.scrollRawOffsetToCenter(scroller, raw)
    );
  }

  /** render 복원 목표 적용 — 레이아웃이 아직 없으면 보류(ResizeObserver 가 재시도). */
  private attemptRestore(): void {
    const scroller = this.activeScroller();
    if (!scroller || scroller.clientHeight === 0) return;
    // 삽화 포커스 요청이 있으면 기본 앵커 복원보다 우선한다.
    if (this.pendingIllustrationFocus) {
      const nodeId = this.pendingIllustrationFocus;
      this.pendingIllustrationFocus = null;
      this.restoreTarget = null;
      this.applyIllustrationFocus(nodeId, scroller);
      return;
    }
    const target = this.restoreTarget;
    if (!target) return;
    this.restoreTarget = null;
    if (target === "end") this.scrollBodyToEnd();
    else this.restoreToAnchor(target);
  }

  /** 갤러리 이동 — 이 노드의 인라인 삽화 위젯을 화면 중앙으로. render 후/이미 열린 세션 공용. */
  private focusIllustrationNode(nodeId: string): void {
    this.pendingIllustrationFocus = nodeId;
    this.attemptRestore();
  }

  /** 삽화 위젯이 DOM 에 있으면 중앙으로, 없으면(출력 뷰 모드 등) 그 노드 위치로. */
  private applyIllustrationFocus(nodeId: string, scroller: HTMLElement): void {
    if (!this.session || !this.session.nodes[nodeId]) return;
    this.lastAnchor = { nodeId, charInNode: 0 };

    const centerWidget = (widget: HTMLElement): void => {
      const center = () =>
        widget.scrollIntoView({ block: "center", behavior: "auto" });
      center();
      // 이미지가 아직 로드 전이면 위젯 높이가 0이라 스크롤이 어긋난다(=노드에 멈춘 것처럼
      // 보임). 이미지가 실제 크기를 얻는 순간·안정 후 다시 중앙으로 맞춘다.
      const img = widget.querySelector("img");
      if (img && !img.complete) {
        img.addEventListener("load", center, { once: true });
        img.addEventListener("error", center, { once: true });
      }
      window.setTimeout(center, 150);
    };

    const findWidget = (): HTMLElement | undefined =>
      this.inlineIllusEls.find((el) => el.isConnected && el.dataset.illustNode === nodeId);

    const sourceAnchor = this.inlineAnchorsForDisplay().find(anchor => anchor.nodeId === nodeId);
    if (sourceAnchor && this.novelEditor && !(this.translationViewActive && this.outputMode !== "split-h")) {
      this.novelEditor.scroll(this.rawOffsetToDisplayOffset(sourceAnchor.offset));
    }
    const immediate = findWidget();
    if (immediate) {
      centerWidget(immediate);
      return;
    }
    // 위젯이 아직 안 그려졌을 수 있다(렌더 순서). 몇 프레임 재시도 후, 끝내 없으면
    // (출력 뷰 모드 등 인라인 위젯이 아예 없으면) 노드 위치로 폴백.
    let tries = 0;
    const retry = () => {
      const widget = findWidget();
      if (widget) {
        centerWidget(widget);
        return;
      }
      if (++tries < 6) {
        window.setTimeout(retry, 60);
        return;
      }
      if (!this.session) return;
      const raw = nodeAnchorToOffset(this.session, { nodeId, charInNode: 0 });
      if (raw != null) this.scrollRawOffsetToCenter(scroller, raw);
    };
    window.setTimeout(retry, 60);
  }

  /** 본문 영역 크기 변화 — 픽셀 스크롤은 어긋나므로 보던 노드 기준으로 다시 맞춘다. */
  private onViewportResized(): void {
    // 초기 복원 대기(레이아웃 높이 0 → 크기 잡히는 순간)는 storm 이 아니다 — 즉시 재시도.
    if (this.restoreTarget) {
      this.attemptRestore();
      return;
    }
    // 편집 중(본문/번역 편집칸 포커스)에는 스크롤에 일절 개입하지 않는다. 모바일
    // 소프트키보드로 뷰포트가 줄면 여기가 도는데, 보던 노드로 재중앙하면 브라우저가
    // caret 을 맞춰 둔 스크롤을 빼앗아 "타이핑 지점보다 위"로 끌어올려 버린다. 편집
    // 중엔 브라우저의 caret 추적에 그대로 맡긴다.
    if (this.isEditingFocused()) return;
    // 모바일 사이드바 슬라이드/데스크톱 분할 드래그 중에는 매 프레임 발동한다. 여기서
    // DOM 을 읽으면(clientHeight 등) 강제 리플로우가 일어나 긴 세션에서 프레임마다 전체
    // 레이아웃이 돌아 버벅인다. storm 동안에는 (1) 본문 폭을 현재 픽셀로 고정해 긴 글의
    // 줄바꿈 재계산 자체를 막고 (2) 아무것도 읽지 않는다. 멎은 뒤 한 번만 폭을 풀고
    // 삽화 높이/보던 노드 재중앙을 처리한다.
    if (this.recenterTimer == null) this.lockBodyWidthForResize();
    else window.clearTimeout(this.recenterTimer);
    this.recenterTimer = window.setTimeout(() => {
      this.recenterTimer = null;
      this.onResizeSettled();
    }, 150);
  }

  /** storm 시작 — 본문/번역 패널 폭을 현재 픽셀로 고정(매 프레임 줄바꿈 재계산 방지). */
  private lockBodyWidthForResize(): void {
    for (const el of [this.bodyEl, this.translationEl]) {
      if (!el) continue;
      const w = el.getBoundingClientRect().width;
      if (w <= 0) continue; // 숨김(display:none) 패널은 고정 불필요.
      el.style.width = `${w}px`;
      el.style.maxWidth = "none";
      // split 모드는 flex-basis(%) 가 폭을 정하므로 픽셀로 함께 고정.
      if (this.outputMode === "split-h") el.style.flexBasis = `${w}px`;
      this.widthLockedEls.push(el);
    }
  }

  /** 크기 변화가 멎음 — 폭 고정을 풀고(리플로우 1회) 삽화 높이/보던 노드 재중앙. */
  private onResizeSettled(): void {
    for (const el of this.widthLockedEls) {
      el.style.width = "";
      el.style.maxWidth = "";
      el.style.flexBasis = "";
    }
    this.widthLockedEls = [];
    if (this.outputMode === "split-h") this.applySplitRatio();
    const scroller = this.activeScroller();
    if (!scroller || scroller.clientHeight === 0) return;
    if (this.generation) {
      this.scrollTailIfFollowing();
      return;
    }
    // 모바일 소프트키보드가 뜨면 뷰포트가 줄며 이 핸들러가 돈다. 이때 보던 노드를
    // 재중앙하면 브라우저가 이미 caret 을 맞춰 놓은 스크롤을 빼앗아 "타이핑 지점보다
    // 위"로 끌어올려 버린다. 편집 중(본문/번역 편집칸에 포커스)이면 재중앙하지 않고
    // 브라우저의 caret 추적에 맡긴다.
    if (this.isEditingFocused()) return;
    if (this.lastAnchor) this.restoreToAnchor(this.lastAnchor);
  }

  /** 이 뷰의 편집칸(본문/번역)에 포커스가 있는가 — 소프트키보드가 떠 있는 상태 판정. */
  private isEditingFocused(): boolean {
    const active = document.activeElement;
    if (!active) return false;
    return !!this.novelEditor?.view.hasFocus || active === this.translationEditEl;
  }

  private scheduleKeepCaretVisible(): void {
    if (this.keepCaretRaf != null) return;
    this.keepCaretRaf = window.requestAnimationFrame(() => {
      this.keepCaretRaf = null;
      this.keepCaretVisible();
    });
  }

  /**
   * 편집 중 커서가 소프트키보드에 가리면 딱 키보드 위로만 스크롤한다. visualViewport 의
   * 실제 보이는 영역(offsetTop~height)으로 판정하므로 옵시디언이 레이아웃을 줄이든(resize)
   * 키보드를 덮어 그리든(overlay) 똑같이 동작하고, 키보드가 없으면 가릴 일이 없어 no-op.
   * 앵커 재중앙과 달리 "보던 위치"가 아니라 "커서"를 기준으로 최소한만 움직인다.
   */
  private keepCaretVisible(): void {
    if (!this.isEditingFocused()) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const scroller = this.caretScroller();
    if (!scroller) return;
    const rect = this.caretClientRect();
    if (!rect) return;
    const margin = 24;
    const visibleTop = vv.offsetTop;
    const visibleBottom = vv.offsetTop + vv.height;
    if (rect.bottom > visibleBottom - margin) {
      scroller.scrollTop += rect.bottom - (visibleBottom - margin);
    } else if (rect.top < visibleTop + margin) {
      scroller.scrollTop -= visibleTop + margin - rect.top;
    }
  }

  /** 포커스된 편집칸을 담은 스크롤 컨테이너. split-h 의 번역칸은 translationEl 자체가 스크롤. */
  private caretScroller(): HTMLElement | null {
    if (document.activeElement === this.translationEditEl) {
      return this.outputMode === "split-h" ? this.translationEl : this.bodyWrapEl;
    }
    return this.activeScroller();
  }

  /** 현재 커서(접힌 선택)의 화면 사각형. 편집칸 밖이면 null. */
  private caretClientRect(): DOMRect | null {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    const inBody = !!this.bodyEl && this.bodyEl.contains(range.startContainer);
    const inTr =
      !!this.translationEditEl &&
      this.translationEditEl.contains(range.startContainer);
    if (!inBody && !inTr) return null;
    const rects = range.getClientRects();
    if (rects.length > 0) return rects[rects.length - 1];
    const b = range.getBoundingClientRect();
    if (b.width === 0 && b.height === 0 && b.top === 0) return null;
    return b;
  }

  /** 현재 출력 방식의 스크롤 컨테이너. split-h 는 원문 패널(bodyEl)이 스크롤한다. */
  private activeScroller(): HTMLElement | null {
    if (this.outputMode === "split-h") return this.bodyEl;
    return this.bodyWrapEl;
  }

  // --- 노드 앵커 ↔ 스크롤 위치 (픽셀이 아닌 "보던 노드" 기준) ---

  /** 현재 보고 있는 위치의 노드 앵커 (없으면 null). */
  private currentAnchor(): SessionScrollAnchor | null {
    if (!this.session) return null;
    const raw = this.currentViewRawOffset();
    if (raw == null) return null;
    return offsetToNodeAnchor(this.session, raw);
  }

  /** 활성 뷰 세로 중앙(시선 초점)에 보이는 baseline(raw) char offset. */
  private currentViewRawOffset(): number | null {
    const scroller = this.activeScroller();
    if (!scroller) return null;
    // split 은 항상 원문(좌) 패널 기준. replace 는 현재 보이는 쪽(원문/번역).
    const showingTranslation =
      this.outputMode !== "split-h" && this.translationViewActive;
    return showingTranslation
      ? this.translationRawOffsetAtCenter(scroller)
      : this.bodyRawOffsetAtCenter(scroller);
  }

  /** 번역 패널: 화면 세로 중앙에 걸친 문단 블록의 baseline 시작 offset. */
  private translationRawOffsetAtCenter(scroller: HTMLElement): number | null {
    const blocks = this.translationBlocks;
    if (blocks.length === 0) return null;
    const sRect = scroller.getBoundingClientRect();
    const cy = sRect.top + sRect.height / 2;
    for (const b of blocks) {
      if (b.el.getBoundingClientRect().bottom > cy) return b.offset;
    }
    return blocks[blocks.length - 1].offset;
  }

  /** 본문(원문) 패널: 화면 세로 중앙 글자의 display offset → raw offset. */
  private bodyRawOffsetAtCenter(scroller: HTMLElement): number | null {
    const body = this.bodyEl;
    if (!body) return null;
    const sRect = scroller.getBoundingClientRect();
    // 숨은 탭(레이아웃 없음)에서는 계산 실패다. 편집기의 좌표 조회는 실패 대신 가장 가까운
    // 위치(문서 맨 앞)를 돌려주므로, 여기서 null 로 끊어야 읽던 위치가 맨 앞으로 덮이지 않는다.
    if (sRect.width <= 0 || sRect.height <= 0 || scroller.clientHeight <= 0) return null;
    if (this.novelEditor) {
      const at = this.novelEditor.point(sRect.left + sRect.width / 2, sRect.top + sRect.height / 2);
      return at == null ? null : this.displayToRawOffset(at);
    }
    // 본문은 항상 편집기(CodeMirror)가 그린다. 편집기가 없으면(열리기 전) 계산 실패다.
    return null;
  }

  /**
   * raw offset 이 화면 세로 중앙에 오도록 해당 스크롤러를 이동.
   * 위치를 못 찾았을 때는 맨 위가 아니라 맨 아래로 (fallbackToEnd=false 면 유지).
   */
  private scrollRawOffsetToCenter(
    scroller: HTMLElement,
    raw: number,
    fallbackToEnd = true
  ): void {
    const showingTranslation =
      scroller === this.translationEl ||
      (scroller === this.bodyWrapEl && this.translationViewActive);
    if (!showingTranslation && this.novelEditor) {
      this.novelEditor.scroll(this.rawOffsetToDisplayOffset(raw));
      return;
    }
    const rect = showingTranslation
      ? this.translationRectForRawOffset(raw)
      : this.bodyRectForRawOffset(raw);
    const sRect = scroller.getBoundingClientRect();
    if (!rect || rect.height === 0) {
      if (fallbackToEnd) scroller.scrollTop = scroller.scrollHeight;
      return;
    }
    const next =
      scroller.scrollTop + (rect.top - sRect.top) - (sRect.height - rect.height) / 2;
    scroller.scrollTop = Math.max(
      0,
      Math.min(next, scroller.scrollHeight - scroller.clientHeight)
    );
  }

  /**
   * 읽던 위치(뷰 중앙 노드)를 고정한 채 fn 을 실행한다. fn 이 본문 위쪽에 콘텐츠
   * (삽화 위젯 등)를 삽입해 높이가 늘어도 보던 지점이 화면에서 움직이지 않는다.
   * 삽화 이미지는 로드 전 높이가 0이라, 각 이미지가 로드되며 커지는 순간에도 다시
   * 맞춘다. 로드 대기 중 사용자가 직접 스크롤하면(예상값과 어긋나면) 개입을 멈춘다.
   * 생성 중 꼬리 따라가기(followTail) 상태에서만 관여하지 않는다 — 생성 중이라도
   * 사용자가 위로 스크롤해 읽고 있으면(followTail=false) 보던 지점을 지킨다.
   * rawOverride: 재렌더 전에 미리 잡아 둔 raw offset 이 있으면 그걸 쓴다(재렌더가
   * baseline 을 함께 갈아치우는 경로에서 "새 매핑으로 옛 화면을 읽는" 오차 방지).
   */
  private preserveReadingPosition(
    fn: () => void,
    rawOverride?: number | null
  ): void {
    const scroller = this.activeScroller();
    const beforeTop = scroller?.scrollTop ?? 0;
    const raw =
      rawOverride !== undefined
        ? rawOverride
        : this.generation && this.followTail
          ? null
          : this.currentViewRawOffset();
    fn();
    if (!scroller) return;
    // 보던 지점을 못 잡았어도(숨은 패널/매핑 실패/꼬리 따라가기) 재렌더가 떨어뜨린
    // 스크롤을 그대로 두지 않는다 — 픽셀만이라도 되돌린다. 복원 실패의 폴백은
    // 언제나 "여기 아니면 맨 끝"이고 맨 위는 금지 (회귀금지: 세션창/스크롤).
    if (raw == null) {
      this.rescueDroppedScroll(scroller, beforeTop);
      return;
    }
    let expectedTop = -1;
    let firstTry = true;
    const recenter = () => {
      // 레이아웃이 아직 없으면(백그라운드 탭/숨김 패널) 스크롤 대입 자체가 무효라
      // 맨 위에 방치된다 — 크기가 잡히는 순간 ResizeObserver 가 재시도하게 넘긴다.
      if (scroller.clientHeight === 0) {
        if (firstTry && beforeTop > 0) this.restoreTarget = this.lastAnchor ?? "end";
        return;
      }
      if (expectedTop >= 0 && Math.abs(scroller.scrollTop - expectedTop) > 4) return;
      // 첫 시도에서 위치를 못 찾으면(분기 이동으로 보던 대목이 이 가지에 없는 경우)
      // 재렌더 직후의 scrollTop=0 에 그대로 머물러 맨 위로 튄다 — 끝(지금 지점)으로
      // 폴백한다. 이후 삽화 로드 재중앙은 폴백 없이(위치가 이미 잡혀 있다).
      this.scrollRawOffsetToCenter(scroller, raw, firstTry);
      firstTry = false;
      expectedTop = scroller.scrollTop;
    };
    recenter();
    for (const el of [...this.inlineIllusEls, ...[...this.sessionImagePool.values()].map(entry => entry.el)]) {
      for (const img of Array.from(el.querySelectorAll("img"))) {
      if (img && !img.complete) {
        img.addEventListener("load", recenter, { once: true });
        img.addEventListener("error", recenter, { once: true });
      }
      }
    }
  }

  /**
   * 재렌더가 스크롤을 맨 위로 떨어뜨렸을 때만 개입해 원래 픽셀로 되돌린다.
   * 보던 지점(offset) 계산이 실패한 경로의 최후 방어 — 이 경로들의 재렌더는 화면
   * 위쪽 높이를 바꾸지 않으므로(매크로 표시값/숨김 표시/편집 커밋) 픽셀 유지가 곧
   * 제자리다. 이미 정상 위치면(스크롤이 안 떨어졌으면) 아무것도 하지 않는다.
   */
  private rescueDroppedScroll(scroller: HTMLElement, beforeTop: number): void {
    if (beforeTop <= 0 || scroller.scrollTop > 0) return;
    if (scroller.clientHeight === 0) {
      // 숨김 상태 — 지금 대입해도 무효. 크기가 잡히면 ResizeObserver 가 복원한다.
      this.restoreTarget = this.lastAnchor ?? "end";
      return;
    }
    scroller.scrollTop = Math.min(
      beforeTop,
      Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    );
  }

  private translationRectForRawOffset(raw: number): DOMRect | null {
    const blocks = this.translationBlocks;
    if (blocks.length === 0) return null;
    let target = blocks[0];
    for (const b of blocks) {
      if (b.offset <= raw) target = b;
      else break;
    }
    return target.el.getBoundingClientRect();
  }

  private bodyRectForRawOffset(raw: number): DOMRect | null {
    const display = this.rawOffsetToDisplayOffset(raw);
    return this.charRectAtDisplayOffset(display);
  }

  private caretFromPoint(
    x: number,
    y: number
  ): { node: Node; offset: number } | null {
    const doc = (this.bodyEl?.ownerDocument ?? document) as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (
        x: number,
        y: number
      ) => { offsetNode: Node; offset: number } | null;
    };
    if (doc.caretRangeFromPoint) {
      const r = doc.caretRangeFromPoint(x, y);
      if (r) return { node: r.startContainer, offset: r.startOffset };
    }
    if (doc.caretPositionFromPoint) {
      const p = doc.caretPositionFromPoint(x, y);
      if (p) return { node: p.offsetNode, offset: p.offset };
    }
    return null;
  }

  /** bodyEl 안에서 (node, offset) 까지의 누적 텍스트 길이 = display offset. */
  private displayOffsetOf(node: Node, offset: number): number {
    return this.novelEditor?.offset(node, offset) ?? 0;
  }

  /**
   * display offset 위치의 한 글자 rect. collapsed Range 는 크로미움에서 빈 rect 를
   * 돌려줘 스크롤이 맨 위로 떨어지므로, 1글자 범위(getClientRects)로 실제 위치를 잰다.
   */
  private charRectAtDisplayOffset(display: number): DOMRect | null {
    return this.novelEditor?.rect(display) ?? null;
  }

  private displayToRawOffset(display: number): number {
    return compactDisplayToRaw(this.displayRender, display);
  }

  /**
   * 레이아웃 안정 후 스크롤 콜백 적용. 번역 보기는 본문보다 DOM 이 무거워 한 프레임
   * 늦게 높이가 잡히므로 두 프레임에 걸쳐 적용한다(단일 rAF 면 높이 0 → 맨 위로 가버림).
   * split-h 는 원문·번역 두 패널을 같은 위치로 맞춘다.
   */
  private scrollAfterLayout(apply: (scroller: HTMLElement) => void): void {
    const run = () => {
      if (this.outputMode === "split-h") {
        if (this.bodyEl) apply(this.bodyEl);
        if (this.translationEl) apply(this.translationEl);
      } else if (this.bodyWrapEl) {
        apply(this.bodyWrapEl);
      }
    };
    window.requestAnimationFrame(() => {
      run();
      window.requestAnimationFrame(run);
    });
  }

  /** 본문 스크롤 시 — 디바운스로 읽던 노드 앵커를 PluginData 에 영속화 (재실행 복원용). */
  private onBodyScroll(): void {
    if (!this.sessionFile) return;
    if (this.rewindLayerEl) this.syncRewindLayerScroll();
    if (this.generation) {
      // 생성 중: 위로 올리면 꼬리 따라가기 해제, 바닥으로 돌아오면 재개.
      const scroller = this.activeScroller();
      if (!scroller) return;
      // 따라가기가 방금 대입한 값의 메아리 — 사용자 스크롤이 아니므로 상태를 바꾸지 않는다.
      if (this.followAutoTop != null && Math.abs(scroller.scrollTop - this.followAutoTop) < 2) return;
      this.followAutoTop = null;
      this.followTail = this.isNearBottom(scroller);
      // 첫 줄에서 멈춘 뒤 사용자가 직접 바닥까지 내려왔다 = 끝을 보겠다는 뜻. 상한을 푼다.
      if (this.followTail && this.followParked) this.followCapRaw = null;
      return;
    }
    this.captureAnchorSoon();
    if (this.scrollSaveTimer != null) window.clearTimeout(this.scrollSaveTimer);
    this.scrollSaveTimer = window.setTimeout(() => {
      this.scrollSaveTimer = null;
      this.saveAnchor();
    }, 600);
  }

  /** 디스크 저장(600ms)과 별개로 메모리 앵커를 즉시 갱신 — 리사이즈 재중앙 기준. */
  private captureAnchorSoon(): void {
    if (this.anchorCaptureRaf != null) return;
    this.anchorCaptureRaf = window.requestAnimationFrame(() => {
      this.anchorCaptureRaf = null;
      const anchor = this.currentAnchor();
      if (anchor) this.lastAnchor = anchor;
      if (this.paraSelectMode) this.renderRewindBars(true);
    });
  }

  private isNearBottom(scroller: HTMLElement): boolean {
    return (
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48
    );
  }

  /**
   * 생성 중 꼬리 따라가기 — 스트리밍 렌더/크기 변화 직후 붙는 지점을 계속 보여준다.
   * 단, 새 글의 첫 줄이 화면 맨 위에 닿으면 거기서 멈춘다(`followCapRaw`). 그 뒤 글은
   * 화면 아래로 쌓이고, 사용자가 읽으며 내려간다.
   */
  private scrollTailIfFollowing(): void {
    if (!this.followTail) return;
    const scroller = this.activeScroller();
    if (!scroller) return;
    const tail = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const cap = this.followCapScrollTop(scroller);
    if (cap != null && tail >= cap) {
      this.followAutoTop = cap;
      scroller.scrollTop = cap;
      this.followTail = false;
      this.followParked = true;
      return;
    }
    this.followAutoTop = tail;
    scroller.scrollTop = scroller.scrollHeight;
    if (this.outputMode === "split-h" && this.translationEl)
      this.translationEl.scrollTop = this.translationEl.scrollHeight;
  }

  /**
   * 새 글의 첫 줄이 화면 맨 위에 오는 scrollTop. 위치를 잴 수 없으면(아직 글이 없음·
   * 숨은 탭·번역 블록 없음) null — 그 프레임은 상한 없이 끝을 따라간다.
   */
  private followCapScrollTop(scroller: HTMLElement): number | null {
    const raw = this.followCapRaw;
    if (raw == null || scroller.clientHeight <= 0) return null;
    const showingTranslation =
      this.outputMode !== "split-h" && this.translationViewActive;
    let rect: DOMRect | null = null;
    if (showingTranslation) {
      // 새 글이 앞 문단에 이어 붙어 시작하면(문단 중간) 그 문단을, 새 문단으로 시작하면 그 문단을 잡는다.
      const block =
        this.translationBlocks.find(
          (b) => b.offset <= raw && raw < b.offset + b.source.length
        ) ?? this.translationBlocks.find((b) => b.offset >= raw);
      rect = block ? block.el.getBoundingClientRect() : null;
    } else if (this.novelEditor) {
      // 스트리밍 중 새 글은 기준 본문 뒤의 꼬리로 붙는다 — 편집기 문서 좌표로 잰다.
      // 새 글이 줄바꿈으로 시작하면 그 줄바꿈을 건너뛰어 실제 첫 줄을 잡는다.
      let at = this.rawOffsetToDisplayOffset(raw);
      const lead = this.novelEditor.view.state.doc.sliceString(at, at + 16).match(/^\n+/);
      if (lead) at += lead[0].length;
      if (at >= this.novelEditor.length) return null;
      rect = this.charRectAtDisplayOffset(at);
      if (!rect) {
        // 그 글자가 아직 화면 밖이라 그려지지 않았으면 좌표가 없다 — 편집기의 높이 지도로 그 문단의 윗변을 잰다.
        const view = this.novelEditor.view;
        rect = new DOMRect(0, view.documentTop + view.lineBlockAt(at).top, 1, 1);
      }
    }
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    const top = scroller.scrollTop + (rect.top - scroller.getBoundingClientRect().top);
    return Math.max(0, Math.round(top - FOLLOW_CAP_MARGIN_PX));
  }

  /** 미저장 읽던 위치를 즉시 영속화 (세션 전환/닫기 직전). */
  private flushScrollSave(): void {
    if (this.scrollSaveTimer != null) {
      window.clearTimeout(this.scrollSaveTimer);
      this.scrollSaveTimer = null;
    }
    this.saveAnchor();
  }

  private saveAnchor(): void {
    const file = this.sessionFile;
    if (!file) return;
    const anchor = this.currentAnchor();
    // 계산 실패(숨김/레이아웃 없음)로 저장된 위치를 지우지 않는다 — 마지막 값 유지.
    if (!anchor) return;
    this.lastAnchor = anchor;
    void this.plugin.setSessionAnchor(file, anchor);
  }

  // --- split 스크롤 체인 (원문·번역 같이 스크롤) ---

  /** split 패널 스크롤 → 반대편을 같은 내용 위치로 (rAF 스로틀 + 되먹임 잠금). */
  private onSplitPanelScroll(source: "body" | "translation"): void {
    if (this.outputMode !== "split-h" || !this.chainScroll) return;
    if (this.generation) return; // 생성 중엔 꼬리 따라가기가 두 패널을 직접 맞춘다.
    const now = performance.now();
    if (this.syncLock && this.syncLock.source !== source && now < this.syncLock.until) {
      return; // 체인이 유발한 반대편 스크롤 이벤트 — 되받아치지 않는다.
    }
    this.syncLock = { source, until: now + 150 };
    if (this.syncRafId != null) return;
    this.syncRafId = window.requestAnimationFrame(() => {
      this.syncRafId = null;
      const lock = this.syncLock;
      if (lock) this.performSplitSync(lock.source);
    });
  }

  /** 원문·번역 패널을 화면 세로 중앙 기준 같은 내용 위치로 정렬. */
  private performSplitSync(source: "body" | "translation"): void {
    const body = this.bodyEl;
    const translation = this.translationEl;
    if (!body || !translation) return;
    if (source === "body") {
      const raw = this.bodyRawOffsetAtCenter(body);
      if (raw != null) this.scrollRawOffsetToCenter(translation, raw, false);
    } else {
      const raw = this.translationRawOffsetAtCenter(translation);
      if (raw != null) this.scrollRawOffsetToCenter(body, raw, false);
    }
  }

  // --- editing flow ---

  private onBodyInput(): void {
    if (this.suppressEvents) return;
    if (!this.bodyEl || !this.session) return;
    // 실제 입력이 들어왔다 — selectionchange 가 커밋 판정을 하도록 dirty 표시.
    this.bodyDirty = true;
    // 조합 중에는 textContent 가 미완성 상태라 여기서 diff/커밋 예약을 하지 않는다.
    // compositionend 에서 한 번에 반영한다.
    if (this.composing) return;
    this.syncPendingDiff();
    this.scheduleIdleCommit();
  }

  private onSelectionChange(): void {
    if (this.suppressEvents) return;
    // 드래그 선택 변화 → 일괄 번역 버튼 표시/모드 갱신 (원문 보기에서도 뜨게).
    this.scheduleSelectionUiUpdate();
    // 타이핑으로 커서가 아래로 내려가면 키보드에 가릴 수 있다 — 편집 중이면 위로 유지.
    this.scheduleKeepCaretVisible();
    if (!this.bodyEl || !this.session) return;
    // 조합 중 selectionchange 로 커밋(=body.empty() 재구성)이 일어나면 조합·포커스가
    // 깨진다. 조합이 끝난 뒤 판정한다.
    if (this.composing) return;

    // 편집이 없으면(dirty 아님 + pending 없음) 커밋 판정 자체가 불필요 — 본문
    // 문자열화·diff 를 건너뛴다(순수 커서 이동 hot path). 실제 입력은 onBodyInput
    // 이 dirty 를 세운다.
    if (!this.bodyDirty && this.pendingDiff == null) return;

    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!this.bodyEl.contains(range.startContainer)) return;

    // pendingDiff 갱신은 DOM textContent 를 문자열화해 diff 하므로 비용이 크다 —
    // 원인: Chromium 이 조합 중 selectionchange 만으로도(input 없이) 발화하는 경우가 있다.
    //       pendingDiff 가 비어 있으면 이 판정 자체가 무의미(caret > end 판정 불가)하므로
    //       textContent 를 실제로 다시 읽어야 하는 경로만 여기서 골라낸다.
    this.syncPendingDiff();
    const fresh = this.pendingDiff;
    if (!fresh) return; // 편집 없음 — 커밋할 게 없다.

    // 이 지점은 커서가 본문 안임이 이미 확인된 경로(위 contains 검사).
    const caret = this.getCaretOffset() ?? 0;
    const end = fresh.from + fresh.inserted.length;
    // 조합 중이거나 편집 없는 순수 커서 이동이면 여기서 끝난다 — 커밋 안 함.
    if (caret < fresh.from || caret > end) {
      this.commitPendingInBackground();
    }
  }

  /** Accumulated editor transactions describe the changed range; DOM is never the source. */
  private syncPendingDiff(): void {
    const body = this.bodyEl;
    if (!body) return;
    // 초안 좌표는 편집기 기준값에 대한 것이다. 화면 기준(displayText)이 그 사이 바뀌었다면
    // (외부 변경·커밋 뒤 매크로 치환 등) 먼저 초안을 새 기준 위로 옮긴다 — 안 그러면
    // 옛 기준 좌표가 새 매핑으로 해석돼 엉뚱한 위치에 저장된다.
    if (this.novelEditor && !this.novelEditor.hasBaseline(this.displayText)) {
      this.novelEditor.setDocument(this.displayText);
    }
    this.pendingDiff = this.novelEditor?.pending() ?? null;
    // 현재 DOM 상태를 pendingDiff 에 반영했으니 dirty 를 내린다.
    this.bodyDirty = false;
  }

  /** selectionchange 마다 버튼 전체를 갱신하지 않게 디바운스 (원문 드래그 반영). */
  private scheduleSelectionUiUpdate(): void {
    if (this.selectionUiTimer != null) return;
    this.selectionUiTimer = window.setTimeout(() => {
      this.selectionUiTimer = null;
      this.updateViewToggleBtn();
    }, 120);
  }

  private onKeydown(e: KeyboardEvent): void {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) {
      e.preventDefault();
      void this.handleUndo();
    } else if (k === "y" || (k === "z" && e.shiftKey)) {
      e.preventDefault();
      void this.handleRedo();
    }
  }

  private scheduleIdleCommit(): void {
    this.clearIdleTimer();
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = null;
      this.commitPendingInBackground();
    }, IDLE_COMMIT_MS);
  }

  /** 타이핑 경로(blur/idle/커서 이동)의 커밋. 거절은 commitPending 이 이미 알렸으므로 기록만 한다. */
  private commitPendingInBackground(): void {
    void this.commitPending().catch((err) => console.warn("[GGAI Stella] 본문 편집 커밋 보류:", err));
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /** pendingDiff 를 저장용 노드 patch 1개로 변환. diff 가 없으면 no-op. */
  private displayDiffToStoredPatch(diff: TextDiff): Patch {
    let rawFrom = this.displayOffsetToRawOffset(diff.from);
    let rawTo = this.displayOffsetToRawOffset(diff.to);

    for (const range of this.displayRender.macroRanges) {
      const overlaps =
        diff.from < range.displayTo && diff.to > range.displayFrom;
      const insertionInside =
        diff.from === diff.to &&
        diff.from > range.displayFrom &&
        diff.from < range.displayTo;
      if (overlaps || insertionInside) {
        rawFrom = Math.min(rawFrom, range.rawFrom);
        rawTo = Math.max(rawTo, range.rawTo);
      }
    }

    return rangePatch(rawFrom, rawTo, diff.inserted, this.baselineText.length);
  }

  private displayOffsetToRawOffset(offset: number): number {
    return compactDisplayToRaw(this.displayRender, offset);
  }

  private rawOffsetToDisplayOffset(offset: number): number {
    return compactRawToDisplay(this.displayRender, offset);
  }

  private async commitPending(opts?: { force?: boolean }): Promise<void> {
    this.clearIdleTimer();
    if (!this.session || !this.sessionFile) return;
    if (this.composing) {
      // 순수 타이핑 hot-path(blur/idle/selectionchange)는 조합 중 body.empty()
      // 재구성이 IME 를 얼리므로 미룬다 — compositionend 에서 다시 예약된다.
      if (!opts?.force) {
        this.scheduleIdleCommit();
        return;
      }
      // 이어쓰기/재생성/undo/redo/미리보기처럼 편집을 확정하고 진행하는 명시적
      // 액션은 조합을 강제 종결하고 커밋한다 — 안 그러면 조합 중 마지막 음절이
      // 미커밋 상태로 남아 생성이 입력 전 노드에서 시작돼 방금 친 내용이 롤백된다.
      // 진행 중인 조합 문자열은 DOM textContent 에 이미 있으므로 syncPendingDiff 로
      // 잡아낸다. 직후 재렌더/편집 비활성으로 조합은 어차피 종료된다.
      this.composing = false;
      this.syncPendingDiff();
    }
    const diff = this.pendingDiff;
    if (!diff) return;
    const patch = this.displayDiffToStoredPatch(diff);
    const kind: TurnKind =
      patch.op === "append" ? "user-write" : "user-edit";

    const result = this.store.applySessionEdit(this.session, {
      id: uuidv4(),
      expectedLeafId: this.session.meta.activeLeafId,
      expectedText: this.baselineText,
      kind,
      patches: [patch],
      createdAt: Date.now(),
    });
    if (!result.ok) {
      // 초안은 지우지 않는다(회귀 규칙). 같은 기준 원문에서의 거절은 한 번만 알리고,
      // 타이핑 경로의 자동 재시도도 멈춘다 — 원문이 다시 읽히면 기준이 바뀌어 다시 판정된다.
      this.clearIdleTimer();
      if (this.rejectedEditBaseline !== this.baselineText) {
        this.rejectedEditBaseline = this.baselineText;
        new Notice("다른 곳에서 원문이 변경되어 편집을 저장하지 않았습니다. 작성 중인 내용은 화면에 보존했습니다.");
      }
      throw new Error(`Session edit rejected: ${result.reason}`);
    }
    this.pendingDiff = null;
    this.novelEditor?.accept();
    const node = result.node;

    // 사용자가 새로 쓴 텍스트를 모아 둔다 — 확장 훅(폰 키워드/방송 감지)은
    // 타이핑 커밋마다가 아니라 이어쓰기 직전에 한 번만 받는다(호출 낭비 방지).
    if (patch.op !== "delete") {
      const written = patch.spans
        .map((s) => s.text)
        .join("")
        .trim();
      if (written) {
        this.pendingUserText = this.pendingUserText
          ? `${this.pendingUserText}\n${written}`
          : written;
        this.pendingUserNodeId = node.id;
      }
    }

    // baseline 갱신은 DOM 재구성 없이 값만 갱신, 재렌더는 나중에 한 번만.
    this.baselineSpans = applyPatch(this.baselineSpans, patch);
    this.baselineText = spansToText(this.baselineSpans);

    // Establish the next input baseline before awaiting disk IO.
    this.refreshDisplayBaseline();
    await this.persistSession("본문 편집 저장 실패");

    if (!this.novelEditor?.dirty) this.redrawBodyPreservingCaret();
    this.updateToolbar();
  }

  /**
   * 모아 둔 사용자 입력을 확장 훅으로 흘린다 (이어쓰기 직전 1회).
   * 사용자 입력도 서사 진행이므로 생성과 같은 자격으로 훅이 돈다 — 소설 모드는
   * "쓰고 이어쓰기"가 한 턴이라 그 경계에서 보낸다.
   */
  private flushPendingUserText(): void {
    const text = this.pendingUserText;
    const nodeId = this.pendingUserNodeId;
    this.pendingUserText = "";
    this.pendingUserNodeId = null;
    if (!text || !nodeId || !this.sessionFile) return;
    void this.plugin.extensions.runUserText({
      sessionFile: this.sessionFile,
      nodeId,
      text,
    });
  }

  // ── 빠른 답장 (QR) ───────────────────────────────────────────────

  /**
   * QR 버튼 결과를 소설 본문에 반영한다. 챗과 달리 입력창이 없으므로
   * 본문 끝에 user-write 노드로 붙이고(= 사용자가 직접 쓴 것과 같은 취급),
   * send 면 곧바로 이어쓰기를 건다.
   */
  private async applyQuickReplyText(text: string, send: boolean): Promise<void> {
    if (!this.session || !this.sessionFile || this.generation) return;
    const body = text.trim();
    if (!body) return;
    // 진행 중이던 손편집을 먼저 확정 — 안 그러면 이 노드가 옛 지점에서 갈라진다.
    await this.commitPending({ force: true });
    if (!this.session) return;

    const parentText = this.store.getSessionText(this.session);
    const node: SessionNode = {
      id: uuidv4(),
      parent: this.session.meta.activeLeafId,
      kind: "user-write",
      patches: [
        {
          op: "append",
          spans: [{ author: "user", text: (parentText.length > 0 ? "\n\n" : "") + body }],
        },
      ],
      createdAt: Date.now(),
    };
    const accepted = this.store.appendSessionMessage(this.session, {
      expectedLeafId: node.parent!, expectedText: parentText, node,
    });
    if (!accepted.ok) {
      new Notice("세션이 변경되었거나 생성 중이어서 빠른 답장을 추가하지 못했습니다.");
      return;
    }

    this.baselineSpans = this.store.getSessionSpans(this.session);
    this.baselineText = spansToText(this.baselineSpans);

    const saved = await this.persistSession("빠른 답장 저장 실패");
    this.followTail = true;
    this.redrawBodyPreservingCaret();
    this.updateToolbar();

    // QR 결과도 사용자가 쓴 것과 같은 취급 — 이어쓰기까지 가면 그쪽에서 함께
    // 발송되므로, 붙이기만 하는 경우에만 여기서 훅을 돌린다.
    this.pendingUserText = this.pendingUserText
      ? `${this.pendingUserText}\n${body}`
      : body;
    this.pendingUserNodeId = node.id;
    if (!saved) return;
    if (send) await this.handleContinue();
    else this.flushPendingUserText();
  }

  // --- undo / redo via activeLeaf ---

  private async handleUndo(): Promise<void> {
    if (!this.session || !this.sessionFile || this.isGenerating()) return;
    if (this.leafNavigationBusy) return;
    await this.commitPending({ force: true });
    const curId = this.session.meta.activeLeafId;
    const cur = this.session.nodes[curId];
    if (!cur || cur.parent == null) {
      new Notice("더 되돌릴 곳이 없습니다.");
      return;
    }
    this.clearUndoRemovalPreview();
    this.leafNavigationBusy = true;
    try {
      const result = this.store.navigateSession(this.session, { expectedLeafId: curId, action: "undo" });
      if (!result.ok) return;
      await this.afterLeafChange();
    } finally {
      this.leafNavigationBusy = false;
    }
  }

  private async handleRedo(): Promise<void> {
    if (!this.session || !this.sessionFile || this.isGenerating()) return;
    if (this.leafNavigationBusy) return;
    await this.commitPending({ force: true });
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "redo",
    });
    if (!result.ok) {
      new Notice("다시 실행할 내용이 없습니다.");
      return;
    }
    this.leafNavigationBusy = true;
    try {
      await this.afterLeafChange();
    } finally {
      this.leafNavigationBusy = false;
    }
  }

  private async afterLeafChange(): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    // 재렌더 전 보던 지점 캡처 — undo/redo/형제 이동 후에도 스크롤이 위로 튀지 않게.
    const keepRaw = this.currentViewRawOffset();
    this.baselineSpans = this.store.getSessionSpans(this.session);
    this.baselineText = spansToText(this.baselineSpans);
    this.refreshDisplayBaseline();
    await this.persistSession("activeLeaf 이동 저장 실패", true);
    this.suppressEvents = true;
    this.preserveReadingPosition(() => this.renderBodySpans(), keepRaw);
    // undo/redo/형제이동 후에는 caret 을 본문 끝에 두는 게 자연스럽다.
    this.setCaretOffset(this.displayText.length);
    this.suppressEvents = false;
    this.updateToolbar();
    // 번역 보기/split 중이면 바뀐 활성 경로로 블록 재구성 — 형제 이동으로 트리에서
    // 빠진 노드의 번역 문단이 남아있지 않게 한다.
    if (this.translationViewActive || this.outputMode === "split-h") {
      this.renderTranslationBlocks();
    }
  }

  // --- B3 / B4: 분기(이어쓰기/재생성/형제이동) / AI 스트리밍 생성 ---

  /**
   * 되돌리기(undo)·재생성으로 사라질 구간을 버튼 hover 시 미리 강조해 보여준다.
   * - 원문 본문: CSS Custom Highlight 로 실제로 지워질 글자 구간을 칠한다.
   * - 번역 보기 중이면 겹치는 문단도 함께 강조한다.
   */
  private showUndoRemovalPreview(): void {
    if (!this.session || this.pendingDiff) return;
    const cur = this.session.nodes[this.session.meta.activeLeafId];
    if (!cur || cur.parent == null) return;

    const rawRanges = this.getNodeInsertedRawRanges(cur);
    if (rawRanges.length === 0) return;

    // 번역 보기: 사라질 구간과 겹치는 문단을 문단 단위로 강조 (대략적).
    if (this.translationViewActive) this.highlightTranslationRemoval(rawRanges);

    // 원문 본문 강조 — DOM 재렌더 없이 CSS Custom Highlight 로 칠한다.
    // (replace+번역보기면 원문이 숨겨져 안 보이지만 split-h/원문보기에선 보임.)
    this.applyBodyHighlight(
      rawRanges.map((r) => ({
        from: this.rawOffsetToDisplayOffset(r.from),
        to: this.rawOffsetToDisplayOffset(r.to),
      }))
    );
    this.undoPreviewVisible = true;
  }

  private clearUndoRemovalPreview(): void {
    if (!this.undoPreviewVisible) return;
    this.undoPreviewVisible = false;
    this.clearTranslationRemovalPreview();
    this.clearBodyHighlight();
  }

  /** CSS Custom Highlight 레지스트리 이름 (뷰 전역 공유 — 마지막 세션창 하나만 강조). */
  private static readonly UNDO_HIGHLIGHT = "ggai-undo-preview";

  /**
   * 표시 offset 범위들을 CSS Custom Highlight 로 칠한다 — DOM 을 건드리지 않아
   * hover 마다 본문을 재구성하지 않고 스크롤에도 개입하지 않는다. 미지원 환경
   * (구형 웹뷰)에서는 조용히 생략한다(강조만 안 보일 뿐 기능은 정상).
   */
  private applyBodyHighlight(ranges: Array<{ from: number; to: number }>): void {
    this.novelEditor?.highlight(ranges);
  }

  private clearBodyHighlight(): void {
    this.novelEditor?.highlight([]);
    const registry = (CSS as any)?.highlights;
    registry?.delete?.(SessionView.UNDO_HIGHLIGHT);
  }

  /** 노드가 본문에 끼워넣은 구간 — raw(본문) 오프셋 기준. */
  private getNodeInsertedRawRanges(
    node: SessionNode
  ): Array<{ from: number; to: number }> {
    if (!this.session || node.parent == null) return [];

    const ranges: Array<{ from: number; to: number }> = [];
    let spans = this.store.getSessionSpans(this.session, node.parent);

    for (const patch of node.patches) {
      if (patch.op === "append") {
        const from = spansLength(spans);
        const length = spansLength(patch.spans);
        if (length > 0) ranges.push({ from, to: from + length });
      } else if (patch.op === "replace") {
        const length = spansLength(patch.spans);
        if (length > 0) ranges.push({ from: patch.from, to: patch.from + length });
      }
      spans = applyPatch(spans, patch);
    }

    return ranges;
  }

  /** 번역 보기에서 사라질(교체될) 구간과 겹치는 문단 블록을 문단 단위로 강조. */
  private highlightTranslationRemoval(
    rawRanges: Array<{ from: number; to: number }>
  ): void {
    for (const block of this.translationBlocks) {
      const start = block.offset;
      const end = block.offset + block.source.length;
      const overlaps = rawRanges.some((r) => r.from < end && r.to > start);
      block.el.toggleClass("ggai-tr-removal-preview", overlaps);
    }
  }

  private clearTranslationRemovalPreview(): void {
    for (const block of this.translationBlocks) {
      block.el.removeClass("ggai-tr-removal-preview");
    }
  }

  private async handleContinueOrStop(): Promise<void> {
    if (this.generation) {
      this.generation.abort.abort();
    } else {
      await this.handleContinue();
    }
  }

  /** 이어쓰기 — activeLeaf 의 child 로 AI 노드를 만들고 chatStream 으로 생성 시작. */
  private async handleContinue(): Promise<void> {
    if (!this.session || !this.sessionFile || this.generation || this.preparing || (this.plugin.isSessionChanging?.(this.sessionFile) || isSessionGenerating(this.app.workspace, this.sessionFile, this))) return;
    const session = this.session;
    const work = this.store.acquireSessionWork(session);
    if (!work) return;
    this.preparing = true;
    // 준비(확정·QR·로어북 선별) 동안 본문을 잠근다. 잠그지 않으면 그 사이 친 글이 곧이어
    // 시작되는 스트리밍과 같은 자리를 다투다 덮이거나 저장되지 않는다. 잠금은 생성 시작
    // 콜백이 이어받고, 생성 없이 끝나면 아래 finally 가 푼다. 확정은 잠근 뒤라도 초안을 읽는다.
    this.setBodyEditable(false);
    try {
      this.updateToolbar();
      await this.flushPendingEdits({ convert: false });
      if (this.session !== session) return;
      // 양방향 — 대기 초고/수정을 먼저 원장에 반영하고 출발한다. 이어쓰기 버튼이 곧
      // "필요한 걸 전부 하고 생성"이라, 직전 실패가 있어도 누를 때마다 다시 시도한다.
      // 지금 이 시도가 실패했을 때만 멈춘다 — 알림은 반영 실행부가 이미 띄웠고
      // (중복 토스트 금지) 초고는 대기 상태로 남는다.
      if (this.bidirectionalWriting() && !(await this.runProConvert())) return;
      if (this.session !== session) return;
      // Keep authored node identities: attachments and external addons can target
      // any intermediate node. Document caching, not destructive merging, owns
      // the cost of replaying a long edit history.
      // 사용자가 이번 턴에 쓴 내용을 확장 훅으로 (폰 키워드/방송 자동 감지).
      this.flushPendingUserText();
      await this.runGeneration(this.session.meta.activeLeafId, "ai-continue", work);
    } catch (err) {
      reportSessionFailure("이어쓰기", err);
    } finally {
      work.release();
      this.preparing = false;
      if (!this.generation) this.setBodyEditable(true);
      this.updateToolbar();
    }
  }

  /**
   * 재생성 — activeLeaf 의 parent 밑에 새 sibling AI 노드를 만들고 chatStream 으로 생성 시작.
   * activeLeaf 가 AI 노드가 아니거나 root 면 동작하지 않는다.
   */
  private async handleRegen(): Promise<void> {
    if (!this.session || !this.sessionFile || this.generation || this.preparing || (this.plugin.isSessionChanging?.(this.sessionFile) || isSessionGenerating(this.app.workspace, this.sessionFile, this))) return;
    const session = this.session;
    const work = this.store.acquireSessionWork(session);
    if (!work) return;
    this.preparing = true;
    // 준비(확정·QR·로어북 선별) 동안 본문을 잠근다. 잠그지 않으면 그 사이 친 글이 곧이어
    // 시작되는 스트리밍과 같은 자리를 다투다 덮이거나 저장되지 않는다. 잠금은 생성 시작
    // 콜백이 이어받고, 생성 없이 끝나면 아래 finally 가 푼다. 확정은 잠근 뒤라도 초안을 읽는다.
    this.setBodyEditable(false);
    try {
      this.updateToolbar();
      await this.flushPendingEdits({ convert: false });
      if (this.session !== session) return;

      const cur = this.session.nodes[this.session.meta.activeLeafId];
      if (!cur || !isAINode(cur) || cur.parent == null) {
        new Notice("Regenerate is available only on AI generation nodes.");
        return;
      }
      await this.runGeneration(cur.parent, "ai-regen", work);
    } catch (err) {
      reportSessionFailure("재생성", err);
    } finally {
      work.release();
      this.preparing = false;
      if (!this.generation) this.setBodyEditable(true);
      this.updateToolbar();
    }
  }

  /**
   * 공통 AI 생성 흐름(이어쓰기 / 재생성 공용).
   *
   * 순서:
   *   1) 설정 / 컨텍스트(parent 기준) 조립.
   *   2) 새 AI 노드 연결 + activeLeaf 갱신 후 화면 반영(스트리밍 시작 전).
   *   3) chatStream 콜백마다 text-delta 를 노드 patch 로 in-place 반영 후 화면 갱신(전송본 불변).
   *   4) done / error / abort 각각 처리 후 store.saveSession 으로 마무리.
   */
  private async runGeneration(
    parentId: string,
    kind: "ai-continue" | "ai-regen",
    work: SessionWorkLease
  ): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    if (!this.store.ownsSessionWork(this.session, work)) return;
    const session = this.session;
    this.exitParaSelectMode();

    if (!this.ai.isAvailable()) {
      new Notice(
        "GGAI Core is not installed or enabled. Enable it in Settings first."
      );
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
        readContext: async () => {
          const settings = await this.plugin.resolveActiveSettings(sessionFile);
          const scenarioFile = scenarioFileOfSessionFile(sessionFile);
          const scenarios = preparationIsCurrent() ? await this.store.getScenarios() : [];
          const scenarioName = scenarios.find(i => i.scenarioFile === scenarioFile)?.scenario.data?.name ?? "(unknown)";
          return { settings, scenarioName };
        },
        pickPreset: () => this.plugin.pickRotationPreset(),
        plan: (_context, rotationPreset) => planSessionRequest(this.plugin, sessionFile, {
          leafId: parentId,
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
      const parentText = prepared.snapshot.expectedParentText;
      const { settings, scenarioName } = prepared.context;
      const profile = plan.profile;
      const ctx = plan.output;
      const payload = plan.payload;
      // macro setvar / 로어북 timing 갱신값 — 생성이 실제로 결과 노드를 남겼을 때만
      // 세션에 반영한다(finally). 생성이 실패/빈 응답/텍스트 없는 중단으로 노드가
      // 삭제되면 로어북 쿨다운·sticky 카운트·setvar 를 소모하지 않는다.
      const consumedVariables = plan.updatedVariables;
      const consumedTimingStates = ctx.updatedTimingStates;

      // 2) 새 AI 노드 연결
      const nodeId = uuidv4();
      const node: SessionNode = {
        id: nodeId,
        parent: parentId,
        kind,
        patches: [{ op: "append", spans: [{ author: "ai", text: "" }] }],
        createdAt: Date.now(),
        gen: {
          model: profile.model,
          tokensIn: 0,
          tokensOut: 0,
          profile: profile.name,
        },
      };
      let textRaw: unknown;
      return {
        nodeId, ai: this.ai,
        request: { payload, profileId: profile.id, paramsOverride: plan.paramsOverride, label: "이어쓰기" },
        canStart: preparationIsCurrent,
        isCurrent: () => this.session === session && !!this.sessionFile &&
          this.generation?.nodeId === nodeId && session.meta.activeLeafId === nodeId,
        begin: () => this.store.beginSessionGeneration(session, {
          expectedLeafId: expectedGenerationLeaf, expectedParentText: parentText, node, emptyResultTarget: "parent",
        }, work),
        update: text => this.store.updateSessionGeneration(session, nodeId, text),
        finish: input => this.store.finishSessionGeneration(session, nodeId, input),
        release: () => this.store.releaseSessionGeneration(session, nodeId),
        consumed: { variables: consumedVariables, timingStates: consumedTimingStates },
        responsePolicy: payload.kind === "chat" ? { anchor: payload.anchor, parentText } : undefined,
        finalizeContinuation: payload.kind === "chat" && payload.anchor
          ? raw => this.store.finalizeSessionContinuation(session, nodeId, payload.anchor!, raw) : undefined,
        hasContent: hasVisibleText,
        trimIncomplete: settings.trimIncomplete === true,
        applyRegex: text => applyRawRegexToGeneration(this.plugin, this.sessionFile!, text),
        onRejected: () => { new Notice("세션이 변경되었거나 생성 중이어서 새 생성을 시작하지 않았습니다."); },
        onStarted: state => {
          this.rebuildBaselineAndRender();
          // 재생성의 번역 문단만 갱신하며 보기 모드는 유지한다.
          if (kind === "ai-regen" && (this.translationViewActive || this.outputMode === "split-h")) {
            this.renderTranslationBlocks();
          }
          this.generation = state;
          this.setBodyEditable(false);
          this.updateToolbar();
          this.followTail = true;
          this.followCapRaw = parentText.length;
          this.followParked = false;
          this.followAutoTop = null;
          this.scrollTailIfFollowing();
        },
        onResponse: (event, state) => {
          if (event.type === "text-response") textRaw = event.response.raw;
          if (event.type === "text-delta") this.scheduleStreamPaint(state.accumulatedText);
          else {
            this.rebuildBaselineAndRender();
            this.scrollTailIfFollowing();
          }
        },
        onEmptyResponse: (responseKind, state) => {
          console.warn("[GGAI Stella] empty completion response", {
            ...(payload.kind === "text"
              ? { promptLen: payload.prompt.length, promptTail: payload.prompt.slice(-500) }
              : {
                roles: payload.messages.map(m => m.role).join(","),
                lastRole: payload.messages[payload.messages.length - 1]?.role,
                lastContentTail: payload.messages[payload.messages.length - 1]?.content?.slice(-500),
              }),
            tokensUsed: ctx.tokensUsed, droppedLogTurns: ctx.droppedLogTurns, trace: ctx.trace,
            raw: responseKind === "text" ? textRaw : state.lastRaw,
          });
          new Notice(responseKind === "text"
            ? "AI response is empty. Check profile / prompt / token settings."
            : "Core returned empty text. See console for the raw response.");
        },
        onError: (error, aborted) => {
          if (aborted) {
            // 이음새 보정 전에는 누적 표시가 비어도 raw 응답이 남아 있을 수 있다.
            // 저장도 아직 시작 전이므로 내용 유무나 저장 성공을 미리 단정하지 않는다.
            new Notice("생성을 중단했습니다. 받은 내용이 있으면 정리 후 저장합니다.");
          } else {
            new Notice("Generation failed: " + ((error as Error)?.message ?? String(error)));
          }
        },
        beforeOutput: () => this.cancelStreamPaint(),
        onSettled: ({ blank, emptyResponse, aborted }) => {
          if (blank && !emptyResponse && !aborted) {
            new Notice("AI 응답에 표시할 내용이 없어 새 분기를 저장하지 않았습니다.");
          }
          this.generation = null;
          this.setBodyEditable(true);
          this.rebuildBaselineAndRender();
          if (this.translationViewActive || this.outputMode === "split-h") this.renderTranslationBlocks();
          this.setCaretOffset(this.displayText.length);
          this.scrollTailIfFollowing();
          this.followTail = false;
          this.followCapRaw = null;
          this.followParked = false;
          this.followAutoTop = null;
          window.requestAnimationFrame(() => this.saveAnchor());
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
            // 탭을 닫거나 다른 세션으로 바꿔도 받은 글은 그 세션에 저장한다(뷰가 아닌 세션 기준).
            canSave: () => this.store.ownsSessionWork(session, work) && !this.store.getSessionRuntimeState(session).deleted,
            save: () => this.saveGeneratedSession(session,
              aborted ? "Partial generation save failed" : "AI generation save failed"),
            // 제목 AI 에는 전송본과 같은 본문을 보낸다('AI에게 숨김' 노드 제외 — ai-body-text 한 창구).
            // 원문 parentText 는 생성 이음새·대상 확인용이라 여기 쓰지 않는다.
            beforeComplete: async () => this.maybeGenerateSessionTitle({
              generatedText,
              parentText: await sendableTextOf(this.store, this.store.getSessionRuntimeState(session).file ?? sessionFile,
                session, expectedGenerationLeaf),
              profile, scenarioName, params: settings.params,
            }, completionIsCurrent),
            // 저장된 결과의 후처리(자동 번역·삽화·요약)는 결과 노드가 세션에 남아 있으면 실행한다 —
            // 사용자가 곧바로 이어 쓰거나 되돌려 화면 위치가 바뀌어도 빠지지 않게(마무리 파이프 규칙).
            canComplete: () => this.store.ownsSessionWork(session, work) &&
              !this.store.getSessionRuntimeState(session).deleted && !!session.nodes[nodeId],
            complete: () => this.plugin.extensions.runGenerationComplete({
              sessionFile: this.store.getSessionRuntimeState(session).file ?? this.sessionFile!,
              nodeId, generatedText, parentText, profile,
            }),
          };
        },
        onCompleted: () => this.updateToolbar(),
        onReleased: () => {
          if (this.generation?.nodeId === nodeId) {
            this.cancelStreamPaint();
            this.generation = null;
            this.setBodyEditable(true);
            this.updateToolbar();
          }
        },
      };
    });
  }

  /** 세션 제목 자동 생성 — 조건을 만족하면 AI 로 제목을 지어 세션 파일명까지 바꾼다. */
  private async maybeGenerateSessionTitle(input: {
    generatedText: string;
    parentText: string;
    profile: GenerationProfileLite;
    scenarioName: string;
    params?: PromptPresetParams;
  }, isCurrent: () => boolean): Promise<void> {
    if (!isCurrent() || !this.session || !this.sessionFile) return;
    const session = this.session;
    const sessionFile = this.sessionFile;
    const titleIsCurrent = (): boolean => isCurrent() && this.session === session && this.sessionFile === sessionFile;
    if (this.plugin.data.settings?.autoGenerateSessionTitle !== true) return;
    if (this.session.meta.autoTitleGenerated) return;
    if (!isDefaultDatedSessionName(this.session.meta.name)) return;

    this.store.patchSessionControls(this.session, { autoTitleGenerated: true });
    try {
      const title = await this.generateSessionTitle(input);
      if (!titleIsCurrent()) return;
      if (!title) {
        await this.persistSession("Session title flag save failed", true);
        return;
      }
      const result = await this.store.renameSession(sessionFile, title);
      if (!isCurrent() || this.session !== session ||
          (this.sessionFile !== sessionFile && this.sessionFile !== result.newSessionFile)) return;
      this.sessionFile = result.newSessionFile;
      this.plugin.rememberActiveSessionFile(result.newSessionFile);
      this.refreshNativeTitle();
    } catch (err) {
      console.warn("[GGAI Stella] session title generation failed:", err);
      if (titleIsCurrent()) await this.persistSession("Session title flag save failed", true);
    }
  }

  private async generateSessionTitle(input: {
    generatedText: string;
    parentText: string;
    profile: GenerationProfileLite;
    scenarioName: string;
    params?: PromptPresetParams;
  }): Promise<string | null> {
    const story = [input.parentText.slice(-1200), input.generatedText.slice(0, 1800)]
      .filter(Boolean)
      .join("\n\n");
    return requestSessionTitle(this.ai, {
      story,
      profile: input.profile,
      scenarioName: input.scenarioName,
      params: input.params,
      instruction: sessionTitleInstruction(this.plugin),
    });
  }

  private rebuildBaselineAndRender(): void {
    if (!this.session) return;
    // 보던 위치는 재구성 **전** 화면/매핑 기준으로 잡는다. 전체 재렌더는 인라인 삽화
    // 이미지 재로드로 높이가 출렁여 스크롤이 위로 튄다(생성 오류/중단 후 "맨 위로
    // 올라가는" 회귀의 원인) — 렌더 후 같은 지점을 화면 중앙으로 되돌린다.
    // 생성 중 꼬리 따라가기일 때만 예외 (직후 scrollTailIfFollowing 이 끝을 잡는다).
    const keepRaw =
      this.generation && this.followTail ? null : this.currentViewRawOffset();
    this.baselineSpans = this.store.getSessionSpans(this.session);
    this.baselineText = spansToText(this.baselineSpans);
    this.refreshDisplayBaseline();
    this.suppressEvents = true;
    this.preserveReadingPosition(() => this.renderBodySpans(), keepRaw);
    this.suppressEvents = false;
  }

  private setBodyEditable(editable: boolean): void {
    this.bodyEditable = editable;
    if (!this.bodyEl) return;
    // 모바일 탭 게이트가 contenteditable 을 소유하므로 직접 setAttr 하지 않는다 —
    // "허용"은 곧 열림이 아니라 탭을 기다리는 상태다.
    this.novelEditor?.setEditable(editable);
    if (this.novelEditor) setEditAllowed(this.novelEditor.content, editable);
    // 번역 보기도 같은 원문의 편집면이다. 생성·준비 중에 번역을 고치면 그 편집의 기준 원문이
    // 생성으로 바뀌어 저장이 거절되고 번역 화면 재구성이 막힌다 — 본문과 함께 잠근다.
    if (this.translationEditEl) setEditAllowed(this.translationEditEl, editable);
  }

  /** 최신 지점으로 이동 — activeLeaf 를 이 분기의 가장 최근 leaf 로 옮긴다. */
  private async handleJumpEnd(): Promise<void> {
    if (!this.session || this.isGenerating()) return;
    await this.flushPendingEdits({ convert: false });
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "end",
    });
    if (!result.ok) {
      new Notice("이동할 수 있는 최신 지점이 없습니다.");
      return;
    }
    await this.afterLeafChange();
  }

  /** 사이드패널(우측 디테일뷰) 열기/포커스. */
  private handleViewStyle(): void {
    // 열려 있으면 토글로 닫는다.
    if (this.viewStylePopover?.isOpen()) {
      this.viewStylePopover.close();
      this.viewStylePopover = null;
      return;
    }
    // 보기 스타일은 세션 메뉴(⋮) 안에 있다 — 팝오버는 그 버튼 위에 뜬다.
    if (!this.menuBtn) return;
    this.viewStylePopover = new ViewStylePopover(
      this.plugin,
      this.viewStyle,
      (style) => {
        this.viewStyle = style;
        this.applyViewStyle();
      }
    );
    this.viewStylePopover.open(this.menuBtn);
  }

  /** 본문 보기 스타일을 CSS 변수로 반영 — bodyWrapEl 이 스코프(이 세션창에만 적용). */
  private applyViewStyle(): void {
    const el = this.bodyWrapEl;
    if (!el) return;
    el.style.setProperty("--ggai-view-max-width", `${this.viewStyle.maxWidth}px`);
    el.style.setProperty("--ggai-view-indent", `${this.viewStyle.indent}em`);
    el.style.setProperty("--ggai-view-para-gap", `${this.viewStyle.paragraphGap}px`);
    el.style.setProperty("--ggai-view-font-scale", String(this.viewStyle.fontScale));
  }

  /** 같은 parent 밑 형제 사이로 activeLeaf 이동. direction = -1(이전) | 1(다음). */
  private async handleSiblingNav(direction: -1 | 1): Promise<void> {
    if (!this.session || !this.sessionFile || this.isGenerating()) return;
    await this.flushPendingEdits({ convert: false });

    const cur = this.session.nodes[this.session.meta.activeLeafId];
    if (!cur) return;
    const siblings = getSiblings(this.session, cur.id);
    const idx = siblings.findIndex((n) => n.id === cur.id);
    const newIdx = idx + direction;
    if (newIdx < 0 || newIdx >= siblings.length) return;

    const result = this.store.navigateSession(this.session, {
      expectedLeafId: cur.id, action: "select", nodeId: siblings[newIdx].id,
    });
    if (!result.ok) return;
    await this.afterLeafChange();
  }

  /** activeLeaf 의 favorite 를 토글. 분기 트리에서 즐겨찾기 표시로 쓰이며 화면도 즉시 갱신한다. */
  private async handleNodeFavorite(): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    const cur = this.session.nodes[this.session.meta.activeLeafId];
    if (!cur) return;
    this.store.setSessionNodeFavorite(this.session, cur.id, !cur.favorite);
    await this.persistSession("Node favorite save failed");
    this.updateToolbar();
  }

  /**
   * 현재 세션 객체를 store 에 저장한다.
   * - origin=storeOrigin 을 실어 보내 자기 저장의 session-changed 에코를 걸러낸다.
   * - silent=true 면 오류 시 Notice 대신 콘솔 경고만(부수적 저장 실패).
   */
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

  private async persistSession(
    errorPrefix: string,
    silent = false
  ): Promise<boolean> {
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

  /** 현재 activeLeaf + 생성 상태 기준으로 하단 툴바 버튼들의 활성/비활성을 갱신한다. */
  private updateToolbar(): void {
    if (!this.session) return;
    const cur = this.session.nodes[this.session.meta.activeLeafId];
    if (!cur) return;

    const generating = this.generation != null;

    // 되돌리기 / 다시실행 / 최신이동
    if (this.undoBtn) this.undoBtn.disabled = generating || cur.parent == null;
    const hasRedoTarget =
      this.redoStack.length > 0 || getChildren(this.session, cur.id).length > 0;
    if (this.redoBtn) this.redoBtn.disabled = generating || !hasRedoTarget;
    // jump-end: 지금 지점보다 더 깊은 자손이 있을 때만 활성. children 만 봐도 충분(재귀 불필요).
    const hasDeeper = getDeepestLatestDescendant(this.session, cur.id)?.id !== cur.id;
    if (this.jumpEndBtn) this.jumpEndBtn.disabled = generating || !hasDeeper;

    // 이어쓰기 버튼 — 생성 중이면 정지 아이콘(누르면 중단), 아니면 재생 아이콘(누르면 이어쓰기).
    if (this.continueBtn) {
      this.continueBtn.empty();
      if (generating) {
        setIcon(this.continueBtn, "square");
        this.continueBtn.addClass("ggai-cta-generating");
        this.continueBtn.setAttr("aria-label", "Stop generation");
        this.continueBtn.disabled = false;
      } else {
        setIcon(this.continueBtn, "play");
        this.continueBtn.removeClass("ggai-cta-generating");
        // 준비 중(집필 변환/로어북 선별/컨텍스트 조립)에는 아직 정지할 스트림이
        // 없으므로 재생 아이콘 그대로 두되 눌리지 않게 한다 — 두 번째 이어쓰기가
        // 나란히 시작되던 문제.
        this.continueBtn.setAttr(
          "aria-label",
          this.preparing ? "생성 준비 중…" : "Continue generation"
        );
        this.continueBtn.disabled = this.preparing;
      }
    }

    // 재생성 / 형제 nav
    if (this.regenBtn) {
      const canRegen = isAINode(cur) && cur.parent != null;
      this.regenBtn.disabled = generating || this.preparing || !canRegen;
    }
    const siblings = getSiblings(this.session, cur.id);
    const idx = siblings.findIndex((n) => n.id === cur.id);
    if (this.siblingIndicator) {
      this.siblingIndicator.setText(String(idx + 1) + "/" + String(siblings.length));
    }
    if (this.prevSibBtn) this.prevSibBtn.disabled = generating || idx <= 0;
    if (this.nextSibBtn)
      this.nextSibBtn.disabled = generating || idx >= siblings.length - 1;

    // 아랫줄(번역·삽화·문단 재생성·저장…)의 비활성·켜짐 표시·툴팁.
    this.bottomBar?.sync();

    this.updateViewToggleBtn();
  }

  /**
   * 모바일: 뷰어 도구를 뷰 헤더 액션에 등록 — 옵시디언 모바일은 이 액션들을
   * 화면 하단 내비바(모바일 툴바)에 그린다. PC 뷰어 바(renderViewerBar)와 같은
   * 마커 클래스를 붙여 is-active/is-selection/is-hidden 상태 CSS 와
   * updateViewToggleBtn 갱신 로직을 그대로 공유한다.
   * 아이콘 자리가 좁아(기기에 따라 4개 안팎에서 넘치면 잘리거나 숨은 아이콘이
   * 생김) 되돌리기/다시적용을 한 아이콘에 겸용한다
   * (탭 = 되돌리기, 꾹 = 다시 적용 — 번역/삽화 트리거 버튼과 같은 패턴).
   * 뷰 헤더 액션은 등록 순서의 역순으로 표시되므로, 표시 순서(좌→우: 로비/갤러리/
   * 되돌리기/일괄/전환, PC renderViewerBar 와 동일)를 내려면 등록은 역순으로 한다.
   */
  private setupViewerToolActions(): void {
    const viewToggle = this.addAction("languages", "원문/번역 전환", () =>
      void this.handleViewToggle()
    );
    viewToggle.addClass("ggai-translation-toggle");
    this.viewToggleBtn = viewToggle;

    const batch = this.addAction(
      "list-plus",
      "번역 안 된 문단 모두 번역",
      () => void this.handleBatchTranslateClick()
    );
    batch.addClass("ggai-tr-batch-btn");
    // mousedown 기본 동작(포커스 이동)이 본문 드래그 선택을 지우지 않게 막는다
    // — 드래그 선택 시 "선택 영역만 번역"으로 동작해야 하므로.
    batch.addEventListener("mousedown", (e) => e.preventDefault());
    this.batchTranslateBtn = batch;

    // addAction 의 클릭 콜백은 비워두고(no-op), attachLongPress 가 탭/꾹을 전담한다
    // (콜백을 실행 로직으로 채우면 매 클릭마다 이것도 같이 실행돼 버림).
    const undoRedo = this.addAction(
      "undo-2",
      "번역 되돌리기 (꾹: 다시 적용)",
      () => {}
    );
    undoRedo.addClass("ggai-tr-undo-btn");
    attachLongPress(undoRedo, {
      onTap: () => void this.handleUndoTranslate(),
      onLongPress: () => void this.handleRedoTranslate(),
    });
    this.undoTranslateBtn = undoRedo;

    const gallery = this.addAction("images", "삽화 갤러리", () =>
      this.openGallery()
    );
    gallery.addClass("ggai-gallery-btn");
    this.galleryToolBtn = gallery;

    this.addAction("log-out", "세션 나가기 (로비로)", () => void this.goToLobby());

    this.updateViewToggleBtn();
  }

  /**
   * PC 뷰어 줄 — 모바일에서 뷰 헤더 액션이 뜨는 자리(본문 위 우측 상단)에 같은
   * 구성의 둥근 아이콘 가로 줄을 그린다 (0높이 레이어라 본문을 밀지 않고 위에
   * 뜸). 탭 타이틀 바(뷰 헤더)를 꺼둔 환경에서도 항상 보인다. 버튼 구성·동작은
   * setupViewerToolActions(모바일)와 1:1 대응 — 한쪽을 바꾸면 같이 바꾼다.
   * DOM 순서는 표시 순서(좌→우: 로비/갤러리/되돌리기/일괄/전환)를 따른다.
   */
  private renderViewerBar(root: HTMLElement): void {
    const bar = root.createEl("div", { cls: "ggai-session-viewer-options" });
    const mkBtn = (icon: string, label: string): HTMLButtonElement => {
      const btn = bar.createEl("button", { cls: "clickable-icon" });
      setIcon(btn, icon);
      btn.setAttr("aria-label", label);
      return btn;
    };

    const home = mkBtn("log-out", "세션 나가기 (로비로)");
    home.addEventListener("click", () => void this.goToLobby());

    const gallery = mkBtn("images", "삽화 갤러리");
    gallery.addClass("ggai-gallery-btn");
    gallery.addEventListener("click", () => this.openGallery());
    this.galleryToolBtn = gallery;

    // 클릭 핸들러 없이 attachLongPress 가 탭/꾹을 전담한다 (탭=되돌리기/꾹=다시 적용).
    const undoRedo = mkBtn("undo-2", "번역 되돌리기 (꾹: 다시 적용)");
    undoRedo.addClass("ggai-tr-undo-btn");
    attachLongPress(undoRedo, {
      onTap: () => void this.handleUndoTranslate(),
      onLongPress: () => void this.handleRedoTranslate(),
    });
    this.undoTranslateBtn = undoRedo;

    const batch = mkBtn("list-plus", "번역 안 된 문단 모두 번역");
    batch.addClass("ggai-tr-batch-btn");
    // mousedown 기본 동작(포커스 이동)이 본문 드래그 선택을 지우지 않게 막는다
    // — 드래그 선택 시 "선택 영역만 번역"으로 동작해야 하므로.
    batch.addEventListener("mousedown", (e) => e.preventDefault());
    batch.addEventListener("click", () =>
      void this.handleBatchTranslateClick()
    );
    this.batchTranslateBtn = batch;

    const viewToggle = mkBtn("languages", "원문/번역 전환");
    viewToggle.addClass("ggai-translation-toggle");
    viewToggle.addEventListener("click", () => void this.handleViewToggle());
    this.viewToggleBtn = viewToggle;
  }

  /**
   * 버튼 비활성 처리 — 뷰 헤더 액션은 <button> 이 아니므로
   * 클래스로 pointer-events/opacity 를 죽인다.
   */
  private setActionDisabled(el: HTMLElement | null, disabled: boolean): void {
    if (!el) return;
    if (el instanceof HTMLButtonElement) el.disabled = disabled;
    else el.toggleClass("ggai-action-disabled", disabled);
  }

  /** 뷰 헤더 액션 뷰어 도구 상태 — 원문↔번역 토글 + 미번역 일괄 번역 등. */
  private updateViewToggleBtn(): void {
    const splitMode = this.outputMode === "split-h";
    // 확장이 꺼져 있으면 미디어 트리거 버튼(번역/삽화)을 통째로 숨긴다(완전 비활성화).
    const transExtOn = this.plugin.isExtensionEnabled("stella:translation");
    const illusExtOn = this.plugin.isExtensionEnabled("stella:illustration");
    // 번역 4버튼(전환/일괄/되돌리기/다시적용)은 번역 사용(enabled) 여부로만 노출을
    // 결정한다 — 원문/번역 보기 전환 같은 일시적 상태로는 뜨고 사라지지 않는다
    // (버튼 구성이 계속 바뀌는 걸 방지). 확장이 꺼져 있으면 무조건 숨긴다.
    const enabled =
      transExtOn && this.session?.meta.translation?.enabled === true;

    if (this.viewToggleBtn) {
      this.viewToggleBtn.toggleClass("is-hidden", !enabled);
      const hasTranslations =
        !!this.translations &&
        Object.keys(this.translations.paragraphs).length > 0;
      this.setActionDisabled(
        this.viewToggleBtn,
        !enabled ||
          // split 모드는 원문·번역을 동시에 보여주므로 토글이 무의미.
          splitMode ||
          (!hasTranslations && !this.translationViewActive)
      );
      this.viewToggleBtn.toggleClass("is-active", this.translationViewActive);
    }
    if (this.batchTranslateBtn) {
      // 드래그 선택이 있으면 버튼 기능이 "선택 영역만 번역"으로 바뀐다.
      const selHashes =
        this.generation == null && enabled
          ? this.getSelectionParagraphHashes()
          : [];
      const selectionMode = selHashes.length > 0;

      this.batchTranslateBtn.toggleClass("is-hidden", !enabled);
      // 기능이 바뀌었음을 아이콘+색으로 표시 (선택 모드 = 활성 스타일).
      this.batchTranslateBtn.toggleClass("is-selection", selectionMode);
      if (selectionMode !== this.batchBtnSelectionMode) {
        this.batchBtnSelectionMode = selectionMode;
        setIcon(this.batchTranslateBtn, selectionMode ? "list-checks" : "list-plus");
      }

      if (selectionMode) {
        const untranslated = this.translations
          ? selHashes.filter((h) => !hasTranslation(this.translations!, h)).length
          : selHashes.length;
        this.setActionDisabled(this.batchTranslateBtn, this.translating);
        this.batchTranslateBtn.setAttr(
          "aria-label",
          untranslated > 0
            ? `선택 영역의 미번역 문단 ${untranslated}개 번역`
            : `선택 영역 문단 ${selHashes.length}개 재번역`
        );
      } else {
        const untranslated = this.countUntranslated();
        this.setActionDisabled(
          this.batchTranslateBtn,
          this.generation != null ||
            this.translating ||
            !enabled ||
            untranslated === 0
        );
        this.batchTranslateBtn.setAttr(
          "aria-label",
          untranslated > 0
            ? `번역 안 된 문단 ${untranslated}개 모두 번역`
            : "번역 안 된 문단 없음"
        );
      }
    }
    if (this.undoTranslateBtn) {
      this.undoTranslateBtn.toggleClass("is-hidden", !enabled);
      // 이 아이콘 하나가 탭=되돌리기/꾹=다시적용 겸용이라 둘 중 하나만
      // 가능해도 활성 상태로 둔다.
      const canAct =
        (this.translations?.undoStack?.length ?? 0) > 0 ||
        (this.translations?.redoStack?.length ?? 0) > 0;
      this.setActionDisabled(
        this.undoTranslateBtn,
        !enabled || this.generation != null || this.translating || !canAct
      );
    }
    if (this.galleryToolBtn) {
      // 삽화가 꺼져 있어도 이미 생성된 이미지가 있으면 갤러리는 계속 보여준다.
      // 단 삽화 확장 자체가 꺼져 있으면 갤러리 버튼도 숨긴다(완전 비활성화).
      const illustrationEnabled = this.session?.meta.illustration?.enabled === true;
      const hasImages = Object.keys(this.illustrations?.nodes ?? {}).length > 0;
      this.galleryToolBtn.toggleClass(
        "is-hidden",
        !illusExtOn || (!illustrationEnabled && !hasImages)
      );
    }
  }

  // --- 번역 보기 / 번역 실행 (translations.json — 문단 기준) ---

  /** 출력 방식(replace / split-h)에 따라 본문·번역 레이아웃 적용. */
  private applyDisplayMode(): void {
    this.flushTranslationEdits();
    if (this.outputMode === "split-h") {
      this.applySplitLayout();
    } else {
      this.applyReplaceLayout();
    }
    this.updateToolbar();
  }

  /** replace 모드 — 본문 영역에서 원문↔번역 토글(한 번에 하나만 표시). */
  private applyReplaceLayout(): void {
    this.teardownSplit();
    const active = this.translationViewActive;
    this.bodyEl?.toggleClass("is-hidden", active);
    this.translationEl?.toggleClass("is-active", active);
    if (active) this.renderTranslationBlocks();
  }

  /** split-h 모드 — 원문(좌) | 번역(우) 나란히 + 가운데 드래그 분할바. */
  private applySplitLayout(): void {
    if (!this.bodyWrapEl || !this.bodyEl || !this.translationEl) return;
    this.bodyWrapEl.addClass("is-split");
    this.bodyEl.removeClass("is-hidden");
    this.translationEl.addClass("is-active");
    this.ensureSplitHandle();
    this.applySplitRatio();
    this.renderTranslationBlocks();
  }

  /** split 모드 해제 — 분할바 제거 + wrap 클래스/인라인 너비 초기화. */
  private teardownSplit(): void {
    this.bodyWrapEl?.removeClass("is-split");
    this.splitHandleEl?.remove();
    this.splitHandleEl = null;
    if (this.bodyEl) this.bodyEl.style.flexBasis = "";
    if (this.translationEl) this.translationEl.style.flexBasis = "";
  }

  private ensureSplitHandle(): void {
    if (this.splitHandleEl || !this.bodyWrapEl || !this.translationEl) return;
    const handle = this.bodyWrapEl.createDiv({ cls: "ggai-session-split-handle" });
    // 분할바는 본문(좌)과 번역(우) 사이에 위치.
    this.bodyWrapEl.insertBefore(handle, this.translationEl);
    this.splitHandleEl = handle;
    handle.addEventListener("pointerdown", (e) => this.onSplitDragStart(e));

    // 스크롤 체인 토글 — 분할바 가운데 사슬 버튼. 켜져 있으면 한쪽을 스크롤할 때
    // 반대편도 같은 내용 위치로 따라온다.
    const chainBtn = handle.createEl("button", {
      cls: "ggai-btn ggai-icon-btn ggai-split-chain-btn",
    });
    const syncChainBtnUi = () => {
      setIcon(chainBtn, this.chainScroll ? "link" : "unlink");
      chainBtn.toggleClass("is-off", !this.chainScroll);
      chainBtn.setAttr(
        "aria-label",
        this.chainScroll ? "스크롤 연동 끄기" : "스크롤 연동 켜기"
      );
    };
    syncChainBtnUi();
    // 버튼 클릭이 분할바 드래그로 번지지 않게.
    chainBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    chainBtn.addEventListener("click", () => {
      this.chainScroll = !this.chainScroll;
      syncChainBtnUi();
      void this.plugin.savePluginData({
        translationScrollChain: this.chainScroll,
      });
      if (this.chainScroll) {
        // 켜는 즉시 번역 패널을 원문 위치에 맞춘다.
        this.syncLock = { source: "body", until: performance.now() + 150 };
        this.performSplitSync("body");
      }
    });
  }

  private applySplitRatio(): void {
    const left = Math.round(this.splitRatio * 1000) / 10;
    if (this.bodyEl) this.bodyEl.style.flexBasis = left + "%";
    if (this.translationEl) this.translationEl.style.flexBasis = 100 - left + "%";
  }

  private onSplitDragStart(e: PointerEvent): void {
    e.preventDefault();
    const wrap = this.bodyWrapEl;
    const handle = this.splitHandleEl;
    if (!wrap || !handle) return;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const rect = wrap.getBoundingClientRect();
      if (rect.width <= 0) return;
      let ratio = (ev.clientX - rect.left) / rect.width;
      ratio = Math.min(0.8, Math.max(0.2, ratio));
      this.splitRatio = ratio;
      this.applySplitRatio();
    };
    const up = (ev: PointerEvent) => {
      handle.releasePointerCapture(ev.pointerId);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      // 분할바 위치 영속화 (전역 설정).
      void this.plugin.savePluginData({ translationSplitRatio: this.splitRatio });
      // 넓은 쪽이 바뀌었을 수 있으니 인라인 삽화를 다시 배치(넓은 쪽에만).
      this.renderInlineIllustrations();
      // 패널 너비가 바뀌어 줄바꿈이 달라졌으니 보던 노드를 다시 중앙에.
      if (this.lastAnchor) this.restoreToAnchor(this.lastAnchor);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  }

  /** 보기 토글 버튼 — 전환 + 표시 상태를 media.json 에 세션별로 저장. */
  private async handleViewToggle(): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    await this.commitPending();
    // 원문↔번역 전환에도 보던 노드 위치를 유지.
    const anchor = this.currentAnchor();
    this.translationViewActive = !this.translationViewActive;
    this.applyDisplayMode();
    if (anchor) this.restoreToAnchor(anchor);
    await this.persistDisplayMode();
  }

  /**
   * 번역 명령 대상 — 뷰가 쥔 사본이 아니라 store 의 현재 문서. 외부 변경으로 캐시가
   * 교체된 직후에도 옛 사본으로 명령해 조용히 실패하지 않게 하고, 읽기 실패는 알린다.
   */
  private async currentTranslations(action: string): Promise<SessionTranslations | null> {
    if (!this.sessionFile) return null;
    try {
      return await this.store.getSessionTranslations(this.sessionFile);
    } catch (err) {
      new Notice(`${action} 실패: ` + (err instanceof Error ? err.message : String(err)));
      return null;
    }
  }

  private async persistDisplayMode(): Promise<void> {
    if (!this.sessionFile) return;
    const media = await this.currentTranslations("번역 보기 전환");
    if (!media) return;
    this.store.requireTranslationCommand(this.sessionFile, media, { operations: [{ type: "display", mode: this.translationViewActive ? "translation" : "source" }] });
    this.translations = media;
    await this.saveTranslationsSuppressed();
  }

  /** media 저장 — origin 토큰으로 자기 이벤트를 구분 (블록은 직접 갱신하므로 skip). */
  private async saveTranslationsSuppressed(): Promise<void> {
    if (!this.sessionFile || !this.translations) return;
    try {
      await this.store.saveSessionTranslations(this.sessionFile, this.translations, {
        origin: this.storeOrigin,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice("번역 데이터 저장 실패: " + msg);
    }
  }

  /**
   * 번역 보기 전체 구성 — 최종 본문을 문단 토큰으로 분해해 본문처럼 이어 붙인다.
   * 문단 구분자(줄바꿈)는 원문 구조 그대로 보존. active 번역이 있는 문단만 번역으로
   * 치환되고, 없는 문단은 원문이 그대로 보인다 (번역이 하나도 없으면 원문과 동일).
   *
   * 세션창은 편집기가 기본 모드: 문단 스팬을 그냥 고치면 그 문단의 새 번역 variant 로
   * 저장된다 (번역 없던 문단을 고치면 첫 variant). 개별 문단 재번역은 문단 재생성
   * 패널(문단 선택 모드 → 재번역 버튼)로 통합됐다. 스크롤 위치 보존.
   */
  private renderTranslationBlocks(opts?: { force?: boolean }): void {
    if (this.translationRendering) return;
    if (this.deferWhileComposing("translation-editor", () => this.renderTranslationBlocks(opts))) return;
    this.translationRendering = true;
    try {
      this.rebuildTranslationPanel(opts?.force === true);
    } finally {
      this.translationRendering = false;
    }
  }

  /**
   * 번역 계획(`translationBlocks`)이 **지금의 본문·DOM 과 맞는가**.
   *
   * 계획은 그릴 때의 `baselineText` 스냅샷이다. 그 뒤 본문이 바뀌면(원문 보기에서
   * 이어쓰기·편집·삭제, 외부 변경) 계획은 옛 구간을 가리키는데 아무도 무효화하지
   * 않았다. 어긋난 계획을 그대로 쓰면 두 가지가 터진다:
   *  ① 위젯(삽화·노트·이름표·AI 마커) 삽입 기준 노드가 편집면의 자식이 아니게 되어
   *     `insertBefore` 가 예외를 던지고, 그 예외가 렌더를 타고 올라가 **이어쓰기 자체가
   *     시작되지 못했다**("Failed to execute 'insertBefore'" 토스트).
   *  ② 집필 변환이 옛 구간으로 op 를 만들어 매번 "그 사이 본문이 바뀌어 반영을
   *     취소했습니다"에 걸렸다 — 대기함은 성공해야 비므로 영구 고장이 된다.
   */
  private translationPlanMatches(): boolean {
    const editEl = this.translationEditEl;
    if (!editEl) return false;
    const blocks = this.translationBlocks;
    const paragraphs = this.baselineParagraphPlan();
    if (paragraphs.length !== blocks.length) return false;
    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      const b = blocks[i];
      if (p.hash !== b.hash || p.offset !== b.offset || p.source !== b.source) {
        return false;
      }
      // `contains` 로는 부족하다 — 브라우저가 문단 span 을 다른 span **안으로** 옮기면
      // 여전히 contains 지만 insertBefore 의 기준 노드로는 쓸 수 없다(예외).
      if (b.el.parentElement !== editEl) return false;
    }
    return true;
  }

  /** 지금 본문의 문단 구성 (계획 비교용) — 해시/원문/시작 offset. */
  private baselineParagraphPlan(): {
    hash: string;
    source: string;
    offset: number;
  }[] {
    const out: { hash: string; source: string; offset: number }[] = [];
    let docOffset = 0;
    // 본문 렌더마다 도는 비교라 재해시를 피한다(캐시는 baselineText 가 바뀔 때만 갱신).
    for (const token of this.getParagraphTokens()) {
      if (token.kind === "separator") {
        docOffset += token.text.length;
        continue;
      }
      out.push({ hash: token.hash, source: token.source, offset: docOffset });
      docOffset += token.source.length;
    }
    return out;
  }

  /**
   * 계획이 어긋났으면 번역 패널을 다시 만든다 — **번역 보기가 숨어 있어도** 한다
   * (원문 보기로 돌아가 이어 쓰는 동안에도 계획은 계속 낡는다).
   * 계획을 소비하는 경로(위젯 배치 · 집필 변환 수집)는 먼저 이걸 부른다.
   */
  private ensureTranslationPlan(): void {
    if (this.translationRendering || this.generation) return;
    if (!this.translationEl || !this.session) return;
    if (this.translationBlocks.length === 0) return;
    if (isImeComposing()) return; // 조합 중 DOM 재구성 금지 (입력 마비 회귀)
    if (this.translationPlanMatches()) return;
    this.renderTranslationBlocks();
  }

  /**
   * 번역 편집면에 원자 위젯을 꽂을 기준 노드 — **편집면의 직계 자식일 때만** 유효하다.
   * 기준이 없으면 null(맨 끝에 붙는다). 계획이 낡아 있어도 예외 대신 위치만 어긋나며,
   * 그 어긋남은 `ensureTranslationPlan` 의 재구성이 곧 바로잡는다.
   */
  private translationInsertRef(block: { el: HTMLElement } | undefined): Node | null {
    const editEl = this.translationEditEl;
    if (!editEl || !block) return null;
    return block.el.parentElement === editEl ? block.el : null;
  }

  private rebuildTranslationPanel(force: boolean): void {
    const root = this.translationEl;
    if (!root || !this.session) return;
    // 문단 구성이 그대로면(자동 번역 완료 등) 패널을 다시 만들지 않고 바뀐 문단의
    // 글자만 갈아 끼운다 — 아래 전체 재구성은 긴 세션에서 스크롤을 흔든다.
    // force = 문단 밖(초고 영역)이 바뀌어 국소 갱신으로는 못 따라가는 경우.
    if (!force && this.syncTranslationBlocks()) return;
    // 쓰던 자리(커서)를 기억해 두고 다시 그린다 — 백그라운드 저장·자동 번역이 끝나
    // 재렌더가 끼어들면 칸은 그대로인데 커서만 사라져 "치는데 글이 안 써지는" 상태가
    // 됐다(국소 갱신은 포커스를 보존한다 — CLAUDE.md §6).
    const caret = this.captureTranslationCaret();
    this.flushTranslationEdits();
    // split 모드에선 번역 패널(translationEl) 자체가 스크롤 컨테이너.
    const scroller =
      this.outputMode === "split-h"
        ? root
        : this.bodyWrapEl ?? this.contentEl;
    const scrollTop = scroller.scrollTop;

    const reusable = new Map<string, HTMLElement[]>();
    for (const b of this.translationBlocks) {
      const key = JSON.stringify([b.hash, b.source, b.baseline, b.el.dataset.assetSignature ?? "[]"]);
      const list = reusable.get(key) ?? []; list.push(b.el); reusable.set(key, list);
    }
    const separators = new Map<string, HTMLElement[]>();
    for (const el of Array.from(this.translationEditEl?.querySelectorAll<HTMLElement>(":scope > .ggai-tr-sep") ?? [])) {
      const key = el.textContent ?? "", list = separators.get(key) ?? [];
      list.push(el); separators.set(key, list);
    }
    const children: HTMLElement[] = [];
    const oldPending = this.proPendingEl;
    this.translationBlocks = [];

    // 번역 뷰 전체가 하나의 편집 영역 — 문단을 넘는 드래그 선택이 되고, 편집도
    // 본문과 똑같이 자연스럽다. 문단 텍스트는 편집 상태를 상속하고, 구분자(줄바꿈)와
    // 재번역 버튼은 contenteditable=false 원자 위젯이라 caret 이 그 안으로 들어가지
    // 않아 편집이 항상 문단 안에서만 일어난다.
    let editEl = this.translationEditEl;
    if (!editEl || editEl.parentElement !== root) {
    editEl = root.createEl("div", { cls: "ggai-tr-edit" });
    editEl.setAttr("contenteditable", "plaintext-only");
    editEl.setAttr("spellcheck", "false");
    this.translationEditEl = editEl;
    attachTapToEdit(editEl); // 본문과 같은 모바일 탭 게이트
    if (this.bodyEditable === false) setEditAllowed(editEl, false);
    editEl.addEventListener("input", () => {
      const focus = root.ownerDocument.getSelection()?.focusNode;
      const block = focus ? this.translationBlocks.find(b => b.el.contains(focus)) : undefined;
      if (block) block.edit.text = block.el.textContent ?? block.edit.text;
      this.restoreMissingProPending();
      this.scheduleTranslationCommit();
      if (this.bidirectionalWriting()) this.onProPendingInput();
    });
    editEl.addEventListener("blur", () => {
      try { this.flushTranslationEdits(); } catch (err) { new Notice(err instanceof Error ? err.message : String(err)); }
    });
    // 문단 통째 삭제 = 원문(본문)에서도 삭제 — 양방향 번역과 무관한 번역 보기의 기본
    // 동작이다(끄고 켜는 것에 따라 지운 문단이 되살아나면 안 된다).
    editEl.addEventListener("keydown", (e) => this.onTranslationDeleteKeydown(e));
    // 모바일 소프트키보드·잘라내기·컨텍스트 메뉴 삭제는 keydown 이 안 오거나 키를
    // 식별할 수 없다. 같은 판정을 beforeinput 으로도 받는다 — keydown 이 이미
    // preventDefault 한 경우엔 beforeinput 자체가 오지 않으므로 중복 처리가 없다.
    // 줄바꿈(Enter)도 여기서 가로챈다 (아래 onTranslationNewline).
    editEl.addEventListener("beforeinput", (e) =>
      this.onTranslationBeforeInput(e as InputEvent)
    );
    }

    this.translationEditSource = { expectedLeafId: this.session.meta.activeLeafId, expectedText: this.baselineText };
    const document = projectTranslationDocument(this.getParagraphTokens(), this.translations);
    for (const token of document.segments) {
      if (token.kind === "separator") {
        const sep = separators.get(token.text)?.shift() ?? root.ownerDocument.createElement("span");
        sep.className = "ggai-tr-sep";
        sep.setAttr("contenteditable", "false");
        if (sep.textContent !== token.text) sep.setText(token.text);
        children.push(sep);
        continue;
      }
      const active = token.translation;
      // 빈(공백뿐인) 번역은 없는 것으로 취급 — 원문을 보여주고 재번역 대상에 남긴다.
      const translated = active != null;
      const rawText = token.text;
      // 원문 본문과 동일하게 매크로 치환 + 인라인 마크다운을 입혀 보여준다.
      // - 매크로: {{user}} 등을 표시값으로 치환. 미번역 문단은 치환된 원문이 보인다.
      // - 마크다운: 마커(*, _, `)는 지우지 않고 ggai-md-marker(font-size:0) span 으로만
      //   접어 textContent(=편집 비교/저장 기준) 길이를 그대로 보존한다.
      // baseline 을 "표시 텍스트"로 두어야 el.textContent 와 일치해 미편집 문단이
      // 저장으로 오인되지 않는다. 편집 후 저장되는 variant text 도 이 표시 텍스트다.
      const baseline = applyMacros(rawText, this.displayMacroCtx);

      const assetTags = this.translationAssetTags(baseline);
      const key = JSON.stringify([token.hash, token.source, baseline, JSON.stringify(assetTags)]);
      let span = reusable.get(key)?.shift();
      if (!span) {
        span = root.ownerDocument.createElement("span");
        span.className = "ggai-tr-paragraph";
        span.setAttr("data-paragraph-hash", token.hash);
        this.appendTranslationText(span, baseline, assetTags);
      }
      children.push(span);
      // 집필 프로 — 직접 수정돼 영어판 반영을 기다리는 문단 표시(불변식: active=user-edit).
      span.toggleClass("ggai-tr-propending-block", this.bidirectionalWriting() && translated && active!.kind === "user-edit");

      const block = {
        edit: openTranslationEdit(token, this.translations, baseline),
        hash: token.hash,
        source: token.source,
        stamp: this.translations ? translationStamp(this.translations, token.hash) : "",
        baseline,
        offset: token.sourceFrom,
        el: span,
        timer: null as number | null,
      };
      this.translationBlocks.push(block);
      // 개별 문단 재번역은 문단 재생성 패널(문단 선택 모드 → 재번역 버튼)로 통합됐다.
    }
    // 양방향 — 본문 끝 이어쓰기(초고) 영역. 남은 대기분은 여기서 반영하지 않는다
    // (보기 전환·재렌더 같은 "내가 시키지 않은" 순간에 AI 가 도는 원인이었다) —
    // 대기함에 그대로 있다가 이어쓰기를 누를 때 한 번에 반영된다.
    if (this.bidirectionalWriting()) {
      if (oldPending && oldPending.textContent === this.proPendingDraft) this.proPendingEl = oldPending;
      else this.renderProPendingRegion(editEl);
      if (this.proPendingEl) children.push(this.proPendingEl);
    } else {
      this.proPendingEl = null;
    }
    // Reconcile in place. Existing paragraph nodes and the editing host stay connected.
    const wanted = new Set<Node>(children);
    for (const child of Array.from(editEl.childNodes)) if (!wanted.has(child)) child.remove();
    let cursor = editEl.firstChild;
    for (const child of children) {
      if (child === cursor) cursor = cursor.nextSibling;
      else editEl.insertBefore(child, cursor);
    }
    // 인라인 위젯(번역 패널) — 스크롤 복원 전에 꽂아 높이를 이전과 같게.
    this.renderInlineWidgets();
    this.renderAiStartMarkerTranslation();
    scroller.scrollTop = scrollTop;
    this.restoreTranslationCaret(caret);
  }

  /**
   * 번역 보기 국소 갱신 — 문단 구성(해시/원문/offset/개수)이 그대로일 때만,
   * 내용이 실제로 바뀐 문단의 글자만 갈아 끼우고 true 를 돌려준다.
   *
   * 자동 번역은 문단이 완료될 때마다 이 경로로 들어온다. 그때마다 패널을 통째로
   * 다시 만들면(그전 방식) 긴 세션에서 화면이 멎고 스크롤이 튀었다. 구성 자체가
   * 바뀌었으면(생성/삭제/문단 재생성) false 를 돌려 전체 재구성으로 넘긴다.
   */
  private syncTranslationBlocks(): boolean {
    const blocks = this.translationBlocks;
    if (blocks.length === 0) return false;
    // 양방향 초고 영역의 유무가 바뀌면 구조가 달라진다 — 전체 재구성.
    if (this.bidirectionalWriting() !== (this.proPendingEl != null)) return false;
    // 문단 구성/DOM 이 하나라도 어긋나면 국소 갱신은 안전하지 않다.
    if (!this.translationPlanMatches()) return false;

    const caret = this.captureTranslationCaret();
    let changed = false;
    const document = projectTranslationDocument(this.getParagraphTokens(), this.translations);
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const paragraph = document.paragraphs[i];
      const active = paragraph.translation;
      const translated = active != null;
      const next = applyMacros(
        paragraph.text,
        this.displayMacroCtx
      );
      const pending =
        this.bidirectionalWriting() && translated && active!.kind === "user-edit";
      if ((block.el.textContent ?? "") !== block.baseline) continue;
      block.stamp = this.translations ? translationStamp(this.translations, block.hash) : "";
      block.edit = openTranslationEdit(paragraph, this.translations, next);
      block.el.toggleClass("ggai-tr-propending-block", pending);
      const assetTags = this.translationAssetTags(next);
      if (next === block.baseline && block.el.dataset.assetSignature === JSON.stringify(assetTags)) continue;
      block.el.empty();
      this.appendTranslationText(block.el, next, assetTags);
      block.baseline = next;
      changed = true;
    }
    if (this.session && blocks.every(b => (b.el.textContent ?? "") === b.baseline))
      this.translationEditSource = { expectedLeafId: this.session.meta.activeLeafId, expectedText: this.baselineText };
    if (changed) this.restoreTranslationCaret(caret);
    return true;
  }

  private translationAssetTags(text: string): string[] {
    if (!this.plugin.isExtensionEnabled("stella:character-assets")) return [];
    return [...text.matchAll(/\{\{\s*img::([^}]+?)\s*\}\}/gi)]
      .filter(match => this.baselineText.includes(match[0]) &&
        this.store.resolveCharacterAssetResource(this.characterAssetFolders, match[1]))
      .map(match => match[0]);
  }

  private appendTranslationText(el: HTMLElement, text: string, assetTags: string[]): void {
    el.dataset.assetSignature = JSON.stringify(assetTags);
    let from = 0;
    for (const match of text.matchAll(/\{\{\s*img::([^}]+?)\s*\}\}/gi)) {
      if (!assetTags.includes(match[0])) continue;
      this.appendMarkdownRun(el, text.slice(from, match.index!), "", false);
      const tag = el.ownerDocument.createElement("span");
      tag.className = "ggai-rendered-asset-tag";
      tag.setAttribute("contenteditable", "false");
      tag.textContent = match[0]; el.appendChild(tag);
      from = match.index! + match[0].length;
    }
    this.appendMarkdownRun(el, text.slice(from), "", false);
  }

  /** 재렌더 전 커서 자리 — 초고 안이면 offset, 문단 안이면 문단 키 + offset. */
  private captureTranslationCaret(): TranslationCaret {
    const edit = this.translationEditEl;
    const sel = document.getSelection();
    if (!edit || !sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    if (!edit.contains(range.startContainer)) return null;
    const focused = edit.contains(document.activeElement);
    const pending = this.proPendingEl;
    if (pending && pending.contains(range.startContainer)) {
      return { focused, draft: this.caretOffsetWithin(pending) };
    }
    const block = this.translationBlocks.find((b) =>
      b.el.contains(range.startContainer)
    );
    if (!block) return null;
    return { focused, hash: block.hash, occurrence: this.translationBlocks.filter(b => b.hash === block.hash).indexOf(block), element: block.el, offset: this.caretOffsetWithin(block.el) };
  }

  /**
   * 기억해 둔 커서 자리 복원 — 그 문단이 사라졌으면 아무것도 하지 않는다.
   *
   * **포커스까지 되돌려야 한다** — `root.empty()` 로 편집면이 통째로 새로 만들어지면
   * 포커스는 `body` 로 떨어지고, 그 상태에서 selection 만 놓으면 커서는 보이는데
   * 키 입력이 아무 데도 안 들어간다(실측). 재렌더 직전에 편집면이 포커스를 갖고
   * 있었을 때만 되돌린다 — 다른 입력칸에서 타이핑 중이면 뺏지 않는다.
   */
  private restoreTranslationCaret(caret: TranslationCaret): void {
    if (!caret) return;
    if (caret.focused) {
      if (this.translationEditEl) beginEdit(this.translationEditEl);
    }
    if ("draft" in caret) {
      this.setCaretInProPending(caret.draft);
      return;
    }
    const block = this.translationBlocks.find(b => b.el === caret.element)
      ?? this.translationBlocks.filter(b => b.hash === caret.hash)[caret.occurrence];
    if (block) this.setCaretWithin(block.el, caret.offset);
  }

  private translationEditSource: { expectedLeafId: string; expectedText: string } | undefined;

  private clearTranslationBlocks(): void {
    if (this.translationCommitTimer != null) {
      window.clearTimeout(this.translationCommitTimer);
      this.translationCommitTimer = null;
    }
    this.translationBlocks = [];
    this.translationEditEl = null;
    this.proPendingEl = null;
  }

  /** 편집 영역 입력 → 디바운스 후 바뀐 문단만 커밋. */
  private scheduleTranslationCommit(): void {
    if (this.translationCommitTimer != null) {
      window.clearTimeout(this.translationCommitTimer);
    }
    this.translationCommitTimer = window.setTimeout(() => {
      this.translationCommitTimer = null;
      if (isImeComposing()) { runWhenImeIdle(() => this.scheduleTranslationCommit()); return; }
      try { this.flushTranslationEdits(); } catch (err) { new Notice(err instanceof Error ? err.message : String(err)); }
    }, IDLE_COMMIT_MS);
  }

  /** Preserve the local draft/baseline on rejection so callers cannot redraw it away. */
  private commitProDraft(draft: string): boolean {
    if (!this.translations || !this.sessionFile || draft === this.proSavedDraft) return false;
    const result = this.store.setSessionTranslationDraft(this.sessionFile, this.translations, {
      expectedDraft: this.proSavedDraft, draft,
    });
    if (!result.ok) {
      new Notice("다른 곳에서 초고가 변경되었거나 세션 연결이 바뀌어 덮어쓰지 않았습니다. 작성 중인 초고를 복사해 보관한 뒤 최신 내용과 비교해 주세요.");
      throw new Error("Translation draft conflict: " + result.reason);
    }
    this.proSavedDraft = draft;
    return result.changed;
  }

  /** 모든 문단의 미저장 편집을 variant 로 커밋 + 1회 저장. 보기 전환/재구성/닫기 직전 호출. */
  private flushTranslationEdits(): void {
    if (this.translationCommitTimer != null) {
      window.clearTimeout(this.translationCommitTimer);
      this.translationCommitTimer = null;
    }
    if (!this.sessionFile || !this.translations) return;
    if (this.translationEditEl) {
      const pending = this.bidirectionalWriting()
        ? Array.from(this.translationEditEl.querySelectorAll<HTMLElement>(":scope > .ggai-tr-propending")) : [];
      adoptTranslationBoundaryText(this.translationEditEl, [...this.translationBlocks.map(b => b.el), ...pending], isImeComposing());
      if (pending.length) this.proPendingDraft = this.readProPendingText();
    }
    const edits = this.translationBlocks.filter(b => this.translationEditEl?.contains(b.el));
    for (const b of edits) b.edit.text = b.el.textContent ?? b.edit.text;
    const command = buildTranslationEditCommand(edits.map(b => b.edit), this.bidirectionalWriting());
    if (command.operations.length) command.source = this.translationEditSource;
    const draftChanged = this.bidirectionalWriting() && this.proPendingDraft !== this.proSavedDraft;
    if (draftChanged) command.operations.unshift({ type: "draft", expectedDraft: this.proSavedDraft, draft: this.proPendingDraft });
    if (!command.operations.length) return;
    this.store.requireTranslationCommand(this.sessionFile, this.translations, command);
    acceptTranslationEdits(edits.map(b => b.edit), this.translations);
    for (const b of edits) { b.baseline = b.edit.baseline; b.stamp = b.edit.stamp; }
    if (draftChanged) this.proSavedDraft = this.proPendingDraft;
    {
      void this.saveTranslationsSuppressed();
      this.updateViewToggleBtn();
      // 양방향 — 방금 커밋된 수정 문단을 "반영 대기"로 표시만 한다. 실제 반영은
      // 이어쓰기를 누를 때(runProConvert) 한 번에.
      if (this.bidirectionalWriting()) {
        for (const block of this.translationBlocks) {
          if (this.isProPendingBlock(block)) {
            block.el.addClass("ggai-tr-propending-block");
          }
        }
      }
    }
  }

  // ─── 집필 프로(PRO) — 대기 문단(pending) 모델 (proWritingMode() 전용) ───
  //
  // 저자는 한국어 보기 본문에서 직접 쓴다/고친다. 아직 영어판에 없는 글은 "대기"로
  // 표시되고, 손을 멈추면(디바운스) plugin.pro.convertAndSplice 가 영어판에 접합한다.
  // IME 안전 원칙: 커서가 있는 문단/초고 줄은 강제 flush 외엔 건드리지 않고,
  // 변환 중인 구간은 contenteditable=false 로 잠가 경합 자체를 없앤다.

  /**
   * 그물 — 초고 영역이 DOM 에서 사라졌으면 그 자리에 다시 세운다 (입력마다 확인).
   *
   * 알려진 파괴 경로(경계 삭제·Enter)는 막았지만 contenteditable 은 브라우저 버전마다
   * 새 방식으로 구조를 건드린다. 그때 **입력란이 없는 채로 남는 것**만은 막는다 —
   * 사용자에게는 "칸이 사라지고 아래에 더 쓸 수 없다"가 곧 작업 중단이다.
   * 재렌더가 아니라 span 만 다시 붙이므로(초고 문자열은 뷰가 들고 있다) 문단 편집
   * 상태·커서는 건드리지 않는다.
   */
  private restoreMissingProPending(): void {
    const edit = this.translationEditEl;
    if (!edit || !this.bidirectionalWriting()) return;
    if (this.proPendingParts().length > 0) return;
    if (isImeComposing()) return; // 조합 중 DOM 삽입 금지 (입력 마비 회귀 방지)
    this.renderProPendingRegion(edit);
  }

  /** 번역 뷰 끝의 이어쓰기(초고) 영역 — 여기 쓴 한국어가 잠시 후 영어판으로 확정된다. */
  private renderProPendingRegion(editEl: HTMLElement): void {
    const pending = editEl.createEl("span", { cls: "ggai-tr-propending" });
    this.setProPendingContent(pending, this.proPendingDraft, null);
    this.proPendingEl = pending;
  }

  /**
   * 초고 영역의 내용을 통째로 다시 세운다 (+ 필요하면 커서 배치).
   *
   * **타이핑 중에는 쓰지 않는다** — 텍스트 노드를 갈아치우면 브라우저가 그 노드에
   * 물려 두었던 편집/IME 상태가 끊겨 바로 다음 글자(한글은 조합 첫 글자)가 삼켜진다.
   * 재렌더·정리처럼 어차피 DOM 을 새로 만드는 자리에서만 호출한다.
   */
  private setProPendingContent(
    pending: HTMLElement,
    text: string,
    caret: number | null
  ): void {
    pending.setText(text);
    this.syncProPendingFiller(pending);
    if (caret == null) return;
    const sel = document.getSelection();
    if (!sel) return;
    const first = pending.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      sel.collapse(first, Math.min(caret, (first as Text).length));
    } else {
      sel.collapse(pending, 0);
    }
  }

  /**
   * 초고 영역 offset → 실제 텍스트 노드와 그 안의 offset.
   *
   * 브라우저는 타이핑하면서 텍스트 노드를 여러 개로 남긴다(실측: 개행 뒤에 이어 쓰면
   * "…\n" + "이어쓴 글" 두 노드). 그래서 "첫 노드 + 영역 offset"으로 계산하면 개행이
   * 엉뚱한 자리에 들어간다. 노드를 합치지 않고(합치면 IME 상태가 끊긴다) 위치만 환산한다.
   */
  private proPendingCaretTarget(
    pending: HTMLElement,
    offset: number
  ): { node: Text; offset: number } {
    let acc = 0;
    let last: Text | null = null;
    for (const child of Array.from(pending.childNodes)) {
      if (child.nodeType !== Node.TEXT_NODE) continue;
      const node = child as Text;
      if (offset <= acc + node.length) return { node, offset: offset - acc };
      acc += node.length;
      last = node;
    }
    if (last) return { node: last, offset: last.length };
    const node = document.createTextNode("");
    pending.insertBefore(node, pending.firstChild);
    return { node, offset: 0 };
  }

  /**
   * 끝 개행용 `<br>` 필러 맞추기 — 텍스트 노드는 건드리지 않는다.
   * 끝 개행은 레이아웃에서 접혀 커서가 다음 줄로 안 내려가므로, 브라우저가 빈 줄에
   * 쓰는 것과 같은 필러를 둔다(`textContent` 에는 안 잡혀 초고를 읽는 값은 그대로).
   */
  private syncProPendingFiller(pending: HTMLElement): void {
    const needs = (pending.textContent ?? "").endsWith("\n");
    const last = pending.lastChild;
    const hasFiller = !!last && last.nodeName === "BR";
    if (needs && !hasFiller) pending.appendChild(document.createElement("br"));
    else if (!needs && hasFiller) last!.remove();
  }

  /** 초고 영역 조각들 — 브라우저가 줄바꿈에서 span 을 쪼개면 여러 개가 된다. */
  private proPendingParts(): HTMLElement[] {
    const edit = this.translationEditEl;
    if (!edit) return this.proPendingEl ? [this.proPendingEl] : [];
    return Array.from(edit.querySelectorAll<HTMLElement>(".ggai-tr-propending"));
  }

  /**
   * 초고 영역의 현재 내용 — **쪼개진 조각까지 모아** 읽는다.
   *
   * Chromium 은 이 영역 안에서 줄바꿈이 생기면 span 자체를 형제 span 으로 쪼갠다
   * (클래스까지 복제). 첫 조각만 읽던 예전 코드에서는 **둘째 줄부터 쓴 글이
   * 어디에도 저장되지 않고** 다음 재렌더에 통째로 사라졌다.
   */
  private readProPendingText(): string {
    const parts = this.proPendingParts();
    if (parts.length === 0) return this.proPendingDraft;
    return parts.map((p) => p.textContent ?? "").join("\n");
  }

  /** 쪼개진 조각을 한 span + 진짜 개행으로 되돌린다 (커서 유지, 붙여넣기 대비). */
  private normalizeProPending(): void {
    const parts = this.proPendingParts();
    if (parts.length <= 1) return;
    // 조합 중에는 DOM 을 재구성하지 않는다 (한글 입력 마비 회귀금지) — 읽는 값은
    // readProPendingText 가 이미 조각을 합쳐 주므로 정리는 조합이 끝난 뒤로 미룬다.
    if (isImeComposing()) return;
    const text = parts.map((p) => p.textContent ?? "").join("\n");
    let caret: number | null = null;
    let acc = 0;
    for (const part of parts) {
      if (this.selectionStartWithin(part)) {
        caret = acc + this.caretOffsetWithin(part);
        break;
      }
      acc += (part.textContent ?? "").length + 1; // + 조각 사이 개행
    }
    for (let i = 1; i < parts.length; i++) parts[i].remove();
    this.proPendingEl = parts[0];
    this.setProPendingContent(parts[0], text, caret);
  }

  /**
   * 번역 편집 영역의 줄바꿈은 **항상 우리가** `\n` 문자로 직접 넣는다.
   *
   * 브라우저에 맡기면 Enter 자리에서 편집 영역을 `<div>` 블록으로 쪼개고, 뒤따르던
   * 문단 꼬리와 초고 span 을 그 div 안으로 끌고 들어간다(실측). 그러면 문단 스팬은
   * 잘린 채로 커밋되고(문단 뒷부분 유실), div 안에 새로 친 글은 초고에도 문단에도
   * 속하지 않아 다음 재렌더에 통째로 사라진다. `white-space: pre-wrap` 이라
   * 진짜 개행이 그대로 보이고 "문단/초고 = span 하나" 불변식이 유지된다.
   */
  private onTranslationNewline(e: InputEvent): void {
    const edit = this.translationEditEl;
    const sel = document.getSelection();
    if (!edit || !sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!edit.contains(range.commonAncestorContainer)) return;
    const pending = this.bidirectionalWriting() ? this.proPendingEl : null;

    // 초고 영역 안 → 커서 자리에. 마지막 문단 끝(초고 바로 앞) → 초고 머리에
    // (본문 끝에서 줄을 바꾸면 새 줄은 초고에서 쓰는 것이다).
    if (pending && pending.contains(range.startContainer)) {
      e.preventDefault();
      range.deleteContents();
      this.insertProPendingNewline(sel, {
        node: range.startContainer,
        offset: range.startOffset,
      });
      return;
    }
    if (
      pending &&
      (this.caretAtProPendingStart(range, pending) ||
        this.caretAtParagraphEnd(range, this.paragraphBeforeProPending()))
    ) {
      e.preventDefault();
      this.insertProPendingNewline(sel, null);
      return;
    }

    // 문단 안 → 그 문단 텍스트에 개행 한 글자. 문단 경계(구분자·위젯)에서는
    // 아무것도 하지 않는다 (구조 변경은 이어쓰기/삭제 경로의 몫).
    e.preventDefault();
    if (!range.collapsed) return;
    const block = this.translationBlocks.find((b) =>
      b.el.contains(range.startContainer)
    );
    if (!block || range.startContainer.nodeType !== Node.TEXT_NODE) return;
    const node = range.startContainer as Text;
    node.insertData(range.startOffset, "\n");
    sel.collapse(node, range.startOffset + 1);
    this.scheduleTranslationCommit();
  }

  /**
   * 초고에 개행 한 글자 — `at` 이 없으면 초고 머리에 넣는다.
   *
   * 텍스트 노드는 **그대로 두고** 글자만 끼워 넣는다. 노드를 새로 만들면
   * (textContent 재설정) 브라우저의 편집/IME 상태가 끊겨 **엔터 다음 첫 글자가
   * 삼켜진다**(한글은 조합 첫 글자). 커서도 removeAllRanges 로 잠깐 비우지 않고
   * collapse 로 바로 옮긴다 — 선택이 비는 순간에도 조합이 깨진다.
   */
  private insertProPendingNewline(
    sel: Selection,
    at: { node: Node; offset: number } | null
  ): void {
    const pending = this.proPendingEl;
    if (!pending) return;
    const target =
      at && at.node.nodeType === Node.TEXT_NODE
        ? { node: at.node as Text, offset: at.offset }
        : this.proPendingCaretTarget(
            pending,
            at ? this.caretOffsetWithin(pending) : 0
          );
    target.node.insertData(target.offset, "\n");
    sel.collapse(target.node, target.offset + 1);
    // 끝 개행은 줄이 안 생겨 커서가 제자리처럼 보인다 — 필러를 둔다(이어 쓰기
    // 시작하면 브라우저가 스스로 치운다, 실측).
    this.syncProPendingFiller(pending);
    // beforeinput 을 막았으므로 input 이벤트가 안 온다 — 평소 타이핑과 같은 뒷처리를
    // 여기서 직접 한다(초고 저장 디바운스 + 변환 예약).
    this.scheduleTranslationCommit();
    this.onProPendingInput();
  }

  /**
   * 초고 영역 **경계를 넘는 삭제**는 브라우저에 맡기지 않는다
   * (개행을 우리가 직접 넣는 것과 같은 이유 — 영역 구조가 우리 것이라서).
   *
   * 실측(Chromium): 초고 머리에서 Backspace, 또는 마지막 문단 끝에서 Delete 를
   * 브라우저가 처리하면 **초고 span 을 앞 문단에 통째로 합치고 지워 버린다**.
   * 그래서 입력란이 화면에서 사라지고, 커서가 위 문단에 붙고, 이어 쓴 문장이 앞 문단
   * 수정으로 들어갔다(제보: "입력창 사라지고 위로 입력포커스가 가서 붙는다").
   * 경계에서의 한 글자 삭제만 우리가 대신 수행해 영역을 살려 둔다.
   *
   * @returns 우리가 처리했으면 true (호출자는 더 진행하지 않는다).
   */
  private handleProPendingBoundaryDelete(e: Event, range: Range): boolean {
    const pending = this.proPendingEl;
    if (!pending || !this.bidirectionalWriting()) return false;
    if (!range.collapsed) return false; // 선택 삭제는 구조 삭제 경로가 맡는다
    const backward = deleteIsBackward(e);
    if (backward == null) return false;
    const paraBefore = this.paragraphBeforeProPending();

    if (backward) {
      if (!this.caretAtProPendingStart(range, pending)) return false;
      e.preventDefault();
      if (paraBefore) this.deleteLastCharOfBlock(paraBefore.el);
      return true;
    }
    if (
      !this.caretAtProPendingStart(range, pending) &&
      !this.caretAtParagraphEnd(range, paraBefore)
    ) {
      return false;
    }
    e.preventDefault();
    this.deleteFirstCharOfProPending();
    return true;
  }

  /**
   * 초고 바로 앞 문단 — 본문이 개행으로 끝나면 사이에 구분자(구조)가 있으므로 null
   * (경계에서의 한 글자 삭제 대상은 문단 글자뿐, 구조는 건드리지 않는다).
   */
  private paragraphBeforeProPending(): TranslationBlock | null {
    if (/\n$/.test(this.baselineText)) return null;
    return this.translationBlocks[this.translationBlocks.length - 1] ?? null;
  }

  private caretAtParagraphEnd(
    range: Range,
    block: TranslationBlock | null
  ): boolean {
    if (!block || !block.el.contains(range.startContainer)) return false;
    return (
      this.caretOffsetWithin(block.el) === (block.el.textContent ?? "").length
    );
  }

  /**
   * 커서가 초고 영역의 머리(= 마지막 문단과 초고 사이 경계)에 있는가.
   * 빈 초고를 클릭하면 커서가 span 안이 아니라 편집 영역 레벨(초고 앞/뒤 인덱스)에
   * 놓이기도 한다 — 실측: 그 자리에서의 Backspace 가 초고 span 을 통째로 지웠다.
   */
  private caretAtProPendingStart(range: Range, pending: HTMLElement): boolean {
    if (pending.contains(range.startContainer)) {
      return this.caretOffsetWithin(pending) === 0;
    }
    const edit = this.translationEditEl;
    if (!edit || range.startContainer !== edit) return false;
    const idx = Array.from(edit.childNodes).indexOf(pending);
    if (idx < 0) return false;
    if (range.startOffset === idx) return true;
    // 초고 뒤 자리도 초고가 비었으면 머리와 같은 지점이다.
    return range.startOffset === idx + 1 && (pending.textContent ?? "") === "";
  }

  /** 문단 끝 한 글자 삭제 (초고 머리 Backspace 대행) — 커서는 초고에 그대로 둔다. */
  private deleteLastCharOfBlock(el: HTMLElement): void {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if ((n as Text).length > 0) node = n as Text;
    }
    if (!node) return;
    const len = trailingCharLength(node.data);
    node.deleteData(node.length - len, len);
    // beforeinput 을 막았으므로 input 이 오지 않는다 — 커밋 예약을 직접 한다.
    this.scheduleTranslationCommit();
  }

  /** 초고 첫 글자 삭제 (마지막 문단 끝 Delete 대행) — 초고 영역은 그대로 살려 둔다. */
  private deleteFirstCharOfProPending(): void {
    const pending = this.proPendingEl;
    if (!pending) return;
    const node = Array.from(pending.childNodes).find(
      (n) => n.nodeType === Node.TEXT_NODE && (n as Text).length > 0
    ) as Text | undefined;
    if (!node) return; // 초고가 비었으면 지울 것이 없다 (영역만 지킨다)
    node.deleteData(0, leadingCharLength(node.data));
    this.syncProPendingFiller(pending);
    this.scheduleTranslationCommit();
    this.onProPendingInput();
  }

  /** editEl input 위임 — 초고 영역 텍스트 변화를 draft 에 반영하고 변환을 예약. */
  private onProPendingInput(): void {
    if (!this.proPendingEl) return;
    this.normalizeProPending();
    const text = this.readProPendingText();
    // 반영은 예약하지 않는다 — 초고는 대기함에만 쌓이고, 이어쓰기 때 한 번에 나간다.
    this.proPendingDraft = text;
  }

  /**
   * 영어판 반영 대기 문단 판별 — 1순위는 반영 대기함(translations.pendingReflections,
   * 파일 실체라 재렌더·재시작 생존). 대기함 도입 전에 남은 수정(active 번역 variant 가
   * user-edit)은 폴백 추론으로 계속 잡는다. 반영이 성공하면 대기함에서 빠지고
   * 새 영어 해시의 active 는 authored 가 되므로 자동으로 대기에서 벗어난다.
   */
  private isProPendingBlock(block: { hash: string }): boolean {
    const queued = getPendingReflection(
      this.translations?.pendingReflections,
      block.hash
    );
    if (queued && queued.ko.trim() !== "") return true;
    const active = this.translations
      ? getActiveTranslation(this.translations, block.hash)
      : null;
    return active?.kind === "user-edit" && active.text.trim() !== "";
  }

  private selectionStartWithin(el: HTMLElement): boolean {
    const sel = document.getSelection();
    return (
      !!sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)
    );
  }

  private caretOffsetWithin(el: HTMLElement): number {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) return 0;
    const range = sel.getRangeAt(0);
    const pre = range.cloneRange();
    pre.selectNodeContents(el);
    pre.setEnd(range.startContainer, range.startOffset);
    return pre.toString().length;
  }

  /**
   * 이번에 원고에 반영할 연산 수집 — 대기 중인 것 전부(수정 문단 + 초고 전체).
   * 생성 직전에만 호출되므로 "쓰다 만 줄"을 가릴 이유가 없다(쓰던 것까지 다 반영).
   */
  private collectProOps(): {
    ops: ProSpliceOp[];
    blockEls: HTMLElement[];
    tailPrefix: string;
  } {
    const ops: ProSpliceOp[] = [];
    const blockEls: HTMLElement[] = [];
    for (const block of this.translationBlocks) {
      if (!this.isProPendingBlock(block)) continue;
      // 한국어 원문은 대기함이 1순위 (파일 실체), 폴백은 active user-edit variant.
      const queued = getPendingReflection(
        this.translations!.pendingReflections,
        block.hash
      );
      const active = getActiveTranslation(this.translations!, block.hash);
      const ko = queued?.ko ?? active?.text ?? "";
      if (ko.trim() === "") continue;
      ops.push({
        from: block.offset,
        to: block.offset + block.source.length,
        ko,
        expect: block.source,
      });
      blockEls.push(block.el);
    }
    let tailPrefix = "";
    const draft = this.readProPendingText();
    if (draft.trim() !== "") {
      tailPrefix = draft;
      ops.push({
        from: this.baselineText.length,
        to: this.baselineText.length,
        ko: draft,
      });
    }
    return { ops, blockEls, tailPrefix };
  }

  /**
   * 변환 대상 잠금 — 수정 문단만 편집 불가로 (커서는 다른 문단·초고에 그대로 놓인다).
   * 초고 프리픽스는 **잠그지 않고** 문자열만 기억한다 — 잠그면 변환이 끝날 때까지
   * 초고 영역에 커서를 놓을 자리가 없어져 타이핑이 앞 문단으로 새어 들어갔다.
   */
  private lockProOps(blockEls: HTMLElement[], tailPrefix: string): void {
    for (const el of blockEls) {
      el.setAttr("contenteditable", "false");
      el.addClass("is-pro-converting");
      this.proLockedBlockEls.push(el);
    }
    this.proInFlightTailPrefix = tailPrefix;
  }

  private unlockProOps(): void {
    for (const el of this.proLockedBlockEls) {
      el.removeAttribute("contenteditable");
      el.removeClass("is-pro-converting");
    }
    this.proLockedBlockEls = [];
    this.proInFlightTailPrefix = "";
  }

  /**
   * 대기분(초고 + 수정 문단)을 원고에 반영한다 — **사용자가 생성을 요청할 때만** 돈다
   * (이어쓰기·미리보기 flush). 반환 false = 실패(대기함에 그대로 보존, 재시도 가능).
   *
   * 예전엔 타이핑이 3초 멈출 때마다 자동으로 돌았는데, 사용자가 시키지 않은 순간에
   * AI 가 돌고 그 결과로 화면이 다시 그려져 초고 입력란이 비워졌다 — "조건이 뭔지
   * 모르겠고 오류 같다"(2026-08-01 사용자 제보). 쓰는 동안엔 아무것도 안 하고,
   * 이어쓰기를 누를 때 한 번에 반영한다(잘못 쓴 문장으로 요청이 새어 나가지도 않는다).
   */
  private async runProConvert(): Promise<boolean> {
    if (!this.bidirectionalWriting() || !this.session || !this.sessionFile) return true;
    if (this.proConvertPromise) await this.proConvertPromise;
    // 생성 중엔 본문 소유권이 생성 플로우에 있다 — 반영은 다음 요청 때로.
    if (this.generation) return false;
    // DOM 편집을 variant 로 확정해야 수집 재료(active variant)가 최신이 된다.
    this.flushTranslationEdits();
    // op 의 구간(from/to/expect)은 번역 계획에서 나온다 — 계획이 본문보다 낡아 있으면
    // 반영이 "그 사이 본문이 바뀌어 취소"로 매번 튕겨 이어쓰기가 영영 막힌다.
    this.ensureTranslationPlan();
    const { ops, blockEls, tailPrefix } = this.collectProOps();
    if (ops.length === 0) return true;
    const run = this.performProConvert(ops, blockEls, tailPrefix);
    this.proConvertPromise = run;
    return await run.finally(() => {
      this.proConvertPromise = null;
    });
  }

  private async performProConvert(
    ops: ProSpliceOp[],
    blockEls: HTMLElement[],
    tailPrefix: string
  ): Promise<boolean> {
    if (!this.session || !this.sessionFile) return false;
    this.lockProOps(blockEls, tailPrefix);
    try {
      const r = await this.plugin.pro.convertAndSplice(this.sessionFile, ops, {
        origin: this.storeOrigin,
        beforeCommit: () => new Promise<void>((resolve, reject) => runWhenImeIdle(() => {
          try { this.onProPendingInput(); this.flushTranslationEdits(); resolve(); } catch (err) { reject(err); }
        })),
        onAccepted: draft => this.applyProConversionResult(draft),
      });
      if (!r.ok) {
        this.unlockProOps();
        // 취소도 알린다 — 이 경로는 우리가 취소 신호를 준 적이 없으므로 사실상
        // Core 의 요청 시간 초과다. 조용히 넘기면 이어쓰기까지 함께 멈춘 이유가
        // 화면에도 로그에도 남지 않는다.
        new Notice(
          r.cancelled
            ? "집필 변환이 중단됐습니다(요청 시간 초과/취소) — 초고는 대기 상태로 남아 있습니다."
            : "집필 변환 실패: " +
              (r.errors[0] ?? "알 수 없는 오류") +
              " — 초고는 대기 상태로 남아 있습니다."
        );
        return false;
      }
      return true;
    } catch (err) {
      this.unlockProOps();
      new Notice(
        "집필 변환 실패: " + (err instanceof Error ? err.message : String(err))
      );
      return false;
    }
  }

  /**
   * 변환 성공 반영 — 서비스가 세션/번역(store 캐시 공유 객체)을 이미 갱신·저장했다
   * (origin = 이 뷰라 외부 이벤트로는 안 돌아온다). 여기서 baseline 재계산 + 재렌더
   * + 남은 초고/커서 복원까지 마친다 (afterLeafChange 의 로컬 재구성 패턴).
   */
  private applyProConversionResult(draftAfter?: string): void {
    if (!this.session) return;
    // 남은 초고와 커서 위치 회수 — 변환에 실려 간 프리픽스만 덜어낸다. 변환 중에도
    // 초고 영역은 편집 가능하므로(잠그지 않는다) 그 사이 이어 쓴 꼬리가 그대로 남는다.
    // 프리픽스가 그대로 붙어 있지 않으면(그 구간을 직접 고쳤다) 덜어내지 않는다 —
    // 반영된 내용이 사라지는 것보다 한 번 더 보이는 쪽이 복구 가능하다.
    const pending = this.proPendingEl;
    const prefix = this.proInFlightTailPrefix;
    const full = this.readProPendingText();
    const consumed = full.startsWith(prefix) ? prefix.length : 0;
    let remainder = full.slice(consumed);
    let caretInRemainder: number | null = null;
    if (pending && this.selectionStartWithin(pending)) {
      caretInRemainder = Math.max(0, this.caretOffsetWithin(pending) - consumed);
    }
    // 확정된 프리픽스가 개행으로 끝났으니 remainder 선두의 남은 개행은 정리한다.
    if (consumed > 0) remainder = remainder.replace(/^\n+/, "");
    // A clean local buffer adopts the accepted remainder (which may include another window\'s suffix).
    // Never rewrite that newer shared draft with the old local copy after a successful conversion.
    if (draftAfter !== undefined && full === this.proSavedDraft) remainder = draftAfter;
    this.proPendingDraft = remainder;
    // Rebuild flushes the live editor before reconciling its blocks. Publish the
    // accepted remainder to that editor first, or it saves the consumed prefix again.
    // beforeCommit has settled IME; this is conversion completion, not typing.
    if (pending && full !== remainder) this.setProPendingContent(pending, remainder, caretInRemainder);
    // 대기함의 초고도 남은 분량으로 맞춘다 (서비스가 소비 프리픽스를 잘랐지만,
    // 변환 중 이어 쓴 꼬리는 뷰만 안다). 저장은 다음 flush 가 맡는다.
    if (this.translations && draftAfter !== undefined) {
      this.proSavedDraft = draftAfter;
      if (this.commitProDraft(remainder)) void this.saveTranslationsSuppressed();
    }
    this.unlockProOps();

    this.baselineSpans = this.store.getSessionSpans(this.session);
    this.baselineText = spansToText(this.baselineSpans);
    this.refreshDisplayBaseline();
    // 스크롤은 "보던 픽셀 그대로" 유지한다 — 변환은 화면 위쪽 높이를 바꾸지 않으므로
    // 스크롤을 건드릴 이유가 없다. 여기서 보던 지점을 화면 중앙으로 재정렬하면(구
    // preserveReadingPosition) 아래로 내려가며 수정하던 사용자를 위로 튕겨 올린다
    // (집필 프로 스크롤 튕김). renderTranslationBlocks 는 자체적으로 scrollTop 을
    // 보존하므로, 여기서는 본문(원문) 스크롤만 재렌더 앞뒤로 지켜 준다.
    const scroller = this.activeScroller();
    const keepTop = scroller?.scrollTop ?? 0;
    this.suppressEvents = true;
    // scroll-owner: 바로 아래 keepTop 픽셀 복원 (재중앙 금지 — 집필 프로 튕김)
    this.renderBodySpans();
    if (scroller) scroller.scrollTop = keepTop;
    this.suppressEvents = false;
    if (this.translationViewActive || this.outputMode === "split-h") {
      this.renderTranslationBlocks();
      if (caretInRemainder != null) this.setCaretInProPending(caretInRemainder);
    }
    this.updateToolbar();
    this.updateViewToggleBtn();
  }

  /** el 전체가 range 에 완전히 포함되는가. */
  private rangeCoversElement(range: Range, el: HTMLElement): boolean {
    const er = document.createRange();
    er.selectNodeContents(el);
    return (
      range.compareBoundaryPoints(Range.START_TO_START, er) <= 0 &&
      range.compareBoundaryPoints(Range.END_TO_END, er) >= 0
    );
  }

  /** range 와 el 의 교차 구간을 el 내부 표시 텍스트 offset 으로 (양끝 클램프). */
  private selectionOffsetsWithin(
    range: Range,
    el: HTMLElement
  ): { start: number; end: number } {
    const er = document.createRange();
    er.selectNodeContents(el);
    const len = er.toString().length;
    let start = 0;
    if (range.compareBoundaryPoints(Range.START_TO_START, er) > 0) {
      const pre = er.cloneRange();
      pre.setEnd(range.startContainer, range.startOffset);
      start = pre.toString().length;
    }
    let end = len;
    if (range.compareBoundaryPoints(Range.END_TO_END, er) < 0) {
      const pre = er.cloneRange();
      pre.setEnd(range.endContainer, range.endOffset);
      end = pre.toString().length;
    }
    return {
      start: Math.max(0, Math.min(start, len)),
      end: Math.max(0, Math.min(end, len)),
    };
  }

  /**
   * 번역 보기의 "문단 선택 → 삭제"를 원문(본문)과 연동한다
   * (AI 소설 편집의 기본기: 마음에 드는 곳까지 남기고 뒤를 지우기).
   *  - 통째로 선택된 문단 = 본문 해당 구간 구조 삭제 (AI 호출 없음, 노드라 undo 가능)
   *  - 양끝의 부분 선택 문단 = 남은 번역문을 수정본으로 저장 (양방향이면 대기→변환 합류)
   *  - 초고(pending) 영역에 걸친 선택 = 초고도 같이 잘림 (양방향 전용 영역)
   * 한 문단 안에서만 이루어지는 부분 삭제는 기존 문단 편집 흐름(기본 동작)에 맡긴다.
   *
   * **양방향 번역 설정과 무관하게 동작한다.** 예전엔 집필 프로(양방향) 전용이라
   * 양방향이 꺼져 있으면 지운 문단이 저장되지 않고 다음 재렌더에 되살아났다
   * (편집이 조용히 유실 — 회귀금지.md).
   */
  private onTranslationDeleteKeydown(e: KeyboardEvent): void {
    if (e.key !== "Delete" && e.key !== "Backspace") return;
    this.handleTranslationDelete(e);
  }

  /**
   * 소프트키보드/잘라내기/컨텍스트 메뉴 삭제는 keydown 과 같은 판정으로 받고,
   * 초고 영역의 줄바꿈은 우리가 직접 넣는다.
   */
  private onTranslationBeforeInput(e: InputEvent): void {
    if (e.inputType.startsWith("delete")) {
      this.handleTranslationDelete(e);
      return;
    }
    if (e.inputType === "insertParagraph" || e.inputType === "insertLineBreak") {
      this.onTranslationNewline(e);
    }
  }

  private handleTranslationDelete(e: Event): void {
    if (isImeComposing()) return; // 조합 중엔 개입하지 않는다 (입력 마비 회귀 방지)
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!this.translationEditEl?.contains(range.commonAncestorContainer)) return;
    // 초고 영역 경계를 넘는 한 글자 삭제는 우리가 처리한다 (아래 주석 참조).
    if (this.handleProPendingBoundaryDelete(e, range)) return;
    if (sel.isCollapsed) return;

    const hit = this.translationBlocks.filter((b) => range.intersectsNode(b.el));
    const pendingHit =
      !!this.proPendingEl && range.intersectsNode(this.proPendingEl);
    if (
      hit.length === 0 ||
      (hit.length === 1 &&
        !pendingHit &&
        !this.rangeCoversElement(range, hit[0].el))
    ) {
      return;
    }
    e.preventDefault();
    void this.performTranslationStructuralDelete(range, hit, pendingHit);
  }

  private async performTranslationStructuralDelete(
    range: Range,
    hit: TranslationBlock[],
    pendingHit: boolean
  ): Promise<void> {
    if (!this.session || !this.sessionFile || !this.translations) return;
    if (this.generation) {
      // 키 입력은 이미 preventDefault 된 상태 — 조용히 삼키면 "지웠는데 안 지워짐"이 된다.
      new Notice("생성 중에는 문단을 지울 수 없습니다. 생성이 끝난 뒤 지워주세요.");
      return;
    }
    // 본문(영어판) 미커밋 편집 먼저 확정 — 블록 offset 은 커밋된 baseline 기준.
    await this.commitPending({ force: true });
    // 다른 문단에 고치던 번역도 먼저 확정한다. 이 삭제가 원문을 바꾸면 그 편집의 기준 원문이
    // 낡아 저장이 거절되고, 번역 화면이 지운 문단을 그대로 보여 주는 상태로 굳는다.
    try { this.flushTranslationEdits(); }
    catch (err) { new Notice(err instanceof Error ? err.message : String(err)); return; }
    // 커밋/외부 변경으로 블록이 낡았으면(원문 불일치) 취소 — 어긋난 삭제 방지.
    for (const b of hit) {
      if (
        this.baselineText.slice(b.offset, b.offset + b.source.length) !==
        b.source
      ) {
        new Notice("본문이 방금 바뀌어 삭제를 취소했습니다. 다시 시도해주세요.");
        return;
      }
    }

    // 원문 명령이 거절되면 번역·초고도 그대로 둔다. 승인 전에는 변경을 모으기만 한다.
    const translationOps: TranslationOperation[] = [];
    const partialTexts = new Map<TranslationBlock, string>();
    let nextDraft = this.proPendingDraft;
    let sourceCommand: import("../session/edit-command").SessionEditCommand | undefined;
    // 초고 영역 — 선택에 걸친 부분을 초고에서 잘라낸다.
    if (pendingHit && this.proPendingEl) {
      const draft = this.proPendingEl.textContent ?? this.proPendingDraft;
      const { start, end } = this.selectionOffsetsWithin(range, this.proPendingEl);
      nextDraft = draft.slice(0, start) + draft.slice(end);
      translationOps.push({ type: "draft", expectedDraft: this.proSavedDraft, draft: nextDraft });
    }

    // 문단 분류: 전부 선택 = 구조 삭제 / 부분 선택(양끝) = 한국어 수정본으로.
    const fullyCovered: TranslationBlock[] = [];
    let translationsChanged = false;
    // 부분 삭제로 살아남는 첫 문단과 그 안의 잘라낸 자리 — 삭제 후 커서 자리다.
    let caretInBlock: { hash: string; offset: number } | null = null;
    for (const b of hit) {
      if (this.rangeCoversElement(range, b.el)) {
        fullyCovered.push(b);
        continue;
      }
      const display = b.el.textContent ?? b.baseline;
      const { start, end } = this.selectionOffsetsWithin(range, b.el);
      const remain = display.slice(0, start) + display.slice(end);
      if (remain.trim() === "") {
        fullyCovered.push(b); // 남는 게 없으면 통째 삭제로 승격
      } else {
        partialTexts.set(b, remain);
        translationOps.push({ type: "record", input: {
          hash: b.hash, source: b.source, text: remain, kind: "user-edit",
        }, pending: this.bidirectionalWriting() });
        translationsChanged = true;
        if (!caretInBlock) caretInBlock = { hash: b.hash, offset: start };
      }
    }

    // 구조 삭제 — 인접 문단은 한 구간으로 병합하고 한쪽 구분자까지 지운다.
    if (fullyCovered.length > 0) {
      // 지워지는 문단의 반영 대기 건도 함께 정리 (유령 대기 방지).
      if (this.translations.pendingReflections) {
        translationOps.push({ type: "clear-pending", hashes: fullyCovered.map(b => b.hash) });
        translationsChanged = true;
      }
      fullyCovered.sort((a, b) => a.offset - b.offset);
      const ranges: Array<{ from: number; to: number }> = [];
      for (const b of fullyCovered) {
        const from = b.offset;
        const to = b.offset + b.source.length;
        const last = ranges[ranges.length - 1];
        if (last && /^\n*$/.test(this.baselineText.slice(last.to, from))) {
          last.to = to;
        } else {
          ranges.push({ from, to });
        }
      }
      for (const r of ranges) {
        // 앞쪽 구분자(개행 런)를 함께 제거 — 문서 첫머리면 뒤쪽 구분자를.
        while (r.from > 0 && this.baselineText[r.from - 1] === "\n") r.from--;
        if (r.from === 0) {
          while (
            r.to < this.baselineText.length &&
            this.baselineText[r.to] === "\n"
          ) {
            r.to++;
          }
        }
      }
      const node: SessionNode = {
        id: uuidv4(),
        parent: this.session.meta.activeLeafId,
        kind: "user-edit",
        patches: ranges
          .sort((a, b) => b.from - a.from)
          .map((r) => ({ op: "delete" as const, from: r.from, to: r.to })),
        createdAt: Date.now(),
      };
      sourceCommand = {
        id: node.id, expectedLeafId: node.parent!, expectedText: this.baselineText,
        kind: "user-edit", patches: node.patches, createdAt: node.createdAt,
      };
    }
    const accepted = this.store.applyTranslationCommand(this.sessionFile, this.translations, {
      expected: hit.map(b => ({ hash: b.hash, stamp: b.stamp })),
      operations: translationOps,
    }, sourceCommand ? { session: this.session, command: sourceCommand } : undefined);
    if (!accepted.ok) {
      new Notice("원문이나 번역이 변경되어 삭제를 취소했습니다. 작성 중인 내용은 유지합니다.");
      return;
    }
    this.proPendingDraft = nextDraft;
    if (pendingHit) this.proSavedDraft = nextDraft;
    // Rebuild must not recommit stale DOM after the accepted structural transaction.
    for (const b of hit) {
      const partial = partialTexts.get(b);
      if (partial !== undefined) b.el.textContent = partial;
      b.baseline = b.el.textContent ?? b.baseline;
      b.stamp = translationStamp(this.translations, b.hash);
      if (b.edit) { b.edit.baseline = b.baseline; b.edit.text = b.baseline; b.edit.stamp = b.stamp; }
    }
    try {
      if (fullyCovered.length > 0) await this.persistSession("문단 삭제 저장 실패");
    } finally {
      if (translationsChanged || pendingHit) await this.saveTranslationsSuppressed();
    }

    // 로컬 재구성 + 커서를 삭제 지점의 다음 문단 머리로.
    const caretOffset = Math.min(...hit.map((b) => b.offset));
    this.baselineSpans = this.store.getSessionSpans(this.session);
    this.baselineText = spansToText(this.baselineSpans);
    this.refreshDisplayBaseline();
    this.suppressEvents = true;
    this.preserveReadingPosition(() => this.renderBodySpans());
    this.suppressEvents = false;
    if (this.translationViewActive || this.outputMode === "split-h") {
      this.renderTranslationBlocks();
      this.setCaretAfterProDelete(caretOffset, caretInBlock);
    }
    this.updateToolbar();
    this.updateViewToggleBtn();
  }

  /**
   * 삭제 후 커서 — 부분 삭제로 살아남은 문단이 있으면 **잘라낸 그 자리**로,
   * 없으면(통째 삭제) 삭제 지점 이후 첫 문단 머리로. 둘 다 없으면 초고 영역으로.
   *
   * 부분 삭제인데도 문단 머리로 보내면 "끝을 지웠더니 커서가 위로 튀어 올라 붙는다"가
   * 된다 — 잘라낸 자리는 문단 머리가 아니라 지운 지점이다.
   */
  private setCaretAfterProDelete(
    rawOffset: number,
    caretInBlock: { hash: string; offset: number } | null
  ): void {
    const partial = caretInBlock
      ? this.translationBlocks.find((b) => b.hash === caretInBlock.hash)
      : null;
    if (partial) {
      this.setCaretWithin(partial.el, caretInBlock!.offset);
      return;
    }
    const target =
      this.translationBlocks.find(
        (b) => b.offset + b.source.length > rawOffset
      ) ?? null;
    const el = target?.el ?? this.proPendingEl;
    if (el) this.setCaretWithin(el, 0);
  }

  /** el 안 표시 offset 자리에 커서를 놓는다 (마커 span 등 중첩 텍스트 노드 대응). */
  private setCaretWithin(el: HTMLElement, offset: number): void {
    const sel = window.getSelection();
    if (!sel) return;
    const r = document.createRange();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let acc = 0;
    let placed = false;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const node = n as Text;
      if (offset <= acc + node.length) {
        r.setStart(node, offset - acc);
        placed = true;
        break;
      }
      acc += node.length;
    }
    if (!placed) {
      r.selectNodeContents(el);
      r.collapse(offset === 0);
    }
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /** 재렌더된 초고 영역 안으로 커서 복원 (이어 쓰던 흐름 유지). */
  private setCaretInProPending(offset: number): void {
    const pending = this.proPendingEl;
    if (!pending) return;
    const sel = window.getSelection();
    if (!sel) return;
    pending.normalize();
    const range = document.createRange();
    const first = pending.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      range.setStart(first, Math.min(offset, (first as Text).length));
    } else {
      range.selectNodeContents(pending);
      range.collapse(false);
    }
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  /**
   * 현재 드래그 선택을 baseline(raw) offset 범위로 환산한다.
   * 원문 본문 = 표시 offset → raw offset, 번역 패널 = 교차 문단 블록의 offset 범위.
   * 선택이 없거나 본문/번역 밖이면 null.
   */
  private getSelectionRawRange(): { from: number; to: number } | null {
    if (this.novelEditor?.view.hasFocus) {
      const { from, to } = this.novelEditor.selection;
      return to > from ? { from: this.displayToRawOffset(from), to: this.displayToRawOffset(to) } : null;
    }
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);

    // 번역 패널 — 교차하는 문단 블록의 raw offset 범위(선택은 연속이라 블록도 연속).
    if (this.translationEl?.contains(range.commonAncestorContainer)) {
      let from = Infinity;
      let to = -1;
      for (const block of this.translationBlocks) {
        if (range.intersectsNode(block.el)) {
          from = Math.min(from, block.offset);
          to = Math.max(to, block.offset + block.source.length);
        }
      }
      return to > from ? { from, to } : null;
    }

    // 원문 본문 — 선택 구간의 표시 offset 을 원문 offset 으로 바꾼다.
    // (본문은 매크로가 치환된 표시 텍스트라 baselineText 와 offset 이 다를 수 있다.)
    const body = this.bodyEl;
    if (!body || !body.contains(range.commonAncestorContainer)) return null;
    const pre = range.cloneRange();
    pre.selectNodeContents(body);
    pre.setEnd(range.startContainer, range.startOffset);
    const displayStart = this.displayOffsetOf(range.startContainer, range.startOffset);
    const from = this.displayToRawOffset(displayStart);
    const to = this.displayToRawOffset(this.displayOffsetOf(range.endContainer, range.endOffset));
    return to > from ? { from, to } : null;
  }

  /** 문단 토큰(캐시) — baselineText 가 그대로면 재해시 없이 재사용. */
  private getParagraphTokens(): ParagraphToken[] {
    if (this.paraTokenCache && this.paraTokenCache.text === this.baselineText) {
      return this.paraTokenCache.tokens;
    }
    const tokens = tokenizeParagraphs(this.baselineText);
    this.paraTokenCache = { text: this.baselineText, tokens };
    return tokens;
  }

  /**
   * 미번역 문단 수(중복 내용 문단은 1회). 해시는 캐시된 토큰에서 읽고
   * hasTranslation 만 실시간 조회 — 커서 이동마다 전체 재해시하지 않는다.
   */
  private countUntranslated(): number {
    if (!this.translations) return 0;
    const seen = new Set<string>();
    let count = 0;
    for (const token of this.getParagraphTokens()) {
      if (token.kind !== "paragraph" || seen.has(token.hash)) continue;
      seen.add(token.hash);
      if (!hasTranslation(this.translations, token.hash)) count++;
    }
    return count;
  }

  /** raw offset 범위 [from, to) 와 겹치는 문단 해시 목록 (문서 순서, 중복 제거). */
  private paragraphHashesInRawRange(from: number, to: number): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    let offset = 0;
    for (const token of this.getParagraphTokens()) {
      const len =
        token.kind === "separator" ? token.text.length : token.source.length;
      const tokenEnd = offset + len;
      if (
        token.kind === "paragraph" &&
        offset < to &&
        tokenEnd > from &&
        !seen.has(token.hash)
      ) {
        seen.add(token.hash);
        out.push(token.hash);
      }
      offset = tokenEnd;
      if (offset >= to) break;
    }
    return out;
  }

  /**
   * 현재 드래그 선택 영역과 겹치는 문단 해시 목록 (버튼 표시 상태용 근사).
   * 실제 번역 실행은 handleBatchTranslateClick 이 커밋 후 offset 보정을 거쳐
   * 다시 계산한다.
   */
  private getSelectionParagraphHashes(): string[] {
    const range = this.getSelectionRawRange();
    if (!range) return [];
    return this.paragraphHashesInRawRange(range.from, range.to);
  }

  /**
   * 일괄 번역 버튼 — 드래그 선택이 있으면 선택 영역만:
   *  - 선택에 미번역 문단이 있으면 그 문단들만 번역
   *  - 전부 번역돼 있으면 선택 문단 전체 재번역 (새 variant, 되돌리기 한 단계)
   * 선택이 없으면 기존 동작 (미번역 문단 전부, 분량 크면 확인).
   */
  private async handleBatchTranslateClick(): Promise<void> {
    if (!this.session || !this.sessionFile || this.translating) return;
    // 커밋(redraw)이 selection 을 접기 전에 선택을 raw 범위로 먼저 잡는다. 곧 커밋할
    // 편집분(pendingDiff)의 위치/이전 길이도 기억해, 커밋으로 offset 이 밀려도
    // 방금 고친 문단이 선택에서 빠지지 않게 한다.
    const rawRange = this.getSelectionRawRange();
    const patchFrom =
      rawRange && this.pendingDiff
        ? this.displayOffsetToRawOffset(this.pendingDiff.from)
        : null;
    const preLen = this.baselineText.length;
    // 미저장 편집을 커밋 — 방금 고친 문단이 새 해시로 baseline 에 반영된다.
    await this.commitPending();
    if (!rawRange) {
      // 선택 없음 — 기존 동작(미번역 문단 전부).
      await this.runTranslate();
      return;
    }
    // 커밋으로 편집 지점 뒤쪽 offset 이 밀렸으면 보정한 뒤, 최종 baseline 기준으로
    // 그 범위의 문단 해시를 다시 계산한다.
    const delta = this.baselineText.length - preLen;
    const shift = (o: number) =>
      patchFrom != null && o >= patchFrom ? o + delta : o;
    const selHashes = this.paragraphHashesInRawRange(
      shift(rawRange.from),
      shift(rawRange.to)
    );
    if (selHashes.length === 0) {
      await this.runTranslate();
      return;
    }
    const translations =
      this.translations ??
      (await this.store.getSessionTranslations(this.sessionFile));
    const untranslated = selHashes.filter(
      (h) => !hasTranslation(translations, h)
    );
    await this.runTranslate({
      hashes: untranslated.length > 0 ? untranslated : selHashes,
    });
  }

  /** 번역 버튼 탭 — 번역 안 된 문단 일괄 번역. */
  private async handleTranslateTap(): Promise<void> {
    if (!this.session || this.session.meta.translation?.enabled !== true) return;
    await this.commitPending();
    await this.runTranslate();
  }

  /**
   * 방금 한 번역 되돌리기 — 스택 맨 위 실행을 한 단계 되돌린다.
   * 되돌린 문단은 이전 번역(있으면) 또는 "번역 안 됨"으로 돌아가, 기존 문단별
   * 재번역/일괄 번역으로 다시 번역할 수 있다. 원문 노드는 건드리지 않는다.
   */
  private async handleUndoTranslate(): Promise<void> {
    if (!this.sessionFile || this.translating) return;
    this.flushTranslationEdits();
    const translations = await this.currentTranslations("번역 되돌리기");
    if (!translations) return;
    const result = this.store.requireTranslationCommand(this.sessionFile, translations, { operations: [{ type: "undo" }] }).undo;
    if (!result) {
      new Notice("되돌릴 번역이 없습니다.");
      return;
    }
    this.translations = translations;
    await this.saveTranslationsSuppressed();
    if (this.translationViewActive || this.outputMode === "split-h") {
      this.renderTranslationBlocks();
    }
    this.updateViewToggleBtn();
    new Notice(
      result.revertedHashes.length > 0
        ? `번역 ${result.revertedHashes.length}개 문단 되돌림`
        : "되돌림 (변경 없음)"
    );
  }

  /** 방금 되돌린 번역을 다시 적용 — undo 의 짝. */
  private async handleRedoTranslate(): Promise<void> {
    if (!this.sessionFile || this.translating) return;
    this.flushTranslationEdits();
    const translations = await this.currentTranslations("번역 다시 적용");
    if (!translations) return;
    const result = this.store.requireTranslationCommand(this.sessionFile, translations, { operations: [{ type: "redo" }] }).redo;
    if (!result) {
      new Notice("다시 적용할 번역이 없습니다.");
      return;
    }
    this.translations = translations;
    await this.saveTranslationsSuppressed();
    if (this.translationViewActive || this.outputMode === "split-h") {
      this.renderTranslationBlocks();
    }
    this.updateViewToggleBtn();
    new Notice(
      result.restoredHashes.length > 0
        ? `번역 ${result.restoredHashes.length}개 문단 다시 적용`
        : "다시 적용 (변경 없음)"
    );
  }

  /** 번역 버튼 꾹 — 자동 번역 on/off. 활성 설정(세션 메타/프리셋 연동)에 저장. */
  private async handleAutoTranslateToggle(): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    const current = this.session.meta.translation ?? {};
    if (current.enabled !== true) return;
    const translation = { ...current, auto: current.auto !== true };
    // 낙관적 갱신 — 삽화 토글과 같은 이유(동기화 폴더 저장 지연으로 UI 를 막지 않는다).
    this.store.patchSessionControls(this.session, { translation });
    this.updateToolbar();
    new Notice(translation.auto ? "자동 번역 켜짐" : "자동 번역 꺼짐");
    await this.plugin.patchActiveSettings({ translation }, this.sessionFile, {
      origin: this.storeOrigin,
    });
  }

  // 자동 번역(생성 직후)은 번역 확장(`extensions/translation-extension.ts`)이
  // onGenerationComplete 훅으로 실행한다 — 이 뷰는 이벤트로 결과만 반영.

  // --- 삽화 (illustrations.json — 노드 기준, 인라인 표시) ---

  /** 삽화 버튼 탭 — 현재 활성 노드(최신)의 삽화 생성. */
  private async handleIllustrateTap(): Promise<void> {
    if (!this.session || this.session.meta.illustration?.enabled !== true) return;
    await this.commitPending();
    await this.runIllustrate();
  }

  /** 삽화 버튼 꾹 — 자동 삽화 on/off. */
  private async handleAutoIllustrateToggle(): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    const current = this.session.meta.illustration ?? {};
    if (current.enabled !== true) return;
    const illustration = { ...current, auto: current.auto !== true };
    // 낙관적 갱신 — 버튼 스타일/알림은 즉시. 저장(session.json 전체 + 플러그인 데이터)은
    // 동기화 폴더에서 불규칙하게 느릴 수 있으므로 UI 를 막지 않고 백그라운드로 넘긴다.
    // this.session 은 store 캐시와 같은 객체라 patchActiveSettings 가 같은 patch 로
    // 다시 써도 정합성이 유지된다.
    this.store.patchSessionControls(this.session, { illustration });
    this.updateToolbar();
    new Notice(illustration.auto ? "자동 삽화 켜짐" : "자동 삽화 꺼짐");
    await this.plugin.patchActiveSettings({ illustration }, this.sessionFile, {
      origin: this.storeOrigin,
    });
  }

  // 자동 삽화(생성 직후, 밀도 게이트)는 삽화 확장(`extensions/illustration-extension.ts`)이
  // onGenerationComplete 훅으로 실행한다 — 이 뷰는 이벤트로 결과만 반영.

  /** 삽화 생성 (툴바 탭) — 프롬프트 생성부터. 대상 노드 생략 시 활성 노드. */
  private async runIllustrate(nodeId?: string): Promise<void> {
    await this.runIllustrationJob(() =>
      this.plugin.illustration.generateForNode(this.sessionFile!, nodeId, {
        origin: this.storeOrigin,
      })
    );
  }

  /** 재생성 UI 에서 다듬은 프롬프트로 재생성 → 이 노드의 새 삽화 variant. */
  private openIllustrationRegen(nodeId: string): void {
    const active = this.illustrations
      ? getActiveIllustration(this.illustrations, nodeId)
      : null;
    new IllustrationRegenModal(this.app, {
      prompt: active?.prompt ?? "",
      negativePrompt: active?.negativePrompt ?? "",
      onSubmit: (prompt, negativePrompt) =>
        void this.runIllustrationJob(() =>
          this.plugin.illustration.regenWithPrompt(
            this.sessionFile!,
            nodeId,
            { prompt, negativePrompt },
            { origin: this.storeOrigin }
          )
        ),
    }).open();
  }

  /** 삽화 생성 작업 공통 래퍼 — busy 표시 + 결과 처리 + 갱신. */
  private async runIllustrationJob(
    job: () => Promise<{ ok: boolean; errors: string[] }>
  ): Promise<void> {
    if (!this.session || !this.sessionFile || this.illustrating) return;
    if (!this.ai.isAvailable()) {
      new Notice("GGAI Core 가 설치/활성화되어 있지 않습니다.");
      return;
    }
    this.illustrating = true;
    this.updateToolbar();
    try {
      const result = await job();
      if (!result.ok) {
        new Notice("삽화 생성 실패: " + (result.errors[0] ?? "알 수 없는 오류"));
      } else {
        // 저장은 origin 으로 자기 이벤트를 막았으니 여기서 한 번만 갱신한다.
        // (위젯 재사용 + 읽던 위치 보존은 refreshIllustrations 안에서 처리.)
        await this.refreshIllustrations();
      }
    } finally {
      this.illustrating = false;
      this.updateToolbar();
    }
  }

  /** store 에서 삽화 다시 읽고 인라인 표시 갱신. 출력 뷰는 자체 이벤트로 갱신됨. */
  private async refreshIllustrations(): Promise<void> {
    if (!this.sessionFile) {
      this.illustrations = null;
    } else {
      this.illustrations = await this.store.getSessionIllustrations(
        this.sessionFile
      );
    }
    // 삽화가 붙거나 바뀌어도 읽던 위치가 밀리지 않게 고정한다.
    this.preserveReadingPosition(() => this.renderInlineIllustrations());
    // 갤러리 버튼 노출 여부(삽화 비활성이어도 기존 이미지가 있으면 표시)가
    // illustrations 개수에 달려 있으므로 갱신.
    this.updateViewToggleBtn();
  }

  private resolveIllustrationSrc(v: IllustrationVariant): string | null {
    return this.sessionFile ? this.store.getSessionAssetResource(this.sessionFile, v.path) : null;
  }

  private async selectIllustrationVariant(
    nodeId: string,
    variantId: string
  ): Promise<void> {
    if (!this.sessionFile || !this.illustrations) return;
    // 캐러셀이 이미 로컬 슬라이드했으므로 in-place 갱신 + 자기 에코는 origin 으로 skip.
    if (!setActiveIllustrationVariant(this.illustrations, nodeId, variantId)) return;
    await this.store.saveSessionIllustrations(this.sessionFile, this.illustrations, {
      origin: this.storeOrigin,
    });
  }

  /**
   * 인라인 삽화 배치 — 앵커(문단 경계)는 저장하지 않고 렌더 시점에 계산한다
   * (`computeIllustrationAnchors`, 누적 표시: 활성 경로의 삽화 전부).
   * 위젯은 텍스트 0글자의 contenteditable=false 원자 블록이라 본문 diff/offset/caret 에
   * 영향이 없고, 텍스트 노드를 건드리지 않으므로 재배치해도 편집·스크롤이 보존된다.
   * 생성(스트리밍) 중에는 배치하지 않는다 — 끝나면 renderBodySpans 경유로 재배치.
   */
  /**
   * 본문에 꽂히는 원자 위젯 재배치 — 인라인 삽화 + 세션 노트(레거시 QR /comment)
   * + 익명 발화자 이름표(QR /sendas name=).
   */
  private renderInlineWidgets(): void {
    // 아래 배치들은 번역 계획(translationBlocks)을 기준 노드로 쓴다 — 낡은 계획이면
    // 먼저 패널을 다시 만든다(본문만 바뀌고 번역 패널이 그대로였던 구간의 근본 수정).
    this.ensureTranslationPlan();
    this.renderInlineIllustrations();
    this.renderInlineNotes();
    this.renderSpeakerLabels();
    this.renderSessionImages();
  }

  /** Asset tags remain in the model; only the source editor presentation replaces them. */
  private renderSessionImages(): void {
    if (this.generation || this.deferWhileComposing("session-images", () => this.renderSessionImages())) return;
    if (!this.session || !this.sessionFile || !this.bodyEl) return;
    const plans: { key: string; offset: number; items: SessionImageItem[];
      tag?: { from: number; to: number; text: string } }[] = [];
    const imageSession = this.session, imageFile = this.sessionFile;
    const imageSource = this.store.captureSessionRangeSource(imageSession, this.baselineText);
    let offset = 0;
    const hasAttachments = pathToLeaf(this.session, this.session.meta.activeLeafId).some(node => node.attachments?.length);
    for (const message of hasAttachments ? buildChatMessages(this.session) : []) {
      offset += message.text.length;
      const items = nodeImageAttachments(this.session, message.nodeId).flatMap(attachment => {
        const src = this.store.getSessionAssetResource(this.sessionFile!, attachment.path);
        return src ? [{ src, caption: attachment.caption }] : [];
      });
      if (items.length) plans.push({ key: "node:" + message.nodeId, offset: inlineAnchorOffset(this.baselineText, offset), items });
    }
    if (this.plugin.isExtensionEnabled("stella:character-assets")) {
      let index = 0;
      for (const match of this.baselineText.matchAll(/\{\{\s*img::([^}]+?)\s*\}\}/gi)) {
        const src = this.store.resolveCharacterAssetResource(this.characterAssetFolders, match[1]);
        const key = "asset:" + index++;
        if (src) plans.push({ key, offset: inlineAnchorOffset(this.baselineText, match.index! + match[0].length),
          items: [{ src, caption: match[1] }],
          tag: { from: match.index!, to: match.index! + match[0].length, text: match[0] } });
      }
    }
    const used = new Set<string>();
    const bodyWidgets: NovelWidget[] = [];
    for (const plan of plans) for (const [prefix, host] of [["b", this.bodyEl], ["t", this.translationEditEl]] as const) {
      if (!host) continue;
      const key = prefix + plan.key, sig = JSON.stringify(plan.items);
      let entry = this.sessionImagePool.get(key);
      if (!entry || entry.sig !== sig) {
        entry?.el.remove();
        entry = { el: createSessionImageWidget(plan.items), sig };
        this.sessionImagePool.set(key, entry);
      }
      entry.el.classList.toggle("ggai-session-asset", !!plan.tag);
      entry.el.oncontextmenu = plan.tag && imageSource ? event => {
        event.preventDefault(); event.stopPropagation();
        const tag = plan.tag!;
        new Menu().addItem(item => item.setTitle("본문에서 이미지 삭제").setIcon("trash")
          .onClick(async () => {
            try {
              if (this.session !== imageSession || this.sessionFile !== imageFile) return;
              await this.plugin.flushSessionEdits(imageFile, { convert: false });
              if (this.session !== imageSession || this.sessionFile !== imageFile) return;
              await this.applyParagraphRegen(tag.from, tag.to, tag.text, "", imageSource);
            } catch (error) { new Notice("이미지 삭제 실패: " + String(error)); }
          })).showAtMouseEvent(event);
      } : null;
      if (prefix === "b") bodyWidgets.push(plan.tag
        ? { at: this.rawOffsetToDisplayOffset(plan.tag.from), replaceTo: this.rawOffsetToDisplayOffset(plan.tag.to), el: entry.el }
        : { at: this.rawOffsetToDisplayOffset(plan.offset), el: entry.el });
      else {
        const ref = this.translationInsertRef(this.translationBlocks.find(b => b.offset >= plan.offset));
        placeSessionImageWidget(host, entry.el, ref, isInlineWidgetNode);
      }
      used.add(key);
    }
    this.novelEditor?.setWidgets("images", bodyWidgets);
    for (const [key, entry] of this.sessionImagePool) if (!used.has(key)) {
      entry.el.remove(); this.sessionImagePool.delete(key);
    }
  }

  /**
   * "AI 에게 숨김" 노드가 지금 본문에서 차지하는 구간 (표시 offset 기준).
   * 저장하지 않고 그릴 때마다 노드 귀속 세그먼트에서 계산한다 — 삽화/노트 앵커와 같은 규칙.
   */
  private hiddenDisplayRanges(): { from: number; to: number }[] {
    const hidden = hiddenNodeIds(this.nodeMeta);
    if (hidden.size === 0 || !this.session) return [];
    const out: { from: number; to: number }[] = [];
    for (const range of nodeSpanRanges(this.session)) {
      if (!hidden.has(range.nodeId)) continue;
      out.push({
        from: this.rawOffsetToDisplayOffset(range.from),
        to: this.rawOffsetToDisplayOffset(range.to),
      });
    }
    return out;
  }

  /**
   * 익명 발화자 이름표 — 그 발화가 시작되는 문단 **앞**에 꽂는 글자 0개 원자 블록.
   * 본문에 `이름:` 을 박지 않으므로 전송본·내보내기·문단 세기에 영향이 없다.
   * 상태(접힘 등)가 없는 위젯이라 풀 없이 매번 새로 만든다.
   */
  private renderSpeakerLabels(): void {
    if (this.generation) return;
    if (
      this.deferWhileComposing("speaker-labels", () => this.renderSpeakerLabels())
    ) {
      return;
    }
    for (const el of this.speakerLabelEls) el.remove();
    this.novelEditor?.setWidgets("speakers", []);
    this.speakerLabelEls = [];
    if (!this.session) return;
    const anchors = computeSpeakerLabelAnchors(this.session, this.nodeMeta);
    if (anchors.length === 0) return;
    this.placeSpeakerLabels(anchors, this.bodyEl);
    if (this.translationEditEl) {
      this.placeSpeakerLabelsInTranslation(anchors);
    }
  }

  private placeSpeakerLabels(anchors: SpeakerLabelAnchor[], host: HTMLElement | null): void {
    this.novelEditor?.setWidgets("speakers", anchors.map(anchor => ({
      at: this.rawOffsetToDisplayOffset(anchor.offset), el: createSpeakerLabelEl(anchor.name),
    })));
  }

  private placeSpeakerLabelsInTranslation(anchors: SpeakerLabelAnchor[]): void {
    const editEl = this.translationEditEl;
    if (!editEl) return;
    for (const anchor of anchors) {
      const el = createSpeakerLabelEl(anchor.name);
      const block = this.translationBlocks.find((b) => b.offset >= anchor.offset);
      editEl.insertBefore(el, this.translationInsertRef(block));
      this.speakerLabelEls.push(el);
    }
  }

  /** node-meta.json 이 바뀌면(내가 쓴 것 포함) 본문 표시만 다시 맞춘다. */
  private async refreshNodeMeta(): Promise<void> {
    if (!this.sessionFile) {
      this.nodeMeta = null;
      return;
    }
    this.nodeMeta = await this.store.getSessionNodeMeta(this.sessionFile);
    this.applyNodeMetaToBody();
  }

  /**
   * 숨김 표시/이름표를 본문에 반영 — 본문을 통째로 다시 그리므로
   * 조합 중이면 미루고(입력 마비 회귀 금지) 생성 중이면 건너뛴다
   * (스트리밍 tail 이 본문을 소유 중, 생성이 끝나면 전체 재렌더가 반영한다).
   */
  private applyNodeMetaToBody(): void {
    if (this.generation) return;
    if (this.deferWhileComposing("node-meta", () => this.applyNodeMetaToBody())) {
      return;
    }
    this.redrawBodyPreservingCaret();
  }

  /**
   * 인라인 노트(QR /comment) 배치 — 삽화와 같은 규칙(앵커는 저장 안 하고 렌더 시 계산,
   * 활성 경로에 없는 노드의 노트는 자연히 미표시). 노드당 여러 개가 나올 수 있다.
   * 위젯은 글자 0개(제목=CSS content, 본문=textarea value)라 본문 diff/offset 에 영향 없다.
   */
  private renderInlineNotes(): void {
    if (this.generation) return;
    if (this.deferWhileComposing("inline-notes", () => this.renderInlineNotes())) {
      return;
    }
    const used = new Set<string>();
    this.inlineNoteEls = [];
    const anchors =
      this.session && this.notes
        ? computeNoteAnchors(this.session, this.notes)
        : [];
    this.placeNotesInBody(anchors, used);
    if (anchors.length > 0) {
      if (this.translationEditEl) this.placeNotesInTranslation(anchors, used);
    }
    for (const [key, el] of this.inlineNotePool) {
      if (!used.has(key)) {
        el.remove();
        this.inlineNotePool.delete(key);
      }
    }
  }

  /** 풀에서 노트 위젯을 꺼내거나 새로 만든다 — 재사용해야 접힘 상태가 보존된다. */
  private acquireNoteWidget(key: string, note: SessionNote): HTMLElement {
    const existing = this.inlineNotePool.get(key);
    // 같은 노트의 내용이 바뀌었으면(외부 편집) 펼침 상태를 유지한 채 갱신한다.
    if (existing) { updateNoteWidgetEl(existing, note); return existing; }
    const el = createNoteWidgetEl(note, {
      onDelete: (n) => void this.deleteNote(n.id),
    });
    this.inlineNotePool.set(key, el);
    return el;
  }

  private async deleteNote(noteId: string): Promise<void> {
    if (!this.sessionFile) return;
    await this.store.deleteSessionNote(this.sessionFile, noteId);
  }

  /** 원문 본문에 노트 위젯 삽입 — raw 앵커를 표시 offset 으로 바꿔 문단 경계에. */
  private placeNotesInBody(anchors: NoteAnchor[], used: Set<string>): void {
    this.novelEditor?.setWidgets("notes", anchors.map(anchor => {
      const key = "b\n" + anchor.note.id, el = this.acquireNoteWidget(key, anchor.note);
      used.add(key); this.inlineNoteEls.push(el);
      return { at: this.rawOffsetToDisplayOffset(anchor.offset), el };
    }));
  }

  /** 번역 편집 영역에 노트 위젯 삽입 — 앵커 이후 첫 문단 블록 앞에. */
  private placeNotesInTranslation(anchors: NoteAnchor[], used: Set<string>): void {
    const editEl = this.translationEditEl;
    if (!editEl) return;
    for (const anchor of anchors) {
      const key = "t\n" + anchor.note.id;
      const el = this.acquireNoteWidget(key, anchor.note);
      used.add(key);
      const block = this.translationBlocks.find(
        (b) => b.offset >= anchor.offset
      );
      editEl.insertBefore(el, this.translationInsertRef(block));
      this.inlineNoteEls.push(el);
    }
  }

  /** notes.json 이 바뀌면(내가 쓴 것 포함) 위젯만 다시 꽂는다. */
  private async refreshNotes(): Promise<void> {
    if (!this.sessionFile) {
      this.notes = null;
      return;
    }
    this.notes = await this.store.getSessionNotes(this.sessionFile);
    this.preserveReadingPosition(() => this.renderInlineNotes());
  }

  private renderInlineIllustrations(): void {
    if (this.generation) return;
    // 위젯 제거·재삽입은 문서 선택영역이 걸쳐 있는 본문 서브트리를 건드린다 —
    // 어딘가에서 조합 중이면 조합이 끝난 뒤로 미룬다 (입력 마비 회귀 금지).
    if (
      this.deferWhileComposing("inline-illus", () =>
        this.renderInlineIllustrations()
      )
    ) {
      return;
    }
    // 이번 배치에 쓰인 풀 key 집합 — 끝나고 안 쓰인 위젯만 제거한다(나머지는 재사용).
    const used = new Set<string>();
    this.inlineIllusEls = [];
    const anchors = this.inlineAnchorsForDisplay();
    const bodyVisible = !!this.session && !(this.session.meta.translation?.enabled && this.outputMode === "split-h" && this.splitRatio <= 0.5);
    if (!anchors.length || !bodyVisible) this.novelEditor?.setWidgets("illustrations", []);
    if (anchors.length > 0 && this.session) {
      // 2분할(split-h)로 원문·번역 두 패널이 동시에 보일 때는 넓은 쪽에만 배치한다
      // (좁은 쪽엔 안 넣음 — 분할바를 넓혀둔 쪽이 곧 주로 읽는 쪽). 폭이 같으면 번역 쪽.
      // 그 외(원문 치환/번역 미사용)는 양쪽에 배치해 토글해도 항상 보이게 한다.
      const translationEnabled = this.session.meta.translation?.enabled === true;
      const splitMode = translationEnabled && this.outputMode === "split-h";
      if (splitMode) {
        // splitRatio = 좌측(원문) 너비 비율. 0.5 초과면 원문이 넓다.
        if (this.splitRatio > 0.5) this.placeInlineInBody(anchors, used);
        else this.placeInlineInTranslation(anchors, used);
      } else {
        this.placeInlineInBody(anchors, used);
        if (this.translationEditEl) this.placeInlineInTranslation(anchors, used);
      }
    }
    // 이번에 재배치되지 않은 풀 위젯만 제거 (나머지는 DOM 이동으로 재사용됨).
    for (const [key, entry] of this.inlineWidgetPool) {
      if (!used.has(key)) {
        entry.el.remove();
        this.inlineWidgetPool.delete(key);
      }
    }
  }

  /** 인라인 삽화 앵커 계산 (인라인 표시 조건을 모두 만족할 때만, 아니면 빈 배열). */
  private inlineAnchorsForDisplay(): IllustrationAnchor[] {
    if (!this.session || !this.sessionFile || !this.illustrations) return [];
    if (!this.plugin.isExtensionEnabled("stella:illustration")) return [];
    const ill = this.session.meta.illustration;
    if (ill?.enabled !== true) return [];
    if (resolveIllustrationOutput(ill.output) !== "inline") return [];
    return computeIllustrationAnchors(this.session, this.illustrations);
  }

  /**
   * 풀에서 위젯을 꺼내거나(재사용) 새로 만든다. 재사용 시 variant 가 실제로
   * 바뀐 노드만 캐러셀을 다시 그린다(sig 비교) — 안 바뀐 위젯은 <img> 를 건드리지
   * 않아 리로드/높이 출렁임이 없다.
   */
  private acquireInlineWidget(
    key: string,
    nodeId: string
  ): { el: HTMLElement; carousel: IllustrationCarousel; sig: string } {
    const sig = this.variantSig(nodeId);
    const existing = this.inlineWidgetPool.get(key);
    if (existing) {
      if (existing.sig !== sig) {
        existing.carousel.render();
        existing.sig = sig;
      }
      return existing;
    }
    const { el, carousel } = this.createInlineIllustrationEl(nodeId);
    const entry = { el, carousel, sig };
    this.inlineWidgetPool.set(key, entry);
    return entry;
  }

  /** 노드 삽화 variant 상태 시그니처 — variant id 목록 + active id. 바뀌면 다시 그린다. */
  private variantSig(nodeId: string): string {
    if (!this.illustrations) return "";
    const variants = listIllustrationVariants(this.illustrations, nodeId);
    const activeId = getActiveIllustration(this.illustrations, nodeId)?.id ?? "";
    return variants.map((v) => v.id).join(",") + "|" + activeId;
  }

  /**
   * 가장 최근 AI 생성 텍스트 시작 지점에 다섯 잎 꽃 마커를 꽂는다 — 텍스트 0글자
   * contenteditable=false 원자 위젯이라 본문 diff/offset/caret 에 영향 없다(인라인 삽화와
   * 같은 원리). 위치는 저장하지 않고 매번 `computeLatestAiMarkerOffset` 로 다시 계산한다.
   * 생성(스트리밍) 중에는 배치하지 않는다 — 끝나면 renderBodySpans 로 재배치.
   */
  private renderAiStartMarker(): void {
    if (this.generation) return;
    if (
      this.deferWhileComposing("ai-start-marker", () => this.renderAiStartMarker())
    ) {
      return;
    }
    if (!this.session) return;
    const rawOffset = computeLatestAiMarkerOffset(this.session);
    this.aiStartMarkerEl ??= this.createAiStartMarkerEl();
    this.novelEditor?.setWidgets("ai-start", rawOffset == null ? [] : [{
      at: this.rawOffsetToDisplayOffset(rawOffset), el: this.aiStartMarkerEl,
    }]);
  }

  /** 다섯 잎 꽃 마커 엘리먼트 — 텍스트 0글자 contenteditable=false 원자 위젯. */
  private createAiStartMarkerEl(): HTMLElement {
    const el = document.createElement("span");
    el.classList.add("ggai-ai-start-marker");
    el.setAttribute("contenteditable", "false");
    el.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 5; i++) el.appendChild(document.createElement("i"));
    return el;
  }

  /**
   * 번역 뷰에 AI 시작 마커를 꽂는다 — 원문 패널과 같은 위치(가장 최근 AI 노드
   * 시작 문단 앞)에. 인라인 삽화와 같은 원자 위젯이라 편집/caret/스크롤에 영향 없다.
   * 생성 중에는 배치하지 않는다.
   */
  private renderAiStartMarkerTranslation(): void {
    this.aiStartMarkerTrEl?.remove();
    this.aiStartMarkerTrEl = null;
    if (this.generation) return;
    const editEl = this.translationEditEl;
    if (!editEl || !this.session) return;
    const rawOffset = computeLatestAiMarkerOffset(this.session);
    if (rawOffset === null) return;
    const block = this.translationBlocks.find((b) => b.offset >= rawOffset);
    const el = this.createAiStartMarkerEl();
    editEl.insertBefore(el, this.translationInsertRef(block));
    this.aiStartMarkerTrEl = el;
  }

  /** 원문 본문에 인라인 위젯 삽입 — raw 앵커를 표시 offset 으로 바꿔 스팬 경계에. */
  private placeInlineInBody(anchors: IllustrationAnchor[], used: Set<string>): void {
    this.novelEditor?.setWidgets("illustrations", anchors.map(anchor => {
      const key = "b\n" + anchor.nodeId, entry = this.acquireInlineWidget(key, anchor.nodeId);
      used.add(key); this.inlineIllusEls.push(entry.el);
      return { at: this.rawOffsetToDisplayOffset(anchor.offset), el: entry.el };
    }));
  }

  /** 번역 편집 영역에 인라인 위젯 삽입 — 앵커 이후 첫 문단 블록 앞에. */
  private placeInlineInTranslation(
    anchors: IllustrationAnchor[],
    used: Set<string>
  ): void {
    const editEl = this.translationEditEl;
    if (!editEl) return;
    for (const anchor of anchors) {
      const key = "t\n" + anchor.nodeId;
      const entry = this.acquireInlineWidget(key, anchor.nodeId);
      used.add(key);
      const block = this.translationBlocks.find(
        (b) => b.offset >= anchor.offset
      );
      // 번역 블록 재구성으로 위젯이 잠시 분리됐어도 insertBefore 가 새 편집
      // 영역으로 다시 옮겨 붙인다(로드된 <img> 보존).
      editEl.insertBefore(entry.el, this.translationInsertRef(block));
      this.inlineIllusEls.push(entry.el);
    }
  }

  /** 인라인 삽화 위젯 — 출력 뷰와 같은 캐러셀(variant 넘김/라이트박스/재생성) 재사용. */
  private createInlineIllustrationEl(nodeId: string): {
    el: HTMLElement;
    carousel: IllustrationCarousel;
  } {
    const el = document.createElement("div");
    el.classList.add("ggai-inline-illustration");
    el.setAttribute("contenteditable", "false");
    el.dataset.illustNode = nodeId;
    const carouselEl = document.createElement("div");
    el.appendChild(carouselEl);
    const carousel = new IllustrationCarousel(carouselEl, {
      resolveSrc: (v) => this.resolveIllustrationSrc(v),
      getVariants: () =>
        this.illustrations
          ? listIllustrationVariants(this.illustrations, nodeId)
          : [],
      getActiveId: () =>
        this.illustrations
          ? getActiveIllustration(this.illustrations, nodeId)?.id ?? null
          : null,
      onSelect: (variantId) =>
        void this.selectIllustrationVariant(nodeId, variantId),
      onRegen: () => this.openIllustrationRegen(nodeId),
      isBusy: () => this.illustrating,
      isFavorite: (v) => !!v.favorite,
      onToggleFavorite: (variantId) =>
        this.toggleIllustrationFavoriteFor(nodeId, variantId),
      onDelete: (variantId) => void this.deleteIllustration(nodeId, variantId),
      ...(this.plugin.phone.isPhoneInUse()
        ? {
            onShare: (v: IllustrationVariant) =>
              shareGalleryImageToNetwork(
                this.plugin,
                `${this.sessionFolderPath()}/${v.path}`,
                illustrationCaption(v.prompt)
              ),
          }
        : {}),
    });
    return { el, carousel };
  }

  /** 삽화 variant 즐겨찾기 토글 — 동기 반영 + 자기 이벤트 무시 저장. */
  private toggleIllustrationFavoriteFor(
    nodeId: string,
    variantId: string
  ): boolean {
    if (!this.sessionFile || !this.illustrations) return false;
    const next = toggleIllustrationFavorite(this.illustrations, nodeId, variantId);
    void this.store.saveSessionIllustrations(this.sessionFile, this.illustrations, {
      origin: this.storeOrigin,
    });
    return next;
  }

  /** 이 세션의 모든 삽화 variant 를 갤러리 팝업으로 (이동/삭제 가능). */
  private openGallery(): void {
    const items: GalleryItem[] = [];
    const nodes = this.illustrations?.nodes ?? {};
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
            path: `${this.sessionFolderPath()}/${v.path}`,
            caption: illustrationCaption(v.prompt),
          });
      }
    }
    new IllustrationGalleryModal(this.app, {
      items,
      onJump: (nodeId) => void this.jumpToIllustrationNode(nodeId),
      onDelete: (nodeId, variantId) => this.deleteIllustration(nodeId, variantId),
      onToggleFavorite: (nodeId, variantId) =>
        this.toggleIllustrationFavoriteFor(nodeId, variantId),
      ...(this.plugin.phone.isPhoneInUse()
        ? {
            onShareToNetwork: (item: GalleryItem) =>
              shareGalleryImageToNetwork(this.plugin, item.path!, item.caption),
          }
        : {}),
    }).open();
  }

  /** 갤러리에서 선택한 삽화의 원문 노드로 이동 + 그 위치로 스크롤. */
  private async jumpToIllustrationNode(nodeId: string): Promise<void> {
    if (!this.session || !this.sessionFile || this.isGenerating()) return;
    if (!this.session.nodes[nodeId]) return;
    await this.flushPendingEdits({ convert: false });
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "select", nodeId, latestDescendant: true,
    });
    if (!result.ok) return;
    await this.afterLeafChange();
    this.focusIllustrationNode(nodeId);
  }

  /** 갤러리에서 삽화 variant 하나 삭제 (asset PNG 도 휴지통으로). */
  private async deleteIllustration(
    nodeId: string,
    variantId: string
  ): Promise<void> {
    if (!this.sessionFile || !this.illustrations) return;
    const removed = removeIllustrationVariant(
      this.illustrations,
      nodeId,
      variantId
    );
    if (!removed) return;
    // 자기 변경 이벤트는 origin 으로 skip — 디스크 재로딩/전체 재렌더 폭주를 막고
    // (모바일 멈춤 원인) in-memory 상태를 그대로 유지해 연속 삭제도 일관되게 동작한다.
    await this.store.saveSessionIllustrations(this.sessionFile, this.illustrations, {
      origin: this.storeOrigin,
    });
    await this.store.deleteSessionAsset(this.sessionFile, removed.path);
    // 인라인 표시만 국소 갱신 (삭제된 variant 반영). 출력 뷰는 자체 이벤트로 갱신됨.
    this.renderInlineIllustrations();
  }

  private sessionFolderPath(): string {
    return this.sessionFile
      ? this.sessionFile.slice(0, -"/session.json".length)
      : "";
  }

  /**
   * 번역 실행 공통 경로 (툴바 탭 / 자동 / 일괄 버튼 / 재생성 패널 재번역).
   * hashes 없으면 번역 안 된 문단 전부 — 분량이 크면 실행 전 확인을 받는다
   * (번역을 처음 켠 긴 세션에서 실수로 전체 텍스트를 보내는 사고 방지).
   * 성공 시 번역 보기로 자동 전환.
   */
  /**
   * 번역 진행 중 — 지금까지 저장된 번역을 다시 읽어 완료분을 즉시 표시한다.
   * 원문 치환 모드에서 번역 보기로의 전환은 여기서 하지 않는다 — 전환은 작업(한
   * 청크든 전체든) 이 모두 끝난 뒤 runTranslate 쪽에서만 일어난다. 이미 번역 보기
   * 중이거나 2분할이면 완료된 문단을 실시간으로 반영한다.
   */
  private async renderTranslatedSoFar(): Promise<void> {
    if (!this.sessionFile) return;
    this.translations = await this.store.getSessionTranslations(this.sessionFile);
    // 보기 모드는 그대로다 — 레이아웃을 다시 잡지 않고 블록만 갱신한다(구성이
    // 같으면 바뀐 문단 글자만 교체되므로 읽던 자리가 아예 움직이지 않는다).
    if (this.translationViewActive || this.outputMode === "split-h") {
      this.renderTranslationBlocks();
    }
  }

  private async runTranslate(
    opts?: { hashes?: string[] }
  ): Promise<TranslateResult | undefined> {
    if (!this.session || !this.sessionFile || this.translating) return undefined;
    if (!this.ai.isAvailable()) {
      new Notice("GGAI Core 가 설치/활성화되어 있지 않습니다.");
      return undefined;
    }
    let effectiveOpts = opts;
    if (!opts?.hashes) {
      const translations =
        this.translations ??
        (await this.store.getSessionTranslations(this.sessionFile));
      const targets = collectUntranslatedParagraphs(
        this.baselineText,
        translations
      );
      const chars = targets.reduce((n, p) => n + p.source.length, 0);
      if (chars > TRANSLATE_CONFIRM_CHARS) {
        const recent = takeRecentParagraphsByChars(
          targets,
          TRANSLATE_CONFIRM_CHARS
        );
        const recentChars = recent.reduce((n, p) => n + p.source.length, 0);
        const choice = await new Promise<string | null>((resolve) => {
          new ChoiceModal(
            this.app,
            "일괄 번역 확인",
            `번역 안 된 문단이 ${targets.length}개 (약 ${chars.toLocaleString()}자) 있습니다. 얼마나 번역할까요?`,
            [
              {
                text: `최근 ${recent.length}문단 (약 ${recentChars.toLocaleString()}자)만`,
                value: "recent",
                cta: true,
              },
              { text: "전체 번역", value: "all", warning: true },
            ],
            resolve
          ).open();
        });
        if (!choice) return undefined;
        if (choice === "recent") {
          effectiveOpts = { hashes: recent.map((p) => p.hash) };
        } else if (targets.length >= TRANSLATE_FULL_WARN_PARAGRAPHS) {
          // 전체 번역이 정말 큰 경우 한 번 더 경고.
          const reallyAll = await new Promise<boolean>((resolve) => {
            new ConfirmModal(
              this.app,
              "전체 번역 확인",
              `문단 ${targets.length}개 (약 ${chars.toLocaleString()}자)를 전부 번역합니다. 요청은 나눠서 순차 전송되고 진행분은 즉시 저장됩니다. 정말 진행할까요?`,
              "전체 번역",
              resolve
            ).open();
          });
          if (!reallyAll) return undefined;
        }
      }
    }
    this.flushTranslationEdits();
    this.translating = true;
    this.updateToolbar();
    const progress: { notice: Notice | null } = { notice: null };
    try {
      const result = await this.plugin.translation.translateParagraphs(
        this.sessionFile,
        {
          ...effectiveOpts,
          origin: this.storeOrigin, // 화면은 onProgress 로 직접 갱신 — 자기 에코 skip
          onProgress: (done, total) => {
            // 청크가 끝날 때마다 완료분을 바로 화면에 반영 (전체 끝날 때까지 대기 X).
            void this.renderTranslatedSoFar();
            if (total <= 8) return; // 청크 1개 분량이면 진행 표시 생략
            if (!progress.notice) progress.notice = new Notice("", 0);
            progress.notice.setMessage(`번역 중... ${done}/${total} 문단`);
          },
        }
      );
      // 부분 성공도 표시에 반영 (청크 단위로 이미 저장돼 있음).
      if (result.updatedHashes.length > 0) {
        const anchor = this.currentAnchor();
        this.translations = await this.store.getSessionTranslations(this.sessionFile);
        this.translationViewActive = true;
        this.store.requireTranslationCommand(this.sessionFile, this.translations, { operations: [{ type: "display", mode: "translation" }] });
        await this.saveTranslationsSuppressed();
        this.applyDisplayMode();
        if (anchor) this.restoreToAnchor(anchor);
      }
      if (result.cancelled) {
        new Notice("번역을 취소했습니다.");
      } else if (!result.ok) {
        new Notice("번역 실패: " + (result.errors[0] ?? "알 수 없는 오류"));
      }
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice("번역 실패: " + msg);
      return undefined;
    } finally {
      progress.notice?.hide();
      this.translating = false;
      this.updateToolbar();
    }
  }

  // --- 문단 재생성 (문단 선택 모드 → 재생성 패널 → 승인 시 user-edit 노드 파생) ---

  /** 툴바 문단 재생성 버튼 — 문단 선택 모드 on/off. */
  private async toggleParaSelectMode(): Promise<void> {
    if (!this.session || this.generation) return;
    if (this.paraSelectMode) {
      this.exitParaSelectMode();
      return;
    }
    await this.commitPending();
    this.paraSelectMode = true;
    this.bodyWrapEl?.addClass("ggai-para-select-mode");
    this.renderRewindBars();
    this.updateToolbar();
    new Notice("문단을 탭하면 다시 씁니다. 왼쪽 띠를 누르면 그 지점으로 돌아갑니다.");
  }

  private exitParaSelectMode(): void {
    if (!this.paraSelectMode) return;
    this.paraSelectMode = false;
    this.bodyWrapEl?.removeClass("ggai-para-select-mode");
    this.clearRewindUI();
    this.updateToolbar();
  }

  // --- 되돌리기 띠 (문단 선택 모드에서만 나타나는 편의 UI) ---

  /**
   * 생성 턴 하나당 본문 좌측에 세로 띠 하나. 띠 길이 = 그 턴이 본문에서 차지하는
   * 높이라, 한 번에 길게 뽑은 턴은 긴 띠로 잡힌다(누르기 쉬움 = 모바일 대응).
   * 나중에 고친 문단도 "원래 그 글을 만든 턴"에 귀속된다(generatorSpanRanges).
   */
  private renderRewindBars(viewportOnly = false): void {
    if (viewportOnly) { this.rewindLayerEl?.remove(); this.rewindLayerEl = null; }
    else this.clearRewindUI();
    const wrap = this.bodyWrapEl;
    if (!this.session || !wrap) return;
    // 번역이 원문을 대체해 보이는 상태면 번역 문단을 기준으로 잡는다(원문은 숨겨져 있다).
    const onTranslation =
      this.translationViewActive && this.outputMode !== "split-h";
    const anchorEl = onTranslation ? this.translationEl : this.bodyEl;
    if (!anchorEl) return;
    if (onTranslation && this.translationBlocks.length === 0) return;

    const scroller = this.activeScroller() ?? wrap;
    this.rewindScrollBase = scroller === wrap ? 0 : scroller.scrollTop;
    const layer = wrap.createEl("div", { cls: "ggai-rewind-layer" });
    this.rewindLayerEl = layer;

    const wrapRect = wrap.getBoundingClientRect();
    const colRect = anchorEl.getBoundingClientRect();
    // 본문 칼럼 왼쪽 여백 위에 겹쳐 그린다 — 본문을 밀지 않아 읽던 줄이 흔들리지 않는다.
    const left = Math.max(2, colRect.left - wrapRect.left + wrap.scrollLeft - 20);
    const activeId = this.session.meta.activeLeafId;

    let last: { bar: HTMLElement; top: number; bottom: number } | null = null;
    for (const range of generatorSpanRanges(this.session)) {
      const rect = onTranslation
        ? this.translationRangeRect(range.from, range.to)
        : this.rawRangeRect(range.from, range.to);
      if (!rect) continue;
      // 번역 보기는 문단이 최소 단위 — 한 문단에 여러 턴이 걸치면 띠가 겹친다.
      // 같은 자리면 새로 만들지 않고 **뒤쪽 턴**으로 갱신한다(그 문단까지는 남는 쪽).
      if (
        last &&
        Math.abs(rect.top - last.top) < 1 &&
        Math.abs(rect.bottom - last.bottom) < 1
      ) {
        this.markRewindBar(last.bar, range.nodeId, activeId);
        continue;
      }
      const bar = layer.createEl("div", { cls: "ggai-rewind-bar" });
      bar.style.left = `${left}px`;
      bar.style.top = `${rect.top - wrapRect.top + wrap.scrollTop}px`;
      bar.style.height = `${Math.max(14, rect.height)}px`;
      this.markRewindBar(bar, range.nodeId, activeId);
      last = { bar, top: rect.top, bottom: rect.bottom };
    }
  }

  /** 띠에 착지 노드를 물리고 현재 지점이면 비활성 표시. */
  private markRewindBar(
    bar: HTMLElement,
    nodeId: string,
    activeId: string
  ): void {
    bar.dataset.rewindNode = nodeId;
    const current = nodeId === activeId;
    // 현재 지점 = 돌아갈 곳이 없다. 보이되 눌리지 않는다.
    bar.toggleClass("is-current", current);
    bar.toggleClass("is-picked", this.rewindTarget?.nodeId === nodeId);
    bar.setAttr("aria-label", current ? "지금 지점" : "이 지점으로 돌아가기");
  }

  /** 번역 보기 기준 구간 사각형 — 겹치는 번역 문단 블록들의 세로 범위. */
  private translationRangeRect(fromRaw: number, toRaw: number): DOMRect | null {
    let top = Infinity;
    let bottom = -Infinity;
    for (const block of this.translationBlocks) {
      const start = block.offset;
      const end = block.offset + block.source.length;
      if (start > toRaw || end < fromRaw) continue;
      const r = block.el.getBoundingClientRect();
      if (r.height <= 0) continue;
      top = Math.min(top, r.top);
      bottom = Math.max(bottom, r.bottom);
    }
    if (!Number.isFinite(top) || bottom <= top) return null;
    return new DOMRect(0, top, 0, bottom - top);
  }

  /** raw(본문) 구간이 화면에서 차지하는 사각형 — 띠 위치/높이 계산용. */
  private rawRangeRect(fromRaw: number, toRaw: number): DOMRect | null {
    const editor = this.novelEditor;
    if (!editor) return null;
    const { from, to } = editor.view.viewport;
    const start = Math.max(from, this.rawOffsetToDisplayOffset(fromRaw));
    const end = Math.min(to, this.rawOffsetToDisplayOffset(toRaw));
    if (end <= start) return null;
    const a = editor.rect(start), b = editor.rect(end);
    return a && b ? new DOMRect(a.left, a.top, Math.max(a.width, b.width), b.bottom - a.top) : null;
  }

  /** split-h(본문이 스스로 스크롤)에서 띠를 본문과 같이 민다. */
  private syncRewindLayerScroll(): void {
    const layer = this.rewindLayerEl;
    const body = this.bodyEl;
    if (!layer || !body || this.activeScroller() !== body) return;
    layer.style.transform = `translateY(${this.rewindScrollBase - body.scrollTop}px)`;
  }

  private clearRewindUI(): void {
    this.rewindLayerEl?.remove();
    this.rewindLayerEl = null;
    this.rewindConfirmEl?.remove();
    this.rewindConfirmEl = null;
    this.rewindTarget = null;
    this.clearBodyHighlight();
    this.clearTranslationRemovalPreview();
  }

  /**
   * 띠를 누른 순간 — 바로 옮기지 않고 사라질 구간을 강조 + 확인 바를 띄운다.
   * 다른 띠를 누르면 지점만 바뀐다(모바일 오탭 방지).
   */
  private selectRewindTarget(nodeId: string): void {
    if (!this.session) return;
    if (nodeId === this.session.meta.activeLeafId) {
      new Notice("지금 보고 있는 지점입니다.");
      return;
    }
    if (!this.session.nodes[nodeId]) return;

    // 돌아간 뒤의 본문과 지금 본문의 공통 앞부분 = 그대로 남는 구간.
    const nextText = this.store.getSessionText(this.session, nodeId);
    const max = Math.min(nextText.length, this.baselineText.length);
    let cut = 0;
    while (cut < max && nextText[cut] === this.baselineText[cut]) cut++;

    this.rewindTarget = {
      nodeId,
      cutFrom: cut,
      removed: this.baselineText.length - cut,
    };
    for (const el of Array.from(this.rewindLayerEl?.children ?? [])) {
      const bar = el as HTMLElement;
      bar.toggleClass("is-picked", bar.dataset.rewindNode === nodeId);
    }
    // 빠지는 구간 강조 — 번역 보기는 문단 블록 단위(원문이 숨겨져 있어도 보인다).
    if (this.translationViewActive) {
      this.highlightTranslationRemoval([
        { from: cut, to: this.baselineText.length },
      ]);
    }
    this.applyBodyHighlight([
      { from: this.rawOffsetToDisplayOffset(cut), to: this.displayText.length },
    ]);
    this.showRewindConfirm();
  }

  private showRewindConfirm(): void {
    const target = this.rewindTarget;
    if (!target) return;
    this.rewindConfirmEl?.remove();
    const bar = this.contentEl.createEl("div", { cls: "ggai-rewind-confirm" });
    if (this.toolbarEl) this.contentEl.insertBefore(bar, this.toolbarEl);
    this.rewindConfirmEl = bar;

    bar.createEl("span", {
      cls: "ggai-rewind-confirm-text",
      text:
        target.removed > 0
          ? `이 지점으로 돌아갑니다 · 뒤 ${target.removed.toLocaleString()}자는 가지에 남아요`
          : "이 지점으로 돌아갑니다",
    });
    const cancel = bar.createEl("button", { text: "취소" });
    cancel.addEventListener("click", () => this.cancelRewindTarget());
    const ok = bar.createEl("button", { cls: "mod-cta", text: "돌아가기" });
    ok.addEventListener("click", () => void this.confirmRewind());
  }

  private cancelRewindTarget(): void {
    this.rewindTarget = null;
    this.rewindConfirmEl?.remove();
    this.rewindConfirmEl = null;
    this.clearBodyHighlight();
    for (const el of Array.from(this.rewindLayerEl?.children ?? [])) {
      (el as HTMLElement).removeClass("is-picked");
    }
  }

  /** 확정 — 글을 지우지 않고 activeLeaf 만 그 턴으로 옮긴다(뒤는 가지로 생존). */
  private async confirmRewind(): Promise<void> {
    const target = this.rewindTarget;
    if (!this.session || !this.sessionFile || !target || this.isGenerating()) return;
    if (!this.session.nodes[target.nodeId]) return;
    await this.flushPendingEdits({ convert: false });
    const result = this.store.navigateSession(this.session, {
      expectedLeafId: this.session.meta.activeLeafId, action: "select", nodeId: target.nodeId,
    });
    if (!result.ok) return;
    this.exitParaSelectMode();
    await this.afterLeafChange();
  }

  /** 선택 모드 중 본문/번역 클릭 → 문단 매핑 → 재생성 패널. 문단 밖 클릭은 모드 유지. */
  private onParaSelectClick(e: MouseEvent): void {
    if (!this.paraSelectMode) return;
    e.preventDefault();
    e.stopPropagation();
    // 좌측 되돌리기 띠 = 문단 재생성이 아니라 그 생성 턴으로 이동.
    const bar = (e.target as HTMLElement | null)?.closest?.(
      ".ggai-rewind-bar"
    ) as HTMLElement | null;
    if (bar) {
      const nodeId = bar.dataset.rewindNode;
      if (nodeId) this.selectRewindTarget(nodeId);
      return;
    }
    const idx = this.paragraphIndexAtPoint(e);
    if (idx == null) return;
    // 패널이 닫히면(취소/승인 모두) 선택 모드도 함께 꺼진 상태여야 한다 — 여기서 끈다.
    this.exitParaSelectMode();
    this.openParagraphRegen(idx);
  }

  /**
   * 클릭 지점 → baseline 문단 인덱스. 원문 = caret offset, 번역 패널 = 문단 블록.
   * 텍스트뿐 아니라 좌우 여백·문단 사이 공백·본문 배경을 눌러도 가장 가까운 문단을 잡는다.
   */
  private paragraphIndexAtPoint(e: MouseEvent): number | null {
    const target = e.target as Node;
    const ranges = listParagraphRanges(this.baselineText);
    if (ranges.length === 0) return null;
    // 번역 패널(번역 보기/split) — 클릭된 문단 블록의 baseline offset 으로 매핑.
    if (this.translationEl?.contains(target)) {
      for (const block of this.translationBlocks) {
        if (block.el === target || block.el.contains(target)) {
          return paragraphIndexAtOffset(ranges, block.offset);
        }
      }
      // 편집 영역 배경/구분자·여백 클릭 — y 좌표로 가장 가까운 문단 블록.
      const block = this.nearestTranslationBlock(e.clientY);
      return block ? paragraphIndexAtOffset(ranges, block.offset) : null;
    }
    // 원문 본문 — 본문 래퍼 안 클릭이면 처리 (배경/여백 포함).
    if (this.bodyEl && this.bodyWrapEl?.contains(target)) {
      const bodyRect = this.bodyEl.getBoundingClientRect();
      // 클릭 지점 caret → 실패(좌우 여백 등)면 본문 가로 중앙의 같은 y 로 재시도.
      const cx = bodyRect.left + bodyRect.width / 2;
      const pos =
        this.caretFromPoint(e.clientX, e.clientY) ??
        this.caretFromPoint(cx, e.clientY);
      if (pos && this.bodyEl.contains(pos.node)) {
        const raw = this.displayToRawOffset(
          this.displayOffsetOf(pos.node, pos.offset)
        );
        return paragraphIndexAtOffset(ranges, raw);
      }
      // 본문 위/아래 빈 영역 클릭 — 첫/끝 문단으로.
      return e.clientY <= bodyRect.top ? 0 : ranges.length - 1;
    }
    return null;
  }

  /** 번역 패널에서 클릭 y 에 가장 가까운(또는 안쪽) 문단 블록. */
  private nearestTranslationBlock(
    clientY: number
  ): { offset: number } | null {
    let best: { offset: number } | null = null;
    let bestDist = Infinity;
    for (const block of this.translationBlocks) {
      const r = block.el.getBoundingClientRect();
      if (clientY >= r.top && clientY <= r.bottom) return block;
      const dist = clientY < r.top ? r.top - clientY : clientY - r.bottom;
      if (dist < bestDist) {
        bestDist = dist;
        best = block;
      }
    }
    return best;
  }

  private openParagraphRegen(anchorIndex: number): void {
    if (!this.session || !this.sessionFile) return;
    const source = this.store.captureSessionRangeSource(this.session, this.baselineText);
    if (!source) { new Notice("본문이 변경되었거나 생성 중입니다. 문단을 다시 선택해주세요."); return; }
    new ParagraphRegenModal(this.plugin, {
      sessionFile: this.sessionFile,
      baselineText: this.baselineText,
      anchorIndex,
      onApply: (from, to, expected, text) =>
        this.applyParagraphRegen(from, to, expected, text, source),
      translationEnabled: this.session?.meta.translation?.enabled === true,
      onRetranslate: (from, to, hashes) =>
        this.retranslateFromPanel(from, to, hashes),
    }).open();
  }

  /**
   * 재생성 패널의 재번역 버튼 — 선택 범위 문단들을 미리 번역해본다. **아직 반영하지
   * 않는다.** 미리보기 텍스트와, 패널에서 [적용]을 눌렀을 때 실제로 translations.json
   * 에 반영(되돌리기 스택에 쌓임)하는 commit 콜백을 돌려준다. 실패/무반영이면 null.
   */
  private async retranslateFromPanel(
    from: number,
    to: number,
    hashes: string[]
  ): Promise<{ previewText: string; commit: () => Promise<boolean> } | null> {
    if (!this.sessionFile || hashes.length === 0 || this.translating) return null;
    if (!this.ai.isAvailable()) {
      new Notice("GGAI Core 가 설치/활성화되어 있지 않습니다.");
      return null;
    }
    this.translating = true;
    this.updateToolbar();
    let preview: TranslatePreviewResult;
    try {
      preview = await this.plugin.translation.previewTranslateRange(
        this.sessionFile,
        hashes
      );
    } finally {
      this.translating = false;
      this.updateToolbar();
    }
    if (!preview.ok || preview.items.length === 0) {
      new Notice("번역 실패: " + (preview.errors[0] ?? "알 수 없는 오류"));
      return null;
    }

    const bySource = new Map(preview.items.map((it) => [it.hash, it.translation]));
    const slice = this.baselineText.slice(from, to);
    // 구간만 떼어 토큰화하면 첫 문단의 키가 어긋난다 — 앞 문단을 씨앗으로 넘긴다.
    const previewText = tokenizeParagraphs(
      slice,
      lastParagraphSource(this.baselineText.slice(0, from))
    )
      .map((t) => (t.kind === "separator" ? t.text : bySource.get(t.hash) ?? t.source))
      .join("");

    const commit = async (): Promise<boolean> => {
      if (!this.sessionFile || this.translating) return false;
      this.translating = true;
      this.updateToolbar();
      try {
        const committed = await this.plugin.translation.commitPreview(
          this.sessionFile,
          preview.items,
          {
            modelProfileId: preview.modelProfileId,
            promptId: preview.promptId,
            origin: this.storeOrigin, // 아래에서 직접 재로딩/재렌더 — 자기 에코 skip
          }
        );
        if (!committed.ok) {
          new Notice(committed.message);
          return false;
        }
        const anchor = this.currentAnchor();
        this.translations = await this.store.getSessionTranslations(this.sessionFile);
        this.translationViewActive = true;
        this.store.requireTranslationCommand(this.sessionFile, this.translations, { operations: [{ type: "display", mode: "translation" }] });
        await this.saveTranslationsSuppressed();
        this.applyDisplayMode();
        if (anchor) this.restoreToAnchor(anchor);
        return true;
      } catch (err) {
        new Notice("번역을 적용하지 못했습니다: " + (err instanceof Error ? err.message : String(err)));
        return false;
      } finally {
        this.translating = false;
        this.updateToolbar();
      }
    };
    return { previewText, commit };
  }

  /**
   * 재생성 결과 승인 — 해당 구간을 교체하는 user-edit 노드를 파생시킨다.
   * 원문 노드는 불변, 승인 시에만 노드가 추가된다 (미디어 확장 스펙).
   */
  private async applyParagraphRegen(
    from: number,
    to: number,
    expected: string,
    text: string,
    source: SessionRangeSource
  ): Promise<boolean> {
    if (!this.session || !this.sessionFile) return false;
    if (this.generation) {
      new Notice("생성 중에는 적용할 수 없습니다.");
      return false;
    }
    await this.commitPending({ force: true });
    if (!this.session || !this.sessionFile) return false;
    const resolved = this.store.resolveSessionRange(this.session, source, from, to, expected);
    if (!resolved.ok) {
      new Notice("본문이 바뀌어 적용할 수 없습니다. 문단을 다시 선택해주세요.");
      return false;
    }
    ({ from, to } = resolved);
    const patch: Patch = {
      op: "replace",
      from,
      to,
      spans: [{ author: "user", text }],
    };
    const node: SessionNode = {
      id: uuidv4(),
      parent: this.session.meta.activeLeafId,
      kind: "user-edit",
      patches: [patch],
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
    this.baselineSpans = this.store.getSessionSpans(this.session);
    this.baselineText = spansToText(this.baselineSpans);
    await this.persistSession("문단 재생성 적용 실패");
    this.refreshDisplayBaseline();
    this.suppressEvents = true;
    // 적용한 문단(교체 구간 시작)을 화면 중앙에 되돌린다 — 전체 재렌더가 스크롤을
    // 맨 위로 떨어뜨리는 회귀 방지. 사용자는 방금 그 문단을 보고 있었다.
    this.preserveReadingPosition(() => this.renderBodySpans(), from);
    this.suppressEvents = false;
    // 번역 보기/split 중이면 바뀐 문단(새 해시)이 원문으로 보이게 블록 재구성.
    if (this.translationViewActive || this.outputMode === "split-h") {
      this.renderTranslationBlocks();
    }
    this.updateToolbar();
    return true;
  }

  // --- caret helpers ---

  /**
   * 매크로 표시값이 실제로 바뀔 때만 본문을 다시 그린다. 다른 시나리오 변경·
   * 페르소나 변경·요약 저장 등으로 이벤트가 와도 이 세션의 표시 텍스트가 그대로면
   * DOM 재렌더를 건너뛴다(긴 세션에서 무관한 이벤트마다 전체 재렌더하던 비용 제거).
   */
  private redrawBodyIfDisplayChanged(): void {
    if (this.novelEditor?.dirty) return;
    // 보던 지점은 매핑을 갈아치우기 **전에** 잡는다(옛 화면 = 옛 매핑).
    const keepRaw = this.currentViewRawOffset();
    const before = this.displayText;
    this.refreshDisplayBaseline();
    if (this.displayText === before) return;
    // 표시 텍스트가 실제로 바뀐 경우에만 다시 그린다. 스크롤·커서 보존은 공용
    // 재렌더 경로가 맡는다 — 여기서 renderBodySpans 를 직접 부르면 그 보존이 빠진다.
    this.redrawBodyPreservingCaret(keepRaw);
  }

  /**
   * 본문 전체 재렌더 + 커서/포커스/보던 지점 보존. 세션창의 "다시 그리기"는 전부
   * 이 경로를 통과해야 한다 — 개별 호출부가 스크롤 복원을 따로 챙기면 새 경로가
   * 생길 때마다 맨 위로 튀는 회귀가 되살아난다 (회귀금지: 세션창/스크롤).
   */
  private redrawBodyPreservingCaret(rawOverride?: number | null): void {
    if (this.novelEditor?.dirty) return;
    const redraw = () => {
      const hadFocus = !!this.novelEditor?.view.hasFocus;
      // 커서가 본문 밖(툴바 버튼/다른 패널)이면 복원할 커서가 없다 — 0 으로 두면
      // 긴 세션에서 문서 맨 앞에 커서를 심어 그 뒤 포커스/스크롤이 맨 위로 끌려간다.
      const caret = this.getCaretOffset();
      this.refreshDisplayBaseline();
      this.suppressEvents = true;
      // scroll-owner: preserveReadingPosition (바로 위 래퍼)
      this.renderBodySpans();
      // CodeMirror maps both selection endpoints; do not collapse a retained selection.
      // body.empty() 로 자식 노드를 전부 갈아치우면 Selection Range 는 새로 잡혀도
      // contenteditable(plaintext-only) 요소 자체의 DOM 포커스는 브라우저에 따라
      // 풀릴 수 있다 — 타이핑 중(IDLE_COMMIT_MS 마다) 이 경로를 타면 다음 입력이
      // 씹히는 "포커스 사라짐" 증상으로 나타난다. 원래 포커스 상태였다면 명시적으로
      // 되돌려준다.
      if (hadFocus && this.novelEditor) beginEdit(this.novelEditor.content);
      this.suppressEvents = false;
    };
    // 편집 중(본문/번역칸 포커스)에는 재중앙하지 않는다 — 브라우저가 커서에 맞춰 둔
    // 스크롤을 빼앗아 모바일 키보드 위로 튕겨 올린다(회귀금지: 편집 중 개입 금지).
    // 대신 재렌더가 스크롤을 떨어뜨렸을 때만 원래 픽셀로 되돌린다.
    if (this.isEditingFocused()) {
      const scroller = this.activeScroller();
      const keepTop = scroller?.scrollTop ?? 0;
      redraw();
      if (scroller) this.rescueDroppedScroll(scroller, keepTop);
      return;
    }
    this.preserveReadingPosition(redraw, rawOverride);
  }

  /** 본문 안 커서 위치. 커서가 본문 밖이면 null — 0(문서 맨 앞)으로 오해하지 말 것. */
  private getCaretOffset(): number | null {
    return this.novelEditor?.view.hasFocus ? this.novelEditor.selection.head : null;
  }

  private setCaretOffset(offset: number): void {
    if (!this.bodyEl || otherEditableActive(this.bodyEl)) return;
    this.novelEditor?.select(offset);
  }

  private isBodyActive(): boolean {
    const root = this.bodyEl;
    const active = document.activeElement;
    return !!root && !!active && (active === root || root.contains(active));
  }
}

// ──────────────────────────────── module-level helpers ────────────────────────────────

function scenarioFileOfSessionFile(sessionFile: string): string | null {
  const parts = sessionFile.split("/");
  if (parts.length < 6 || parts[parts.length - 3] !== "SESSIONS") return null;
  return parts.slice(0, -3).join("/") + "/scenario.json";
}

function hasVisibleText(text: string): boolean {
  return text.trim().length > 0;
}

/**
 * 삭제 방향 — 뒤로(Backspace) true / 앞으로(Delete) false / 삭제가 아니면 null.
 * keydown(키 이름)과 beforeinput(inputType) 양쪽에서 같은 판정을 쓴다.
 */
function deleteIsBackward(e: Event): boolean | null {
  if (e instanceof KeyboardEvent) {
    if (e.key === "Backspace") return true;
    if (e.key === "Delete") return false;
    return null;
  }
  const type = (e as InputEvent).inputType ?? "";
  if (type.endsWith("Backward")) return true;
  if (type.endsWith("Forward")) return false;
  return null;
}

/** 문자열 끝 한 글자의 길이 — 서로게이트 쌍(이모지)을 반으로 자르지 않는다. */
function trailingCharLength(s: string): number {
  const tail = s.slice(-2);
  return /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(tail) ? 2 : 1;
}

/** 문자열 앞 한 글자의 길이 — 서로게이트 쌍(이모지)을 반으로 자르지 않는다. */
function leadingCharLength(s: string): number {
  return /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(s) ? 2 : 1;
}

/**
 * 본문에 꽂힌 **글자 0개 원자 위젯**인가 (인라인 삽화 / 노트 / 발화자 이름표 / AI 시작 마커).
 * 위젯 앞에 다른 위젯을 꽂지 않도록 삽입 기준점 탐색에서 건너뛴다.
 */
function isInlineWidgetNode(node: Node): boolean {
  return (
    node instanceof HTMLElement &&
    (node.hasClass("ggai-session-images") || node.hasClass("ggai-inline-illustration") ||
      node.hasClass("ggai-note-block") ||
      node.hasClass("ggai-speaker-label") ||
      node.hasClass("ggai-ai-start-marker"))
  );
}

/**
 * 세션 본문(root) 밖의 다른 편집칸이 포커스를 갖고 있는가.
 * body.empty() 직후처럼 포커스가 document.body 로 떨어진 상태는 편집칸이 아니므로
 * false — caret 복원(redrawBodyPreservingCaret)의 정상 경로는 막지 않는다.
 */
function otherEditableActive(root: HTMLElement): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  if (active === root || root.contains(active)) return false;
  return (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active.isContentEditable
  );
}

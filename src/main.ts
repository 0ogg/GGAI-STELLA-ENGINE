import {
  AbstractInputSuggest,
  App,
  Notice,
  Platform,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  TFolder,
  WorkspaceLeaf,
} from "obsidian";
import {
  VIEW_TYPE_CHAT_SESSION,
  VIEW_TYPE_DASHBOARD,
  VIEW_TYPE_DETAIL,
  VIEW_TYPE_ILLUSTRATION_OUTPUT,
  VIEW_TYPE_PRO_FOCUS,
  VIEW_TYPE_PRO_SESSION,
  VIEW_TYPE_SESSION,
  VIEW_TYPE_SIDEBAR,
} from "./constants";
import { AIService } from "./services/ai-service";
import { TranslationService } from "./services/translation-service";
import { LorebookPlusService } from "./services/lorebook-plus-service";
import { LorebookGenService } from "./services/lorebook-gen-service";
import { SummaryService } from "./services/summary-service";
import { IllustrationService } from "./services/illustration-service";
import { ParagraphRegenService } from "./services/paragraph-regen-service";
import {
  ProactiveService,
  type ProactiveScheduleEntry,
} from "./services/proactive-service";
import { PhoneService } from "./services/phone-service";
import { ProService } from "./services/pro-service";
import { VariablesService } from "./services/variables-service";
import { registerPhoneExtension } from "./extensions/phone-extension";
import { registerLorebookGenExtension } from "./extensions/lorebook-gen-extension";
import { registerQuickReplyExtension } from "./extensions/quick-reply-extension";
import type { PhonePluginData } from "./types/phone";
import { PhoneOverlayModal } from "./views/phone-view";
import {
  SettingsPanelRegistry,
  type SettingsPanel,
} from "./services/settings-panel-registry";
import { StellaExtensionRegistry } from "./services/extension-registry";
import { registerSummaryExtension } from "./extensions/summary-extension";
import { registerVariablesExtension } from "./extensions/variables-extension";
import {
  REPETITION_EXTENSION_ID,
  registerRepetitionExtension,
} from "./extensions/repetition-extension";
import type { RepetitionSettings } from "./util/repetition";
import type { DashboardNsfwProtection } from "./util/dashboard-content-safety";
import { registerTranslationExtension } from "./extensions/translation-extension";
import { registerIllustrationExtension } from "./extensions/illustration-extension";
import {
  canVibrate,
  getOsNotificationStatus,
  playNotifySound,
  playNotifyVibration,
  registerNotificationExtension,
  requestAndTestOsNotification,
  sendTestWebhookPush,
  type OsNotificationStatus,
} from "./extensions/notification-extension";
import { StellaStore } from "./state/store";
import { createRegexSettingsPanel } from "./views/detail/panels/regex-panel";
import { createLorebookPlusSettingsPanel } from "./views/detail/panels/lorebook-plus-panel";
import type { ActiveSettings, MediaPromptLibrary, StellaPreset } from "./types/preset";
import type { RegexExtensionTarget, RegexScript } from "./types/regex";
import type { StellaUserProfile } from "./types/user";
import { ACTIVE_SETTINGS_KEYS, copyActiveSettingValue, presetToActiveSettings } from "./types/preset";
import {
  buildDefaultPromptPreset,
  buildNovelAIDefaultPromptPreset,
  DEFAULT_PRESET_NAME,
  NOVELAI_PRESET_NAME,
} from "./util/default-prompt-preset";
import { MODEL_KIND_DEFAULTS } from "./util/model-kind-policy";
import type { SessionScrollAnchor } from "./util/session-anchor";
import type { SessionBarLayout } from "./util/session-bar-layout";
import { clampSessionViewStyle, type SessionViewStyle } from "./util/view-style";
import { ensureBaseFolders } from "./util/ensure-folders";
import {
  buildDefaultIllustrationRegexScript,
  DEFAULT_ILLUSTRATION_REGEX_ID,
} from "./util/regex-scripts";
import {
  DashboardView,
  type DashboardTab,
  type EditorKind,
  type EditorRoute,
} from "./views/dashboard-view";
import { DetailView } from "./views/detail-view";
import { installGlobalImeTracker } from "./views/edit-guard";
import { IllustrationOutputView } from "./views/illustration-output-view";
import { ChatSessionView } from "./views/chat-session-view";
import {
  canRetargetSessionView,
  getSessionHostLeaves,
  isSessionHostView,
  isSessionGenerating,
  runAutoQuickRepliesEverywhere,
  SESSION_HOST_VIEW_TYPES,
  registerSessionHostViewType,
} from "./views/session-host";
import { SessionPresentationRegistry, type SessionPresentation } from "./session/presentation-registry";
import { connectSessionView, SESSION_VIEW_API_VERSION, type SessionViewConnection } from "./session/view-sdk";
import type { SessionMeta } from "./types/session";
import { SessionView, type SessionViewCommand } from "./views/session-view";
import { ProSessionView } from "./views/pro-session-view";
import { ProFocusView } from "./views/pro-focus-view";
import { SidebarView } from "./views/sidebar-view";
import { openAuthorNoteQuickInput } from "./views/session-command-bar";
import { NextEpisodeModal } from "./views/next-episode-modal";
import { generateSessionTitleNow } from "./services/session-title-service";
import {
  hiddenNodesOf,
  sendablePassage,
  sendableText,
} from "./util/ai-body-text";
import { toggleProactiveSetting } from "./views/session-menu";
import {
  copySession,
  exportSessionReading,
  openGroupMemberManager,
  openSessionByPath,
} from "./views/entity-actions";
import type { SessionListItem } from "./util/scan-sessions";

/**
 * 플러그인 영속 데이터.
 *  - current: 활성 세션이 없을 때 사이드바가 조작하는 활성 설정. 새 세션 만들 때 상속.
 *  - lastActivePresetId: 사용자가 마지막에 적용한 프리셋(=PRESETS/<id>) — 활성 표시용.
 *  - lastActivePromptPresetId (deprecated): R4e 이전 호환만. 무시 가능.
 *  - lastDetailTab: 우측 detail view 의 마지막 활성 탭.
 */
export interface StellaPluginData {
  current?: ActiveSettings;
  mediaPrompts?: MediaPromptLibrary;
  /** 챗 첨부 이미지 반응 프롬프트. 미지정이면 내장 영어 기본값. */
  chatImageReactionPromptId?: string;
  /** 세션 제목 생성 프롬프트. 미지정이면 내장 기본값. */
  sessionTitlePromptId?: string;
  /** QR /impersonate 프롬프트. 미지정이면 내장 기본값. */
  impersonatePromptId?: string;
  /** 문단 재생성 패널에서 마지막으로 선택한 프롬프트 id. */
  paragraphRegenPromptId?: string;
  /** 문단 재생성 시 세션 컨텍스트(앞뒤 문단+요약) 첨부를 끄는지. 기본 false(첨부). */
  paragraphRegenNoContext?: boolean;
  activeUserProfileFile?: string;
  lastActivePresetId?: string;
  /** 이어쓸 때마다 즐겨찾기한 프리셋으로 자동 순환할지 (문체 고착/반복 방지). */
  presetRotationEnabled?: boolean;
  /** "Default (NovelAI)" 기본 세트를 기존 vault 에 1회 시드했는지 (재생성 방지). */
  novelaiDefaultSeeded?: boolean;
  /** 삽화 프롬프트 후가공 기본 정규식(sceneInfo 접두 제거)을 1회 시드했는지 (재생성 방지). */
  illustrationRegexSeeded?: boolean;
  /** @deprecated R4e 이전 의미. */
  lastActivePromptPresetId?: string;
  lastDetailTab?: "basic" | "scenario" | "branch" | "expand";
  /** 좌측 사이드바의 마지막 활성 탭 (L3a). */
  lastSidebarTab?: "scenario" | "user" | "lorebook";
  /** 대시보드(로비)의 마지막 활성 탭. */
  lastDashboardTab?: DashboardTab;
  /** 대시보드에서 마지막으로 열어둔 시나리오 상세 폴더 (편집기/세션에서 복귀용). */
  lastDashboardDetail?: string | null;
  /** 대시보드에서 마지막으로 열어둔 편집 페이지(페르소나 등) 라우트. */
  lastDashboardEditor?: EditorRoute | null;
  sidebarCardLayout?: "compact" | "cover";
  lastActiveSessionFile?: string | null;
  /** 집필 프로 집중 설정 뷰의 핀 목록(순서 = 표시 순서). 미설정 시 기본 구성. */
  proFocusPins?: string[];
  /** 분기(노드) 화면 번역 표시 토글 — 전역 영속(다시 열어도 유지). */
  branchShowTranslation?: boolean;
  /** 세션창 빠른 답장(QR) 바 펼침 상태 — 전역 UI 선호, 다시 열어도 유지. */
  quickReplyBarOpen?: boolean;
  /** 세션창 하단 막대 아랫줄 구성(순서·폴더·펼침) — 소설·챗 공통, 전역. 읽을 때 `normalizeBarLayout` 을 거친다. */
  sessionBar?: SessionBarLayout;
  /** 세션별 마지막 읽던 위치 — 보던 노드 기준 앵커. key = sessionFile. 재실행 복원용. */
  sessionAnchor?: Record<string, SessionScrollAnchor>;
  /** 세션별 안 읽은 AI 응답 — 보고 있지 않을 때 생성이 끝나면 쌓이고, 세션을 보면 지워진다. key = sessionFile. */
  sessionUnread?: Record<string, SessionUnread>;
  /** 선채팅(P1) 발화 예약 — key = sessionFile, 값 = 다음 발화 예정 시각(지터). 스케줄러가 관리. */
  proactiveSchedule?: Record<string, ProactiveScheduleEntry>;
  /**
   * SNS 사건 반영 북마크 — key = sessionFile, 값 = SNS 가 이미 "사건"으로 소비한
   * 노드 id. 이 지점 이후의 새 진행분만 다음 갱신의 새 사건이 된다(같은 장면이
   * 매 갱신마다 새 사건으로 재소비돼 SNS 가 세션을 앞지르는 것 방지).
   */
  snsProgress?: Record<string, string>;
  /** 우측 디테일 뷰 UI 상태(섹션 접힘 등) 영속. */
  detailUi?: {
    basic?: Record<string, unknown>;
    scenario?: Record<string, unknown>;
    expand?: Record<string, unknown>;
  };
  /**
   * 확장 탭 설정 패널 전용 저장 칸 — 패널 id → (세션 파일 경로 | "_global") → 임의 데이터.
   * 스텔라 본체 `ActiveSettings` 와 격리되어 있어 외부 확장이 써도 서로 덮어쓰지 않는다.
   */
  extensionPanelData?: Record<string, Record<string, unknown>>;
  /** 2분할 번역 보기의 좌측(원문) 너비 비율 0~1. */
  translationSplitRatio?: number;
  /** 2분할 번역 보기의 원문·번역 스크롤 체인 on/off (기본 on, 분할바 사슬 버튼). */
  translationScrollChain?: boolean;
  /** 세션창 본문 보기 스타일(문단 간격/들여쓰기/최대폭/폰트 배율) — 전역, 모든 세션 공통. */
  viewStyle?: SessionViewStyle;
  /**
   * 전역 정규식 스크립트 — 모든 세션에 적용(ST GLOBAL 대응). 시나리오별 스크립트는
   * `scenario.data.extensions.regex_scripts` 에 따로 저장되고, 실행은 전역 → 시나리오별 순서.
   */
  regexScripts?: RegexScript[];
  /**
   * 시나리오별 정규식 실행을 허용한 시나리오 id 목록(ST character_allowed_regex 대응).
   * 임포트한 카드에 몰래 심긴 치환이 무단 실행되지 않도록, 사용자가 켠 시나리오만 통과.
   */
  regexScriptsAllowedScenarios?: string[];
  /**
   * 확장별 "받은 결과 후가공" 정규식 목록 — LLM 생성물을 받자마자 순서대로 적용
   * (번역문은 저장 전, 삽화 프롬프트는 이미지 생성 전). Stella 전용, 전역(모든 세션 공통).
   * 후가공 스크립트는 placement/timing 을 쓰지 않는다(disabled 만 존중).
   */
  extensionRegex?: Partial<Record<RegexExtensionTarget, RegexScript[]>>;
  /** 스텔라 폰 전역 설정 (PH1) — 로그인 페르소나/모델/언어/기억 연동. */
  phone?: PhonePluginData;
  /**
   * 게임형 카드 전역 변수 — 모든 세션 공통(ST global variable 대응).
   * 세션 값은 여기가 아니라 기존 `session.meta.variables` 에 그대로 있다.
   */
  globalVariables?: Record<string, string>;
  /**
   * 반복 표현 확장 설정 — 모든 세션 공통(전역). 세션 스키마를 건드리지 않는 게
   * 이 확장의 롤백 경계라 활성 설정(`ActiveSettings`)이 아니라 여기 산다.
   */
  repetition?: RepetitionSettings;
  /**
   * 기본 제공 확장 켜짐/꺼짐 — 확장 id → enabled. 항목이 없으면 기본 켜짐(true).
   * false 인 확장은 등록 자체를 하지 않아 자동 동작·설정 패널·세션 UI 가 전부 사라진다.
   * 설정 '확장' 탭에서 조작. 게이트는 `plugin.isExtensionEnabled(id)`.
   */
  extensionsEnabled?: Record<string, boolean>;
  settings?: StellaPluginSettings;
  /** 최초 설치 온보딩(좌우 사이드바 배치 + 대시보드 자동 오픈)을 이미 보여줬는지. */
  installOnboardingShown?: boolean;
}

/**
 * 세션 하나의 안 읽음 상태 (N0). 알림 확장(notification-extension)이 기록하고,
 * 사용자가 그 세션을 보면(`rememberActiveSessionFile`/창 포커스 복귀) 지워진다.
 */
export interface SessionUnread {
  /** 안 읽은 AI 응답 수. */
  count: number;
  /** 마지막 도착 시각 (epoch ms). */
  lastAt: number;
  /** 마지막 도착분 앞부분 — 홈 히어로 카드 미리보기용. */
  preview?: string;
}

export interface StellaPluginSettings {
  autoGenerateSessionTitle?: boolean;
  /** 모바일에서 세션 조작 패널을 시스템 내비게이션 바 위로 띄우는 추가 여백(px). PC 미적용. */
  toolbarBottomGap?: number;
  /** 읽기 모드 내보내기(.md) 저장 폴더. 비면 vault 루트에 만든다. */
  exportFolder?: string;
  /**
   * 응답 도착 푸시 웹훅 URL (선택). 설정하면 안 보고 있는 세션의 생성 완료를
   * 이 주소로 POST 한다 — ntfy(https://ntfy.sh/<주제>)를 넣으면 휴대폰 실제 푸시.
   */
  notifyWebhookUrl?: string;
  /** 응답 도착 알림음 (기본 켜짐). OS 알림 권한과 무관하게 앱이 직접 재생. */
  notifySound?: boolean;
  /** 응답 도착 진동 (기본 켜짐). 모바일(안드로이드)에서만 동작. */
  notifyVibrate?: boolean;
  /** 선채팅 빈도 성향 (기본 "mid"). 스케줄러가 다음 발화 간격을 뽑을 때 사용. */
  proactiveFrequency?: "low" | "mid" | "high";
  /** 선채팅 미확인 누적 상한 (기본 2, 0=제한 없음) — 안 읽은 선채팅이 이만큼 쌓이면 그 세션은 쉼. */
  proactiveMaxUnread?: number;
  /** 대시보드에서 nsfw 태그 삽화를 숨길 조건. 선택한 조건은 OR로 적용한다. */
  dashboardNsfwProtection?: DashboardNsfwProtection;
}

/**
 * StellaEnginePlugin — GGAI Stella Engine 진입점.
 *
 * 핵심 책임:
 *  1. vault 에 GGAI/ 및 하위 기본 폴더 멱등 생성
 *  2. StellaStore (단일 진실 소스) 생성 + vault 이벤트 바인딩
 *  3. AIService — GGAI Core 래퍼
 *  4. 좌측 사이드바 / 세션 뷰 / 우측 detail 뷰 등록 — 모두 plugin 인스턴스를 주입받아 store / ai 접근
 *  5. 최초 레이아웃 로드 시 좌측 뷰 자동 꽂기 + 리본 아이콘
 *  6. PluginData 영속화 (loadData/saveData)
 *
 * View 에 주입되는 인터페이스: `plugin.store`, `plugin.ai`, `plugin.data` (둘 다 Events 확장체).
 *
 * 데이터 규약:
 *  - 모든 데이터 mutation 은 `this.store` 를 통한다. View 에서 vault 직접 호출 금지.
 *  - 모든 AI 호출은 `this.ai` 를 통한다. Core API 직접 접근 금지.
 *  - View 는 `store.on(...)` / `ai.on(...)` 로 변경을 구독해 자체 갱신.
 */
/**
 * 예전 버전이 등록했다가 제거된 스텔라 뷰 타입들. 편집기 4종은 대시보드 내부
 * 라우트로 편입되며 별도 워크스페이스 뷰가 폐기됐다. 이 타입으로 저장돼 있던
 * 탭은 지금 플러그인이 등록하지 않으므로 옵시디언이 "유령 탭"(No view of type …)
 * 으로 복원하고, 어떤 코드도 정리하지 못해 재시작해도 영원히 남는다. 로드 시
 * 저장된 상태 타입으로 찾아 닫는다.
 */
const DEPRECATED_STELLA_VIEW_TYPES = [
  "ggai-stella-scenario-editor",
  "ggai-stella-lorebook-editor",
  "ggai-stella-user-editor",
  "ggai-stella-prompts-editor",
  // 폰은 탭 뷰에서 모달(PhoneOverlayModal)로 전환됨 — 저장된 옛 탭은 정리한다.
  "ggai-stella-phone",
] as const;

export default class StellaEnginePlugin extends Plugin {
  /** 데이터 단일 진실 소스. View 등록 전에 반드시 초기화. */
  store!: StellaStore;
  /** GGAI Core 래퍼 — Core 미설치 시에도 안전. */
  ai!: AIService;
  /** 세션 노드 번역 실행기 — 트리거 UI 가 translateNode() 를 호출한다. */
  translation!: TranslationService;
  /** 세션 요약 실행기 — 생성 완료 후 자동 요약이 summarizeIfNeeded() 를 호출한다. */
  summary!: SummaryService;
  /** 노드 삽화 생성 실행기. */
  illustration!: IllustrationService;
  /** 문단 재생성 실행기 — 세션창 문단 선택 모드의 재생성 패널이 호출한다. */
  paragraphRegen!: ParagraphRegenService;
  /** 선채팅 실행기 (P1) — 캐릭터가 먼저 말 거는 메시지를 뷰 없이 생성. */
  proactive!: ProactiveService;
  /** 스텔라 폰 실행기 (PH1) — 문자 전송/답장 생성 + 폰 로그인 페르소나. */
  phone!: PhoneService;
  /** PC 폰 오버레이 싱글턴 — 닫힐 때 모달이 스스로 null 로 되돌린다. */
  phoneOverlay: PhoneOverlayModal | null = null;
  /** 로어북 확장 AI 매칭 실행기 — planSessionRequest 가 생성 직전 호출. */
  lorebookPlus!: LorebookPlusService;
  /** 로어북 자동 생성 실행기 — 생성 완료 훅/수동 스캔이 호출. */
  lorebookGen!: LorebookGenService;
  /** 집필 프로(PRO) 게이트 — 개인 플러그인이 activate() 하기 전까지 휴면. */
  pro!: ProService;
  /** 게임형 카드 변수 — 세션 값(가지별 되짚기) + 전역 값의 단일 진입점. */
  variables!: VariablesService;
  /** 확장 탭 설정 패널 레지스트리. 내장/외부 패널 모두 `registerSettingsPanel()` 로 등록. */
  settingsPanels!: SettingsPanelRegistry;
  private sessionPresentations = new SessionPresentationRegistry();
  private sessionViewConnections = new Set<SessionViewConnection>();
  private sessionViewApiClosed = false;
  /** 확장 모듈 레지스트리 — 컨텍스트 기여 / 생성-완료 훅 / 로어북 선택 대체. */
  extensions!: StellaExtensionRegistry;
  /** 영속 플러그인 설정. onload 초반에 loadData 로 채움. */
  data!: StellaPluginData;
  private stellaPanelLeaf: WorkspaceLeaf | null = null;
  /** 현재 켜져 있는 내장 확장의 해제 핸들 — 설정에서 끄면 호출해 완전히 내린다. */
  private extensionResources = new Map<string, () => void>();

  async onload(): Promise<void> {
    // 0. 영속 데이터
    this.data = ((await this.loadData()) as StellaPluginData) ?? {};
    // 저장된 데이터가 전혀 없으면 처음 설치한 상태 — 최초 1회 온보딩(대시보드 자동 오픈) 트리거.
    const isFreshInstall = Object.keys(this.data).length === 0;
    this.applyToolbarBottomGap();

    // 1. 기본 폴더
    const result = await ensureBaseFolders(this.app.vault);
    if (result.errors.length > 0) {
      const first = result.errors[0];
      console.warn("[GGAI Stella] 폴더 초기화 일부 실패:", result.errors);
      new Notice(
        `GGAI Stella: 폴더 초기화 실패 — ${first.path} (${first.message})`
      );
    }

    // 2. Store — view 팩토리가 호출되기 전에 만들어야 한다.
    this.store = new StellaStore(this.app.vault);
    const failedSessionNotices = new Map<string, Notice>();
    this.registerEvent(
      this.store.on("session-save-failed", (file: string) => {
        if (failedSessionNotices.has(file)) return;
        const content = document.createDocumentFragment();
        content.createEl("div", {
          text: "세션 저장 실패 — 변경은 메모리에 남아 있습니다. 저장될 때까지 앱을 종료하지 마세요.",
        });
        const retry = content.createEl("button", { text: "저장 재시도" });
        retry.addEventListener("click", () => {
          retry.disabled = true;
          void this.store
            .retrySessionWrites(file)
            .catch((err) => {
              new Notice(
                "저장 재시도 실패: " +
                  (err instanceof Error ? err.message : String(err))
              );
            })
            .finally(() => {
              retry.disabled = false;
            });
        });
        failedSessionNotices.set(file, new Notice(content, 0));
      })
    );
    this.registerEvent(
      this.store.on("session-save-recovered", (file: string) => {
        failedSessionNotices.get(file)?.hide();
        failedSessionNotices.delete(file);
      })
    );
    this.register(() => {
      for (const notice of failedSessionNotices.values()) notice.hide();
    });
    // store 는 같은 손상 파일을 한 번만 알린다(파일이 바뀌면 다시 판정).
    this.registerEvent(
      this.store.on("session-file-unreadable", (path: string, label: string) => {
        new Notice(
          label === "session.json"
            ? `세션 파일이 손상되어 읽지 못했습니다 — 화면에 열린 내용을 그대로 유지하며, 다음 저장 때 이 내용으로 다시 씁니다.\n${path}`
            : `${label} 파일이 손상되어 읽지 못했습니다 — 원본은 그대로 두고, 고치기 전까지 ${label} 저장을 막습니다. 본문은 정상적으로 쓸 수 있습니다.\n${path}`,
          10000
        );
      })
    );
    // 디스크에 더 오래된 세션 버전이 들어왔다 — 동기화 역행인지 사용자의 의도적 복원인지는
    // 사용자만 안다. 화면 내용은 유지된 상태이며, 고를 때까지 디스크도 건드리지 않는다.
    const olderVersionNotices = new Map<string, Notice>();
    this.registerEvent(
      this.store.on("session-older-disk-version", (file: string) => {
        if (olderVersionNotices.has(file)) return;
        const content = document.createDocumentFragment();
        const name = file.split("/").slice(-2, -1)[0] ?? file;
        content.createEl("div", {
          text: `「${name}」 세션 파일이 지금 화면보다 오래된 버전으로 바뀌었습니다. 동기화가 옛 사본을 가져왔거나 직접 이전 버전으로 되돌린 경우입니다. 화면의 내용은 그대로 두었습니다.`,
        });
        const row = content.createDiv({ cls: "ggai-notice-actions" });
        const adopt = row.createEl("button", { text: "그 버전 불러오기" });
        const keep = row.createEl("button", { text: "지금 내용 유지" });
        const close = () => {
          olderVersionNotices.get(file)?.hide();
          olderVersionNotices.delete(file);
        };
        adopt.addEventListener("click", () => {
          adopt.disabled = keep.disabled = true;
          void this.store.adoptDiskSessionVersion(file).then((result) => {
            if (result === "adopted") { close(); new Notice("이전 버전을 불러왔습니다."); return; }
            adopt.disabled = keep.disabled = false;
            new Notice(
              result === "busy" ? "저장 중이거나 생성 중이라 불러오지 않았습니다. 끝난 뒤 다시 눌러 주세요."
                : result === "unreadable" ? "디스크의 세션 파일을 읽지 못해 불러오지 않았습니다."
                : "세션 파일을 찾지 못했습니다."
            );
          });
        });
        keep.addEventListener("click", () => {
          adopt.disabled = keep.disabled = true;
          void this.store.keepSessionVersion(file).then(close, (err) => {
            adopt.disabled = keep.disabled = false;
            new Notice("저장 실패: " + (err instanceof Error ? err.message : String(err)));
          });
        });
        olderVersionNotices.set(file, new Notice(content, 0));
      })
    );
    this.register(() => {
      for (const notice of olderVersionNotices.values()) notice.hide();
    });

    this.store.bindVaultEvents((ref) => this.registerEvent(ref));

    // 전역 IME 조합 추적 — 조합 중 배경 뷰의 DOM/선택영역 개입을 미루는 기준.
    installGlobalImeTracker((cleanup) => this.register(cleanup));

    // 모바일 홈버튼 바 높이를 키보드 없는 순간에 측정해 고정한다(세션 툴바 여백용).
    this.installHomeBarInsetTracker();

    // 3. AI service (Core 미설치 시에도 객체는 만들고 isAvailable=false)
    this.ai = new AIService(this.app);
    this.ai.start();
    this.translation = new TranslationService(this);
    this.summary = new SummaryService(this);
    this.illustration = new IllustrationService(this);
    this.paragraphRegen = new ParagraphRegenService(this);
    this.proactive = new ProactiveService(this);
    // 선채팅 스케줄러 — 예약 확인 틱 + 켜기/끄기·활동 감지 + 시작 스윕.
    this.proactive.startScheduler();
    this.phone = new PhoneService(this);
    // 폰 갱신 스케줄러 (PH2) — 정기/세션 중 랜덤 트리거 틱.
    this.phone.startScheduler();
    this.lorebookPlus = new LorebookPlusService(this);
    this.lorebookGen = new LorebookGenService(this);
    this.pro = new ProService(this);
    this.variables = new VariablesService(this);
    this.settingsPanels = new SettingsPanelRegistry(() =>
      this.store.trigger("settings-panels-changed")
    );
    this.extensions = new StellaExtensionRegistry(this);
    // 내장 확장 등록 — 켜져 있는 것만 꽂는다(설정 '확장' 탭에서 끈 것은 제외).
    // 외부 플러그인도 같은 API 로 꽂는다.
    this.applyExtensions();
    this.addSettingTab(new StellaSettingTab(this.app, this));

    // 4. View 등록 (plugin 인스턴스 주입 — view 가 store/ai 접근)
    this.sessionViewApiClosed = false;
    this.register(() => {
      this.sessionViewApiClosed = true;
      [...this.sessionViewConnections].forEach(connection => connection.dispose());
    });
    this.registerSessionPresentation({ id: "stella:novel", viewType: VIEW_TYPE_SESSION, interactionModes: ["novel", "textgame"] });
    this.registerSessionPresentation({ id: "stella:chat", viewType: VIEW_TYPE_CHAT_SESSION, interactionModes: ["chat"] });
    this.registerSessionPresentation({ id: "stella:pro", viewType: VIEW_TYPE_PRO_SESSION, interactionModes: ["novel", "textgame"], requiresPro: true });
    this.registerView(
      VIEW_TYPE_SIDEBAR,
      (leaf: WorkspaceLeaf) => new SidebarView(leaf, this)
    );
    this.registerView(
      VIEW_TYPE_SESSION,
      (leaf: WorkspaceLeaf) => new SessionView(leaf, this)
    );
    this.registerView(
      VIEW_TYPE_CHAT_SESSION,
      (leaf: WorkspaceLeaf) => new ChatSessionView(leaf, this)
    );
    // PRO 뷰 타입은 상시 등록(레이아웃 복원 대비) — 라우팅은 pro.activate() 후에만 온다.
    this.registerView(
      VIEW_TYPE_PRO_SESSION,
      (leaf: WorkspaceLeaf) => new ProSessionView(leaf, this)
    );
    this.registerView(
      VIEW_TYPE_PRO_FOCUS,
      (leaf: WorkspaceLeaf) => new ProFocusView(leaf, this)
    );
    this.registerView(
      VIEW_TYPE_DASHBOARD,
      (leaf: WorkspaceLeaf) => new DashboardView(leaf, this)
    );
    this.registerView(
      VIEW_TYPE_DETAIL,
      (leaf: WorkspaceLeaf) => new DetailView(leaf, this)
    );
    this.registerView(
      VIEW_TYPE_ILLUSTRATION_OUTPUT,
      (leaf: WorkspaceLeaf) => new IllustrationOutputView(leaf, this)
    );

    // 5. 명령 — 전역(어디서나) 열기 커맨드
    this.addCommand({
      id: "open-stella-dashboard",
      name: "대시보드(로비) 열기",
      callback: () => void this.openStellaPanel(),
    });
    this.addCommand({
      id: "open-stella-sidebar",
      name: "시나리오 목록(사이드바) 열기",
      callback: () => void this.revealSidebar(),
    });
    this.addCommand({
      id: "open-stella-detail-pane",
      name: "우측 상세 패널 열기",
      callback: () => void this.revealDetail(),
    });
    this.addCommand({
      id: "open-stella-illustration-output",
      name: "삽화 출력 창 열기",
      callback: () => void this.revealIllustrationOutput(),
    });
    this.addCommand({
      id: "open-stella-phone",
      name: "스텔라 폰 열기",
      // 폰 확장을 끄면 명령도 사라진다(완전 비활성화).
      checkCallback: (checking: boolean) => {
        if (!this.isExtensionEnabled("stella:phone")) return false;
        if (!checking) void this.openStellaPhone();
        return true;
      },
    });
    // 스텔라튜브 방송 토글 (v2 §7.2) — 켜짐↔꺼짐 커맨드 1개. 대상 = 현재 세션.
    this.addCommand({
      id: "toggle-stellatube-stream",
      name: "스텔라튜브 방송 토글",
      checkCallback: (checking: boolean) => {
        if (!this.isExtensionEnabled("stella:phone")) return false;
        const sessionFile = this.getActiveOrLastSessionFile();
        if (!sessionFile) return false;
        if (!checking) {
          void (async () => {
            const result = await this.phone.toggleStream(sessionFile);
            if (!result.ok) new Notice(`방송 실패: ${result.error}`);
            else {
              new Notice(
                result.live
                  ? "🔴 스텔라튜브 방송 시작 — 이 세션의 장면이 생중계됩니다."
                  : "방송 종료 — 스텔라튜브에 다시보기가 남았습니다."
              );
            }
          })();
        }
        return true;
      },
    });
    // 최근에 하던 세션으로 바로 복귀 (로비를 거치지 않는 단축키).
    this.addCommand({
      id: "resume-last-session",
      name: "최근 세션 이어하기",
      checkCallback: (checking: boolean) => {
        const sessionFile = this.getActiveOrLastSessionFile();
        if (!sessionFile) return false;
        if (!checking) void this.openStellaSession(sessionFile);
        return true;
      },
    });

    // 세션 진행 중 자주 쓰는 액션 — 하단 툴바/뷰어 바 버튼과 같은 동작을
    // 커맨드/단축키로도 노출. (활성 세션창이 있을 때만 동작.)
    this.registerSessionCommands();

    // 세션 파일 단위 액션 — 소설/챗 공통. 활성(또는 마지막) 세션에 대해 동작하며,
    // 챗/그룹 전용 항목은 실행 시점에 검증해 안내한다. (툴바 액션과 달리 세션창
    // 클래스에 매이지 않아 챗 세션에서도 동작한다.)
    this.registerSessionFileCommands();

    // 업데이트 뒤 옵시디언 도크에 남은 스텔라 유령/중복 탭을 즉시 정리.
    this.addCommand({
      id: "cleanup-stella-ghost-tabs",
      name: "유령 탭 정리",
      callback: () => this.reconcileStellaLeaves(),
    });
    // 선채팅 수동 트리거 — 스케줄러(예약 발화)와 별개로 "지금 한 통" 받는 정식 경로.
    this.addCommand({
      id: "proactive-chat-once",
      name: "지금 선채팅 받기",
      callback: async () => {
        const sessionFile = this.getActiveOrLastSessionFile();
        if (!sessionFile) {
          new Notice("최근 세션이 없습니다.");
          return;
        }
        const result = await this.proactive.send(sessionFile);
        if (!result.ok && !result.cancelled) new Notice(`선채팅 실패: ${result.error}`);
      },
    });

    // 6. 리본 아이콘 — 실행용 아이콘 하나만 둔다(나머지 진입은 전부 커맨드).
    // 업데이트/핫리로드로 이전 버전 리본이 쌓이지 않게 먼저 전부 제거하고 다시 단다.
    this.removeStaleRibbonIcons();
    this.addRibbonIcon("sparkles", "GGAI Stella", () => {
      void this.revealSidebar();
    });

    // 7. 최초 레이아웃 준비 시 좌우 뷰 + Default 프롬프트 세트 보장
    this.app.workspace.onLayoutReady(() => {
      // 탐색기/디테일 싱글턴 정리 + 삽화 출력·옛 편집기 유령 탭 정리.
      this.reconcileStellaLeaves();
      // 지연 로드된 유령 탭은 레이아웃 준비 직후엔 아직 안 나타날 수 있어 한 번 더.
      this.registerInterval(
        window.setTimeout(() => this.reconcileStellaLeaves(), 1200)
      );
      void this.ensureDefaultPromptPreset();
      void this.ensureDefaultIllustrationRegex();
      // 스텔라 네트워크 서버 분리 (v3.1) — 소속 도장이 없던 옛 글·계정을 현재
      // 서버로 1회 이관한다(안 하면 쌓아둔 피드가 어느 서버에도 안 보인다).
      void this.phone
        .migrateSnsServers()
        .catch((err) =>
          console.warn("[GGAI Stella] 네트워크 서버 이관 실패:", err)
        );
      this.updateStellaPanelActiveClass(this.app.workspace.activeLeaf);
      if (isFreshInstall) {
        void this.savePluginData({ installOnboardingShown: true });
        // 처음 설치: 좌측 사이드바·우측 디테일뷰·대시보드를 모두 펼쳐서 보여준다.
        // (reconcileStellaLeaves 는 active:false 로 꽂아만 두므로 접힌 사이드바가
        //  안 펼쳐져 디테일뷰 존재를 모르는 사용자가 있었다 — 첫 실행만 명시 reveal.)
        void (async () => {
          await this.revealSidebar();
          await this.revealDetail();
          await this.openStellaPanel();
        })();
      } else if (this.data.installOnboardingShown !== true) {
        void this.savePluginData({ installOnboardingShown: true });
      }
      // "옵시디언 시작 시" 자동 실행 QR — 복원된 세션창이 자리를 잡은 뒤에 돈다.
      // (레이아웃 준비 직후엔 지연 로딩 탭이 아직 실체가 없어 세션창을 못 찾는다.)
      this.registerInterval(
        window.setTimeout(() => {
          void runAutoQuickRepliesEverywhere(this.app.workspace, "executeOnStartup");
        }, 1500)
      );
      // 의존 플러그인(개인 PRO 등)에 "엔진 로드 완료" 신호 — BRAT/hot-reload 로
      // 엔진만 리로드되면 새 인스턴스가 휴면으로 시작하고 옛 인스턴스의 설정 패널·
      // 라우팅이 통째로 사라진다. window 이벤트는 의존 플러그인의 리스너가 살아남아
      // 새 엔진에 다시 배선(pro.activate 등)할 수 있게 하는 재활성화 핸드셰이크다.
      // onLayoutReady 는 리로드 시 이미 레이아웃이 준비돼 있어 즉시 실행되므로 신호도 즉시 나간다.
      window.dispatchEvent(new CustomEvent("ggai-stella-engine-ready"));
    });

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (isSessionHostView(leaf?.view)) {
          this.rememberActiveSessionFile(leaf.view.getSessionFile());
        }
        // 여러 Stella 패널(로비)이 열려 있을 때, 지금 보고 있는 그 패널을
        // "현재 패널"로 삼는다 → 그 안에서 세션/편집기를 열면 같은 탭에서 열린다.
        if (leaf && this.isMarkedStellaPanelLeaf(leaf)) {
          this.stellaPanelLeaf = leaf;
        }
        this.updateStellaPanelActiveClass(leaf ?? null);
      })
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.updateStellaPanelActiveClass(this.app.workspace.activeLeaf);
      })
    );
    this.registerEvent(
      this.store.on("session-deleted", (file: string) => {
        const patch: Partial<StellaPluginData> = {};
        if (this.data.lastActiveSessionFile === file) {
          patch.lastActiveSessionFile = null;
        }
        if (this.data.sessionAnchor?.[file] !== undefined) {
          const map = { ...this.data.sessionAnchor };
          delete map[file];
          patch.sessionAnchor = map;
        }
        if (this.data.sessionUnread?.[file] !== undefined) {
          const map = { ...this.data.sessionUnread };
          delete map[file];
          patch.sessionUnread = map;
        }
        if (this.data.proactiveSchedule?.[file] !== undefined) {
          const map = { ...this.data.proactiveSchedule };
          delete map[file];
          patch.proactiveSchedule = map;
        }
        // SNS 북마크 키는 `<리스트id>|<세션파일>` (서버별) — 옛 키(파일만)도 함께 정리.
        if (this.data.snsProgress) {
          const map = { ...this.data.snsProgress };
          let removed = false;
          for (const key of Object.keys(map)) {
            if (key === file || key.endsWith(`|${file}`)) {
              delete map[key];
              removed = true;
            }
          }
          if (removed) patch.snsProgress = map;
        }
        if (Object.keys(patch).length > 0) void this.savePluginData(patch);
      })
    );
    this.registerEvent(
      this.store.on("session-renamed", (oldFile: string, newFile: string) => {
        for (const leaf of getSessionHostLeaves(this.app.workspace)) {
          if (isSessionHostView(leaf.view)) leaf.view.retargetSessionFile?.(oldFile, newFile);
        }
        if (this.data.lastActiveSessionFile === oldFile) this.rememberActiveSessionFile(newFile);
        const patch: Partial<StellaPluginData> = {};
        const prevAnchor = this.data.sessionAnchor?.[oldFile];
        if (prevAnchor !== undefined) {
          const map = { ...this.data.sessionAnchor };
          delete map[oldFile];
          map[newFile] = prevAnchor;
          patch.sessionAnchor = map;
        }
        const prevUnread = this.data.sessionUnread?.[oldFile];
        if (prevUnread !== undefined) {
          const map = { ...this.data.sessionUnread };
          delete map[oldFile];
          map[newFile] = prevUnread;
          patch.sessionUnread = map;
        }
        const prevSchedule = this.data.proactiveSchedule?.[oldFile];
        if (prevSchedule !== undefined) {
          const map = { ...this.data.proactiveSchedule };
          delete map[oldFile];
          map[newFile] = prevSchedule;
          patch.proactiveSchedule = map;
        }
        // SNS 북마크는 서버마다 하나씩 있으므로 해당 세션의 키를 전부 옮긴다.
        if (this.data.snsProgress) {
          const map = { ...this.data.snsProgress };
          let moved = false;
          for (const [key, nodeId] of Object.entries(map)) {
            if (key === oldFile) {
              delete map[key];
              map[newFile] = nodeId;
              moved = true;
            } else if (key.endsWith(`|${oldFile}`)) {
              delete map[key];
              map[`${key.slice(0, -oldFile.length)}${newFile}`] = nodeId;
              moved = true;
            }
          }
          if (moved) patch.snsProgress = map;
        }
        if (Object.keys(patch).length > 0) void this.savePluginData(patch);
      })
    );
    // 안 읽음은 "그 세션을 보는 순간" 지워진다. 같은 세션 탭을 켜둔 채 창만 벗어났다
    // 돌아오는 경우 active-leaf-change 가 안 터지므로 창 포커스 복귀에서도 확인한다.
    this.registerDomEvent(window, "focus", () => {
      const view = this.app.workspace.activeLeaf?.view;
      if (isSessionHostView(view)) {
        const f = view.getSessionFile();
        if (f) {
          void this.clearSessionUnread(f);
          void this.proactive?.noteSessionSeen(f);
        }
      }
    });
  }

  /**
   * 기본 프롬프트 세트 2개(Default / Default (NovelAI)) 보장.
   *  - PROMPTS/ 가 비어있으면 둘 다 생성하고, 활성 세트 미지정이면 NovelAI 를 기본 활성으로.
   *  - 이미 세트가 있는 vault 에는 NovelAI 세트가 없으면 **한 번만** 추가한다
   *    (novelaiDefaultSeeded 플래그 — 사용자가 지우면 다시 만들지 않는다).
   * 동시 호출이 와도 같은 결과를 만들도록 한 promise 로 직렬화.
   */
  private defaultEnsuringPromise: Promise<void> | null = null;
  async ensureDefaultPromptPreset(): Promise<void> {
    if (this.defaultEnsuringPromise) return this.defaultEnsuringPromise;
    this.defaultEnsuringPromise = (async () => {
      try {
        const list = await this.store.getPromptPresets();
        if (list.length === 0) {
          await this.store.createPromptPreset(
            DEFAULT_PRESET_NAME,
            buildDefaultPromptPreset(DEFAULT_PRESET_NAME)
          );
          const novel = await this.store.createPromptPreset(
            NOVELAI_PRESET_NAME,
            buildNovelAIDefaultPromptPreset(NOVELAI_PRESET_NAME)
          );
          if (!this.data.current?.promptSetId) {
            await this.patchActiveSettings(
              { promptSetId: novel.preset.meta.id },
              null
            );
          }
          await this.savePluginData({ novelaiDefaultSeeded: true });
          console.debug("[GGAI Stella] 기본 프롬프트 세트 2개 자동 생성");
          return;
        }
        // 기존 vault 마이그레이션: NovelAI 기본 세트 1회 시드.
        if (
          !this.data.novelaiDefaultSeeded &&
          !list.some((p) => p.preset.meta.name === NOVELAI_PRESET_NAME)
        ) {
          await this.store.createPromptPreset(
            NOVELAI_PRESET_NAME,
            buildNovelAIDefaultPromptPreset(NOVELAI_PRESET_NAME)
          );
          console.debug("[GGAI Stella] Default (NovelAI) 프롬프트 세트 시드");
        }
        if (!this.data.novelaiDefaultSeeded) {
          await this.savePluginData({ novelaiDefaultSeeded: true });
        }
      } catch (err) {
        console.warn("[GGAI Stella] 기본 프롬프트 세트 생성 실패:", err);
      } finally {
        this.defaultEnsuringPromise = null;
      }
    })();
    return this.defaultEnsuringPromise;
  }

  /**
   * 삽화 프롬프트 후가공 기본 정규식(sceneInfo 접두 제거)을 최초 1회 시드한다.
   * 사용자가 끄거나 지우면 다시 만들지 않는다(illustrationRegexSeeded 플래그).
   */
  async ensureDefaultIllustrationRegex(): Promise<void> {
    if (this.data.illustrationRegexSeeded) return;
    try {
      const existing = this.data.extensionRegex?.illustration ?? [];
      const already = existing.some((s) => s.id === DEFAULT_ILLUSTRATION_REGEX_ID);
      await this.savePluginData({
        extensionRegex: {
          ...this.data.extensionRegex,
          illustration: already
            ? existing
            : [buildDefaultIllustrationRegexScript(), ...existing],
        },
        illustrationRegexSeeded: true,
      });
    } catch (err) {
      console.warn("[GGAI Stella] 삽화 프롬프트 후가공 기본 정규식 시드 실패:", err);
    }
  }

  /**
   * 모델 종류(chat/text)에 맞춰 "NAI 형식으로 보내기"를 자동 토글한다.
   * 텍스트 컴플리션 모델이면 켜고(역할 토큰으로 감싸기), 채팅 모델이면 끈다.
   * 프롬프트 세트 자체는 건드리지 않는다.
   */
  async setNaiFormatForModel(
    kind: "chat" | "text",
    sessionFile: string | null
  ): Promise<void> {
    try {
      await this.patchActiveSettings(
        { naiFormat: MODEL_KIND_DEFAULTS[kind].naiFormat },
        sessionFile
      );
    } catch (err) {
      console.warn("[GGAI Stella] NAI 형식 자동 토글 실패:", err);
    }
  }

  /** PluginData 부분 갱신 + 영속화. */
  async savePluginData(patch: Partial<StellaPluginData>): Promise<void> {
    Object.assign(this.data, patch);
    await this.saveData(this.data);
  }

  /** 모바일 세션 조작 패널 하단 여백(px)을 CSS 변수로 반영 (styles.css 가 body.is-mobile 에서만 사용). */
  applyToolbarBottomGap(): void {
    const gap = this.data.settings?.toolbarBottomGap ?? 0;
    document.body.style.setProperty("--ggai-toolbar-bottom-gap", `${gap}px`);
  }

  /**
   * 모바일 홈버튼 바(시스템 내비게이션) 높이를 --ggai-home-inset 에 고정한다.
   *
   * 왜 필요한가: 이 기기의 안드로이드 옵시디언은 웹 표준 env(safe-area-inset-bottom) 을
   * 0 으로 두고, 자체 주입 변수 --safe-area-inset-bottom 에만 값을 넣는다. 그런데 그 변수는
   * 소프트키보드가 뜨면 키보드 높이까지 커져(그대로 쓰면 툴바가 이중으로 뜸), 안 쓰면(env 만)
   * 홈버튼 바 여백이 아예 없어 툴바가 홈 바 뒤로 숨는다.
   *
   * 해법: 키보드가 없는 순간에만 --safe-area-inset-bottom 을 읽어(=순수 홈바 높이)
   * --ggai-home-inset 으로 고정하고, 키보드가 떠 있는 동안엔 갱신하지 않는다. 키보드
   * 판정은 visualViewport 축소로 한다(레이아웃을 통째로 줄이는 기기·덮는 기기 모두 커버).
   */
  private installHomeBarInsetTracker(): void {
    if (!Platform.isMobile) return;
    const sample = () => {
      const raw = getComputedStyle(document.body)
        .getPropertyValue("--safe-area-inset-bottom")
        .trim();
      const px = parseFloat(raw);
      if (Number.isFinite(px) && px >= 0) {
        document.body.style.setProperty("--ggai-home-inset", `${px}px`);
      }
    };
    // 시작 직후 몇 차례 재시도 — 옵시디언이 변수를 늦게 채우는 경우 대비.
    for (const delay of [0, 300, 1000, 2500]) window.setTimeout(sample, delay);

    const vv = window.visualViewport;
    if (!vv) return;
    let baseW = vv.width;
    let baseH = vv.height;
    const update = () => {
      if (vv.width !== baseW) {
        baseW = vv.width;
        baseH = vv.height;
      } else {
        baseH = Math.max(baseH, vv.height);
      }
      const keyboardOpen = baseH - vv.height > 100;
      // 키보드가 없을 때(=변수에 홈바 값만 있을 때)만 다시 측정해 고정.
      if (!keyboardOpen) sample();
    };
    vv.addEventListener("resize", update);
    this.register(() => vv.removeEventListener("resize", update));
  }

  /** 세션별 마지막 읽던 노드 앵커 조회 (없으면 null). */
  getSessionAnchor(sessionFile: string): SessionScrollAnchor | null {
    return this.data.sessionAnchor?.[sessionFile] ?? null;
  }

  /** 세션별 읽던 노드 앵커 기록 + 영속화. null 이면 항목 제거 (기본값으로 회귀). */
  async setSessionAnchor(
    sessionFile: string,
    anchor: SessionScrollAnchor | null
  ): Promise<void> {
    const map = { ...(this.data.sessionAnchor ?? {}) };
    if (anchor) map[sessionFile] = anchor;
    else delete map[sessionFile];
    await this.savePluginData({ sessionAnchor: map });
  }

  /** 세션별 안 읽음 상태 조회 (없으면 null). */
  getSessionUnread(sessionFile: string): SessionUnread | null {
    return this.data.sessionUnread?.[sessionFile] ?? null;
  }

  /** 안 읽은 AI 응답 1건 누적 + 영속화. 뱃지 갱신용 store 이벤트 발행. */
  async markSessionUnread(sessionFile: string, preview?: string): Promise<void> {
    const map = { ...(this.data.sessionUnread ?? {}) };
    const prev = map[sessionFile];
    map[sessionFile] = {
      count: (prev?.count ?? 0) + 1,
      lastAt: Date.now(),
      preview: preview || prev?.preview,
    };
    await this.savePluginData({ sessionUnread: map });
    this.store.trigger("session-unread-changed", sessionFile);
  }

  /** 세션 안 읽음 해제 (읽은 것으로 처리). 상태가 없으면 아무것도 안 함. */
  async clearSessionUnread(sessionFile: string): Promise<void> {
    if (this.data.sessionUnread?.[sessionFile] === undefined) return;
    const map = { ...this.data.sessionUnread };
    delete map[sessionFile];
    await this.savePluginData({ sessionUnread: map });
    this.store.trigger("session-unread-changed", sessionFile);
  }

  /** 세션창 본문 보기 스타일 조회 (기본값 병합 + 범위 clamp). */
  getViewStyle(): SessionViewStyle {
    return clampSessionViewStyle(this.data.viewStyle);
  }

  /** 세션창 본문 보기 스타일 부분 갱신 + 영속화. clamp 된 최종값을 돌려준다. */
  async saveViewStyle(patch: Partial<SessionViewStyle>): Promise<SessionViewStyle> {
    const next = clampSessionViewStyle({ ...this.data.viewStyle, ...patch });
    await this.savePluginData({ viewStyle: next });
    return next;
  }

  /**
   * 활성 설정 (modelProfileId / params / promptSetId) 을 결정.
   *  - 세션 있음 → 세션 메타에서 직접.
   *  - 세션 없음 → PluginData.current 에서.
   */
  async resolveActiveSettings(sessionFile: string | null): Promise<ActiveSettings> {
    if (sessionFile) {
      const session = await this.store.getSession(sessionFile);
      if (session) {
        const resolved: ActiveSettings = {};
        for (const key of ACTIVE_SETTINGS_KEYS) {
          (resolved as Record<string, unknown>)[key] = copyActiveSettingValue(
            (session.meta as unknown as Record<string, unknown>)[key]);
        }
        return resolved;
      }
    }
    return this.data.current ?? {};
  }

  /**
   * 활성 설정 부분 갱신 (값이 undefined 면 그 키는 건드리지 않음).
   * 세션 있으면 세션 메타에, 없으면 PluginData.current 에 박는다.
   * 값이 실제로 바뀔 때만 저장·방송한다 (no-op 저장이 전 뷰 재렌더를 유발하던 문제).
   * opts.origin 은 발신 뷰 토큰 — session-changed 에 실려 자기 에코 구분에 쓰인다.
   */
  async patchActiveSettings(
    patch: Partial<ActiveSettings>,
    sessionFile: string | null,
    opts?: { origin?: string }
  ): Promise<void> {
    if (sessionFile) {
      const session = await this.store.getSession(sessionFile);
      if (!session) return;
      if (activeSettingsPatchChanges(session.meta, patch)) {
        this.store.patchSessionActiveSettings(session, patch);
        await this.store.saveSession(sessionFile, session, {
          kinds: ["settings"],
          origin: opts?.origin,
        });
      }
    }
    if (activeSettingsPatchChanges(this.data.current ?? {}, patch)) {
      const current = { ...(this.data.current ?? {}) };
      applyActiveSettingsPatch(current, patch);
      await this.savePluginData({ current });
    }
  }

  /**
   * 확장 탭에 설정 패널을 등록한다 (내장/외부 플러그인 공용 진입점).
   * 반환된 함수를 호출하면 해제된다. 자세한 규약은 `확장 패널 스펙.md` 참고.
   */
  registerSettingsPanel(panel: SettingsPanel): () => void {
    return this.settingsPanels.register(panel);
  }

  /**
   * 설정 '확장' 탭에 노출되는 기본 제공 확장 목록. 각 항목을 끄면 그 확장의
   * 자동 동작·설정 패널·세션창 버튼/트레이가 전부 사라진다(완전 비활성화).
   * 순서 = 목록 표시 순서.
   */
  readonly builtinExtensions: ReadonlyArray<{
    id: string;
    name: string;
    desc: string;
  }> = [
    {
      id: "stella:translation",
      name: "번역",
      desc: "AI 응답을 번역해 보여줍니다. 끄면 세션창의 번역 버튼·자동 번역·번역 설정이 모두 사라집니다.",
    },
    {
      id: "stella:illustration",
      name: "삽화",
      desc: "장면을 이미지로 그립니다. 끄면 삽화·갤러리 버튼과 자동 삽화, 삽화 설정이 사라집니다(이미 생성된 이미지는 남습니다).",
    },
    {
      id: "stella:summary",
      name: "자동 요약",
      desc: "길어진 세션을 자동으로 요약해 문맥에 넣습니다. 끄면 자동 요약과 요약 설정이 사라집니다.",
    },
    {
      id: "stella:notification",
      name: "응답 알림",
      desc: "보고 있지 않은 세션에 응답이 도착하면 소리·진동·푸시로 알립니다. 끄면 알림과 관련 설정이 사라집니다.",
    },
    {
      id: "stella:phone",
      name: "스텔라 폰",
      desc: "캐릭터와 문자·SNS를 주고받는 폰 기능입니다. 끄면 폰 열기 명령·세션 트레이의 폰·문자 기억 주입·폰 설정이 사라집니다.",
    },
    {
      id: "stella:lorebook-gen",
      name: "로어북 자동 생성",
      desc: "진행하며 새로 나온 설정을 로어북에 자동으로 기록합니다. 끄면 자동 생성이 멈춥니다.",
    },
    {
      id: "stella:regex",
      name: "정규식 후처리",
      desc: "전송 직전 본문을 정규식으로 치환합니다. 끄면 치환이 멈추고 정규식 설정이 사라집니다.",
    },
    {
      id: "stella:lorebook-plus",
      name: "로어북 확장 매칭",
      desc: "AI가 상황에 맞는 로어북 항목을 골라 넣습니다. 끄면 AI 매칭이 멈추고 로어북 확장 설정이 사라집니다.",
    },
    {
      id: "stella:variables",
      name: "변수",
      desc: "게임형 카드가 기억하는 값(애정도·소지금·시스템 토글)을 관리합니다. 끄면 변수 설정이 사라지고 가지별 되돌리기도 멈춥니다.",
    },
    {
      id: "stella:lorebook-template",
      name: "로어북 조건",
      desc: "값에 따라 로어북 항목의 일부만 프롬프트에 넣습니다(성장 단계별 설명, 시스템 on/off 등). 끄면 항목 내용이 조건 없이 통째로 들어갑니다.",
    },
    {
      id: "stella:repetition",
      name: "반복 표현",
      desc: "최근 진행분에서 AI가 되풀이한 표현을 세어 다음 생성 때 피하라고 알려줍니다(AI를 따로 부르지 않습니다). 끄면 알림과 반복 표현 설정이 사라집니다.",
    },
    {
      id: "stella:card-display",
      name: "카드 화면 표시",
      desc: "카드가 낸 상태창·표를 채팅 말풍선에 화면으로 그립니다(스크립트는 실행하지 않습니다). 캐릭터 이미지 에셋은 별도 기능에서 켭니다.",
    },
    {
      id: "stella:character-assets",
      name: "캐릭터 에셋",
      desc: "실리태번 캐릭터 에셋 ZIP을 시나리오에 가져오고 {{img::파일명}} 태그를 채팅에 표시합니다. 켜면 대시보드 시나리오 상세에 에셋 임포트가 나타납니다.",
    },
    {
      id: "stella:helper-runtime",
      name: "Helper 실행 화면",
      desc: "채팅의 HTML 코드블록을 격리된 화면에서 실행하고 triggerSlash로 QR 명령을 연결합니다. JavaScript가 실행되며 전체 Tavern Helper API 호환은 아직 아닙니다.",
    },
  ];

  /** 확장이 켜져 있는지. 캐릭터 에셋은 명시적으로 사용 체크한 경우에만 켜진다. */
  isExtensionEnabled(id: string): boolean {
    if (id === "stella:character-assets" || id === "stella:helper-runtime") {
      return this.data.extensionsEnabled?.[id] === true;
    }
    return this.data.extensionsEnabled?.[id] !== false;
  }

  /**
   * 확장 켜기/끄기 — 값을 저장하고 등록 상태를 즉시 재조정한 뒤,
   * 열려 있는 세션창/디테일 뷰가 관련 UI 를 갱신하도록 신호를 보낸다.
   */
  async setExtensionEnabled(id: string, enabled: boolean): Promise<void> {
    const map = { ...(this.data.extensionsEnabled ?? {}) };
    const defaultEnabled = id !== "stella:character-assets" && id !== "stella:helper-runtime";
    if (enabled === defaultEnabled) delete map[id];
    else map[id] = enabled;
    await this.savePluginData({ extensionsEnabled: map });
    this.applyExtensions();
    this.store.trigger("extensions-changed", id);
  }

  /**
   * 켜짐/꺼짐 상태에 맞춰 내장 확장을 등록/해제한다. onload 와 토글 시 호출.
   * 이미 원하는 상태면 아무것도 하지 않는다(중복 등록 방지).
   */
  applyExtensions(): void {
    this.syncExtensionResource(
      "stella:translation",
      this.isExtensionEnabled("stella:translation"),
      () => registerTranslationExtension(this)
    );
    this.syncExtensionResource(
      "stella:illustration",
      this.isExtensionEnabled("stella:illustration"),
      () => registerIllustrationExtension(this)
    );
    this.syncExtensionResource(
      "stella:summary",
      this.isExtensionEnabled("stella:summary"),
      () => registerSummaryExtension(this)
    );
    this.syncExtensionResource(
      "stella:notification",
      this.isExtensionEnabled("stella:notification"),
      () => registerNotificationExtension(this)
    );
    this.syncExtensionResource(
      "stella:phone",
      this.isExtensionEnabled("stella:phone"),
      () => registerPhoneExtension(this)
    );
    this.syncExtensionResource(
      "stella:lorebook-gen",
      this.isExtensionEnabled("stella:lorebook-gen"),
      () => registerLorebookGenExtension(this)
    );
    // QR 자동 실행 — 버튼 편집기의 "자동 실행 시점" 이 실제로 도는 자리.
    this.syncExtensionResource(
      "stella:quick-reply",
      this.isExtensionEnabled("stella:quick-reply"),
      () => registerQuickReplyExtension(this)
    );
    // 정규식 치환 설정 — 치환 자체는 planSessionRequest 가 isExtensionEnabled 로 게이트.
    this.syncExtensionResource(
      "stella:regex",
      this.isExtensionEnabled("stella:regex"),
      () => this.registerSettingsPanel(createRegexSettingsPanel())
    );
    // 로어북 확장 패널은 AI 매칭 + 자동 생성 설정을 함께 담는다 — 둘 중 하나라도
    // 켜져 있으면 설정에 접근할 수 있게 보여준다. AI 매칭 동작은 planSessionRequest 게이트.
    this.syncExtensionResource(
      "stella:lorebook-plus-panel",
      this.isExtensionEnabled("stella:lorebook-plus") ||
        this.isExtensionEnabled("stella:lorebook-gen"),
      () => this.registerSettingsPanel(createLorebookPlusSettingsPanel())
    );
    // 게임형 카드 변수 — 값 반영(가지 되짚기/전역)은 planSessionRequest 가 같은 id 로 게이트.
    this.syncExtensionResource(
      "stella:variables",
      this.isExtensionEnabled("stella:variables"),
      () => registerVariablesExtension(this)
    );
    // 반복 표현 — 끄면 컨텍스트 기여 자체가 사라진다(전송본 byte 동일).
    this.syncExtensionResource(
      REPETITION_EXTENSION_ID,
      this.isExtensionEnabled(REPETITION_EXTENSION_ID),
      () => registerRepetitionExtension(this)
    );
  }

  /** 리소스 하나를 원하는 켜짐 상태로 맞춘다(등록/해제는 상태가 실제로 바뀔 때만). */
  private syncExtensionResource(
    key: string,
    enabled: boolean,
    register: () => () => void
  ): void {
    const has = this.extensionResources.has(key);
    if (enabled && !has) {
      this.extensionResources.set(key, register());
    } else if (!enabled && has) {
      this.extensionResources.get(key)!();
      this.extensionResources.delete(key);
    }
  }

  /**
   * 프리셋의 묶음을 활성 설정에 통째 적용.
   * opts.silent 면 lastActivePresetId(=프리셋 그리드의 "선택됨" 표시)를 건드리지
   * 않는다 — 자동 순환처럼 사용자가 직접 고른 게 아닌 적용에 쓴다.
   */
  async applyPreset(
    preset: StellaPreset,
    sessionFile: string | null,
    opts?: { silent?: boolean }
  ): Promise<void> {
    const patch = presetToActiveSettings(preset);
    // 프리셋은 NAI 형식 여부를 안 들고 있으므로 모델 종류로 재유도 — 이전 모델의
    // 체크 상태가 그대로 남아 "텍스트인데 꺼짐/챗인데 켜짐"이 되는 것을 방지.
    // 별도 저장이 아니라 같은 patch 에 합쳐 저장·방송을 1회로 유지한다.
    if (preset.modelProfileId) {
      const profile = this.ai.getProfileById(preset.modelProfileId);
      if (profile) patch.naiFormat = MODEL_KIND_DEFAULTS[profile.kind].naiFormat;
    }
    await this.patchActiveSettings(patch, sessionFile);
    // 사용자가 직접 고른 설정 — 랜덤 순환이 켜져 있어도 다음 1회 생성은 이대로.
    this.notePresetRotationManualChoice();
    if (!opts?.silent) {
      await this.savePluginData({ lastActivePresetId: preset.id });
    }
  }

  /** 사용자가 프리셋/모델을 직접 고른 직후 — 다음 1회 생성은 순환을 건너뛴다. */
  private presetRotationSkipOnce = false;

  notePresetRotationManualChoice(): void {
    this.presetRotationSkipOnce = true;
  }

  /**
   * 사용자가 모델/프롬프트 세트/파라미터를 직접 바꿨다 — 프리셋 선택을 해제한다.
   * (UI 에 보이는 값은 그대로 두고 "이 프리셋 쓰는 중" 표시만 푼다. 롤백 없음.)
   * 순환이 켜져 있어도 다음 1회 생성은 이 선택 그대로 간다.
   */
  async noteManualSettingChange(): Promise<void> {
    this.notePresetRotationManualChoice();
    if (this.data.lastActivePresetId === undefined) return;
    await this.savePluginData({ lastActivePresetId: undefined });
    this.store.trigger("presets-changed");
  }

  /**
   * 프리셋 자동 순환 — 켜져 있으면 즐겨찾기한 프리셋 중 하나를 무작위로 골라(주사위
   * 굴리기) **그 프리셋 객체만 돌려준다**. 활성 설정/세션/PluginData/UI 에는 아무것도
   * 쓰지 않는다 — 호출자(세션창 생성)가 전송 1회용 오버라이드로만 쓴다
   * (presetToGenerationOverride → planSessionRequest.settingsOverride).
   * 사용자가 프리셋/모델을 직접 고른 직후 1회는 건너뛰어 그 선택 그대로 생성한다.
   */
  async pickRotationPreset(): Promise<StellaPreset | null> {
    if (!this.data.presetRotationEnabled) return null;
    if (this.presetRotationSkipOnce) {
      this.presetRotationSkipOnce = false;
      return null;
    }
    const items = await this.store.getPresets();
    const favs = items.filter((i) => i.preset.favorite);
    if (favs.length === 0) return null;
    return favs[Math.floor(Math.random() * favs.length)].preset;
  }

  // ─── R4e 이전 호환 (UI 가 R4e2 에서 새 헬퍼로 옮겨가면 제거) ────────

  /** @deprecated resolveActiveSettings 로 대체 예정. */
  async setActiveUserProfileFile(userFile: string): Promise<void> {
    await this.savePluginData({ activeUserProfileFile: userFile });
  }

  async resolveActiveUserProfile(): Promise<{ userFile: string; profile: StellaUserProfile }> {
    const configured = this.data.activeUserProfileFile;
    if (configured) {
      const profile = await this.store.getUserProfile(configured);
      if (profile) return { userFile: configured, profile };
    }

    const users = await this.store.getUsers();
    const fallback = users.find((u) => u.profile.id === "default") ?? users[0];
    if (fallback) {
      if (configured !== fallback.userFile) {
        void this.savePluginData({ activeUserProfileFile: fallback.userFile });
      }
      return { userFile: fallback.userFile, profile: fallback.profile };
    }

    const profile = await this.store.getDefaultUserProfile();
    const userFile = "GGAI/USERS/default.json";
    if (configured !== userFile) {
      void this.savePluginData({ activeUserProfileFile: userFile });
    }
    return { userFile, profile };
  }

  async resolveActivePromptPresetId(
    sessionFile: string | null
  ): Promise<string | undefined> {
    if (sessionFile) {
      const session = await this.store.getSession(sessionFile);
      if (session?.meta.promptPresetId) return session.meta.promptPresetId;
    }
    return this.data.lastActivePromptPresetId;
  }

  /** @deprecated applyPreset 로 대체 예정. */
  async setActivePromptPresetId(
    presetId: string,
    sessionFile: string | null
  ): Promise<void> {
    await this.savePluginData({ lastActivePromptPresetId: presetId });
    if (sessionFile) {
      const session = await this.store.getSession(sessionFile);
      if (session && session.meta.promptPresetId !== presetId) {
        this.store.patchSessionMetadata(session, { promptPresetId: presetId });
        await this.store.saveSession(sessionFile, session);
      }
    }
  }

  /**
   * 세션을 열 때 활성 페르소나를 결정한다.
   * 우선순위: (1) 세션이 기억하는 페르소나 → (2) 시나리오 전용 페르소나 → (3) 현재 활성 유지.
   * 세션 시작/열기 진입점(openSessionByPath)에서 호출한다.
   */
  async activateSessionPersona(sessionFile: string): Promise<void> {
    try {
      const session = await this.store.getSession(sessionFile);
      if (!session) return;

      // (1) 세션이 기억하는 페르소나 — 파일이 살아 있으면 그것으로.
      const remembered = session.meta.personaFile;
      if (remembered) {
        const profile = await this.store.getUserProfile(remembered);
        if (profile) {
          if (this.data.activeUserProfileFile !== remembered) {
            await this.setActiveUserProfileFile(remembered);
          }
          return;
        }
      }

      // (2) 시나리오 전용 페르소나.
      const scenarioId = session.meta.scenarioId;
      if (!scenarioId) return;
      const users = await this.store.getUsers();
      const match = users.find((u) => u.profile.scenarioIds?.includes(scenarioId));
      if (match && this.data.activeUserProfileFile !== match.userFile) {
        await this.setActiveUserProfileFile(match.userFile);
      }
      // (3) 매칭 없으면 현재 활성 유지 — 아무것도 하지 않는다.
    } catch (err) {
      console.warn("[GGAI Stella] 세션 페르소나 활성화 실패:", err);
    }
  }

  /**
   * 사용자가 페르소나를 명시적으로 선택(사이드바/대시보드/홈) — 활성으로 지정하고,
   * 세션 뷰가 열려 있으면 그 세션이 이 페르소나를 기억하게 한다(마지막 선택만 유지).
   */
  async selectActivePersona(userFile: string): Promise<void> {
    await this.setActiveUserProfileFile(userFile);
    const sessionFile = this.getOpenSessionFile();
    if (!sessionFile) return;
    try {
      const session = await this.store.getSession(sessionFile);
      if (!session) return;
      // 이력은 추가만 — 도중에 페르소나를 바꿔도 옛 페르소나의 폰에서 이 캐릭터가
      // 사라지지 않게 한다 (연락처 후보는 이력을 본다).
      const profile = await this.store.getUserProfile(userFile);
      const dirty = this.store.selectSessionPersona(session, userFile, profile?.id);
      if (dirty) await this.store.saveSession(sessionFile, session);
    } catch (err) {
      console.warn("[GGAI Stella] 세션 페르소나 기억 실패:", err);
    }
  }

  /** 지금 워크스페이스에 열려 있는 세션 뷰의 파일 — "세션 중"인지 판별용(없으면 null). */
  private getOpenSessionFile(): string | null {
    const active = this.app.workspace.activeLeaf;
    if (isSessionHostView(active?.view)) {
      const f = active.view.getSessionFile();
      if (f) return f;
    }
    for (const leaf of getSessionHostLeaves(this.app.workspace)) {
      if (isSessionHostView(leaf.view)) {
        const f = leaf.view.getSessionFile();
        if (f) return f;
      }
    }
    return null;
  }

  rememberActiveSessionFile(sessionFile: string | null): void {
    if (!sessionFile) return;
    // 세션이 활성화됐다 = 사용자가 보기 시작했다 → 안 읽음 해제 + 복귀 독촉 부재 시계 리셋.
    void this.clearSessionUnread(sessionFile);
    void this.proactive?.noteSessionSeen(sessionFile);
    if (this.data.lastActiveSessionFile === sessionFile) return;
    void this.savePluginData({ lastActiveSessionFile: sessionFile });
    // 같은 세션 뷰 leaf 안에서 세션을 바꾸면 active-leaf-change 가 안 터진다.
    // 활성 세션 변경의 단일 지점에서 이벤트를 발행해 DetailView 등이 실시간 반영하게 한다.
    this.store.trigger("active-session-changed", sessionFile);
  }

  /** 분기 조작은 모든 열린 편집을 보존한 뒤 실행한다. 단순 이동은 AI 변환을 하지 않는다. */
  async prepareSessionTreeChange(sessionFile: string) {
    if (isSessionGenerating(this.app.workspace, sessionFile)) {
      throw new Error("생성·변환 작업을 마친 뒤 분기를 변경해 주세요.");
    }
    await this.flushSessionEdits(sessionFile, { convert: false });
    await this.store.retrySessionWrites(sessionFile);
    const session = await this.store.getSession(sessionFile);
    if (isSessionGenerating(this.app.workspace, sessionFile)) {
      throw new Error("생성이 시작되어 분기 변경을 중단했습니다.");
    }
    return session;
  }

  /** 제목 변경 전에 초안을 보존한다. 이름 변경 자체는 열린 뷰를 다시 만들지 않는다. */
  private readonly sessionChanges = new Set<string>();

  isSessionChanging(file: string): boolean {
    return this.sessionChanges.has(file);
  }

  async renameSession(sessionFile: string, title: string) {
    if (this.sessionChanges.has(sessionFile)) {
      throw new Error("세션 제목을 변경하는 중입니다.");
    }
    await this.prepareSessionTreeChange(sessionFile);
    this.sessionChanges.add(sessionFile);
    try {
      return await this.store.renameSession(sessionFile, title);
    } finally {
      this.sessionChanges.delete(sessionFile);
    }
  }

  /**
   * 열려 있는 세션 뷰의 미저장 본문 편집을 store 에 커밋한다.
   * convert=false 는 분기 이동·제목 변경처럼 초안만 보존하고 AI 변환은 하지 않는 경로다.
   */
  /**
   * 열린 세션창의 미저장 편집을 확정한다. 기본은 **확정만** 하고 양방향 초고를 AI 로 변환하지 않는다 —
   * QR·선채팅·다음화처럼 사용자가 생성을 요청하지 않은 경로가 이 함수를 부른다(회귀 규칙: 시키지 않은
   * 순간에 AI 호출 금지). 사용자가 시작한 미리보기처럼 변환이 필요한 곳만 `{ convert: true }` 를 넘긴다.
   */
  async flushSessionEdits(sessionFile: string, opts?: { convert?: boolean }): Promise<void> {
    for (const leaf of getSessionHostLeaves(this.app.workspace)) {
      const view = leaf.view;
      if (isSessionHostView(view) && view.getSessionFile() === sessionFile) {
        await view.flushPendingEdits({ ...opts, convert: opts?.convert === true });
      }
    }
  }

  /**
   * 세션 본문을 **AI 에게 보낼 수 있는 형태**로 돌려준다 (외부 확장 공용 진입점).
   *
   * 확장이 가장 자주 필요로 하는 게 본문인데, 스텔라 본문은 노드 패치를 쌓아 만드는
   * 구조라 밖에서 재구성할 수 없다. 재구성하더라도 "AI에게 숨김" 구간이 딸려 들어간다.
   * 그래서 창구를 여기 하나 둔다 — 내부도 같은 함수(`util/ai-body-text.ts`)를 쓴다.
   *
   *  - 열려 있는 세션의 미저장 편집을 먼저 커밋하므로 방금 친 문단까지 반영된다.
   *  - `leafId` 를 주면 그 지점까지, 생략하면 현재 활성 지점까지.
   *  - `afterNodeId` 를 함께 주면 **그 노드 이후 새로 진행된 부분만**(요약·스캔용).
   *    지금 본문 기준이라 나중에 지우거나 고친 대목은 지워지고 고쳐진 채로 나온다.
   *
   * 세션을 못 읽으면 빈 문자열.
   */
  async getSessionBodyText(
    sessionFile: string,
    opts?: { leafId?: string; afterNodeId?: string }
  ): Promise<string> {
    await this.flushSessionEdits(sessionFile).catch(() => undefined);
    const session = await this.store.getSession(sessionFile).catch(() => null);
    if (!session) return "";
    const leafId = opts?.leafId ?? session.meta.activeLeafId;
    const hidden = await hiddenNodesOf(this.store, sessionFile);
    return opts?.afterNodeId !== undefined
      ? sendablePassage(session, leafId, opts.afterNodeId, leafId, hidden)
      : sendableText(session, leafId, hidden);
  }

  /**
   * 이미 열려 있는 세션 탭을 찾아 활성화(reveal)한다. 열려 있으면 true.
   * 알림 클릭 등에서 "보던 탭을 갈아치우지 않고" 대기 중인 탭으로 이동할 때 쓴다.
   */
  revealOpenSession(sessionFile: string): boolean {
    for (const leaf of getSessionHostLeaves(this.app.workspace)) {
      const view = leaf.view;
      if (isSessionHostView(view) && view.getSessionFile() === sessionFile) {
        this.app.workspace.revealLeaf(leaf);
        return true;
      }
    }
    return false;
  }

  /**
   * 열려 있는 세션 뷰를 해당 노드 위치로 스크롤한다 (분기는 바꾸지 않는다).
   * 세션이 열려 있지 않거나 그 노드가 활성 경로에 없으면 false.
   */
  scrollOpenSessionToNode(sessionFile: string, nodeId: string): boolean {
    for (const leaf of getSessionHostLeaves(this.app.workspace)) {
      const view = leaf.view;
      if (isSessionHostView(view) && view.getSessionFile() === sessionFile) {
        return view.scrollToNode(nodeId);
      }
    }
    return false;
  }

  getActiveOrLastSessionFile(): string | null {
    const active = this.app.workspace.activeLeaf;
    if (isSessionHostView(active?.view)) {
      const activeSession = active.view.getSessionFile();
      if (activeSession) return activeSession;
    }

    if (this.data.lastActiveSessionFile) return this.data.lastActiveSessionFile;

    for (const leaf of getSessionHostLeaves(this.app.workspace)) {
      if (isSessionHostView(leaf.view)) {
        const sessionFile = leaf.view.getSessionFile();
        if (sessionFile) return sessionFile;
      }
    }
    return null;
  }

  /** 지금 활성 탭이 소설 세션창이면 그 뷰 (세션 커맨드 checkCallback 대상). */
  private getActiveNovelSessionView(): SessionView | null {
    return this.app.workspace.getActiveViewOfType(SessionView);
  }

  /**
   * 세션 진행 액션을 옵시디언 커맨드로 등록한다. 각 커맨드는 활성 소설 세션창이
   * 있고 그 액션이 지금 가능할 때만 동작한다(checkCallback → 단축키 게이트).
   * 실제 동작은 SessionView.runSessionCommand — 하단 툴바/뷰어 바 버튼과 단일 소스.
   */
  private registerSessionCommands(): void {
    const cmds: Array<{ id: string; name: string; action: SessionViewCommand }> =
      [
        { id: "session-continue", name: "세션: 이어쓰기 / 생성 중단", action: "continue" },
        { id: "session-regenerate", name: "세션: 재생성", action: "regenerate" },
        {
          id: "session-toggle-translation",
          name: "세션: 원문 ↔ 번역 전환",
          action: "toggle-translation",
        },
        { id: "session-prev-branch", name: "세션: 이전 분기", action: "prev-branch" },
        { id: "session-next-branch", name: "세션: 다음 분기", action: "next-branch" },
        {
          id: "session-quicksave",
          name: "세션: 이 지점 저장(즐겨찾기)",
          action: "quicksave",
        },
        {
          id: "session-batch-translate",
          name: "세션: 번역 안 된 문단 모두 번역",
          action: "batch-translate",
        },
        {
          id: "session-illustrate",
          name: "세션: 현재 지점 삽화 생성",
          action: "illustrate",
        },
        { id: "session-open-gallery", name: "세션: 삽화 갤러리 열기", action: "gallery" },
        { id: "session-go-lobby", name: "세션: 나가기(로비로)", action: "lobby" },
        { id: "session-undo", name: "세션: 되돌리기 (Undo)", action: "undo" },
        { id: "session-redo", name: "세션: 다시 실행 (Redo)", action: "redo" },
        {
          id: "session-jump-end",
          name: "세션: 최신 지점으로 이동",
          action: "jump-end",
        },
        {
          id: "session-para-regen",
          name: "세션: 문단 재생성 (문단 고르기)",
          action: "para-regen",
        },
        {
          id: "session-auto-translate",
          name: "세션: 자동 번역 켜기/끄기",
          action: "auto-translate",
        },
        {
          id: "session-auto-illustrate",
          name: "세션: 자동 삽화 켜기/끄기",
          action: "auto-illustrate",
        },
        {
          id: "session-undo-translate",
          name: "세션: 방금 번역 되돌리기",
          action: "undo-translate",
        },
        {
          id: "session-view-style",
          name: "세션: 본문 글자·간격 조정 (읽기 화면)",
          action: "view-style",
        },
      ];
    for (const { id, name, action } of cmds) {
      this.addCommand({
        id,
        name,
        checkCallback: (checking: boolean) => {
          const view = this.getActiveNovelSessionView();
          if (!view || !view.sessionCommandAvailable(action)) return false;
          if (!checking) void view.runSessionCommand(action);
          return true;
        },
      });
    }
  }

  /** 세션 파일 + 로드된 세션으로 공용 SessionListItem 을 구성한다 (내보내기/복제용). */
  private async buildSessionListItem(
    sessionFile: string
  ): Promise<SessionListItem | null> {
    const session = await this.store.getSession(sessionFile);
    if (!session) return null;
    const folder = sessionFile.replace(/\/session\.json$/, "");
    return {
      folder,
      folderName: folder.split("/").pop() ?? folder,
      sessionFile,
      session,
    };
  }

  /**
   * 세션 파일 단위 커맨드 — 활성(또는 마지막) 세션에 대해 동작. 세션창 클래스에
   * 매이지 않아 소설/챗 세션 모두에서 쓸 수 있다. 챗/그룹 전용 항목은 실행 시점에
   * 세션 종류를 확인해 해당하지 않으면 안내만 한다.
   */
  private registerSessionFileCommands(): void {
    // 세션이 하나라도 있어야 실행 가능 — checkCallback 은 파일 존재만 동기 확인한다.
    const withSession = (
      id: string,
      name: string,
      run: (sessionFile: string) => void
    ): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking: boolean) => {
          const sessionFile = this.getActiveOrLastSessionFile();
          if (!sessionFile) return false;
          if (!checking) run(sessionFile);
          return true;
        },
      });
    };

    // 작가노트 빠른 입력 — 진행 중 다음 전개 지시를 작은 창으로 바로 적는다.
    withSession(
      "session-author-note",
      "세션: 작가노트 빠른 입력 (다음 전개 지시)",
      (f) => openAuthorNoteQuickInput(this, f)
    );

    // 다음화 만들기 — 지금 세션을 물려받은 새 화를 만든다.
    withSession("session-next-episode", "세션: 다음화 만들기", (f) =>
      new NextEpisodeModal(this.app, this, f).open()
    );

    // 제목 AI 생성.
    withSession("session-generate-title", "세션: 제목 AI 생성", (f) =>
      void (async () => {
        // 진행 안내는 Core 가 label + 모델명으로 띄운다 (CLAUDE.md 7).
        const r = await generateSessionTitleNow(this, f);
        new Notice(r.ok ? `제목 생성: ${r.title}` : `제목 생성 실패: ${r.error}`);
      })()
    );

    // 즐겨찾기 켜기/끄기.
    withSession("session-toggle-favorite", "세션: 즐겨찾기 켜기/끄기", (f) =>
      void this.store.toggleSessionFavorite(f).catch((err) => {
        new Notice(
          `즐겨찾기 저장 실패: ${err instanceof Error ? err.message : String(err)}`
        );
      })
    );

    // 읽기용 문서로 내보내기.
    withSession(
      "session-export-reading",
      "세션: 읽기용 문서로 내보내기",
      (f) =>
        void (async () => {
          const item = await this.buildSessionListItem(f);
          if (item) exportSessionReading(this, item);
        })()
    );

    // 세션 복제.
    withSession("session-copy", "세션: 세션 복제", (f) =>
      void (async () => {
        const item = await this.buildSessionListItem(f);
        if (item)
          await copySession(this, item, (nf) => openSessionByPath(this, nf));
      })()
    );

    // 선채팅 켜기/끄기 (챗 세션 전용 — 실행 시 확인).
    withSession("session-toggle-proactive", "세션: 선채팅 켜기/끄기 (챗)", (f) =>
      void (async () => {
        const item = await this.buildSessionListItem(f);
        if (!item) return;
        if (item.session.meta.mode !== "chat") {
          new Notice("선채팅은 챗 세션에서만 켤 수 있습니다.");
          return;
        }
        await toggleProactiveSetting(this, item, "enabled");
      })()
    );

    // 실시간 채팅 켜기/끄기 (챗 세션 전용).
    withSession(
      "session-toggle-realtime",
      "세션: 실시간 채팅 켜기/끄기 (챗)",
      (f) =>
        void (async () => {
          const item = await this.buildSessionListItem(f);
          if (!item) return;
          if (item.session.meta.mode !== "chat") {
            new Notice("실시간 채팅은 챗 세션에서만 켤 수 있습니다.");
            return;
          }
          await toggleProactiveSetting(this, item, "realtime");
        })()
    );

    // 그룹 채팅 관리 (그룹 세션 전용).
    withSession("session-group-manager", "세션: 그룹 채팅 관리", (f) =>
      void (async () => {
        const session = await this.store.getSession(f);
        if (!session?.meta.groupId) {
          new Notice("그룹 세션이 아닙니다.");
          return;
        }
        await openGroupMemberManager(this, f);
      })()
    );
  }

  /**
   * Stella 패널(로비/대시보드)을 **새 탭으로** 연다. 매번 새 로비를 띄워
   * 여러 개를 동시에 둘 수 있다 — 한쪽에서 세션을 진행하며 다른 쪽에서
   * 자료를 정리하는 멀티태스킹 지원. (세션창 안 홈 버튼은 그 세션 탭을
   * 제자리에서 로비로 되돌린다 — 그건 goToLobby 담당.)
   */
  async openStellaPanel(): Promise<void> {
    // 좌측 사이드바 "패널 열기"는 항상 홈에서 시작한다 — 마지막으로 보던 탭/상세가
    // 아니라 로비 첫 화면을 연다(세션/편집기에서 돌아오는 back 경로와 구분).
    await this.savePluginData({
      lastDashboardTab: "home",
      lastDashboardDetail: null,
      lastDashboardEditor: null,
    });
    const leaf = this.app.workspace.getLeaf("tab");
    this.stellaPanelLeaf = leaf;
    await leaf.setViewState({
      type: VIEW_TYPE_DASHBOARD,
      active: true,
      state: { stellaPanel: true },
    });
    this.app.workspace.revealLeaf(leaf);
  }

  async openStellaSession(
    sessionFile: string,
    opts?: { focusIllustrationNode?: string }
  ): Promise<void> {
    this.rememberActiveSessionFile(sessionFile);
    const viewType = await this.resolveSessionViewType(sessionFile);
    // 생성(스트리밍) 중인 세션 탭은 다른 세션으로 갈아끼우지 않는다 — 그 뷰의
    // generation 잠금/로딩 표시가 새로 연 세션 탭에 그대로 새어들고, 스트리밍
    // 텍스트/저장까지 꼬인다. 그런 탭은 건너뛰고 새 탭에 연다.
    const rawPanel = this.getStellaPanelLeaf();
    const panel =
      rawPanel && canRetargetSessionView(rawPanel.view, sessionFile)
        ? rawPanel
        : null;
    const leaf =
      panel ??
      this.findReusableSessionLeaf(sessionFile) ??
      this.app.workspace.getLeaf("tab");
    if (panel) this.stellaPanelLeaf = panel;
    await leaf.setViewState({
      type: viewType,
      active: true,
      state: {
        sessionFile,
        stellaPanel: panel != null,
        focusIllustrationNode: opts?.focusIllustrationNode,
      },
    });
    this.app.workspace.revealLeaf(leaf);
  }

  /**
   * 저장된 presentation 선택을 우선하고, 없거나 사용할 수 없으면 레거시 mode로 폴백.
   * 표시 선택은 생성 방식(meta.mode)을 수정하지 않는다.
   */
  private async resolveSessionViewType(sessionFile: string): Promise<string> {
    try {
      const session = await this.store.getSession(sessionFile);
      return this.getSessionPresentationType(session?.meta);
    } catch {
      // 읽기 실패 → 소설 뷰가 기존 에러 처리를 담당
    }
    return VIEW_TYPE_SESSION;
  }

  readonly sessionViewApiVersion = SESSION_VIEW_API_VERSION;

  /** Public SDK connection; disposal is also tied to engine unload. */
  async connectSessionView(file: string) {
    if (this.sessionViewApiClosed) throw new Error("세션 화면 API가 종료되었습니다.");
    const connection = await connectSessionView(this.store, file, () => this.sessionViewConnections.delete(connection));
    if (this.sessionViewApiClosed) { connection.dispose(); throw new Error("세션 화면 API가 종료되었습니다."); }
    this.sessionViewConnections.add(connection);
    return connection;
  }

  /** The owning extension registers its Obsidian view factory and implements SessionHostView. */
  registerSessionPresentation(definition: SessionPresentation): () => void {
    const dispose = this.sessionPresentations.register(definition);
    this.register(registerSessionHostViewType(definition.viewType));
    this.register(dispose);
    return dispose;
  }

  getSessionPresentationType(meta?: SessionMeta): string {
    return this.sessionPresentations.resolve(meta, this.pro.isActive()) ?? VIEW_TYPE_SESSION;
  }

  /**
   * 편집 페이지(페르소나 등)를 대시보드 내부 라우트로 연다.
   *  - 열려 있는 Stella 패널이 대시보드면 그 안에서 편집 라우트로 이동(뒤로가기 유지).
   *  - 패널이 세션 중이거나 없으면, 세션 보존을 위해 새 탭에 대시보드를 편집 라우트로 연다.
   */
  async openStellaEditor(kind: EditorKind, file: string): Promise<void> {
    const panel = this.getStellaPanelLeaf();
    if (
      panel &&
      panel.view instanceof DashboardView &&
      !isSessionHostView(panel.view)
    ) {
      this.stellaPanelLeaf = panel;
      panel.view.navigateToEditor(kind, file);
      this.app.workspace.revealLeaf(panel);
      return;
    }
    // 세션 중이거나 대시보드 패널이 없으면 새 탭에 대시보드를 편집 라우트로 시작.
    await this.savePluginData({ lastDashboardEditor: { kind, file } });
    const leaf = this.app.workspace.getLeaf("tab");
    this.stellaPanelLeaf = leaf;
    await leaf.setViewState({
      type: VIEW_TYPE_DASHBOARD,
      active: true,
      state: { stellaPanel: true },
    });
    this.app.workspace.revealLeaf(leaf);
  }

  /**
   * 대시보드를 특정 탭으로 연다 (우측 프롬프트 섹션 "새 탭에서 편집" 등).
   *  - 열려 있는 Stella 대시보드 패널이 있으면 그 안에서 탭 전환(세션 중이면 새 탭).
   *  - 없으면 새 탭에 대시보드를 그 탭으로 시작.
   */
  async openStellaDashboardTab(tab: DashboardTab): Promise<void> {
    const panel = this.getStellaPanelLeaf();
    if (panel && panel.view instanceof DashboardView) {
      this.stellaPanelLeaf = panel;
      await panel.view.jumpToTab(tab);
      this.app.workspace.revealLeaf(panel);
      return;
    }
    await this.savePluginData({
      lastDashboardTab: tab,
      lastDashboardDetail: null,
      lastDashboardEditor: null,
    });
    const leaf = this.app.workspace.getLeaf("tab");
    this.stellaPanelLeaf = leaf;
    await leaf.setViewState({
      type: VIEW_TYPE_DASHBOARD,
      active: true,
      state: { stellaPanel: true },
    });
    this.app.workspace.revealLeaf(leaf);
  }

  async openStellaFile(file: TFile): Promise<void> {
    const panel = this.getStellaPanelLeaf();
    // 세션이 열린 패널은 재사용하지 않는다 — 세션 탭 덮어쓰기 방지.
    const reusable = panel && !isSessionHostView(panel.view) ? panel : null;
    const leaf = reusable ?? this.app.workspace.getLeaf(true);
    if (reusable) this.stellaPanelLeaf = reusable;
    await leaf.openFile(file);
    this.app.workspace.revealLeaf(leaf);
  }

  private getStellaPanelLeaf(): WorkspaceLeaf | null {
    if (this.stellaPanelLeaf && this.isLeafAttached(this.stellaPanelLeaf)) {
      return this.stellaPanelLeaf;
    }

    const dashboardLeaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_DASHBOARD)[0];
    if (dashboardLeaf) {
      this.stellaPanelLeaf = dashboardLeaf;
      return dashboardLeaf;
    }

    const marked = this.findMarkedStellaPanelLeaf();
    this.stellaPanelLeaf = marked;
    return marked;
  }

  private findMarkedStellaPanelLeaf(): WorkspaceLeaf | null {
    let found: WorkspaceLeaf | null = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (found) return;
      const state = leaf.getViewState().state;
      if (state && typeof state === "object" && (state as { stellaPanel?: unknown }).stellaPanel === true) {
        found = leaf;
      }
    });
    return found;
  }

  private updateStellaPanelActiveClass(leaf: WorkspaceLeaf | null): void {
    const active = leaf != null && this.isMarkedStellaPanelLeaf(leaf);
    document.body.toggleClass("ggai-stella-panel-active", active);
  }

  private isMarkedStellaPanelLeaf(leaf: WorkspaceLeaf): boolean {
    const state = leaf.getViewState().state;
    const type = leaf.view.getViewType();
    return (
      this.isStellaViewType(type) ||
      (state != null &&
        typeof state === "object" &&
        (state as { stellaPanel?: unknown }).stellaPanel === true)
    );
  }

  private isStellaViewType(type: string): boolean {
    return type === VIEW_TYPE_DASHBOARD || SESSION_HOST_VIEW_TYPES.includes(type);
  }

  private isLeafAttached(target: WorkspaceLeaf): boolean {
    let found = false;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf === target) found = true;
    });
    return found;
  }

  private findReusableSessionLeaf(sessionFile: string): WorkspaceLeaf | null {
    const active = this.app.workspace.activeLeaf;
    if (this.isReusableSessionTarget(active, sessionFile)) return active;

    const emptySessionLeaf = getSessionHostLeaves(this.app.workspace).find(
      (leaf) => this.isReusableSessionTarget(leaf, sessionFile)
    );
    if (emptySessionLeaf) return emptySessionLeaf;

    return this.app.workspace.getLeavesOfType("empty")[0] ?? null;
  }

  /**
   * 스텔라가 좌측 리본에 단 아이콘을 전부 제거한다. 옵시디언이 업데이트/핫리로드
   * 시 이전 인스턴스의 리본 아이콘을 정리하지 못해 쌓이는 문제(폐기된 기능의
   * 유령 아이콘 포함)를 막는다 — 아이콘을 새로 달기 직전에 1회 호출한다.
   * 스텔라 아이콘은 모두 aria-label 이 "GGAI Stella" 로 시작하므로 그것으로 판별한다.
   */
  private removeStaleRibbonIcons(): void {
    const actions = document.querySelectorAll(".side-dock-ribbon-action");
    actions.forEach((el) => {
      const label = el.getAttribute("aria-label") ?? "";
      if (label.startsWith("GGAI Stella")) el.remove();
    });
  }

  private isReusableSessionTarget(
    leaf: WorkspaceLeaf | null,
    sessionFile: string
  ): leaf is WorkspaceLeaf {
    if (!leaf) return false;
    const viewType = leaf.view.getViewType();
    if (viewType === "empty") return true;
    // User-requested policy: selecting a different session should replace the
    // currently open Stella session tab.
    // 단, 생성(스트리밍) 중인 세션 탭은 예외 — 갈아끼우면 잠금/로딩이 새어든다.
    return (
      isSessionHostView(leaf.view) &&
      canRetargetSessionView(leaf.view, sessionFile)
    );
  }

  /**
   * 저장된 상태 타입(getViewState().type)이 주어진 타입인 리프를 전부 모은다.
   *
   * **핵심**: 옵시디언 최신 버전은 보이지 않는 사이드바 탭을 지연 로드(deferred
   * view)로 둔다. 이때 `getLeavesOfType()` 와 live `view.getViewType()` 는 그 탭을
   * 놓치므로, 리로드마다 "기존 탭 없음"으로 오판해 새 탭이 하나씩 쌓였다. 저장된
   * 상태 타입은 지연/유령(등록 해제된 옛 타입) 탭까지 항상 정확히 식별한다.
   */
  private findLeavesByStateType(...types: string[]): WorkspaceLeaf[] {
    const out: WorkspaceLeaf[] = [];
    this.app.workspace.iterateAllLeaves((leaf) => {
      const stateType = leaf.getViewState()?.type ?? leaf.view?.getViewType();
      if (stateType && types.includes(stateType)) out.push(leaf);
    });
    return out;
  }

  /** 제거된 옛 편집기 뷰 타입으로 저장된 유령 탭을 전부 닫는다. */
  private removeDeprecatedGhostLeaves(): void {
    for (const leaf of this.findLeavesByStateType(...DEPRECATED_STELLA_VIEW_TYPES))
      leaf.detach();
  }

  /**
   * 스텔라가 옵시디언 도크에 배치하는 단일(싱글턴) 탭들을 정리한다 — 탐색기/디테일은
   * 정확히 하나씩만 남기고, 삽화 출력·옛 편집기 유령 탭은 정리한다. 지연 로드된
   * 유령이 늦게 나타나는 경우를 대비해 로드 직후 + 잠깐 뒤 두 번 호출된다.
   */
  private reconcileStellaLeaves(): void {
    void this.ensureSidebarLeaf();
    void this.ensureDetailLeaf();
    // 삽화 출력 뷰는 요청 시에만 열리므로 중복/유령만 정리(재생성 안 함).
    for (const leaf of this.findLeavesByStateType(
      VIEW_TYPE_ILLUSTRATION_OUTPUT
    ).slice(1))
      leaf.detach();
    this.removeDeprecatedGhostLeaves();
  }

  private async ensureSidebarLeaf(): Promise<void> {
    // 업데이트/리로드로 남은 탐색기 탭(지연·유령 포함)은 첫 하나만 남기고 닫는다.
    const existing = this.findLeavesByStateType(VIEW_TYPE_SIDEBAR);
    if (existing.length > 0) {
      for (const leaf of existing.slice(1)) leaf.detach();
      return;
    }

    const leaf = this.app.workspace.getLeftLeaf(false);
    if (!leaf) return;

    await leaf.setViewState({ type: VIEW_TYPE_SIDEBAR, active: false });
  }

  private async revealSidebar(): Promise<void> {
    await this.ensureSidebarLeaf();
    const leaves = this.findLeavesByStateType(VIEW_TYPE_SIDEBAR);
    if (leaves[0]) this.app.workspace.revealLeaf(leaves[0]);
  }

  /** 우측 사이드바에 detail view 를 항상 배치 — 리본이 없는 모바일에서도 세션/디테일에 바로 접근하도록. */
  private async ensureDetailLeaf(): Promise<void> {
    const existing = this.findLeavesByStateType(VIEW_TYPE_DETAIL);
    if (existing.length > 0) {
      for (const leaf of existing.slice(1)) leaf.detach();
      return;
    }

    const leaf = this.app.workspace.getRightLeaf(false);
    if (!leaf) return;

    await leaf.setViewState({ type: VIEW_TYPE_DETAIL, active: false });
  }

  /** 우측 사이드바에 detail view 가 없으면 만들고, 있으면 reveal. */
  async revealDetail(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_DETAIL);
    if (existing[0]) {
      this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = this.app.workspace.getRightLeaf(false);
    if (!leaf) return;
    await leaf.setViewState({ type: VIEW_TYPE_DETAIL, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  /** 우측 사이드바에 삽화 출력 뷰가 없으면 만들고, 있으면 reveal. */
  async revealIllustrationOutput(): Promise<void> {
    const existing = this.findLeavesByStateType(VIEW_TYPE_ILLUSTRATION_OUTPUT);
    if (existing[0]) {
      for (const leaf of existing.slice(1)) leaf.detach();
      this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = this.app.workspace.getRightLeaf(false);
    if (!leaf) return;
    await leaf.setViewState({
      type: VIEW_TYPE_ILLUSTRATION_OUTPUT,
      active: true,
    });
    this.app.workspace.revealLeaf(leaf);
  }

  /**
   * 삽화 출력 뷰를 닫는다 — 출력 위치를 '인라인'으로 되돌리면 호출된다(여는 것과 대칭).
   * 열어 둔 채로 두면 인라인과 출력창이 같은 삽화를 따로 보여줘 분리된 것처럼 보인다.
   */
  closeIllustrationOutput(): void {
    for (const leaf of this.findLeavesByStateType(VIEW_TYPE_ILLUSTRATION_OUTPUT))
      leaf.detach();
  }

  /**
   * 스텔라 폰 열기 — PC·모바일 모두 오버레이(창처럼 뜨고 바깥 클릭/Esc 로 닫힘,
   * 싱글턴). 모바일은 프레임 없이 버튼만 보이는 풀 화면으로 렌더된다.
   */
  async openStellaPhone(): Promise<void> {
    if (this.phoneOverlay) return;
    this.phoneOverlay = new PhoneOverlayModal(this);
    this.phoneOverlay.open();
    return;
  }

  async toggleDetail(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_DETAIL);
    if (existing.length > 0) {
      for (const leaf of existing) {
        await leaf.detach();
      }
      return;
    }
    await this.revealDetail();
  }

  onunload(): void {
    // registerView 로 등록한 뷰는 옵시디언이 자동 정리.
    // detachLeavesOfType 호출은 사용자 레이아웃을 해치는 안티패턴이라 하지 않음.
    document.body.removeClass("ggai-stella-panel-active");
    document.body.style.removeProperty("--ggai-toolbar-bottom-gap");
    // 폰 창은 플러그인 수명에 묶는다 — 끄거나 업데이트한 뒤 남은 창이 옛 데이터로 문자 파일을 덮지 않게.
    this.phoneOverlay?.close();
    this.ai?.stop();
  }
}

function applyActiveSettingsPatch(
  target: ActiveSettings,
  patch: Partial<ActiveSettings>
): void {
  for (const key of ACTIVE_SETTINGS_KEYS) {
    const value = patch[key];
    if (value !== undefined) (target as Record<string, unknown>)[key] = copyActiveSettingValue(value);
  }
}

/** patch 를 적용하면 target 의 값이 실제로 바뀌는가 — no-op 저장·방송 방지용. */
function activeSettingsPatchChanges(
  target: ActiveSettings,
  patch: Partial<ActiveSettings>
): boolean {
  for (const key of Object.keys(patch) as (keyof ActiveSettings)[]) {
    const next = patch[key];
    if (next === undefined) continue;
    if (JSON.stringify(target[key] ?? null) !== JSON.stringify(next ?? null)) {
      return true;
    }
  }
  return false;
}

class StellaSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: StellaEnginePlugin) {
    super(app, plugin);
  }

  private activeTab: "general" | "extensions" = "general";

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "GGAI Stella Engine" });
    this.renderTabBar(containerEl);
    const body = containerEl.createDiv({ cls: "ggai-settings-tab-body" });
    if (this.activeTab === "extensions") this.renderExtensionsTab(body);
    else this.renderGeneralTab(body);
  }

  /** 상단 탭 바 (일반 / 확장). */
  private renderTabBar(containerEl: HTMLElement): void {
    const bar = containerEl.createDiv({ cls: "ggai-settings-tabbar" });
    const tabs: Array<{ id: "general" | "extensions"; label: string }> = [
      { id: "general", label: "일반" },
      { id: "extensions", label: "확장" },
    ];
    for (const t of tabs) {
      const btn = bar.createEl("button", {
        cls: "ggai-settings-tab",
        text: t.label,
      });
      btn.toggleClass("is-active", this.activeTab === t.id);
      btn.addEventListener("click", () => {
        if (this.activeTab === t.id) return;
        this.activeTab = t.id;
        this.display();
      });
    }
  }

  private async saveDashboardNsfwProtection(
    patch: Partial<DashboardNsfwProtection>
  ): Promise<void> {
    const settings = this.plugin.data.settings ?? {};
    await this.plugin.savePluginData({
      settings: {
        ...settings,
        dashboardNsfwProtection: {
          ...(settings.dashboardNsfwProtection ?? {}),
          ...patch,
        },
      },
    });
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_DASHBOARD)) {
      if (leaf.view instanceof DashboardView) {
        void leaf.view.refreshDashboardSafety();
      }
    }
  }

  /**
   * '확장' 탭 — 기본 제공 기능 켜기/끄기. 끄면 그 기능의 자동 동작·설정 패널·
   * 세션 화면의 관련 버튼이 전부 사라진다(완전 비활성화). 언제든 다시 켤 수 있다.
   */
  private renderExtensionsTab(containerEl: HTMLElement): void {
    const intro = containerEl.createEl("p", {
      cls: "setting-item-description",
    });
    intro.setText(
      "기본 제공 기능을 켜고 끕니다. 끄면 그 기능의 자동 동작은 물론, 설정 패널과 세션 화면의 관련 버튼까지 전부 사라집니다. 언제든 다시 켤 수 있습니다."
    );
    for (const ext of this.plugin.builtinExtensions) {
      new Setting(containerEl)
        .setName(ext.name)
        .setDesc(ext.desc)
        .addToggle((toggle) =>
          toggle
            .setValue(this.plugin.isExtensionEnabled(ext.id))
            .onChange(async (value) => {
              await this.plugin.setExtensionEnabled(ext.id, value);
            })
        );
    }
  }

  /** '일반' 탭 — 기존 플러그인 설정 항목들. */
  private renderGeneralTab(containerEl: HTMLElement): void {
    containerEl.createEl("h3", { text: "대시보드 안전 표시" });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "보호가 필요한 조건을 자유롭게 고르세요. 여러 조건을 고르면 하나라도 맞을 때 nsfw 태그 삽화를 숨기고, 대표 이미지는 최신 안전 삽화로 자동 교체합니다. 아무 조건도 고르지 않으면 필터가 동작하지 않습니다.",
    });
    const safety = this.plugin.data.settings?.dashboardNsfwProtection ?? {};
    const addSafetyToggle = (
      name: string,
      desc: string,
      key: "always" | "mobile" | "schedule" | "unfocused"
    ): void => {
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addToggle((toggle) =>
          toggle.setValue(safety[key] === true).onChange(async (value) => {
            await this.saveDashboardNsfwProtection({ [key]: value });
            if (key === "schedule") this.display();
          })
        );
    };
    addSafetyToggle("항상 숨기기", "대시보드를 여는 모든 환경에서 숨깁니다.", "always");
    addSafetyToggle("스마트폰에서 숨기기", "Obsidian 모바일 앱에서 대시보드를 볼 때 숨깁니다.", "mobile");
    addSafetyToggle("지정 시간에 숨기기", "아래 현지 시간 구간에 대시보드를 볼 때 숨깁니다.", "schedule");

    const hourSetting = new Setting(containerEl)
      .setName("숨김 시간대")
      .setDesc("시작 시각은 포함하고 종료 시각은 포함하지 않습니다. 자정을 넘길 수 있으며, 같은 시각이면 하루 종일입니다.");
    const legacyTime = (hour: number | undefined, fallback: string): string =>
      hour === undefined ? fallback : `${String(hour).padStart(2, "0")}:00`;
    hourSetting.addText((text) => {
      text.inputEl.type = "time";
      text.inputEl.setAttr("aria-label", "숨김 시작 시각");
      text
        .setValue(
          safety.scheduleStartTime ?? legacyTime(safety.scheduleStartHour, "09:00")
        )
        .onChange((value) =>
          this.saveDashboardNsfwProtection({ scheduleStartTime: value })
        );
    });
    hourSetting.addText((text) => {
      text.inputEl.type = "time";
      text.inputEl.setAttr("aria-label", "숨김 종료 시각");
      text
        .setValue(
          safety.scheduleEndTime ?? legacyTime(safety.scheduleEndHour, "18:00")
        )
        .onChange((value) =>
          this.saveDashboardNsfwProtection({ scheduleEndTime: value })
        );
    });
    addSafetyToggle(
      "창이 포커스를 잃으면 숨기기",
      "앱 전환, 화면 공유 중 다른 창 클릭 등으로 Obsidian이 비활성화되면 숨깁니다.",
      "unfocused"
    );

    containerEl.createEl("h3", { text: "일반" });
    new Setting(containerEl)
      .setName("새 세션 제목 자동 생성")
      .setDesc("첫 AI 전개가 끝나면 본문 초반부를 반영한 제목으로 세션 이름을 한 번 자동 변경합니다.")
      .addToggle((toggle) =>
        toggle
          .setValue(
            this.plugin.data.settings?.autoGenerateSessionTitle === true
          )
          .onChange(async (value) => {
            await this.plugin.savePluginData({
              settings: {
                ...(this.plugin.data.settings ?? {}),
                autoGenerateSessionTitle: value,
              },
            });
          })
      );

    new Setting(containerEl)
      .setName("읽기 모드 내보내기 폴더")
      .setDesc(
        "세션을 읽기 모드(.md)로 내보낼 때 저장할 폴더입니다. 비워두면 볼트 최상위에 만듭니다. 예: Exports"
      )
      .addText((text) => {
        text
          .setPlaceholder("(볼트 최상위)")
          .setValue(this.plugin.data.settings?.exportFolder ?? "")
          .onChange(async (value) => {
            await this.plugin.savePluginData({
              settings: {
                ...(this.plugin.data.settings ?? {}),
                exportFolder: value.trim(),
              },
            });
          });
        new FolderSuggest(this.app, text.inputEl);
      });

    // 알림 관련 설정은 '응답 알림' 확장이 켜져 있을 때만 노출한다(끄면 통째로 사라짐).
    if (this.plugin.isExtensionEnabled("stella:notification")) {
    new Setting(containerEl)
      .setName("응답 도착 알림음")
      .setDesc(
        "안 보고 있는 세션의 AI 응답이 도착하면 짧은 알림음을 냅니다. " +
          "OS 알림 권한과 무관하며, PC는 창이 백그라운드여도 소리가 나고 모바일은 앱 실행 중에 동작합니다. 켜는 순간 미리 들려줍니다."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.data.settings?.notifySound !== false)
          .onChange(async (value) => {
            await this.plugin.savePluginData({
              settings: {
                ...(this.plugin.data.settings ?? {}),
                notifySound: value,
              },
            });
            if (value) playNotifySound();
          })
      );

    // 진동 — 지원 환경(모바일 안드로이드 등)에서만 항목 노출.
    if (canVibrate()) {
      new Setting(containerEl)
        .setName("응답 도착 진동")
        .setDesc(
          "안 보고 있는 세션의 AI 응답이 도착하면 짧게 진동합니다. 무음 모드에서도 도착을 알 수 있습니다. 켜는 순간 미리 진동합니다."
        )
        .addToggle((toggle) =>
          toggle
            .setValue(this.plugin.data.settings?.notifyVibrate !== false)
            .onChange(async (value) => {
              await this.plugin.savePluginData({
                settings: {
                  ...(this.plugin.data.settings ?? {}),
                  notifyVibrate: value,
                },
              });
              if (value) playNotifyVibration();
            })
        );
    }

    // 데스크톱 OS 알림 — 권한을 미리 확보하고 테스트 토스트로 표시 여부까지 확인.
    if (Platform.isDesktopApp) {
      const osLabel = (status: OsNotificationStatus): string => {
        switch (status) {
          case "granted":
            return "권한 상태: 허용됨 — [테스트 알림]으로 실제 표시되는지 확인하세요.";
          case "denied":
            return "권한 상태: 거부됨 — OS 설정(Windows: 설정 > 시스템 > 알림)에서 Obsidian을 허용해야 합니다.";
          case "default":
            return "권한 상태: 미정 — [권한 요청 + 테스트]를 누르면 권한을 받고 테스트 알림을 띄웁니다.";
          default:
            return "이 환경에서는 OS 알림을 지원하지 않습니다.";
        }
      };
      const osSetting = new Setting(containerEl)
        .setName("데스크톱 알림 (자리 비움 시)")
        .setDesc(osLabel(getOsNotificationStatus()));
      osSetting.addButton((btn) =>
        btn
          .setButtonText(
            getOsNotificationStatus() === "granted"
              ? "테스트 알림"
              : "권한 요청 + 테스트"
          )
          .onClick(async () => {
            const status = await requestAndTestOsNotification();
            osSetting.setDesc(osLabel(status));
            btn.setButtonText(
              status === "granted" ? "테스트 알림" : "권한 요청 + 테스트"
            );
            if (status === "granted") {
              new Notice(
                "테스트 알림을 보냈습니다. 화면 구석(알림 센터)에 뜨는지 확인하세요. 안 보이면 OS의 집중 지원/알림 설정을 확인해 주세요."
              );
            } else if (status === "denied") {
              new Notice(
                "알림 권한이 거부되어 있습니다. OS 설정에서 Obsidian 알림을 허용해 주세요."
              );
            }
          })
      );
    }

    new Setting(containerEl)
      .setName("응답 도착 푸시 알림 웹훅 URL")
      .setDesc(
        "안 보고 있는 세션의 AI 응답이 도착하면 이 주소로 알림을 보냅니다. " +
          "휴대폰으로 받으려면: ntfy 앱 설치 → 앱에서 아무 주제(예: my-stella-abc123)를 구독 → " +
          "여기에 https://ntfy.sh/그주제 를 입력하고 [테스트 전송]으로 확인. 비워두면 사용 안 함."
      )
      .addText((text) =>
        text
          .setPlaceholder("https://ntfy.sh/…")
          .setValue(this.plugin.data.settings?.notifyWebhookUrl ?? "")
          .onChange(async (value) => {
            await this.plugin.savePluginData({
              settings: {
                ...(this.plugin.data.settings ?? {}),
                notifyWebhookUrl: value.trim(),
              },
            });
          })
      )
      .addButton((btn) =>
        btn.setButtonText("테스트 전송").onClick(async () => {
          btn.setDisabled(true);
          try {
            const fail = await sendTestWebhookPush(this.plugin);
            new Notice(
              fail
                ? `웹훅 테스트 실패: ${fail}`
                : "웹훅 테스트를 보냈습니다. 휴대폰(ntfy 앱)에 도착했는지 확인하세요."
            );
          } finally {
            btn.setDisabled(false);
          }
        })
      );
    }

    // ── 선채팅 (세션별 켜기는 채팅 세션 리모컨의 종 버튼) ──
    new Setting(containerEl)
      .setName("선채팅 빈도")
      .setDesc(
        "캐릭터가 먼저 말을 거는 평균 빈도입니다 (가끔 = 3~8시간, 보통 = 1~3시간, 자주 = 15~45분 간격에서 매번 랜덤). 마지막 대화 시점부터 계산합니다. 세션별 켜고 끄기는 채팅 세션 하단 리모컨의 종(🔔) 버튼으로 합니다."
      )
      .addDropdown((drop) =>
        drop
          .addOption("low", "가끔")
          .addOption("mid", "보통")
          .addOption("high", "자주")
          .setValue(this.plugin.data.settings?.proactiveFrequency ?? "mid")
          .onChange(async (value) => {
            await this.plugin.savePluginData({
              settings: {
                ...(this.plugin.data.settings ?? {}),
                proactiveFrequency: value as "low" | "mid" | "high",
              },
            });
          })
      );

    new Setting(containerEl)
      .setName("선채팅 미확인 누적 상한")
      .setDesc(
        "안 읽은 선채팅이 이 개수만큼 쌓이면 그 세션은 선채팅을 멈춥니다 (세션을 열어 읽으면 다시 시작). 관심 없는 세션이 계속 생성 요청을 쓰지 않게 합니다. 0 = 제한 없음."
      )
      .addSlider((slider) =>
        slider
          .setLimits(0, 10, 1)
          .setValue(this.plugin.data.settings?.proactiveMaxUnread ?? 2)
          .setDynamicTooltip()
          .onChange(async (value) => {
            await this.plugin.savePluginData({
              settings: {
                ...(this.plugin.data.settings ?? {}),
                proactiveMaxUnread: value,
              },
            });
          })
      );

    new Setting(containerEl)
      .setName("조작 패널 하단 여백 (모바일)")
      .setDesc(
        "세션 하단 조작 패널이 안드로이드 홈버튼/제스처 바와 겹칠 때 이 값만큼 위로 띄웁니다. PC에는 적용되지 않습니다."
      )
      .addSlider((slider) =>
        slider
          .setLimits(0, 100, 2)
          .setValue(this.plugin.data.settings?.toolbarBottomGap ?? 0)
          .setDynamicTooltip()
          .onChange(async (value) => {
            await this.plugin.savePluginData({
              settings: {
                ...(this.plugin.data.settings ?? {}),
                toolbarBottomGap: value,
              },
            });
            this.plugin.applyToolbarBottomGap();
          })
      );
  }
}

/** 볼트 안 기존 폴더를 타이핑 없이 고를 수 있는 자동완성 (읽기 모드 내보내기 폴더용). */
class FolderSuggest extends AbstractInputSuggest<TFolder> {
  constructor(app: App, private inputEl: HTMLInputElement) {
    super(app, inputEl);
  }

  getSuggestions(query: string): TFolder[] {
    const q = query.toLowerCase();
    const folders: TFolder[] = [];
    const collect = (folder: TFolder) => {
      folders.push(folder);
      for (const child of folder.children) {
        if (child instanceof TFolder) collect(child);
      }
    };
    collect(this.app.vault.getRoot());
    return folders.filter((f) => f.path.toLowerCase().includes(q)).slice(0, 200);
  }

  renderSuggestion(folder: TFolder, el: HTMLElement): void {
    el.setText(folder.path || "/");
  }

  selectSuggestion(folder: TFolder): void {
    const value = folder.path === "/" ? "" : folder.path;
    this.setValue(value);
    this.inputEl.value = value;
    this.inputEl.trigger("input");
    this.close();
  }
}

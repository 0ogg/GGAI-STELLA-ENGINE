/**
 * 세션 JSON 스키마 — Phase B1.
 *
 * 설계 원칙:
 *  - 세션은 "하나로 이어진 소설 텍스트" 이지만 내부적으로는 턴(노드) 트리다.
 *  - 각 노드는 이전 노드로부터의 **패치(delta)** 만 저장한다. 스냅샷을 쌓지 않는다.
 *    → 100k 토큰까지 커져도 파일은 누적 편집 기록 크기만 늘어난다.
 *  - 활성 본문은 `rootId` → ... → `activeLeafId` 경로의 노드 패치를 순서대로 적용한 결과.
 *  - 재생성은 같은 parent 밑의 sibling 노드로 파생 → 과거 분기가 사라지지 않는다.
 *  - 즐겨찾기는 노드 단위 (세이브 파일처럼 사용).
 *  - 모드는 소설/텍스트게임/챗 확장 여지만 열어두되 지금은 "novel" 만 구현.
 *
 * author 구분:
 *  - "ai"   : AI 가 생성한 텍스트
 *  - "user" : 사용자가 직접 입력/수정한 텍스트
 *  두 저자가 한 줄에 섞일 수 있으므로 span 배열로 관리한다.
 */

import type { PromptPresetParams } from "./prompt";
import type {
  IllustrationActiveSettings,
  LorebookPlusActiveSettings,
  ProActiveSettings,
  QuickReplyActiveSettings,
  SummaryActiveSettings,
  TranslationActiveSettings,
} from "./preset";
import type { AgentResult } from "./agent";

/** 향후 확장을 위한 모드. 지금은 novel 만 사용. */
export type SessionMode = "novel" | "textgame" | "chat";

/**
 * 시리즈(다음화) 연결 — 같은 시나리오 안의 세션들을 "화"로 잇는다.
 * 같은 `id` 를 가진 세션들이 한 시리즈이며, `index`(1-based) 로 순서가 정해진다.
 * 이전/다음 화는 같은 시나리오의 세션 중 같은 id + 인접 index 로 찾는다(파일 경로를
 * 저장하지 않아 이름변경/이동에 강건).
 */
export interface SessionSeriesLink {
  /** 시리즈 고유 id (한 시리즈의 모든 화가 공유). */
  id: string;
  /** 시리즈 표시 이름 (화 번호와 무관한 시리즈 제목). */
  name: string;
  /** 화 번호 (1-based). 같은 index 가 여럿이면 서로 다른 루트의 같은 화. */
  index: number;
  /**
   * 이 화를 만든 이전 화의 session meta.id — 같은 화에서 다음화를 여러 번 만들면
   * (루트 분기) 어느 루트에서 갈라졌는지 이걸로 식별한다.
   * 없으면(구버전 데이터) index-1 화가 이전 화라고 가정한다 (선형 시리즈).
   */
  prevId?: string;
}

/** 연속 텍스트 조각 — 한 저자의 텍스트 한 덩어리. */
export interface Span {
  author: "ai" | "user";
  text: string;
}

/**
 * 노드가 부모로부터 이어받는 본문에 가하는 연산.
 * from / to 는 "부모 본문을 평문 문자열로 펼친 뒤" 의 문자 인덱스(UTF-16 code unit).
 *
 *  - append  : 본문 끝에 spans 를 덧붙임 (이어쓰기 / 재생성의 기본)
 *  - replace : [from, to) 구간을 spans 로 치환 (국소 수정)
 *  - delete  : [from, to) 구간 제거 (뒷부분 잘라내기 포함)
 */
export type Patch =
  | { op: "append"; spans: Span[] }
  | { op: "replace"; from: number; to: number; spans: Span[] }
  | { op: "delete"; from: number; to: number };

/** 노드가 "왜" 만들어졌는지 — 브랜치 분기 판단용. */
export type TurnKind =
  | "root"         // 시나리오 초기 상태 (빈 본문 또는 first_mes 씨드)
  | "ai-continue"  // 이어쓰기 생성
  | "ai-regen"     // 재생성 (같은 parent 밑 sibling)
  | "user-write"   // 사용자가 직접 덧붙임
  | "user-edit";   // 사용자가 기존 구간 수정/삭제

export interface SessionGenMeta {
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  /** 이 생성에 사용된 프로필 이름 (Core 프로필). */
  profile?: string;
}

/** 챗 사용자 메시지에 붙은 이미지. 바이너리는 세션 assets/에 두고 여기엔 참조만 둔다. */
export interface SessionImageAttachment {
  id: string;
  kind: "image";
  /** 세션 폴더 기준 상대 경로 (`assets/...`). */
  path: string;
  mediaType: string;
  /** 원본 파일명(표시/진단용). */
  name?: string;
  /** 비전 모델이 한 번 읽은 설명. 이후 텍스트 모델과 후속 턴의 대체 정보다. */
  caption: string;
  createdAt: number;
}

export interface SessionNode {
  id: string;
  /** 루트는 null. */
  parent: string | null;
  kind: TurnKind;
  patches: Patch[];
  /** epoch ms. */
  createdAt: number;
  /** 세이브 포인트 표시. 없으면 false 로 간주. */
  favorite?: boolean;
  /** 사용자 메모 — UI 에서 노드에 이름 붙일 때. */
  label?: string;
  /** AI 생성 노드에만 존재. */
  gen?: SessionGenMeta;
  /** 선채팅(캐릭터 선발화)으로 만들어진 노드 표시 (P1). 없으면 일반 생성. */
  proactive?: boolean;
  /**
   * 그룹 챗 발화자 — 이 AI 메시지를 말한 멤버의 시나리오 stella.id (G2).
   * 없으면 호스트 시나리오 발화로 간주 (그룹 이전 노드/일반 세션 호환).
   */
  speaker?: string;
  /** 챗 사용자 메시지 첨부. 본문 문자 offset에는 영향을 주지 않는다. */
  attachments?: SessionImageAttachment[];
}

/**
 * 선채팅(캐릭터 선발화, P1) 세션 단위 설정. 켜기/실시간만 세션이 갖고,
 * 빈도·미확인 누적 상한 같은 상세는 플러그인 설정(전역)에 둔다.
 */
export interface ProactiveSessionSettings {
  /** 이 세션에서 캐릭터가 먼저 말 걸기 허용. */
  enabled?: boolean;
  /** 실시간 채팅 — 선발화 지시문에 현재 시간과 마지막 대화 후 경과를 반영. */
  realtime?: boolean;
}

export interface SessionMeta {
  /** 세션 고유 UUID. */
  id: string;
  /** 표시용 이름. 폴더명과 독립. */
  name: string;
  /** First-generation title suggestion has already been applied or attempted. */
  autoTitleGenerated?: boolean;
  /** 소속 시나리오의 stella.id. 시나리오 이동/이름변경에 강건하게. */
  scenarioId: string;
  /**
   * 소속 그룹의 id (StellaGroup.id) — 그룹 세션일 때만. 없으면 일반(단일 캐릭터) 세션.
   * 세션 파일은 여전히 호스트 시나리오 폴더 아래 살고, 이 값이 그룹 멤버 컨텍스트를
   * 끌어오는 링크다 (G1). 진행 중 세션에 캐릭터를 초대하면 이 값이 붙는다.
   */
  groupId?: string;
  /**
   * 이 세션이 기억하는 페르소나 프로필 파일 경로(GGAI/USERS/*.json).
   * 세션 시작 시 그 시점의 활성 페르소나를 기록하고, 플레이 중 사이드바에서 페르소나를
   * 바꾸면 마지막 선택으로 덮어쓴다. 세션을 열면 이 페르소나로 활성 전환된다(전용 시나리오보다 우선).
   */
  personaFile?: string;
  /**
   * 이 세션을 함께 플레이한 페르소나 id 전부(중복 없음, 추가만 — 지우지 않는다).
   * `personaFile` 은 "지금 이 세션의 페르소나" 하나뿐이라 도중에 바꾸면 옛 페르소나
   * 기록이 사라졌다. 스텔라 폰 연락처 후보처럼 "한 번이라도 같이 했는가"를 묻는 쪽은
   * 이 목록을 본다. 경로가 아니라 id 라서 페르소나 파일 이름이 바뀌어도 살아남는다.
   */
  personaIds?: string[];
  /** 시리즈(다음화) 연결 — 없으면 단독 세션. */
  series?: SessionSeriesLink;
  mode: SessionMode;
  /** Display choice only. Legacy mode continues to own generation/interaction semantics. */
  presentation?: { viewId?: string };
  /**
   * 집필 프로(PRO) 세션 표시 — mode 는 "novel" 그대로 두고 이 플래그로만 구분한다.
   * PRO 가 비활성인 환경(개인 플러그인 없음)에서는 무시되어 일반 소설 세션으로 열린다
   * (우아한 강등, 집필 프로 스펙.md §2).
   */
  proWriting?: boolean;
  createdAt: number;
  modifiedAt: number;
  lastPlayedAt: number;
  favorite: boolean;
  rootId: string;
  /** 현재 편집 중인 리프. 본문 재구성의 목적지. */
  activeLeafId: string;
  /**
   * @deprecated R4e 부터 의미 변경 — promptSetId 를 사용. 호환을 위해 필드 자체는 유지.
   *  R4e 이전 세션이 가진 값은 promptSetId 가 비어있을 때 fallback 으로 읽힌다.
   */
  promptPresetId?: string;
  /** 활성 모델 프로필 (Core). R4e 부터 세션이 직접 보유. */
  modelProfileId?: string;
  /** 활성 파라미터. R4e 부터 세션이 직접 보유. */
  params?: PromptPresetParams;
  /** 활성 프롬프트 세트 id (StellaPromptPreset.meta.id 참조). R4e 부터 세션이 직접 보유. */
  promptSetId?: string;
  translation?: TranslationActiveSettings;
  illustration?: IllustrationActiveSettings;
  /** 요약 활성 설정 — 자동 요약(summaries.json 노드 앵커 누적)의 실행 조건. */
  summarize?: SummaryActiveSettings;
  /** 로어북 확장 — 키워드/AI 매칭 스위치와 AI 선별 옵션. */
  lorebookPlus?: LorebookPlusActiveSettings;
  /** 빠른 답장(QR) — 이 세션에서 켜 둔 세트. */
  quickReply?: QuickReplyActiveSettings;
  /** 집필 프로(PRO) 활성 설정 — proWriting 세션의 한→영 집필 변환. */
  pro?: ProActiveSettings;
  /**
   * 집필 프로 — 번역 용어집 자동 수집이 마지막으로 스캔한 authored 짝의 createdAt.
   * 이보다 새 짝이 주기만큼 쌓이면 다시 스캔한다 (실패 시 갱신하지 않아 재시도).
   */
  glossaryScanAt?: number;
  /** 선채팅(P1) 세션 설정 — 챗 하단 막대의 종 버튼으로 토글. 빈도/상한은 플러그인 설정. */
  proactive?: ProactiveSessionSettings;
  /** NAI 형식으로 보내기 — 텍스트 컴플리션 전송 시 <|system|>/<|user|>/<|assistant|> 턴으로 감싼다. */
  naiFormat?: boolean;
  /** 이어쓰기 이음새 보정 (챗 모델) — 마지막 문장 반복을 유도한 뒤 응답에서 제거. */
  continueAnchor?: boolean;
  /** 미완성 문장 자르기 — 끊긴 마지막 문장·닫히지 않은 대사를 응답에서 잘라낸다. */
  trimIncomplete?: boolean;
  /**
   * 이 세션에 고정한 활성 설정 항목(경로 목록, `util/settings-pins.ts`). 여기 없는 항목은
   * 공통값(`PluginData.current`)을 따라간다. 필드가 아예 없으면 핀이 생기기 전의 세션 —
   * 불러올 때 기준값과 비교해 분류한다.
   */
  pinnedSettings?: string[];
  /** 즉석 메모리 — chatHistory 앞에 system 으로 삽입. */
  memory?: string;
  /** 작가노트 — chatHistory 끝에서 3 메시지 앞에 system 으로 삽입. */
  authorNote?: string;
  /**
   * 작가노트 전용 프레이밍 프롬프트 id (mediaPrompts.authorNote 참조).
   * 지정 시 작가노트 원문을 그 프롬프트의 {{MAIN}} 자리에 넣어 감싼다.
   * 미지정(없음)이면 작가노트를 그대로 삽입한다 — 기본값.
   */
  authorNoteTemplateId?: string;
  /** @deprecated 세션 요약은 summaries.json (노드 앵커 누적) 으로 대체됨. 읽지 않는다. */
  summary?: string;
  /** @deprecated summaries.json 으로 대체됨. */
  summaryUpTo?: string;
  /** @deprecated summaries.json 으로 대체됨. */
  summaryUpdatedAt?: number;
  /** 매크로 변수 — setvar/getvar/addvar/incvar/decvar 가 세션 단위로 유지한다. */
  variables?: Record<string, string>;
  /** 프롬프트 Choice Block 선택값. key = choice block id, value = option id 목록. */
  choiceValues?: Record<string, string[]>;
  /** 활성화된 내장 에이전트 id 목록. */
  enabledAgents?: string[];
  /** 마지막 post-processing 에이전트 결과. */
  agentResults?: AgentResult[];
  /** 로어북 sticky/cooldown 상태. key = `${lorebookId}:${entryUid}`. */
  timingStates?: Record<string, {
    lastActivatedAt: number;
    stickyRemaining: number;
    cooldownRemaining: number;
  }>;
  /**
   * 시나리오에 붙은 로어북 중 "이번 세션에서만 끄고 싶은" id 목록.
   * 컨텍스트 빌드 시 시나리오의 default + extra 에서 이 id 들을 제외한다.
   */
  disabledScenarioLorebookIds?: string[];

  /**
   * 시나리오와 무관하게 이 세션에만 추가로 적용할 로어북 id 목록.
   */
  extraLorebookIds?: string[];

  /**
   * 로어북 자동 생성이 만든 세션 전용 로어북의 id (StellaLorebookMeta.id).
   * 켤 때 한 번 생성되고 extraLorebookIds 에도 함께 등록된다.
   */
  autoLorebookId?: string;
  /**
   * 로어북 자동 생성 스캔 앵커 — 스캔이 커버한 마지막 노드 id 목록.
   * 활성 경로에서 가장 마지막 앵커 이후 AI 생성 수로 다음 스캔 시점을 판정한다.
   */
  lorebookGenAnchors?: string[];
}

export interface StellaSession {
  schemaVersion: 1;
  meta: SessionMeta;
  /** id → 노드. 트리는 parent 링크로 재구성. */
  nodes: Record<string, SessionNode>;
}

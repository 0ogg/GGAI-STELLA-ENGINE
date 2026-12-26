/**
 * StellaPreset — 모델/파라미터/프롬프트 세트의 묶음 "북마크".
 *
 * 저장 위치: `GGAI/PRESETS/<이름>.json` (단일 파일, 폴더 X).
 *
 * 프리셋은 데이터의 진실 소스가 아니다 — 모델/파라미터/프롬프트 세트의 활성값은
 * 활성 세션의 `meta.modelProfileId / params / promptSetId` 에 박히고, 세션이 없으면
 * `PluginData.current` 에 박힌다. 프리셋은 그 묶음을 한 번에 활성 설정에 복사하는
 * 단축키 역할만 한다.
 *
 * 따라서 프리셋을 안 쓰는 워크플로(매번 손으로 모델/파라미터 박기)도 정상 동작.
 */

import type { PromptPresetParams } from "./prompt";

export interface MediaPromptItem {
  id: string;
  title: string;
  prompt: string;
}

export interface MediaPromptLibrary {
  /** 챗 모드 — 사용자가 첨부한 이미지에 캐릭터답게 반응하도록 하는 지시문. */
  chatImageReaction?: MediaPromptItem[];
  translation?: MediaPromptItem[];
  illustrationPromptGen?: MediaPromptItem[];
  paragraphRegen?: MediaPromptItem[];
  summary?: MediaPromptItem[];
  lorebookSelect?: MediaPromptItem[];
  /** 로어북 자동 생성 — 새 인물/사건/고유명사 추출. */
  lorebookGen?: MediaPromptItem[];
  /** 스텔라 폰 — 문자 답장/선발신 (시나리오 캐릭터). */
  phoneText?: MediaPromptItem[];
  /** 스텔라 폰 — 모르는 번호(엑스트라) 문자. */
  phoneExtra?: MediaPromptItem[];
  /** 스텔라 폰 — SNS 피드 생성. */
  phoneSns?: MediaPromptItem[];
  /** 스텔라 폰 — 스텔라튜브 시청자 채팅 (v2). */
  phoneTube?: MediaPromptItem[];
  /** 스텔라 폰 — 방송 시작 판정 (자동 감지 경로). */
  phoneStreamDetect?: MediaPromptItem[];
  /** 스텔라 폰 — 로어북에서 SNS 계정을 가질 인물 선별 (v3 계정 등급). */
  phoneCast?: MediaPromptItem[];
  /** 스텔라 폰 — 첨부 사진을 비전 모델로 읽어 캡션 만들기 (v2 §5 출처 D). */
  phoneVision?: MediaPromptItem[];
  /** 작가노트 전용 프레이밍 프롬프트 — 작가노트를 {{MAIN}} 자리에 감싼다. */
  authorNote?: MediaPromptItem[];
  /** 저장 이름 — 옛 이름을 호환 때문에 유지. 뜻은 양방향 번역의 변환 프롬프트(한국어 입력 → 영어판 문체의 영어 문단). */
  proConvert?: MediaPromptItem[];
  /** 양방향 번역 — 문단 쌍에서 번역 용어(고유명사 표기/말투) 자동 수집. */
  translationGlossary?: MediaPromptItem[];
  /** 자동·수동 세션 제목 생성 지시문. */
  sessionTitle?: MediaPromptItem[];
  /** QR `/impersonate` — 사용자 대신 다음 메시지를 쓰게 하는 지시문. `{{extra}}` = 명령 뒤 덧붙인 글. */
  impersonate?: MediaPromptItem[];
}

/**
 * 번역 출력 방식 — translations.json 의 문단별 번역을 "어디에 어떻게" 보여줄지.
 * replace = 세션창 원문 치환(토글), split-h = 좌우 2분할(드래그 분할바).
 * 세로 2분할 / 별도 번역 탭은 의도적으로 제거됨.
 */
export type TranslationOutputMode = "replace" | "split-h";

export interface TranslationActiveSettings {
  /** 옛 스위치 — 읽지도 쓰지도 않는다(번역 확장의 스위치 하나로 합쳤다). 저장된 파일과의 호환으로 남긴다. */
  enabled?: boolean;
  /** 자동 번역 on/off — 새 본문 생성 후 자동 실행. 세션 번역 버튼 꾹 누르기로 토글. */
  auto?: boolean;
  /** 번역 출력 방식. 생략 시 replace. */
  output?: TranslationOutputMode;
  modelProfileId?: string;
  promptId?: string;
  /** 번역용 로어북(용어집) id 목록. `{{lorebook}}` 매크로/기본 위치로 프롬프트에 삽입. */
  lorebookIds?: string[];
  /** 번역 오류(호출 실패/형식 깨짐) 시 자동 재시도. 같은 실행에서 누적 10회면 중단. */
  retryOnFormatError?: boolean;
  /** 앞 문맥 첨부 세트 수 (1세트=직전 6문단, 0=끄기). 로어북 위치에 참고 블록으로 삽입. */
  contextSets?: number;
  /**
   * 양방향 번역 — 켜면 번역 화면에서 내 언어로 직접 쓰고 고친 것이 스토리 원문
   * 언어로 변환되어 원장에 반영된다(소설 = 대기 문단 모델, 챗 = 입력란 변환 전송).
   * 상세는 `양방향 번역 스펙.md`.
   */
  bidirectional?: boolean;
}

/**
 * 요약 활성 설정 — 세션 요약(summaries.json, 노드 앵커 누적)의 실행 조건.
 * 요약은 생성 완료 후 자동 실행이 기본이라 별도 auto 플래그가 없다.
 */
export interface SummaryActiveSettings {
  /** 옛 스위치 — 읽지도 쓰지도 않는다(요약 확장의 스위치 하나로 합쳤다). 저장된 파일과의 호환으로 남긴다. */
  enabled?: boolean;
  modelProfileId?: string;
  promptId?: string;
  /** 요약 주기 — 경로상 마지막 앵커 이후 AI 생성이 이 횟수만큼 쌓이면 요약. 생략 시 5. */
  threshold?: number;
  /**
   * 누적 요약 토큰 상한 — 합성된 요약이 이 토큰 수를 넘으면 오래된 상위 절반을
   * 한 덩어리로 압축한다(컴팩트). 0/미설정이면 토큰 기준 압축을 하지 않는다.
   */
  maxTokens?: number;
  /**
   * 원본 그대로 유지할 최근 사건 블록 수 — 그 앞은 자동으로 한 덩어리로 접는다.
   * 생략 시 4, 0 이면 개수 기준 압축을 하지 않는다.
   */
  keepRecent?: number;
  /**
   * 나눠 배치 — 「지난 이야기」는 본문 앞(로어북 뒤)에, 「현재 상황」만 본문 끝
   * 근처에 넣는다. 생략/false 면 둘을 한 덩어리로 기존 자리에 넣는다.
   */
  splitPlacement?: boolean;
  /**
   * 본문에 그대로 남아 있는 구간의 사건 요약은 빼고 보낸다 — 같은 내용을 본문과
   * 요약으로 두 번 보내지 않는다. 「현재 상황」은 언제나 들어간다. 생략/false 면 전부 보낸다.
   */
  skipVisibleBody?: boolean;
}

/**
 * 삽화 출력 위치. panel = 삽화 출력 전용 뷰(우측 사이드바 자체 아이콘, 활성 세션 최신
 * 삽화), inline = 본문 인라인(번역 보기·2분할 포함, 앵커는 렌더 시점 계산 —
 * illustration-anchors.ts; 2분할이면 넓은 쪽 패널에만 배치).
 * 레거시 "top"(구 상단 고정)은 panel 로, "source-inline"/"translation-inline"(구
 * 원문/번역 인라인 분리)은 inline 으로 정규화한다 — resolveIllustrationOutput.
 */
export type IllustrationOutputPosition = "panel" | "inline";

/**
 * 삽화 크기. "profile"(생략 포함) = 그림 모델 프로필(Core)에 적힌 크기 그대로.
 * 나머지는 요청마다 크기를 덮어 보낸다 — 프로필은 바꾸지 않는다.
 */
export type IllustrationSize = "profile" | "portrait" | "landscape" | "square";

export interface IllustrationActiveSettings {
  /** 옛 스위치 — 읽지도 쓰지도 않는다(삽화 확장의 스위치 하나로 합쳤다). 저장된 파일과의 호환으로 남긴다. */
  enabled?: boolean;
  /** 자동 생성 on/off — 새 원문 노드 생성 후 자동 실행. 삽화 버튼 꾹 누르기로 토글. */
  auto?: boolean;
  /** 출력 위치. 생략 시 panel. */
  output?: IllustrationOutputPosition;
  imageProfileId?: string;
  /** 삽화 크기. 생략 시 profile(프로필 그대로). */
  size?: IllustrationSize;
  promptGenModelProfileId?: string;
  promptGenPromptId?: string;
  contextChars?: number;
  /** 삽화 프롬프트 생성용 로어북 id 목록. `{{lorebook}}` 매크로/기본 위치로 삽입. */
  lorebookIds?: string[];
  /**
   * 자동 생성 주기 — 마지막 삽화 앵커 이후 완성 문단이 이 개수 이상 쌓였을 때만
   * 자동 생성(출력 위치와 무관). 0 이면 매 이어쓰기 완료마다 생성. 생략 시 5.
   */
  autoMinParagraphs?: number;
}

/**
 * 로어북 확장 활성 설정 — 로어북 활성화 방식 제어.
 * 키워드/AI 매칭은 각각 독립 체크 — 둘 다 켜면 합집합(중복 없이), 둘 다 끄면
 * 상시(constant) 엔트리만 들어간다.
 */
export interface LorebookPlusActiveSettings {
  /** 키워드 매칭 사용. 생략 시 true (기존 동작). */
  keywordMatching?: boolean;
  /** AI 매칭 사용 — 생성 전 선별 모델이 필요한 엔트리를 고른다. 생략 시 false. */
  aiMatching?: boolean;
  /** AI 매칭 전용 모델 프로필. 없으면 기본 프로필. */
  modelProfileId?: string;
  /** 선별 프롬프트 id (mediaPrompts.lorebookSelect). 없으면 기본 프롬프트. */
  promptId?: string;
  /** 선별 모델에 첨부할 최근 본문 길이(자). 생략 시 4000. */
  contextChars?: number;
  /** true 면 같은 지점 재생성은 직전 선별 결과를 재사용 (새 AI 호출 없음). */
  reuseOnRegen?: boolean;
  /** AI 매칭을 로어북을 쓰는 다른 확장(번역/삽화 등)에도 적용. 생략 시 false. */
  applyToExtensions?: boolean;
  /** 확장용 선별 프롬프트 id (mediaPrompts.lorebookSelect). 없으면 확장 작업 기본 프롬프트. */
  taskPromptId?: string;
  /** 옛 스위치 — 읽지도 쓰지도 않는다(로어북 자동 기록 확장의 스위치 하나로 합쳤다). 저장된 파일과의 호환으로 남긴다. */
  autoGen?: boolean;
  /** 자동 생성 주기 — 마지막 스캔 이후 AI 생성 횟수. 생략 시 5. */
  autoGenInterval?: number;
  /** 자동 생성 전용 모델 프로필. 없으면 기본 프로필. */
  autoGenModelProfileId?: string;
  /** 자동 생성 프롬프트 id (mediaPrompts.lorebookGen). 없으면 기본 프롬프트. */
  autoGenPromptId?: string;
  /** 한 번에 스캔할 새 본문 상한(자) — 밀린 구간이 이보다 길면 최근 쪽만. 생략 시 16000. */
  autoGenMaxChars?: number;
}

export interface StellaPreset {
  /** UUID v4 — 라운드트립 고유 식별자. */
  id: string;
  name: string;
  favorite: boolean;
  modelProfileId?: string;
  params?: PromptPresetParams;
  /** 연결된 프롬프트 세트의 id (StellaPromptPreset.meta.id 참조). */
  promptSetId?: string;
  /** NAI 형식으로 보내기 — 텍스트 컴플리션 전송 시 역할 토큰으로 감싼다. */
  naiFormat?: boolean;
  /** 이어쓰기 이음새 보정 (챗 모델) — 마지막 문장 반복을 유도한 뒤 응답에서 제거. */
  continueAnchor?: boolean;
  /** 미완성 문장 자르기 — 끊긴 마지막 문장·닫히지 않은 대사를 응답에서 잘라낸다. */
  trimIncomplete?: boolean;
  /** 임포트 원본 등 라운드트립 보존용. sillytavernRaw 등. */
  extensions?: Record<string, unknown>;
}

/** 활성 설정 — 세션 또는 PluginData.current 에 박히는 형태. */
/**
 * 양방향 번역의 한→영 변환·용어집 수집 설정.
 * 번역 패널에서 '양방향 번역'을 켰을 때 노출·편집된다.
 */
export interface BidirectionalConvertSettings {
  /** 변환 모델 프로필. 미지정 시 기본 생성 프로필. */
  modelProfileId?: string;
  /** proConvert 버킷 프롬프트 id. 미지정 시 기본 프롬프트. */
  promptId?: string;
  /** 문체 참조로 첨부할 영어판 꼬리 글자 수. 미지정 시 기본값. */
  styleTailChars?: number;
  /** 양방향 변환에 예시로 첨부할 문단 쌍(내 한국어↔영어판) 수. 0 = 끄기. */
  stylePairs?: number;
  /** 번역 용어집 자동 수집 — 미지정 = 켬 (false 만 끔). */
  glossaryEnabled?: boolean;
  /** 용어집 스캔 주기 — 미스캔 authored 짝이 이 수만큼 쌓이면 실행. 미지정 시 기본값. */
  glossaryInterval?: number;
  /** 용어집 수집 모델 프로필. 미지정 시 기본 생성 프로필. */
  glossaryModelProfileId?: string;
  /** translationGlossary 버킷 프롬프트 id. 미지정 시 기본 프롬프트. */
  glossaryPromptId?: string;
}

/** 빠른 답장(QR) — 이 세션에서 켜 둔 세트. 상세는 `QR 스펙.md`. */
export interface QuickReplyActiveSettings {
  /** 활성 세트 id 목록 (StellaQuickReplySet.meta.id 참조), 표시 순서 = 배열 순서. */
  setIds?: string[];
}

export interface ActiveSettings {
  modelProfileId?: string;
  params?: PromptPresetParams;
  promptSetId?: string;
  translation?: TranslationActiveSettings;
  illustration?: IllustrationActiveSettings;
  summarize?: SummaryActiveSettings;
  /** 로어북 확장 — 키워드/AI 매칭 스위치와 AI 선별 옵션. */
  lorebookPlus?: LorebookPlusActiveSettings;
  /** 빠른 답장(QR) — 이 세션에서 켜 둔 세트. */
  quickReply?: QuickReplyActiveSettings;
  /** 저장 이름 — 옛 이름을 호환 때문에 유지. 뜻은 양방향 번역의 변환 설정. */
  pro?: BidirectionalConvertSettings;
  /** NAI 형식으로 보내기 — 텍스트 컴플리션 전송 시 역할 토큰으로 감싼다. */
  naiFormat?: boolean;
  /** 이어쓰기 이음새 보정 (챗 모델) — 마지막 문장 반복을 유도한 뒤 응답에서 제거. */
  continueAnchor?: boolean;
  /** 미완성 문장 자르기 — 끊긴 마지막 문장·닫히지 않은 대사를 응답에서 잘라낸다. */
  trimIncomplete?: boolean;
}

/** 활성 설정 갱신 — 바꿀 값, 또는 저장하는 순간의 최신 값을 받아 바꿀 값을 정하는 함수. */
export type ActiveSettingsPatch =
  | Partial<ActiveSettings>
  | ((current: ActiveSettings) => Partial<ActiveSettings>);

/**
 * 활성 설정 키의 단일 목록 — 세션 메타와 PluginData.current 가 같은 이름으로 담는다.
 * 저장(patch)·조회(resolve)·전역 사본(mirror)이 모두 이 목록을 쓴다. 목록이 여러 곳에 따로 있으면
 * 한 곳에서 빠진 키(예: 빠른 답장 세트)가 저장되지 않는다.
 */
export const ACTIVE_SETTINGS_KEYS: readonly (keyof ActiveSettings)[] = [
  "modelProfileId", "params", "promptSetId", "translation", "illustration", "summarize",
  "lorebookPlus", "quickReply", "pro", "naiFormat", "continueAnchor", "trimIncomplete",
];

/** 활성 설정 값 하나를 독립 사본으로 — 객체는 얕게 복사해 원본과 참조를 끊는다. */
export function copyActiveSettingValue<T>(value: T): T {
  return value && typeof value === "object" && !Array.isArray(value) ? ({ ...value } as T) : value;
}

/**
 * 프리셋 → 생성 1회용 전송 오버라이드 (프리셋 랜덤 순환 전용).
 * 활성 설정에는 저장하지 않고 planSessionRequest 의 settingsOverride 로만 쓴다.
 *  - 생성에 쓰는 값(모델/파라미터/프롬프트 세트/이어쓰기 보정)만 뽑는다 —
 *    미디어(번역/삽화/요약) 설정은 순환 대상이 아니다.
 *  - 프리셋이 모델을 바꾸면 naiFormat 은 프리셋 값(없으면 그 모델 종류의 기본값,
 *    resolveNaiFormat)으로 재유도 — 활성 설정의 스테일 체크 상태를 따라가지 않는다.
 *  - 프리셋에 없는 필드는 키를 만들지 않아 활성 설정 값이 그대로 유지된다.
 */
export function presetToGenerationOverride(preset: StellaPreset): ActiveSettings {
  const override: ActiveSettings = {};
  if (preset.modelProfileId) {
    override.modelProfileId = preset.modelProfileId;
    override.naiFormat = preset.naiFormat;
  }
  if (preset.params) override.params = { ...preset.params };
  if (preset.promptSetId) override.promptSetId = preset.promptSetId;
  if (preset.continueAnchor !== undefined) {
    override.continueAnchor = preset.continueAnchor;
  }
  return override;
}

/** 프리셋 → 활성 설정 으로 추출. */
export function presetToActiveSettings(preset: StellaPreset): ActiveSettings {
  return {
    modelProfileId: preset.modelProfileId,
    params: preset.params ? { ...preset.params } : undefined,
    promptSetId: preset.promptSetId,
    naiFormat: preset.naiFormat,
    continueAnchor: preset.continueAnchor,
    trimIncomplete: preset.trimIncomplete,
  };
}

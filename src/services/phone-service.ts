/**
 * PhoneService — 스텔라 폰 실행기 (PH1 문자 + PH2 갱신 트리거/엑스트라).
 *
 * 세션과 별개의 "폰 속 문자 대화"를 담당한다. 답장 생성은 세션 전송본 경로
 * (planSessionRequest)를 타지 않는다 — 문자는 세션이 아니라 폰에서 일어나는
 * 일이고, 재료(카드 + 문자 이력 + 현재 세션 첨부)가 다르다. 대신 지시문으로
 * "문자에 적힌 것 + 실제 경험만 안다"를 강제한다 (스텔라폰 스펙.md 원칙 1~3).
 *
 * 갱신(PH2) = 캐릭터/엑스트라가 먼저 문자를 보내는 기회. 트리거 4종(폰 열기/
 * 세션 중 랜덤/정기/키워드)이 refresh() 를 부르고, refresh 는 전역 스로틀과
 * 미응답 상한 안에서 1회 1통만 만든다 (버스트 방지 — 선채팅과 같은 태도).
 *
 * 규약: 저장은 전부 store 경유, AI 호출은 전부 plugin.ai 경유. 문자는 세션
 * 노드/본문을 절대 만들거나 수정하지 않는다.
 */
import { Notice } from "obsidian";
import { BASE_FOLDER } from "../constants";
import type StellaEnginePlugin from "../main";
import type {
  GenerationProfileLite,
  ImageProfileLite,
  ChatMessage,
} from "./ai-service";
import {
  accountTier,
  clampIssueScale,
  snsAuthorKey,
  type PhoneAccountsFile,
  type PhoneMessage,
  type PhoneMessagesFile,
  type PhoneThread,
  type SessionStreamFile,
  type SnsAccount,
  type SnsAuthor,
  type SnsBoom,
  type SnsFeedFile,
  type SnsList,
  type SnsPost,
  type StreamChatItem,
  type StreamNodeReaction,
} from "../types/phone";
import type { StellaUserProfile } from "../types/user";
import { applyMacros } from "../util/macros";
import { splitImagePrompt } from "../util/image-char-prompts";
import { resolveMediaPrompt } from "../util/default-media-prompts";
import {
  PHONE_CAST_HEADER,
  PHONE_SNS_HEADER,
  PHONE_STREAM_DETECT_HEADER,
  PHONE_TUBE_HEADER,
  buildCastIoInstructions,
  buildSnsIoInstructions,
  buildPhoneTextIoInstructions,
  buildStreamDetectIoInstructions,
  buildTubeIoInstructions,
} from "../util/phone-prompts";
import { composeMediaPrompt } from "../util/media-prompt-body";
import { listPhoneContacts, type PhoneContact } from "../util/phone-contacts";
import { sawSnsPost } from "../util/phone-knows";
import { hiddenNodesOf, sendableText, sendableTextOf } from "../util/ai-body-text";
import type { StellaSession } from "../types/session";
import { pathToLeaf } from "../util/session-text";
import { composeInheritedSummary } from "../util/summarize-session";
import { resolveActiveLorebooks } from "../util/resolve-active-lorebooks";
import { matchLorebookEntries, type MatchedLorebookEntry } from "../util/lorebook-match";
import type { StellaLorebook } from "../types/lorebook";
import type { StellaScenario } from "../types/scenario";
import { uuidv4 } from "../util/uuid";
import { getSessionHostLeaves, isSessionHostView } from "../views/session-host";

export type PhoneSendResult = { ok: true } | { ok: false; error: string };

/** 문자 대상 — 시나리오 캐릭터 스레드 또는 엑스트라(모르는 번호) 스레드. */
export type PhoneSendTarget =
  | { kind: "scenario"; scenarioId: string }
  | { kind: "extra"; threadId: string };

// ─────────────────────── 폰 앱 등록 (v2 §9 확장 진입점) ───────────────────────

/** 공유 다이제스트 공급자 컨텍스트 (§8.1). */
export interface PhoneAppSharedContext {
  /** 시나리오 id — 주어지면 그 캐릭터의 "봤는지" 판정(§8.2)으로 거른다(1:1 문자). */
  knownBy?: string;
  /**
   * 이 다이제스트를 받아갈 앱 id (v3.1). 네트워크(SNS)로 갈 때는 접속 중인
   * 서버 밖의 소식을 실어 보내면 안 된다 — 공급자가 스스로 걸러야 한다.
   */
  forApp?: string;
}

/** 외부 폰 앱 화면 렌더 컨텍스트. */
export interface PhoneAppRenderContext {
  personaId: string;
  personaFile: string;
  plugin: StellaEnginePlugin;
  /** 앱 화면에서 홈으로 돌아가기. */
  goHome(): void;
}

/**
 * 폰 홈에 등록되는 앱 (§9). 내장 앱(메시지/네트워크/카메라/튜브)도 같은 레지스트리에
 * 등록해 홈 그리드·공유 허브·갱신 틱 배관을 공유한다 — 내장은 `render` 없이 내부
 * 화면으로 라우팅되고, 외부(서드파티) 앱만 `render` 로 자체 화면을 그린다.
 */
export interface PhoneApp {
  /** 외부 앱은 플러그인 id 접두를 붙인다 (예: "my-plugin:notes"). */
  id: string;
  name: string;
  /** Lucide 아이콘 이름. */
  icon: string;
  /**
   * 외부 앱 화면 렌더. 반환한 함수는 화면을 떠날 때 호출된다(정리). 내장 앱은 생략.
   */
  render?(
    container: HTMLElement,
    ctx: PhoneAppRenderContext
  ): void | (() => void);
  /** 홈 아이콘 LIVE 배지(빨간 점) 표시 여부. */
  liveBadge?(): boolean;
  /** 공유 다이제스트 공급자 (§8.1) — excludeApp 이 자기면 호출되지 않는다. */
  contributeSharedContext?(ctx: PhoneAppSharedContext): Promise<string>;
  /** 폰 갱신 틱 참여 (§9) — caps 준수 책임은 앱에 있다. */
  onRefresh?(reason: string): Promise<void>;
}

/** 내장 폰 앱 id — 홈 그리드 라우팅·공유 허브 excludeApp 키. */
export const PHONE_APP_MESSAGES = "stella:messages";
export const PHONE_APP_SNS = "stella:sns";
export const PHONE_APP_TUBE = "stella:tube";
export const PHONE_APP_CAMERA = "stella:camera";
export const PHONE_APP_SETTINGS = "stella:settings";
/** 내장 앱 id 집합 (외부 등록이 이 id 를 덮어쓰지 못하게). */
const BUILTIN_APP_IDS = new Set([
  PHONE_APP_MESSAGES,
  PHONE_APP_SNS,
  PHONE_APP_TUBE,
  PHONE_APP_CAMERA,
  PHONE_APP_SETTINGS,
]);

/** 답장 컨텍스트에 넣는 문자 이력 상한 기본값 (설정 `replyHistoryLimit`). */
const REPLY_HISTORY_LIMIT = 60;
/** 현재 세션 첨부 시 본문 꼬리 토큰 기본값 (설정 `sessionTailTokens`, v2). */
const SESSION_TAIL_TOKENS = 2000;

/**
 * SNS 재료 v2 (§6.5) — 확정 참가자(시나리오=인물) 몇 명을 뽑아 각자의 최근
 * 세션 요약+본문+활성 로어북을 첨부한다. 전부 설정으로 조절.
 */
const SNS_CONFIRMED_COUNT = 3;
const SNS_SUMMARY_TOKENS = 2000;
const SNS_BODY_TOKENS = 2000;
/** 랜덤 세션 (설정 켬 시) — 개수 고정, 항목 토큰은 확정값의 50%. */
const SNS_RANDOM_SESSION_COUNT = 2;
/** 프롬프트에 보여주는 최근 피드 발췌 수 (등급 내림차순 → 최신순). */
const SNS_FEED_EXCERPT = 20;
/** 같은 최상단 이슈가 유지될 수 있는 최대 배치 수 (§6.4 — 이후 강제 교체). */
const SNS_BOOM_MAX_TURNS = 10;
/** 반응 없는 배치가 이만큼 이어지면 최상단 이슈가 식어 은퇴한다 (§6.4). */
const SNS_BOOM_QUIET_RETIRE = 2;
/** 네트워크에 올리는 총 인원(확정 + 로스터 참고) — 로스터 = 총원 − 확정. */
const SNS_WORLD_ROSTER = 10;
/** 로스터 세계 1개 레퍼런스(설명 + 로어북 전체) 토큰 상한. */
const SNS_WORLD_REF_TOKENS = 1400;
/** 뷰어(페르소나) 목록에 넣는 1인 설명 토큰 상한. */
const SNS_VIEWER_DESC_TOKENS = 120;
/** 밀린 답장 판정 — 내 문자가 마지막인 채 이만큼 방치되면 갱신 틱이 답장을 재시도. */
const BACKLOG_REPLY_MS = 30 * 60_000;
/** 한 번의 답장을 빈 줄 기준으로 쪼갤 때의 말풍선 상한. */
const REPLY_BUBBLE_LIMIT = 4;

/** 스케줄러 틱 주기. */
const TICK_MS = 60_000;
/** 갱신 전역 스로틀 — 트리거가 겹쳐도 이 간격 안엔 1회만. */
const REFRESH_MIN_GAP_MS = 5 * 60_000;
/** 캐릭터가 먼저 문자할 수 있는 최소 침묵 시간 (스레드 마지막 문자 이후). */
const INITIATE_SILENCE_MS = 3 * 3_600_000;
/** 세션 중 랜덤 트리거 간격 (5~30분). */
const RANDOM_RANGE_MS: [number, number] = [5 * 60_000, 30 * 60_000];
/** 갱신 시 엑스트라(모르는 번호) 문자가 뽑힐 확률 (세션이 열려 있을 때만). */
const EXTRA_CHANCE = 0.2;
/** 같은 엑스트라 스레드로 이어 보내는 시간 창 — 지나면 새 "모르는 번호". */
const EXTRA_THREAD_REUSE_MS = 24 * 3_600_000;
/** 로어북 인물 스캔 (§V3-4) — 한 세계에서 등록할 인물 수 상한 기본값. */
const SNS_CAST_CAP = 12;
/** 로어북 인물 스캔에 첨부하는 그 세계 로어북 토큰 상한 기본값. */
const SNS_CAST_TOKENS = 4000;
/** 방송 시작 판정 스로틀 — 키워드가 연달아 걸려도 이 간격 안엔 1회만 판정한다. */
const STREAM_DETECT_MIN_GAP_MS = 3 * 60_000;
/** 방송 시작 판정에 첨부하는 최근 장면 토큰. */
const STREAM_DETECT_SCENE_TOKENS = 1200;

export class PhoneService {
  /** 스레드별 실행 중 가드 — 같은 스레드에 생성이 겹치지 않게. */
  private inFlight = new Set<string>();
  /** 갱신 실행 중 가드 + 마지막 갱신 시각 (전역 스로틀). */
  private refreshBusy = false;
  private lastRefreshAt = 0;
  /** 스케줄러 다음 기회 (in-memory — 옵시디언이 켜져 있을 때만 도는 트리거들). */
  private periodicNextAt: number | null = null;
  private randomNextAt: number | null = null;

  /** 홈에 뜨는 폰 앱 (§9) — 삽입 순서 유지, 내장 먼저. */
  private apps = new Map<string, PhoneApp>();

  constructor(private plugin: StellaEnginePlugin) {
    this.registerBuiltinApps();
  }

  // ─────────────────────── 폰 앱 레지스트리 (§9) ───────────────────────

  /**
   * 폰 홈에 앱을 등록한다 (§9). 반환 disposer 로 해제하면 홈에서 아이콘이 즉시
   * 사라진다. 내장 id 충돌·중복 id 는 무시. 외부 앱은 `render` 로 자체 화면을 그린다.
   */
  registerApp(app: PhoneApp): () => void {
    // 내장 id 예약, 중복 id 금지 (내장 앱은 registerBuiltinApps 가 직접 등록).
    if (BUILTIN_APP_IDS.has(app.id) || this.apps.has(app.id)) {
      console.warn(`[GGAI Stella] 폰 앱 id 중복/예약 무시: ${app.id}`);
      return () => {};
    }
    this.apps.set(app.id, app);
    this.plugin.store.trigger("phone-apps-changed");
    return () => {
      if (this.apps.get(app.id) === app) {
        this.apps.delete(app.id);
        this.plugin.store.trigger("phone-apps-changed");
      }
    };
  }

  /** 홈 그리드가 그릴 앱 목록 (내장 + 등록, 삽입 순서). */
  listApps(): PhoneApp[] {
    return [...this.apps.values()];
  }

  /** 진행 중 방송이 하나라도 있는가 (튜브 앱 LIVE 배지). */
  hasLiveStream(): boolean {
    return this.tubeLiveSessions.size > 0 || this.liveSessions.size > 0;
  }

  /** 내장 앱을 레지스트리에 등록 — 홈 그리드·공유 허브·배지 배관을 공유한다. */
  private registerBuiltinApps(): void {
    this.apps.set(PHONE_APP_MESSAGES, {
      id: PHONE_APP_MESSAGES,
      name: "메시지",
      icon: "message-circle",
      contributeSharedContext: () => this.sharedDigestMessages(),
    });
    this.apps.set(PHONE_APP_SNS, {
      id: PHONE_APP_SNS,
      name: "스텔라 네트워크",
      icon: "sparkles",
      contributeSharedContext: (ctx) => this.sharedDigestSns(ctx.knownBy),
    });
    this.apps.set(PHONE_APP_TUBE, {
      id: PHONE_APP_TUBE,
      name: "스텔라튜브",
      icon: "tv",
      liveBadge: () => this.hasLiveStream(),
      contributeSharedContext: (ctx) => this.sharedDigestTube(ctx.forApp),
    });
    this.apps.set(PHONE_APP_CAMERA, {
      id: PHONE_APP_CAMERA,
      name: "카메라",
      icon: "camera",
    });
    // 설정도 홈의 앱이다 (사용자 결정) — 모달이 아니라 다른 앱과 같은 화면.
    this.apps.set(PHONE_APP_SETTINGS, {
      id: PHONE_APP_SETTINGS,
      name: "설정",
      icon: "settings",
    });
  }

  // ─────────────────────────── 로그인/모델/연락처 ───────────────────────────

  /**
   * 폰 로그인 페르소나 — 전역 활성 페르소나와 독립 (폰 안에서만 유효).
   * 지정이 없거나 파일이 사라졌으면 전역 활성 페르소나로 폴백.
   */
  async getLoginPersona(): Promise<{
    userFile: string;
    profile: StellaUserProfile;
  }> {
    const configured = this.plugin.data.phone?.loginPersonaFile;
    if (configured) {
      const profile = await this.plugin.store.getUserProfile(configured);
      if (profile) return { userFile: configured, profile };
    }
    return this.plugin.resolveActiveUserProfile();
  }

  /** 폰 로그인 전환 — 전역 활성 페르소나·세션 기억은 절대 건드리지 않는다. */
  async setLoginPersona(userFile: string): Promise<void> {
    await this.plugin.savePluginData({
      phone: { ...(this.plugin.data.phone ?? {}), loginPersonaFile: userFile },
    });
    this.plugin.store.trigger("phone-login-changed");
  }

  /** 폰 생성 모델 — 폰 전용 프로필(챗만 유효), 없으면 기본 챗 프로필. */
  resolvePhoneProfile(): GenerationProfileLite | null {
    const id = this.plugin.data.phone?.modelProfileId;
    const configured = id ? this.plugin.ai.getProfileById(id) : null;
    if (configured && configured.kind === "chat") return configured;
    return this.plugin.ai.getDefaultChatProfile();
  }

  /**
   * 로그인 페르소나의 연락처 — 세션을 함께 한 시나리오 중 **등록된** 것만
   * (1회 필터). 등록되지 않은 캐릭터는 문자 목록에도, 선발신 대상에도 안 뜬다.
   */
  async listContacts(
    personaFile: string,
    personaId: string
  ): Promise<PhoneContact[]> {
    const all = await listPhoneContacts(this.plugin.store, personaFile, personaId);
    const data = await this.plugin.store.getPhoneMessages(personaId);
    const registered = effectiveRegisteredIds(data);
    return all.filter((c) => registered.has(c.scenarioId));
  }

  /** 연락처 등록 후보 — 세션을 함께 했지만 아직 등록하지 않은 시나리오. */
  async listContactCandidates(
    personaFile: string,
    personaId: string
  ): Promise<PhoneContact[]> {
    const all = await listPhoneContacts(this.plugin.store, personaFile, personaId);
    const data = await this.plugin.store.getPhoneMessages(personaId);
    const registered = effectiveRegisteredIds(data);
    return all.filter((c) => !registered.has(c.scenarioId));
  }

  /** 연락처 등록 — 이후 문자 목록/선발신 대상이 된다. */
  async registerContact(personaId: string, scenarioId: string): Promise<void> {
    const store = this.plugin.store;
    const data = await store.getPhoneMessages(personaId);
    const registered = effectiveRegisteredIds(data);
    if (registered.has(scenarioId)) return;
    registered.add(scenarioId);
    data.contacts = [...registered];
    await store.savePhoneMessages(personaId, data);
  }

  /** 연락처 해제 — 등록을 지우고 그 스레드(대화 이력)도 함께 삭제한다. */
  async unregisterContact(personaId: string, scenarioId: string): Promise<void> {
    const store = this.plugin.store;
    const data = await store.getPhoneMessages(personaId);
    const registered = effectiveRegisteredIds(data);
    registered.delete(scenarioId);
    data.contacts = [...registered];
    data.threads = data.threads.filter(
      (t) => !(t.kind === "scenario" && t.scenarioId === scenarioId)
    );
    await store.savePhoneMessages(personaId, data);
  }

  /** 폰 이미지 모델 (PH5) — 지정 프로필, 없으면 기본 이미지 프로필. 없으면 null. */
  resolveImageProfile(): ImageProfileLite | null {
    const list = this.plugin.ai.listImageProfiles();
    const id = this.plugin.data.phone?.imageProfileId;
    const configured = id ? list.find((p) => p.id === id) : null;
    return configured ?? list.find((p) => p.isDefault) ?? list[0] ?? null;
  }

  // ─────────────────────────── 카메라/갤러리 (PH5) ───────────────────────────

  /**
   * 카메라 촬영 — 입력 텍스트로 이미지 생성 → PHONE/assets 저장 + 폰 갤러리 등록.
   * 기본 모드 = 입력을 장면 묘사(본문)로 보고 삽화 프롬프트 생성 LLM 을 거친다
   * (전역 삽화 설정의 모델/프롬프트/로어북 재사용). direct = 입력을 이미지
   * 프롬프트로 그대로 전달. 캡션 = 장면 묘사 + 생성된 이미지 프롬프트 병기
   * (실제 찍힌 인물·상황 정보 보강 — v2 §5 출처 A).
   */
  async captureImage(
    prompt: string,
    opts?: { direct?: boolean }
  ): Promise<PhoneSendResult> {
    const p = prompt.trim();
    if (!p) return { ok: false, error: "내용을 입력하세요." };
    if (!this.plugin.ai.isAvailable()) {
      return { ok: false, error: "GGAI Core 가 활성화되어 있지 않습니다." };
    }
    const profile = this.resolveImageProfile();
    if (!profile) {
      return { ok: false, error: "Core 이미지 프로필이 없습니다." };
    }
    let imagePrompt = p;
    if (opts?.direct !== true) {
      const gen = await this.plugin.illustration.generatePromptFromText(p);
      if (!gen.ok) return { ok: false, error: gen.error };
      imagePrompt = gen.prompt;
    }
    // 캡션 = 장면 묘사 + 실제 생성 프롬프트 (v2 §5 출처 A) — 묘사만으로는
    // 사진에 실제로 뭐가 찍혔는지(인물·구도) 정보가 부족하다.
    const caption =
      imagePrompt !== p ? `${p}\n[image prompt] ${imagePrompt}` : p;
    let data: string | undefined;
    try {
      // 삽화와 같은 지침으로 뽑은 프롬프트라 `|` 뒤는 캐릭터별 프롬프트다.
      const split = splitImagePrompt(imagePrompt);
      const res = await this.plugin.ai.image({
        profileId: profile.id,
        prompt: split.prompt,
        charCaptions: split.charCaptions.length ? split.charCaptions : undefined,
        label: "스텔라 폰 카메라",
      });
      data = res.images[0]?.data;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `촬영 실패: ${msg}` };
    }
    if (!data) return { ok: false, error: "이미지 응답이 비어 있습니다." };
    const file = await this.plugin.store.savePhoneAsset(
      `camera-${Date.now()}.png`,
      base64ToArrayBuffer(data)
    );
    await this.addGalleryItem({ file, caption, source: "camera" });
    return { ok: true };
  }

  private async addGalleryItem(item: {
    file: string;
    caption: string;
    source: "camera" | "upload" | "sns";
  }): Promise<void> {
    const store = this.plugin.store;
    const gallery = await store.getPhoneGallery();
    gallery.items.push({
      id: uuidv4(),
      file: item.file,
      caption: item.caption,
      source: item.source,
      createdAt: Date.now(),
    });
    await store.savePhoneGallery(gallery);
  }

  /** 이 스레드에 지금 생성 중인지 (뷰의 "입력 중…" 표시용). */
  isReplying(personaId: string, targetKey: string): boolean {
    return this.inFlight.has(`${personaId}:${targetKey}`);
  }

  /** 대상 → 스레드 키 (inFlight/뷰 공용). */
  static targetKey(target: PhoneSendTarget): string {
    return target.kind === "scenario" ? target.scenarioId : target.threadId;
  }

  // ─────────────────────────── 보내기 (사용자 → 답장) ───────────────────────────

  /**
   * 문자 전송 → 상대 답장 생성까지 한 흐름.
   * 사용자 문자는 즉시 저장(이벤트로 화면 반영)되고, 답장은 생성이 끝나는 대로
   * 같은 스레드에 저장된다. 실패해도 사용자 문자는 남는다 (재시도 = 그냥 다시 전송).
   */
  async sendMessage(opts: {
    personaId: string;
    personaFile: string;
    target: PhoneSendTarget;
    text: string;
    /** 첨부 사진 — registerGallery 면 (새 업로드) 폰 갤러리에도 등록. */
    image?: { asset: string; caption: string; registerGallery?: boolean };
  }): Promise<PhoneSendResult> {
    const key = `${opts.personaId}:${PhoneService.targetKey(opts.target)}`;
    if (this.inFlight.has(key)) {
      return { ok: false, error: "이미 답장을 기다리는 중입니다." };
    }
    const text = opts.text.trim();
    if (!text && !opts.image) {
      return { ok: false, error: "보낼 내용이 없습니다." };
    }
    if (!this.plugin.ai.isAvailable()) {
      return { ok: false, error: "GGAI Core 가 활성화되어 있지 않습니다." };
    }
    const profile = this.resolvePhoneProfile();
    if (!profile) {
      return { ok: false, error: "사용 가능한 챗 모델 프로필이 없습니다." };
    }

    // 현재 세션 첨부 — 열려 있는 세션 중 "이 캐릭터 + 이 페르소나" 세션이 있으면
    // 그 장면이 함께 간다 (같이 있는데 문자하면 캐릭터가 그 상황을 안다).
    const attached =
      opts.target.kind === "scenario"
        ? await this.findAttachedSession(opts.target.scenarioId, opts.personaFile)
        : null;

    // 1) 사용자 문자 저장 (이벤트 → 폰 화면 즉시 반영).
    const store = this.plugin.store;
    const data = await store.getPhoneMessages(opts.personaId);
    const thread = resolveTargetThread(data, opts.target);
    if (!thread) return { ok: false, error: "스레드를 찾을 수 없습니다." };
    if (opts.image?.registerGallery) {
      await this.addGalleryItem({
        file: opts.image.asset,
        caption: opts.image.caption || firstLine(text) || "사진",
        source: "upload",
      });
    }
    thread.messages.push({
      id: uuidv4(),
      from: "persona",
      text,
      createdAt: Date.now(),
      ...(attached ? { sessionFile: attached.sessionFile } : {}),
      ...(opts.image
        ? {
            image: {
              asset: opts.image.asset,
              caption: opts.image.caption || firstLine(text) || "사진",
            },
          }
        : {}),
    });
    await store.savePhoneMessages(opts.personaId, data);

    // 2) 답장 생성.
    this.inFlight.add(key);
    this.plugin.store.trigger("phone-replying-changed", opts.personaId);
    try {
      const system =
        opts.target.kind === "scenario"
          ? await this.buildScenarioSystemPrompt({
              personaId: opts.personaId,
              personaFile: opts.personaFile,
              scenarioId: opts.target.scenarioId,
              attachedBodyTail: attached?.bodyTail,
              mode: "reply",
            })
          : await this.buildExtraSystemPrompt(opts.personaFile, null);
      if ("error" in system) return { ok: false, error: system.error };
      const result = await this.generateIntoThread({
        personaId: opts.personaId,
        target: opts.target,
        profile,
        system: system.text,
        stripPrefix: system.charName,
      });
      // 답장이 한참 뒤 도착하면 (시간차 배달) 사용자가 폰을 떠났을 수 있으니
      // 도착 시각에 알림을 예약한다.
      return result;
    } finally {
      this.inFlight.delete(key);
      this.plugin.store.trigger("phone-replying-changed", opts.personaId);
    }
  }

  // ─────────────────────────── 갱신 (PH2 — 수신 문자) ───────────────────────────

  /**
   * 스케줄러 시작 — 플러그인 onload 에서 1회. 정기/세션 중 랜덤 트리거는
   * 옵시디언이 켜져 있을 때만 의미가 있으므로 in-memory 예약으로 충분하다
   * (재시작 캐치업 없음 — 선채팅과 달리 밀린 문자를 몰아 받지 않는다).
   * 방송(PH4) 라이브 상태 스냅샷도 여기서 구독한다 (세션 메뉴의 동기 판정용).
   */
  startScheduler(): void {
    this.plugin.registerInterval(
      window.setInterval(() => {
        void this.tick().catch((err) =>
          console.warn("[GGAI Stella] 폰 갱신 틱 실패:", err)
        );
      }, TICK_MS)
    );
    this.plugin.registerEvent(
      this.plugin.store.on("sns-feed-changed", () => {
        void this.recomputeLiveSessions().catch(() => {});
      })
    );
    // 스텔라튜브 방송 상태 스냅샷 (v2) — stream.json 변화에 동기 유지.
    this.plugin.registerEvent(
      this.plugin.store.on("session-stream-changed", () => {
        void this.recomputeTubeLiveSessions().catch(() => {});
      })
    );
    // 방송 중인 세션이 삭제되면 방송도 끝낸다.
    this.plugin.registerEvent(
      this.plugin.store.on("session-deleted", (file: string) => {
        if (this.isSessionLive(file)) {
          void this.endStream(file).catch(() => {});
        }
      })
    );
    void this.recomputeLiveSessions().catch(() => {});
    void this.recomputeTubeLiveSessions().catch(() => {});
  }

  private async tick(): Promise<void> {
    // 폰 확장이 꺼져 있으면 배경 갱신도 멈춘다(완전 비활성화).
    if (!this.plugin.isExtensionEnabled("stella:phone")) return;
    const t = this.plugin.data.phone?.triggers;
    const now = Date.now();

    // 정기 갱신.
    if (t?.periodic === true) {
      const gapMs = Math.max(5, t.periodicMinutes ?? 60) * 60_000;
      if (this.periodicNextAt === null) {
        this.periodicNextAt = now + gapMs;
      } else if (now >= this.periodicNextAt) {
        this.periodicNextAt = now + gapMs;
        await this.refresh("periodic");
      }
    } else {
      this.periodicNextAt = null;
    }

    // 세션 중 랜덤 — 세션 창이 열려 있는 동안만 시계가 돈다.
    if (t?.randomInSession === true) {
      const sessionOpen = getSessionHostLeaves(this.plugin.app.workspace).some(
        (leaf) => isSessionHostView(leaf.view) && leaf.view.getSessionFile()
      );
      if (!sessionOpen) {
        this.randomNextAt = null;
      } else if (this.randomNextAt === null) {
        this.randomNextAt = now + pickRange(RANDOM_RANGE_MS);
      } else if (now >= this.randomNextAt) {
        this.randomNextAt = now + pickRange(RANDOM_RANGE_MS);
        // 열린 세션이 접속 중인 서버에 없으면 네트워크는 건드리지 않는다 (v3.1).
        const open = this.firstOpenSessionFile();
        const sns = open
          ? await this.isSessionFileInActiveServer(open)
          : false;
        await this.refresh("random", { sns });
      }
    } else {
      this.randomNextAt = null;
    }
  }

  /**
   * 갱신 1회 — 캐릭터 또는 엑스트라가 먼저 보내는 문자 1통을 시도한다.
   * 트리거 게이트/전역 스로틀/미응답 상한을 전부 통과해야 실제로 생성한다.
   * 실패는 조용히 (자동 경로 — 사용자를 방해하지 않는다).
   */
  async refresh(
    reason: "open" | "periodic" | "random" | "keyword",
    opts?: {
      /**
       * SNS 활동 포함 여부 (v3.1, 기본 true). 활성 서버에 담기지 않은 세션에서
       * 걸린 트리거는 문자·방송만 돌리고 네트워크에는 참여하지 않는다.
       */
      sns?: boolean;
    }
  ): Promise<void> {
    const t = this.plugin.data.phone?.triggers;
    const enabled =
      reason === "open"
        ? t?.onOpen !== false
        : reason === "periodic"
          ? t?.periodic === true
          : reason === "random"
            ? t?.randomInSession === true
            : t?.keyword === true;
    if (!enabled) return;
    if (this.refreshBusy) return;
    const now = Date.now();
    if (now - this.lastRefreshAt < REFRESH_MIN_GAP_MS) return;
    if (!this.plugin.ai.isAvailable()) return;
    const profile = this.resolvePhoneProfile();
    if (!profile) return;

    this.refreshBusy = true;
    this.lastRefreshAt = now;
    try {
      const { userFile, profile: persona } = await this.getLoginPersona();
      await this.tryIncomingText(persona, userFile, profile);
      // 방송 화면 동기화 (PH4) — 라이브 방송의 본문을 그 세션 최근 장면으로 갱신.
      await this.syncLiveStreams();
      // SNS 활동 (PH3) — 상한 0 이면 자동 갱신 끔.
      if (opts?.sns !== false && (this.plugin.data.phone?.snsPerRefresh ?? 10) > 0) {
        await this.generateSnsActivity(persona, userFile, profile, {
          notify: true,
        });
      }
      // 등록 앱 갱신 참여 (§9) — caps 준수는 앱 책임, 실패는 격리.
      await this.runAppRefresh(reason);
    } finally {
      this.refreshBusy = false;
    }
  }

  /** 등록된 외부 폰 앱의 갱신 훅 실행 (내장 앱은 onRefresh 없음). */
  private async runAppRefresh(reason: string): Promise<void> {
    for (const app of this.listApps()) {
      if (!app.onRefresh) continue;
      await app.onRefresh(reason).catch((err) =>
        console.warn(`[GGAI Stella] 폰 앱 갱신 실패(${app.id}):`, err)
      );
    }
  }

  /**
   * 수동 새로고침 (§5) — 폰 새로고침 버튼. 스로틀·트리거 게이트를 건너뛰고
   * 지금 바로 갱신한다. caps 와 busy 가드는 유지. 결과는 버튼 상태/알림용.
   *
   * **보고 있는 앱만 갱신한다** — 뷰가 지금 화면에 맞는 scope 를 넘긴다. 방송
   * 채팅은 원래 "세션이 진행될 때"만 생기는데, 전역 새로고침이 네트워크 화면에서도
   * 진행 중인 모든 방송에 채팅 생성을 쏘고 있었다(보지도 않는 방송에 요청·비용).
   *  - `sns`  = SNS 새 글·댓글만
   *  - `tube` = 지금 보고 있는 방송(sessionFile 미지정이면 진행 중 전부)의 현재
   *             노드에 채팅 이어 붙이기
   *  - `all`  = 둘 다 (홈 화면)
   */
  async manualRefresh(
    scope: { sns?: boolean; tube?: boolean; tubeSessionFile?: string } = {
      sns: true,
      tube: true,
    }
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.plugin.ai.isAvailable()) {
      return { ok: false, error: "GGAI Core 가 활성화되어 있지 않습니다." };
    }
    const profile = this.resolvePhoneProfile();
    if (!profile) return { ok: false, error: "챗 모델 프로필이 없습니다." };
    const { userFile, profile: persona } = await this.getLoginPersona();
    // SNS 새 글·댓글.
    if (scope.sns && (this.plugin.data.phone?.snsPerRefresh ?? 10) > 0) {
      await this.generateSnsActivity(persona, userFile, profile, {
        notify: false,
      }).catch((err) =>
        console.warn("[GGAI Stella] 수동 새로고침 SNS 실패:", err)
      );
    }
    // 진행 중 방송 — 지금 장면에 채팅을 더 받는다 (같은 노드 이어 붙이기).
    if (scope.tube) {
      const files = scope.tubeSessionFile
        ? this.tubeLiveSessions.has(scope.tubeSessionFile)
          ? [scope.tubeSessionFile]
          : []
        : [...this.tubeLiveSessions];
      for (const f of files) {
        await this.onSessionNodeGenerated(f, { force: true }).catch((err) =>
          console.warn("[GGAI Stella] 수동 새로고침 방송 실패:", err)
        );
      }
    }
    // 등록 앱 갱신 참여 (§9).
    await this.runAppRefresh("manual");
    return { ok: true };
  }

  /** 갱신의 문자 파트 — 캐릭터/엑스트라가 먼저 보내는 문자 1통 시도. */
  private async tryIncomingText(
    persona: StellaUserProfile,
    userFile: string,
    profile: GenerationProfileLite
  ): Promise<void> {
    const now = Date.now();
    const data = await this.plugin.store.getPhoneMessages(persona.id);

    // 미응답 상한 — 답장 안 한 수신 문자 스레드가 쌓여 있으면 쉰다.
    const cap = this.plugin.data.phone?.maxUnanswered ?? 2;
    if (cap > 0 && countUnansweredThreads(data) >= cap) return;

    const contacts = await this.listContacts(userFile, persona.id);

    // 밀린 답장 (v2 §3.2) — 읽씹(read:false)됐거나 답장이 오지 않은 채 남은
    // 스레드(내 문자가 마지막)를 우선 처리한다. 즉답과 구분되게 30분 이상
    // 방치된 것만.
    const backlog = contacts.filter((c) => {
      const thread = data.threads.find(
        (th) => th.kind === "scenario" && th.scenarioId === c.scenarioId
      );
      const last = thread?.messages[thread.messages.length - 1];
      return (
        !!last &&
        last.from === "persona" &&
        now - last.createdAt >= BACKLOG_REPLY_MS
      );
    });
    if (backlog.length > 0) {
      const picked = pickWeightedByRank(backlog);
      await this.sendBacklogReply(persona, userFile, profile, picked);
      return;
    }

    // 엑스트라(모르는 번호) — 세션이 열려 있을 때만, 낮은 확률로.
    const openSession = await this.findAnyOpenSessionOfPersona(userFile);
    if (openSession && Math.random() < EXTRA_CHANCE) {
      await this.sendExtraText(persona, userFile, profile, openSession.bodyTail);
      return;
    }

    // 캐릭터 발신 — **등록된 연락처만** 대상 (침묵이 충분히 긴/첫 스레드),
    // 최근 활동 가중 랜덤으로 1명.
    const eligible = contacts.filter((c) => {
      const thread = data.threads.find(
        (th) => th.kind === "scenario" && th.scenarioId === c.scenarioId
      );
      const last = thread?.messages[thread.messages.length - 1];
      if (!last) return true; // 첫 문자
      if (last.from === "other") {
        // 이어 보내기 (v2 §3.2) — 답 없는 스레드에도 낮은 확률로 한 번 더.
        // 연속 2통 상한, 침묵 조건 동일, 가중치는 코인 플립으로 절반.
        const msgs = thread!.messages;
        let trailing = 0;
        for (let i = msgs.length - 1; i >= 0 && msgs[i].from === "other"; i--) {
          trailing++;
        }
        if (trailing >= 2) return false;
        if (now - last.createdAt < INITIATE_SILENCE_MS) return false;
        return Math.random() < 0.5;
      }
      return now - last.createdAt >= INITIATE_SILENCE_MS;
    });
    if (eligible.length === 0) return;
    const picked = pickWeightedByRank(eligible);
    await this.sendCharacterInitiation(persona, userFile, profile, picked);
  }

  /**
   * 밀린 답장 (v2 §3.2) — 읽씹/미응답으로 남은 스레드에 답장을 다시 시도한다.
   * 재료·경로는 일반 답장(reply 모드)과 동일.
   */
  private async sendBacklogReply(
    persona: StellaUserProfile,
    personaFile: string,
    profile: GenerationProfileLite,
    contact: PhoneContact
  ): Promise<void> {
    const key = `${persona.id}:${contact.scenarioId}`;
    if (this.inFlight.has(key)) return;
    this.inFlight.add(key);
    this.plugin.store.trigger("phone-replying-changed", persona.id);
    try {
      const attached = await this.findAttachedSession(
        contact.scenarioId,
        personaFile
      );
      const system = await this.buildScenarioSystemPrompt({
        personaId: persona.id,
        personaFile,
        scenarioId: contact.scenarioId,
        attachedBodyTail: attached?.bodyTail,
        mode: "reply",
      });
      if ("error" in system) return;
      const result = await this.generateIntoThread({
        personaId: persona.id,
        target: { kind: "scenario", scenarioId: contact.scenarioId },
        profile,
        system: system.text,
        stripPrefix: system.charName,
      });
      if (result.ok) this.notifyIncoming(contact.name);
    } finally {
      this.inFlight.delete(key);
      this.plugin.store.trigger("phone-replying-changed", persona.id);
    }
  }

  /** 캐릭터가 먼저 보내는 문자 1통. */
  private async sendCharacterInitiation(
    persona: StellaUserProfile,
    personaFile: string,
    profile: GenerationProfileLite,
    contact: PhoneContact
  ): Promise<void> {
    const key = `${persona.id}:${contact.scenarioId}`;
    if (this.inFlight.has(key)) return;
    this.inFlight.add(key);
    this.plugin.store.trigger("phone-replying-changed", persona.id);
    try {
      const attached = await this.findAttachedSession(
        contact.scenarioId,
        personaFile
      );
      const system = await this.buildScenarioSystemPrompt({
        personaId: persona.id,
        personaFile,
        scenarioId: contact.scenarioId,
        attachedBodyTail: attached?.bodyTail,
        mode: "initiate",
      });
      if ("error" in system) return;
      const result = await this.generateIntoThread({
        personaId: persona.id,
        target: { kind: "scenario", scenarioId: contact.scenarioId },
        profile,
        system: system.text,
        stripPrefix: system.charName,
      });
      if (result.ok) this.notifyIncoming(contact.name);
    } finally {
      this.inFlight.delete(key);
      this.plugin.store.trigger("phone-replying-changed", persona.id);
    }
  }

  /** 엑스트라(모르는 번호) 문자 1통 — 현재 세션 분위기를 재료로. */
  private async sendExtraText(
    persona: StellaUserProfile,
    personaFile: string,
    profile: GenerationProfileLite,
    sceneTail: string
  ): Promise<void> {
    const store = this.plugin.store;
    const data = await store.getPhoneMessages(persona.id);
    // 최근 엑스트라 스레드가 살아 있으면 이어 보내고, 아니면 새 "모르는 번호".
    const now = Date.now();
    let thread = [...data.threads]
      .reverse()
      .find(
        (t) =>
          t.kind === "extra" &&
          now - (t.messages[t.messages.length - 1]?.createdAt ?? t.createdAt) <
            EXTRA_THREAD_REUSE_MS
      );
    if (!thread) {
      thread = {
        id: uuidv4(),
        kind: "extra",
        extraName: "알 수 없는 번호",
        messages: [],
        createdAt: now,
      };
      data.threads.push(thread);
      await store.savePhoneMessages(persona.id, data);
    }

    const key = `${persona.id}:${thread.id}`;
    if (this.inFlight.has(key)) return;
    this.inFlight.add(key);
    this.plugin.store.trigger("phone-replying-changed", persona.id);
    try {
      const system = await this.buildExtraSystemPrompt(personaFile, sceneTail);
      if ("error" in system) return;
      const result = await this.generateIntoThread({
        personaId: persona.id,
        target: { kind: "extra", threadId: thread.id },
        profile,
        system: system.text,
        stripPrefix: null,
      });
      if (result.ok) this.notifyIncoming("알 수 없는 번호");
    } finally {
      this.inFlight.delete(key);
      this.plugin.store.trigger("phone-replying-changed", persona.id);
    }
  }

  // ─────────────────────────── 스텔라튜브 방송 (v2 §7) ───────────────────────────

  /**
   * 라이브 방송 스냅샷 — 세션 메뉴가 동기적으로 읽는다.
   * `liveSessions` 는 구 SNS 게시글 내장 방송(v1, 레거시 표시 유지),
   * `tubeLiveSessions` 는 stream.json 방송(v2). 새 방송은 전부 v2 경로.
   */
  private liveSessions = new Set<string>();
  private tubeLiveSessions = new Set<string>();
  /**
   * 가장 최근 종료된 방송 (공유 다이제스트 "최근 방송" 소스용, v2 §8.1) —
   * 볼트 스캔을 피하려고 in-memory 로만 추적한다(앱 재시작 시 리셋 = 무방).
   */
  private lastEndedStream: { sessionFile: string; streamer: string } | null =
    null;
  /** 튜브 반응 생성 중 가드 — 노드 생성이 몰려도 1개씩. */
  private tubeBusy = false;
  /** 방송 시작 판정 가드 + 마지막 판정 시각 (키워드가 연달아 걸릴 때 스로틀). */
  private streamDetectBusy = false;
  private lastStreamDetectAt = 0;

  isSessionLive(sessionFile: string): boolean {
    return (
      this.tubeLiveSessions.has(sessionFile) || this.liveSessions.has(sessionFile)
    );
  }

  private async recomputeLiveSessions(): Promise<void> {
    const feed = await this.plugin.store.getSnsFeed();
    this.liveSessions = new Set(
      feed.posts
        .filter((p) => p.stream?.live)
        .map((p) => p.stream!.sessionFile)
    );
  }

  private async recomputeTubeLiveSessions(): Promise<void> {
    const streams = await this.plugin.store.listSessionStreams();
    this.tubeLiveSessions = new Set(
      streams.filter((s) => s.stream.live).map((s) => s.sessionFile)
    );
  }

  /** 세션 메뉴/커맨드 진입점 — 방송 중이면 끄고, 아니면 켠다. */
  async toggleStream(
    sessionFile: string
  ): Promise<{ ok: true; live: boolean } | { ok: false; error: string }> {
    if (this.isSessionLive(sessionFile)) {
      await this.endStream(sessionFile);
      return { ok: true, live: false };
    }
    const result = await this.startStream(sessionFile);
    return result.ok ? { ok: true, live: true } : result;
  }

  /**
   * 스텔라튜브 방송 시작 (v2 §7.2) — 세션 옆 stream.json 생성. 볼트에 동시
   * 1개만. streamer 미지정 = 로그인 페르소나 계정(수동 시작). 시작 직후
   * 오프닝 반응 1회 시도. 같은 세션에서 다시 방송하면 이전 다시보기를 덮는다.
   */
  async startStream(
    sessionFile: string,
    streamer?: SessionStreamFile["streamer"]
  ): Promise<PhoneSendResult> {
    if (this.plugin.data.phone?.tubeEnabled === false) {
      return { ok: false, error: "스텔라튜브가 꺼져 있습니다." };
    }
    const store = this.plugin.store;
    // 방송은 **세션당 1개**다(파일이 세션 옆 stream.json 하나). 볼트 전체에 1개만
    // 두던 제한은 없앴다 — 다른 시나리오 세션으로 옮겨 놀 때도 방송을 못 켜는
    // 말이 안 되는 상황이 됐다(사용자 지적). 쉬고 있는 방송은 비용이 0이다
    // (반응은 그 세션에 새 노드가 생길 때만 생성된다).
    if (this.isSessionLive(sessionFile)) {
      return { ok: false, error: "이 세션은 이미 방송 중입니다." };
    }
    const session = await store.getSession(sessionFile);
    if (!session) return { ok: false, error: "세션을 불러올 수 없습니다." };

    let st = streamer;
    if (!st) {
      // 수동 시작 — 스트리머 = 로그인 페르소나 계정 (없으면 만들어 귀속).
      // 계정은 서버 소속이라 활성 서버 기준으로 찾는다. 서버가 없어도 방송은
      // 돌아간다(계정 없이 기본 시청자 수로 시작).
      const { profile: persona } = await this.getLoginPersona();
      const listId = this.activeSnsListId();
      const accounts = await store.getPhoneAccounts();
      let acc = listId
        ? accounts.accounts.find(
            (a) =>
              a.kind === "persona" &&
              a.scenarioId === persona.id &&
              a.listId === listId
          )
        : undefined;
      if (!acc && listId) {
        acc = {
          id: `acc_${uuidv4()}`,
          kind: "persona",
          scenarioId: persona.id,
          name: persona.name?.trim() || "User",
          followers: 50 + Math.floor(Math.random() * 150),
          listId,
          firstSeen: Date.now(),
          lastActive: Date.now(),
          postCount: 0,
        };
        accounts.accounts.push(acc);
        await store.savePhoneAccounts(accounts);
      }
      st = {
        kind: "persona",
        ...(acc ? { accountId: acc.id } : {}),
        name: persona.name?.trim() || "User",
      };
    }
    // 시작 시청자 = 스트리머 팔로워 × 1~3% (§7.3) — 이후 노드마다 모델 제시를
    // 직전값 대비 ±60% 로 클램프.
    const accounts = await store.getPhoneAccounts();
    const followers =
      (st.accountId
        ? accounts.accounts.find((a) => a.id === st!.accountId)?.followers
        : undefined) ?? 100;
    const startViewers = Math.max(
      5,
      Math.round(followers * (0.01 + Math.random() * 0.02))
    );
    const stream: SessionStreamFile = {
      version: 1,
      streamId: uuidv4(),
      streamer: st,
      live: true,
      startedNodeId: session.meta.activeLeafId,
      startViewers,
      nodes: {},
      startedAt: Date.now(),
    };
    await store.saveSessionStream(sessionFile, stream);
    this.tubeLiveSessions.add(sessionFile);
    // 오프닝 반응 — 방송이 켜진 순간의 첫 채팅 1회 (실패는 조용히).
    void this.onSessionNodeGenerated(sessionFile).catch((err) =>
      console.warn("[GGAI Stella] 스텔라튜브 오프닝 반응 실패:", err)
    );
    return { ok: true };
  }

  /**
   * 방송 종료 — stream.json 은 다시보기로 남는다. 수동 종료는 즉시
   * (closing 2연속 판정은 자동 경로 전용). 레거시 v1 게시글 방송도 함께 끈다.
   */
  async endStream(sessionFile: string): Promise<void> {
    const store = this.plugin.store;
    const stream = await store.getSessionStream(sessionFile);
    if (stream?.live) {
      stream.live = false;
      stream.endedAt = Date.now();
      await store.saveSessionStream(sessionFile, stream);
      this.lastEndedStream = {
        sessionFile,
        streamer: stream.streamer.name,
      };
    }
    this.tubeLiveSessions.delete(sessionFile);
    const feed = await store.getSnsFeed();
    let changed = false;
    for (const p of feed.posts) {
      if (p.stream?.live && p.stream.sessionFile === sessionFile) {
        p.stream.live = false;
        changed = true;
      }
    }
    this.liveSessions.delete(sessionFile);
    if (changed) await store.saveSnsFeed(feed);
  }

  /**
   * 그 세션 장면에 실제로 있는 인물 명부 — 자동 방송의 스트리머 후보다.
   * 호스트 시나리오 + (그룹 세션이면) 멤버 전원 + 장면 본문에 이름이 실제로
   * 등장하는 기존 계정(로어북 조연 등). 뷰어(로그인 페르소나)는 후보가 아니다 —
   * 페르소나 방송은 수동 버튼 전용이다.
   */
  private async collectSceneCast(
    sessionFile: string,
    sceneText?: string
  ): Promise<{
    names: string[];
    resolve: (name: string) => SessionStreamFile["streamer"] | null;
  }> {
    const store = this.plugin.store;
    const session = await store.getSession(sessionFile);
    const scenarios = await store
      .getScenarios()
      .catch((): Awaited<ReturnType<typeof store.getScenarios>> => []);
    const accountsFile = await store.getPhoneAccounts();
    const { profile: persona } = await this.getLoginPersona();
    const viewerName = (persona.name ?? "").trim().toLowerCase();

    const cast = new Map<string, { name: string; scenarioId?: string }>();
    const addScenario = (id: string | undefined) => {
      if (!id) return;
      const name = scenarios
        .find((i) => i.scenario.data?.extensions?.stella?.id === id)
        ?.scenario.data?.name?.trim();
      const key = name?.toLowerCase();
      if (!name || !key || key === viewerName || cast.has(key)) return;
      cast.set(key, { name, scenarioId: id });
    };

    addScenario(session?.meta.scenarioId);
    const groupId = session?.meta.groupId;
    if (groupId) {
      const group = await store
        .getGroupById(groupId)
        .catch(() => null)
        .then((g) => g?.group);
      for (const m of group?.members ?? []) addScenario(m.scenarioId);
    }
    // 판정에 쓸 장면 텍스트 — 호출자가 안 주면 세션 본문 tail 로 만든다
    // (SNS 배치 경로도 장면 등장 인물 매칭이 되도록).
    let scene = sceneText ?? "";
    if (!scene && session) {
      try {
        scene = (await sendableTextOf(store, sessionFile, session)).slice(-8000);
      } catch {
        scene = "";
      }
    }
    const hay = scene.toLowerCase();
    // 장면에 이름이 실제로 등장하는 기존 계정 — 카드가 없는 로어북 인물도
    // 계정이 있으면 스트리머가 될 수 있다.
    if (hay) {
      for (const acc of accountsFile.accounts) {
        if (acc.kind === "persona") continue;
        const name = acc.name.trim();
        const key = name.toLowerCase();
        if (!name || key === viewerName || cast.has(key)) continue;
        if (hay.includes(key)) {
          cast.set(key, {
            name,
            ...(acc.scenarioId ? { scenarioId: acc.scenarioId } : {}),
          });
        }
      }
    }

    const resolve = (raw: string): SessionStreamFile["streamer"] | null => {
      const name = (raw ?? "").trim();
      const key = name.toLowerCase();
      const hit = cast.get(key);
      if (hit) {
        const acc = accountsFile.accounts.find(
          (a) =>
            a.kind !== "persona" &&
            (hit.scenarioId
              ? a.scenarioId === hit.scenarioId
              : a.name.trim().toLowerCase() === hit.name.toLowerCase())
        );
        return {
          kind: "character",
          ...(acc ? { accountId: acc.id } : {}),
          name: hit.name,
        };
      }
      // 명부 밖이라도 **장면에 그 이름이 실제로 등장**하면 인정 — 계정이 아직
      // 없는 로어북 조연이 방송을 켠 경우. 뷰어(페르소나)는 여전히 불가.
      if (name.length >= 2 && key !== viewerName && hay.includes(key)) {
        return { kind: "character", name };
      }
      return null;
    };

    return { names: [...cast.values()].map((c) => c.name), resolve };
  }

  /**
   * 방송 판정 참고 자료 — 본문 생성에 들어가는 정보와 같은 축: 카드 설명(호스트 +
   * 그룹 멤버) + 그 장면에서 활성화된 로어북 + 페르소나(뷰어) 설명. 장면 속
   * 인물이 누구인지 모델이 알아야 스트리머를 제대로 지목한다.
   */
  private async buildStreamDetectReference(
    session: StellaSession,
    scene: string,
    personaName: string,
    personaDesc: string,
    count: (s: string) => number
  ): Promise<string> {
    const store = this.plugin.store;
    const parts: string[] = [];
    const scenarios = await store
      .getScenarios()
      .catch((): Awaited<ReturnType<typeof store.getScenarios>> => []);
    const findSc = (id: string | undefined) =>
      id
        ? scenarios.find((i) => i.scenario.data?.extensions?.stella?.id === id)
        : undefined;
    const pushCard = (sc: ReturnType<typeof findSc>, budget: number) => {
      const name = sc?.scenario.data?.name?.trim();
      const descRaw = (sc?.scenario.data as { description?: string } | undefined)
        ?.description;
      if (!name || !descRaw) return;
      const desc = trimToTokens(
        applyMacros(descRaw, {
          char: name,
          user: personaName,
          variables: {},
        }).trim(),
        budget,
        count,
        "head"
      );
      if (desc) parts.push(`### ${name}\n${desc}`);
    };

    const host = findSc(session.meta.scenarioId);
    pushCard(host, 600);
    const gid = session.meta.groupId;
    if (gid) {
      const group = await store
        .getGroupById(gid)
        .catch(() => null)
        .then((g) => g?.group);
      for (const m of group?.members ?? []) {
        if (m.scenarioId === session.meta.scenarioId) continue;
        pushCard(findSc(m.scenarioId), 300);
      }
    }

    // 이 장면에서 활성화된 로어북 — 조연·설정 인물의 정체는 대부분 여기 있다.
    if (host) {
      const books = await resolveActiveLorebooks(
        store,
        host.scenario,
        session
      ).catch((): StellaLorebook[] => []);
      if (books.length > 0) {
        const matched = matchLorebookEntries(books, {
          recentMessages: [scene],
          activeText: scene,
          keywordMatching: true,
        });
        const lore = renderMatchedLore(matched, {
          char: host.scenario.data?.name?.trim() || "",
          user: personaName,
        });
        const trimmed = trimToTokens(lore, 800, count, "head");
        if (trimmed) parts.push(`[Active lore in this scene]\n${trimmed}`);
      }
    }

    const pd = personaDesc.trim()
      ? `\n${trimToTokens(personaDesc.trim(), 200, count, "head")}`
      : "";
    parts.push(
      `[The player's persona — the VIEWER of this app, never the streamer]\n` +
        `${personaName}${pd}`
    );
    return parts.join("\n\n");
  }

  /**
   * 방송 자동 시작 (§7.2 자동 경로) — 세션 생성문에 방송 키워드가 걸렸을 때
   * phone-extension 이 부른다. 키워드는 **판정 요청 신호일 뿐** 시작 스위치가
   * 아니다: 모델이 장면을 읽고 "지금 실제로 방송 중인가 / 누가 켰는가"를 판정하고,
   * 스트리머는 장면 속 인물 명부에서만 고른다. 판정이 애매하거나 인물을 못 찾으면
   * 시작하지 않는다 (페르소나 폴백 없음 — 사용자 지적).
   */
  async tryAutoStartStream(sessionFile: string): Promise<void> {
    const plugin = this.plugin;
    const phone = plugin.data.phone;
    if (phone?.streamAutoDetect !== true || phone?.tubeEnabled === false) return;
    // 세션당 1개 — 이 세션이 이미 방송 중일 때만 건너뛴다(다른 세션의 방송은
    // 무관하다. 볼트 전역 제한 폐지 — 사용자 지적).
    if (this.isSessionLive(sessionFile)) return;
    if (this.streamDetectBusy) return;
    const now = Date.now();
    if (now - this.lastStreamDetectAt < STREAM_DETECT_MIN_GAP_MS) return;
    if (!plugin.ai.isAvailable()) return;
    const profile = this.resolvePhoneProfile();
    if (!profile) return;

    this.streamDetectBusy = true;
    this.lastStreamDetectAt = now;
    try {
      try {
        await plugin.flushSessionEdits(sessionFile);
      } catch {
        /* flush 실패 — 캐시 본문으로 판정 */
      }
      const session = await plugin.store.getSession(sessionFile);
      if (!session) return;
      const count = (s: string) => plugin.ai.countTokens(s, profile.id);
      const body = (
        await sendableTextOf(plugin.store, sessionFile, session)
      ).trim();
      const scene = trimToTokens(
        body,
        STREAM_DETECT_SCENE_TOKENS,
        count,
        "tail"
      );
      if (!scene) return;
      const cast = await this.collectSceneCast(sessionFile, scene);
      if (cast.names.length === 0) {
        console.debug(
          "[GGAI Stella] 방송 판정 스킵 — 장면 인물 명부가 비어 있음 " +
            "(스트리머 후보 없음):",
          sessionFile
        );
        return;
      }
      console.debug("[GGAI Stella] 방송 판정 시작 — 후보:", cast.names);

      const { profile: persona } = await this.getLoginPersona();
      const personaName = persona.name?.trim() || "User";
      const promptItem = resolveMediaPrompt(
        "phoneStreamDetect",
        phone?.streamDetectPromptId,
        plugin.data.mediaPrompts
      );
      if (!promptItem) return;
      const behavior = applyMacros(promptItem.prompt, {
        char: cast.names[0],
        user: personaName,
        variables: {},
      }).trim();
      // 판정 참고 자료 — 본문 생성과 같은 축의 정보(카드/로어북/페르소나).
      const reference = await this.buildStreamDetectReference(
        session,
        scene,
        personaName,
        persona.description ?? "",
        count
      ).catch(() => "");
      const system =
        `${PHONE_STREAM_DETECT_HEADER}\n\n` +
        `${behavior}\n\n` +
        (reference ? `[Who is who — reference]\n${reference}\n\n` : "") +
        `[Scene — the newest part of the story]\n${scene}\n\n` +
        buildStreamDetectIoInstructions({
          castNames: cast.names,
          viewerName: personaName,
        }) +
        `\n[BEGIN JSON]`;

      let raw = "";
      try {
        const res = await plugin.ai.chat({
          profileId: profile.id,
          messages: [
            { role: "system", content: system },
            { role: "user", content: "[Judge the broadcast now.]" },
          ],
          label: "방송 시작 판정",
        });
        raw = (res.text ?? "").trim();
      } catch (err) {
        console.warn("[GGAI Stella] 방송 시작 판정 실패:", err);
        return;
      }
      const verdict = parseStreamDetect(raw);
      console.debug("[GGAI Stella] 방송 판정 결과:", raw.slice(0, 300));
      if (!verdict?.live || !verdict.streamer) return;
      const streamer = cast.resolve(verdict.streamer);
      if (!streamer) {
        console.debug(
          "[GGAI Stella] 방송 판정 — 지목 인물이 명부에 없어 시작 안 함:",
          verdict.streamer
        );
        return;
      }
      const result = await this.startStream(sessionFile, streamer);
      if (!result.ok) {
        console.debug("[GGAI Stella] 방송 자동 시작 보류:", result.error);
      }
    } finally {
      this.streamDetectBusy = false;
    }
  }

  /**
   * 세션에 새 AI 노드가 생성 완료됐을 때 (phone-extension 이 부른다) —
   * 이 세션이 방송 중이면 그 노드의 시청자 반응 배치를 생성한다 (§7.3).
   */
  async onSessionNodeGenerated(
    sessionFile: string,
    opts?: { force?: boolean }
  ): Promise<void> {
    if (this.plugin.data.phone?.tubeEnabled === false) return;
    if (!this.tubeLiveSessions.has(sessionFile)) return;
    if (this.tubeBusy) return;
    this.tubeBusy = true;
    try {
      await this.generateTubeReaction(sessionFile, opts);
    } finally {
      this.tubeBusy = false;
    }
  }

  /**
   * 노드 반응 생성 (§7.3) — 입력: 방송분 장면 tail + 직전 노드 채팅 흐름 +
   * 스트리머/계정 DB. 출력(JSON): viewers / streamState / chat. 노드 키 저장이라
   * 재생성 연동이 공짜 — pendingOff 도 활성 경로의 직전 반응에서 파생한다
   * (closing 노드를 재생성으로 없애면 자동 복구).
   */
  private async generateTubeReaction(
    sessionFile: string,
    opts?: { force?: boolean }
  ): Promise<void> {
    const plugin = this.plugin;
    const store = plugin.store;
    const stream = await store.getSessionStream(sessionFile);
    if (!stream?.live) return;
    const profile = this.resolvePhoneProfile();
    if (!profile || !plugin.ai.isAvailable()) return;
    try {
      await plugin.flushSessionEdits(sessionFile);
    } catch {
      /* flush 실패 — 캐시 본문으로 진행 */
    }
    const session = await store.getSession(sessionFile);
    if (!session) return;
    const nodeId = session.meta.activeLeafId;
    // 새 노드마다 1회 — 이미 반응이 있으면 스킵. 단 수동 새로고침(force)은
    // 같은 노드에 채팅을 이어 붙인다("지금 이 장면" 반응을 더 받는다).
    if (!nodeId || (stream.nodes[nodeId] && !opts?.force)) return;

    const pathIds = pathToLeaf(session, nodeId).map((n) => n.id);
    // 방송 시작 지점이 이 경로에 없다 = 방송을 켠 가지를 버리고 다른 길로 갔다.
    // **노드 id 로 확정되는 종료 신호** — 여기서 끝내지 않으면 영영 안 끝나는
    // 방송이 쌓인다(자동 종료는 closing 2연속뿐이라 그 가지로 안 돌아오면
    // 판정 기회가 없다). 되감아 보기만 한 상태(생성 없음)는 화면만 "대기"이고
    // 종료되지 않으며, 수동 새로고침(force)도 종료 판정을 하지 않는다.
    if (stream.startedNodeId && !pathIds.includes(stream.startedNodeId)) {
      if (!opts?.force) {
        console.debug(
          "[GGAI Stella] 방송 종료 — 방송 가지를 벗어나 새로 생성됨:",
          sessionFile
        );
        await this.endStream(sessionFile);
      }
      return;
    }
    const count = (s: string) => plugin.ai.countTokens(s, profile.id);
    const body = sendableText(
      session,
      nodeId,
      await hiddenNodesOf(store, sessionFile)
    ).trim();
    const scene = trimToTokens(body, 1600, count, "tail");
    if (!scene) return;

    // 직전 반응 (활성 경로 기준) — viewers 클램프 기준 + closing 2연속 판정.
    // force(수동 새로고침)로 같은 노드에 이어 붙일 땐 그 노드 자체가 직전이다.
    const appendNode = opts?.force ? stream.nodes[nodeId] : undefined;
    let prev: StreamNodeReaction | null = appendNode ?? null;
    if (!prev) {
      for (let i = pathIds.length - 2; i >= 0; i--) {
        const r = stream.nodes[pathIds[i]];
        if (r) {
          prev = r;
          break;
        }
      }
    }
    const prevViewers = prev?.viewers ?? stream.startViewers;
    // 이어 붙이는 경우 closing 판정은 하지 않는다 (사용자가 방송을 이어 보는 중).
    const pendingOff = !appendNode && prev?.streamState === "closing";
    const chatSoFar = pathIds
      .filter((id) => stream.nodes[id])
      .slice(-2)
      .flatMap((id) =>
        stream.nodes[id].chat.map(
          (c) =>
            `${c.name}${c.handle ? ` ${c.handle}` : ""}: ${c.text}` +
            (c.donation ? ` [donated ${c.donation}]` : "")
        )
      );

    const { profile: persona } = await this.getLoginPersona();
    const personaName = persona.name?.trim() || "User";
    const newAccountCap = Math.max(
      0,
      Math.floor(plugin.data.phone?.snsNewAccountCap ?? 3)
    );

    // 세계 로스터 — 방송 세션의 세계(장면 속 인물)는 시청자 귀속에서 제외.
    const excluded = this.bannedScenarioIds();
    const scenarios = await store.getScenarios().catch(
      (): Awaited<ReturnType<typeof store.getScenarios>> => []
    );
    const charByName = new Map<string, SnsAuthor>();
    for (const sc of scenarios) {
      const world = sc.scenario.data?.name?.trim();
      const id = sc.scenario.data?.extensions?.stella?.id;
      if (!world || !id || excluded.has(id)) continue;
      if (id === session.meta.scenarioId) continue;
      if (!charByName.has(world.toLowerCase())) {
        charByName.set(world.toLowerCase(), {
          kind: "character",
          id,
          name: world,
          world,
        });
      }
    }

    const accountsFile = await store.getPhoneAccounts();
    const streamerAcc = stream.streamer.accountId
      ? accountsFile.accounts.find((a) => a.id === stream.streamer.accountId)
      : undefined;
    // 시청자는 이 서버 주민 중에서만 나온다 (v3.1) — 서버가 다르면 서로 모른다.
    // 접속 중인 서버에 없는 세션의 방송은 무소속 시청자(생판 남)들이 본다.
    const tubeListId = (await this.isSessionInActiveServer(session))
      ? this.activeSnsListId() ?? undefined
      : undefined;
    const topAccounts = accountsFile.accounts
      .filter((a) => a.listId === tubeListId && a.kind !== "persona")
      .sort((x, y) => y.postCount - x.postCount || y.lastActive - x.lastActive)
      .slice(0, 30);
    const accountsBlock = topAccounts
      .map((a) =>
        [
          a.handle ?? "",
          a.name,
          a.world ? `(${a.world})` : "",
          `${a.followers} followers`,
          a.persona ? `— ${a.persona}` : "",
        ]
          .filter(Boolean)
          .join(" ")
      )
      .map((s) => `- ${s}`)
      .join("\n");

    const promptItem = resolveMediaPrompt(
      "phoneTube",
      plugin.data.phone?.tubePromptId,
      plugin.data.mediaPrompts
    );
    if (!promptItem) return;
    const behavior = applyMacros(promptItem.prompt, {
      char: stream.streamer.name,
      user: personaName,
      variables: {},
    }).trim();
    // 앱 간 공유 허브 (§8.1) — 문자·SNS 최근 이슈(자기 앱 제외) = 시청자 잡담 재료.
    const sharedDigest = await this.buildSharedDigest(PHONE_APP_TUBE);

    const language = plugin.data.phone?.language?.trim();
    const system =
      `${PHONE_TUBE_HEADER}\n\n` +
      `${behavior}\n` +
      (sharedDigest
        ? `\n[What viewers have been seeing elsewhere on their phones — ` +
          `chat may bring these up:]\n${sharedDigest}\n`
        : "") +
      `\n[Streamer]\n${stream.streamer.name}` +
      (streamerAcc
        ? ` — ${streamerAcc.followers} followers` +
          (streamerAcc.world ? ` (${streamerAcc.world})` : "")
        : "") +
      `\n` +
      (accountsBlock
        ? `\n[Known accounts — REUSE these viewers (refer by "account":"@handle")]\n` +
          `${accountsBlock}\n`
        : "") +
      `\n[Broadcast — the scene on screen right now; react to the NEWEST part]\n` +
      `${scene}\n` +
      (chatSoFar.length > 0
        ? `\n[Chat so far — continue this flow, don't repeat it]\n` +
          `${chatSoFar.join("\n")}\n`
        : "") +
      `\n${buildTubeIoInstructions({ prevViewers, newAccountCap })}` +
      (language ? `\n- Write ALL chat text in ${language}.` : "") +
      `\n[BEGIN JSON]`;

    let raw = "";
    try {
      const res = await plugin.ai.chat({
        profileId: profile.id,
        messages: [
          { role: "system", content: system },
          { role: "user", content: "[Generate the live chat reaction now.]" },
        ],
        label: "스텔라튜브 채팅",
      });
      raw = (res.text ?? "").trim();
    } catch (err) {
      console.warn("[GGAI Stella] 스텔라튜브 반응 생성 실패:", err);
      return;
    }
    const parsed = parseTubeReaction(raw);
    if (!parsed) return;

    const engine = this.makeAccountEngine({
      accounts: accountsFile,
      charByName,
      personaName,
      newAccountCap,
      listId: tubeListId,
    });
    const now = Date.now();
    const chat: StreamChatItem[] = [];
    for (const c of parsed.chat.slice(0, 12)) {
      const author = engine.resolveAuthor(
        {
          account: c.account,
          author: c.name ?? c.account ?? "",
          handle: c.handle,
          world: c.world,
        },
        false
      );
      if (!author) continue;
      chat.push({
        id: uuidv4(),
        name: author.name,
        ...(author.handle ? { handle: author.handle } : {}),
        text: c.text,
        ...(typeof c.donation === "number" && c.donation > 0
          ? { donation: Math.round(c.donation) }
          : {}),
      });
      engine.recordActivity(author, { isPost: false });
    }
    // 시청자 수 — 모델 제시를 직전값 대비 ±60% 로 클램프 (순간이동 방지).
    const proposed =
      typeof parsed.viewers === "number" && parsed.viewers > 0
        ? parsed.viewers
        : prevViewers;
    const viewers = Math.max(
      1,
      Math.round(
        Math.min(prevViewers * 1.6, Math.max(prevViewers * 0.4, proposed))
      )
    );

    // 자동 번역 (§C) — 켜져 있으면 저장 전에 이번 채팅을 미리 번역해 둔다.
    // 저장 후 번역하면 이미 그려진 채팅 줄이 원문으로 남으므로 인라인 처리.
    if (this.isAutoTranslateOn()) {
      const results = await this.runChatTranslation(chat, false).catch(
        () => new Map<string, string>()
      );
      for (const c of chat) {
        const t = results.get(c.id);
        if (t) c.translation = { text: t };
      }
    }

    // 저장 — 생성 중 변경 대비 fresh 재읽기.
    const fresh = await store.getSessionStream(sessionFile);
    if (!fresh?.live) return;
    // force(수동 새로고침)면 같은 노드에 채팅을 이어 붙인다. 아니면 새 노드 반응.
    const existing = opts?.force ? fresh.nodes[nodeId] : undefined;
    fresh.nodes[nodeId] = {
      viewers,
      streamState: parsed.streamState,
      chat: existing ? [...existing.chat, ...chat] : chat,
      at: existing ? existing.at : now,
    };
    // closing 2연속 = 방송 종료 (§7.3) — 한 번의 클로징 멘트로는 안 꺼진다.
    // 이어 붙이는 경우(force)엔 종료 판정을 하지 않는다.
    if (!existing && parsed.streamState === "closing" && pendingOff) {
      fresh.live = false;
      fresh.endedAt = now;
    }
    await store.saveSessionStream(sessionFile, fresh);
    if (engine.wasChanged()) await store.savePhoneAccounts(accountsFile);
    if (!fresh.live) {
      this.tubeLiveSessions.delete(sessionFile);
      this.lastEndedStream = { sessionFile, streamer: fresh.streamer.name };
      new Notice("📺 스텔라튜브 방송이 끝났습니다 — 다시보기가 남았습니다.");
    }
  }

  /** 라이브 방송 본문을 그 세션의 최근 장면으로 갱신 (LLM 없음 — 텍스트 중계). */
  private async syncLiveStreams(): Promise<void> {
    if (this.liveSessions.size === 0) return;
    const store = this.plugin.store;
    const feed = await store.getSnsFeed();
    let changed = false;
    for (const p of feed.posts) {
      if (!p.stream?.live) continue;
      const scene = await this.sessionSceneText(p.stream.sessionFile);
      if (scene && scene !== p.text) {
        p.text = scene;
        // 본문이 바뀌었으면 예전 번역은 딴 장면이다 — 버려서 다시 번역되게 한다
        // (안 버리면 번역 보기에서 옛 장면이 계속 보인다).
        delete p.translation;
        changed = true;
      }
    }
    if (changed) await store.saveSnsFeed(feed);
  }

  /** 세션의 최근 장면 (방송 화면용 본문 꼬리). 실패는 빈 문자열. */
  private async sessionSceneText(sessionFile: string): Promise<string> {
    try {
      await this.plugin.flushSessionEdits(sessionFile);
      const session = await this.plugin.store.getSession(sessionFile);
      if (!session) return "";
      const body = (
        await sendableTextOf(this.plugin.store, sessionFile, session)
      ).trim();
      return body.slice(-600);
    } catch {
      return "";
    }
  }

  // ─────────────────────────── SNS (PH3) ───────────────────────────

  /**
   * 스텔라 폰 사용 여부 — PHONE 폴더가 만들어졌으면(문자/SNS/갤러리 무엇이든)
   * 사용중으로 본다. 갤러리 "네트워크에 게시" 메뉴 노출 게이트.
   */
  isPhoneInUse(): boolean {
    return !!this.plugin.app.vault.getAbstractFileByPath(`${BASE_FOLDER}/PHONE`);
  }

  /** 갤러리 "네트워크에 공유" 대기 이미지 — 폰이 열리면 SNS 작성창에 첨부된다. */
  private pendingShare: { path: string; caption: string } | null = null;

  /**
   * 갤러리 → "스텔라 네트워크에 공유" — 진짜 폰 공유처럼 스텔라 폰을 열고
   * SNS 작성창에 이미지를 첨부한다. 게시는 사용자가 코멘트를 쓰고 [게시]로.
   */
  async shareImageToNetwork(image: {
    path: string;
    caption: string;
  }): Promise<void> {
    if (!this.plugin.app.vault.getAbstractFileByPath(image.path)) {
      new Notice("이미지 파일을 찾을 수 없습니다.");
      return;
    }
    this.pendingShare = image;
    // 이미 열린 폰이 있으면 즉시 SNS 작성창으로 전환.
    this.plugin.store.trigger("phone-share-requested");
    await this.plugin.openStellaPhone();
  }

  /** 대기 중인 공유 이미지 소비 (폰 뷰 전용 — 1회성). */
  takePendingShare(): { path: string; caption: string } | null {
    const share = this.pendingShare;
    this.pendingShare = null;
    return share;
  }

  /**
   * 페르소나(사용자)가 SNS 게시글 작성 — 사진 첨부 가능 (인스타처럼).
   * image.registerGallery 면 (새 업로드) 폰 갤러리에도 등록한다. 잠시 후 반응 1회 시도.
   */
  async postToSns(
    persona: StellaUserProfile,
    text: string,
    image?: { asset: string; registerGallery?: boolean; caption?: string }
  ): Promise<void> {
    const body = text.trim();
    if (!body && !image) return;
    // 글은 지금 접속 중인 서버에 올라간다 — 서버가 없으면 올릴 곳도 없다.
    const listId = this.activeSnsListId();
    if (!listId) {
      new Notice("먼저 리스트를 만들어 주세요.");
      return;
    }
    const caption = image?.caption?.trim() || firstLine(body) || "사진";
    if (image?.registerGallery) {
      await this.addGalleryItem({ file: image.asset, caption, source: "upload" });
    }
    const store = this.plugin.store;
    const feed = await store.getSnsFeed();
    const newPostId = uuidv4();
    feed.posts.push({
      id: newPostId,
      author: { kind: "persona", id: persona.id, name: persona.name || "User" },
      text: body,
      createdAt: Date.now(),
      replies: [],
      // 유저 게시글 = max(판정, 2) — 초기 2, 이후 배치가 상향 가능 (v2 §6.2).
      issueScale: 2,
      listId,
      ...(image ? { image: { caption, asset: image.asset } } : {}),
    });
    await store.saveSnsFeed(feed);
    await this.ensurePersonaAccount(persona);
    // 게시 직후 반응 — 갱신을 기다리지 않고 SNS 활동 1회를 바로 시도한다
    // (스로틀과 무관, 캐릭터들이 답글 달 기회).
    const profile = this.resolvePhoneProfile();
    if (profile && this.plugin.ai.isAvailable()) {
      const userFile =
        this.plugin.data.phone?.loginPersonaFile ??
        this.plugin.data.activeUserProfileFile ??
        "";
      void this.generateSnsActivity(persona, userFile, profile, {
        notify: true,
        reactToPostId: newPostId,
      }).catch((err) => console.warn("[GGAI Stella] SNS 반응 생성 실패:", err));
    }
  }

  /**
   * 페르소나 계정 등록/갱신 (v2 §6.1) — 게시 시 accounts.json 에 합류.
   * 서버마다 계정이 따로다(v3.1) — 같은 사람이라도 서버가 다르면 다른 계정이고
   * 팔로워도 따로 논다.
   */
  private async ensurePersonaAccount(persona: StellaUserProfile): Promise<void> {
    try {
      const store = this.plugin.store;
      const listId = this.activeSnsListId();
      if (!listId) return;
      const accounts = await store.getPhoneAccounts();
      const now = Date.now();
      const acc = accounts.accounts.find(
        (a) =>
          a.kind === "persona" &&
          a.scenarioId === persona.id &&
          a.listId === listId
      );
      if (acc) {
        acc.lastActive = now;
        acc.postCount += 1;
      } else {
        accounts.accounts.push({
          id: `acc_${uuidv4()}`,
          kind: "persona",
          scenarioId: persona.id,
          name: persona.name?.trim() || "User",
          followers: 50 + Math.floor(Math.random() * 150),
          listId,
          firstSeen: now,
          lastActive: now,
          postCount: 1,
        });
      }
      await store.savePhoneAccounts(accounts);
    } catch (err) {
      console.warn("[GGAI Stella] 페르소나 계정 등록 실패:", err);
    }
  }

  /** [더 보기] 스로틀 — 게시글별 마지막 실행 시각. */
  private moreRepliesAt = new Map<string, number>();

  /**
   * [더 보기] (v2 §6.7) — 등급 3+ 게시글 단독 대상 미니 배치. 재료 = 그 글 +
   * 전체 댓글 + 작성자 세계 자료 + 계정 목록 + 분배 규칙 → 댓글 5~10개 append.
   * 반복 클릭 가능 (게시글당 스로틀 30초).
   */
  async loadMoreReplies(
    persona: StellaUserProfile,
    postId: string
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.snsBusy) return { ok: false, error: "이미 생성 중입니다." };
    const last = this.moreRepliesAt.get(postId) ?? 0;
    if (Date.now() - last < 30_000) {
      return { ok: false, error: "잠시 후 다시 시도하세요." };
    }
    const profile = this.resolvePhoneProfile();
    if (!profile || !this.plugin.ai.isAvailable()) {
      return { ok: false, error: "폰 모델(챗 프로필)이 없습니다." };
    }
    this.snsBusy = true;
    this.moreRepliesAt.set(postId, Date.now());
    try {
      const plugin = this.plugin;
      const store = plugin.store;
      const feed = await store.getSnsFeed();
      const post = feed.posts.find((p) => p.id === postId);
      if (!post) return { ok: false, error: "게시글을 찾을 수 없습니다." };
      const personaName = persona.name?.trim() || "User";
      const count = (s: string) => plugin.ai.countTokens(s, profile.id);
      const scale = post.issueScale ?? 2;
      const newAccountCap = Math.max(
        0,
        Math.floor(plugin.data.phone?.snsNewAccountCap ?? 3)
      );

      // 메인 캐릭터 귀속 맵 + 작성자 세계 자료 (그 글 작성자의 세계만 확정급).
      const excluded = this.bannedScenarioIds();
      const scenarios = await store.getScenarios().catch(
        (): Awaited<ReturnType<typeof store.getScenarios>> => []
      );
      const charByName = new Map<string, SnsAuthor>();
      for (const sc of scenarios) {
        const world = sc.scenario.data?.name?.trim();
        const id = sc.scenario.data?.extensions?.stella?.id;
        if (!world || !id || excluded.has(id)) continue;
        if (!charByName.has(world.toLowerCase())) {
          charByName.set(world.toLowerCase(), {
            kind: "character",
            id,
            name: world,
            world,
          });
        }
      }
      let worldBlock = "";
      const authorScenarioId =
        post.author.kind === "character" || post.author.kind === "scenario"
          ? post.author.id
          : undefined;
      if (authorScenarioId) {
        const sc = scenarios.find(
          (i) => i.scenario.data?.extensions?.stella?.id === authorScenarioId
        );
        if (sc) {
          worldBlock = await this.buildWorldReference(
            sc.scenario,
            personaName,
            count
          ).catch(() => "");
        }
      }

      const accountsFile = await store.getPhoneAccounts();
      // 댓글도 이 서버 주민만 (v3.1).
      const listId = this.activeSnsListId() ?? undefined;
      const topAccounts = this.snsAccountsOfActiveList(accountsFile)
        .filter((a) => a.kind !== "persona")
        .sort((x, y) => y.postCount - x.postCount || y.lastActive - x.lastActive)
        .slice(0, 30);
      const accountsBlock = topAccounts
        .map((a) =>
          [
            a.handle ?? "",
            a.name,
            a.world ? `(${a.world})` : "",
            `${a.followers} followers`,
            a.kind === "press" || a.verified ? "[press/verified]" : "",
          ]
            .filter(Boolean)
            .join(" ")
        )
        .map((s) => `- ${s}`)
        .join("\n");

      const snsPromptItem = resolveMediaPrompt(
        "phoneSns",
        plugin.data.phone?.snsPromptId,
        plugin.data.mediaPrompts
      );
      if (!snsPromptItem) return { ok: false, error: "SNS 프롬프트가 없습니다." };
      const behavior = applyMacros(snsPromptItem.prompt, {
        char: "",
        user: personaName,
        variables: {},
      }).trim();
      const postLines =
        `by ${post.author.name}${post.author.world ? ` (${post.author.world})` : ""} ` +
        `[scale ${scale}]${post.image ? ` [photo: ${post.image.caption}]` : ""}: ` +
        `${post.text}\n` +
        post.replies
          .map(
            (r) =>
              `  ${r.parentId ? "  ↳↳" : "↳"} ${r.author.name}: ${r.text}`
          )
          .join("\n");
      const language = plugin.data.phone?.language?.trim();
      const system =
        `${PHONE_SNS_HEADER}\n\n` +
        `${behavior}\n` +
        (accountsBlock
          ? `\n[Known accounts — REUSE these (refer by "account":"@handle"); ` +
            `press/verified only for scale 4-5.]\n${accountsBlock}\n`
          : "") +
        (worldBlock ? `\n[The poster's world]\n${worldBlock}\n` : "") +
        `\n[The post under discussion — a scale-${scale} issue. Every comment ` +
        `you generate goes on THIS post.]\n${postLines}\n\n` +
        `## OUTPUT — raw JSON array of 5-10 NEW comment objects only:\n` +
        `{"account":"@h","author":"name","world":"world name",` +
        `"to":"<commenter name or null>","text":"...","likes":3}\n` +
        `Rules:\n` +
        `- ~80% from algorithm-matched, interested people; dissent up to ` +
        `${Math.min(40, Math.max(0, (scale - 2) * 15))}%.\n` +
        `- Invent at most ${Math.max(0, newAccountCap)} brand-new accounts.\n` +
        `- Do NOT repeat existing comments; continue the thread naturally.\n` +
        `- Each text short (1-3 sentences), in that person's own voice.` +
        (language ? `\n- Write ALL text in ${language}.` : "") +
        `\n[BEGIN JSON]`;

      let raw = "";
      try {
        const res = await plugin.ai.chat({
          profileId: profile.id,
          messages: [
            { role: "system", content: system },
            { role: "user", content: "[Generate the additional comments now.]" },
          ],
          label: "스텔라 폰 SNS 더 보기",
        });
        raw = (res.text ?? "").trim();
      } catch (err) {
        console.warn("[GGAI Stella] SNS 더 보기 생성 실패:", err);
        return { ok: false, error: "생성에 실패했습니다." };
      }
      const drafts = parseSnsActivities(raw);
      if (drafts.length === 0) return { ok: false, error: "응답 파싱 실패" };

      // 저장 — 생성 중 변경 대비 fresh 재읽기. 모든 활동을 이 글 댓글로 취급.
      const freshFeed = await store.getSnsFeed();
      const target = freshFeed.posts.find((p) => p.id === postId);
      if (!target) return { ok: false, error: "게시글이 삭제되었습니다." };
      const engine = this.makeAccountEngine({
        accounts: accountsFile,
        charByName,
        personaName,
        newAccountCap,
        listId,
      });
      const now = Date.now();
      let seq = 0;
      let added = 0;
      for (const d of drafts.slice(0, 10)) {
        const author = engine.resolveAuthor(d, scale >= 4);
        if (!author) continue;
        const parentId = findParentReplyId(target, d.to);
        target.replies.push({
          id: uuidv4(),
          author,
          text: d.text,
          createdAt: now + seq++,
          ...(parentId ? { parentId } : {}),
          ...(typeof d.likes === "number" && d.likes > 0
            ? { likes: Math.floor(d.likes) }
            : {}),
        });
        engine.recordActivity(author, { isPost: false });
        added++;
      }
      if (added === 0) return { ok: false, error: "반영할 댓글이 없습니다." };
      await store.saveSnsFeed(freshFeed);
      if (engine.wasChanged()) await store.savePhoneAccounts(accountsFile);
      // 자동 번역 (§4) — 켜져 있으면 방금 더 불러온 댓글도 바로 번역해 둔다.
      if (this.isAutoTranslateOn()) {
        await this.translateSnsPost(postId).catch(() => {});
      }
      return { ok: true };
    } finally {
      this.snsBusy = false;
    }
  }

  /** 페르소나(사용자)가 게시글/답글에 답글 작성. parentId 가 있으면 대댓글. */
  async replyToSnsPost(
    persona: StellaUserProfile,
    postId: string,
    text: string,
    parentId?: string
  ): Promise<void> {
    const body = text.trim();
    if (!body) return;
    const store = this.plugin.store;
    const feed = await store.getSnsFeed();
    const post = feed.posts.find((p) => p.id === postId);
    if (!post) return;
    // 2단 제한 — 대대댓글은 그 부모(1단)에 붙인다.
    const parent = parentId ? post.replies.find((r) => r.id === parentId) : null;
    const resolvedParentId = parent ? parent.parentId ?? parent.id : undefined;
    post.replies.push({
      id: uuidv4(),
      author: { kind: "persona", id: persona.id, name: persona.name || "User" },
      text: body,
      createdAt: Date.now(),
      ...(resolvedParentId ? { parentId: resolvedParentId } : {}),
    });
    await store.saveSnsFeed(feed);
    // 내 답글에 대한 답글이 와야 한다 — 게시 직후 반응(reactToPostId)과 같은 경로로
    // 그 글에 반응 배치 1회를 바로 시도한다(스로틀 무관). 캐릭터들이 방금 단 내
    // 댓글에 되받아 답글을 달 기회.
    const profile = this.resolvePhoneProfile();
    if (profile && this.plugin.ai.isAvailable()) {
      const userFile =
        this.plugin.data.phone?.loginPersonaFile ??
        this.plugin.data.activeUserProfileFile ??
        "";
      void this.generateSnsActivity(persona, userFile, profile, {
        notify: true,
        reactToPostId: postId,
        reactedToReply: true,
      }).catch((err) =>
        console.warn("[GGAI Stella] SNS 답글 반응 생성 실패:", err)
      );
    }
  }

  /** 게시글 좋아요 토글 — 페르소나별 1회 (likedBy 목록). */
  async togglePostLike(personaId: string, postId: string): Promise<void> {
    const store = this.plugin.store;
    const feed = await store.getSnsFeed();
    const post = feed.posts.find((p) => p.id === postId);
    if (!post) return;
    const set = new Set(post.likedBy ?? []);
    if (set.has(personaId)) set.delete(personaId);
    else set.add(personaId);
    post.likedBy = [...set];
    await store.saveSnsFeed(feed);
  }

  /**
   * 첨부 사진을 비전 모델로 1회 읽어 캡션을 만든다 (v2 §5 출처 D).
   * 캡션은 이미지를 못 보는 모델에게 그 사진의 전부이므로, 첨부 시점에 한 번만
   * 돌리고 결과를 갤러리 캡션으로 저장한다(생성마다 반복하지 않는다).
   *
   * 게이트: 비전 프로필 미지정이면 항상 null. AI 생성 이미지(PNG 메타에서 생성
   * 프롬프트를 이미 읽어낸 경우)는 `visionForAiImages` 를 켰을 때만 대체한다 —
   * 원본 프롬프트가 대개 더 정확하고, 호출도 아낀다.
   * 실패는 null (호출자가 메타/파일명 폴백).
   */
  async describeImage(
    bytes: ArrayBuffer,
    mediaType: string,
    opts?: { hasMeta?: boolean }
  ): Promise<string | null> {
    const plugin = this.plugin;
    const phone = plugin.data.phone;
    const profileId = phone?.visionProfileId;
    if (!profileId || !plugin.ai.isAvailable()) return null;
    if (opts?.hasMeta) {
      if (phone?.visionForAiImages !== true) return null;
    } else if (phone?.visionForPhotos === false) return null;
    const promptItem = resolveMediaPrompt(
      "phoneVision",
      phone?.visionPromptId,
      plugin.data.mediaPrompts
    );
    if (!promptItem) return null;
    try {
      const res = await plugin.ai.chatWithImages({
        profileId,
        prompt: promptItem.prompt,
        images: [
          {
            mediaType: mediaType || "image/png",
            data: arrayBufferToBase64(bytes),
          },
        ],
        label: "스텔라 폰 사진 읽기",
      });
      return res.text.trim() || null;
    } catch (err) {
      console.warn("[GGAI Stella] 사진 읽기 실패:", err);
      return null;
    }
  }

  /** 첨부용 이미지 저장 (갤러리 등록 없이 에셋만) — 게시 시점에 갤러리에 등록된다. */
  async saveIncomingImage(bytes: ArrayBuffer, filename: string): Promise<string> {
    const ext = (filename.split(".").pop() || "png").toLowerCase();
    return this.plugin.store.savePhoneAsset(`upload-${Date.now()}.${ext}`, bytes);
  }

  // ─────────────────────────── 초기화 / 개별 삭제 ───────────────────────────

  /** 문자 전체 초기화 — 모든 스레드 삭제. 연락처 등록은 유지된다. */
  async clearAllMessages(personaId: string): Promise<void> {
    const store = this.plugin.store;
    const data = await store.getPhoneMessages(personaId);
    // 초기화 전에 등록 상태를 물질화 — 구버전 파일(이력 = 등록)이 함께 지워지지 않게.
    data.contacts = [...effectiveRegisteredIds(data)];
    data.threads = [];
    await store.savePhoneMessages(personaId, data);
  }

  /** 스레드(대화 이력) 삭제 — 시나리오 스레드는 연락처 등록을 유지한다. */
  async deleteThread(personaId: string, target: PhoneSendTarget): Promise<void> {
    const store = this.plugin.store;
    const data = await store.getPhoneMessages(personaId);
    data.contacts = [...effectiveRegisteredIds(data)];
    data.threads = data.threads.filter((t) =>
      target.kind === "scenario"
        ? !(t.kind === "scenario" && t.scenarioId === target.scenarioId)
        : t.id !== target.threadId
    );
    await store.savePhoneMessages(personaId, data);
  }

  /** 문자 1통 삭제. */
  async deleteMessage(
    personaId: string,
    target: PhoneSendTarget,
    messageId: string
  ): Promise<void> {
    const store = this.plugin.store;
    const data = await store.getPhoneMessages(personaId);
    const thread = findTargetThread(data, target);
    if (!thread) return;
    const before = thread.messages.length;
    thread.messages = thread.messages.filter((m) => m.id !== messageId);
    if (thread.messages.length !== before) {
      await store.savePhoneMessages(personaId, data);
    }
  }

  /**
   * SNS 피드 초기화. keepLiked = 좋아요(♥)가 있는 게시글은 댓글째 남긴다
   * (기본 likes 말고 사용자가 직접 누른 likedBy 기준).
   *
   * 남는 게시글이 하나도 없는 엑스트라(모르는 사람) 계정은 accounts.json 에서도
   * 함께 지운다 — 캐릭터/페르소나/공식(verified) 계정은 게시글이 없어도 유지.
   * 전체 초기화면 모든 엑스트라가, 좋아요만 남기면 그 글의 작성자만 살아남는다.
   */
  async clearSnsFeed(opts: { keepLiked: boolean }): Promise<void> {
    const store = this.plugin.store;
    const listId = this.activeSnsListId();
    if (!listId) return;
    const feed = await store.getSnsFeed();
    // 지우는 범위는 **지금 접속 중인 서버**뿐이다 (v3.1) — 다른 서버 피드는
    // 이 화면에서 보이지도 않는데 같이 날아가면 안 된다.
    feed.posts = feed.posts.filter(
      (p) =>
        p.listId !== listId ||
        (opts.keepLiked && (p.likedBy?.length ?? 0) > 0)
    );
    if (feed.booms?.[listId]) delete feed.booms[listId];
    await store.saveSnsFeed(feed);
    await this.pruneOrphanExtraAccounts(feed);
  }

  /**
   * 살아남은 게시글/댓글의 작성자에 해당하지 않는 엑스트라 계정을 accounts.json
   * 에서 제거한다. 캐릭터·페르소나·공식(verified) 계정은 항상 남긴다.
   */
  private async pruneOrphanExtraAccounts(feed: SnsFeedFile): Promise<void> {
    const store = this.plugin.store;
    const accountsFile = await store.getPhoneAccounts();
    // 살아 있는 작성자는 **서버별로** 센다 (v3.1) — 다른 서버의 동명이인이
    // 이 서버의 고아 계정을 살려두면 안 된다.
    const alive = new Set<string>();
    for (const p of feed.posts) {
      const scope = p.listId ?? "";
      alive.add(`${scope} ${snsAuthorKey(p.author)}`);
      for (const r of p.replies) {
        alive.add(`${scope} ${snsAuthorKey(r.author)}`);
      }
    }
    const kept = accountsFile.accounts.filter((acc) => {
      if (acc.kind !== "extra" || acc.verified) return true;
      return alive.has(`${acc.listId ?? ""} ${snsAccountKey(acc)}`);
    });
    if (kept.length !== accountsFile.accounts.length) {
      accountsFile.accounts = kept;
      await store.savePhoneAccounts(accountsFile);
    }
  }

  /** 게시글 삭제 (댓글 포함). */
  async deleteSnsPost(postId: string): Promise<void> {
    const store = this.plugin.store;
    const feed = await store.getSnsFeed();
    const before = feed.posts.length;
    feed.posts = feed.posts.filter((p) => p.id !== postId);
    if (feed.posts.length !== before) await store.saveSnsFeed(feed);
  }

  /** 답글 삭제 — 대댓글(자식)도 함께 지운다. */
  async deleteSnsReply(postId: string, replyId: string): Promise<void> {
    const store = this.plugin.store;
    const feed = await store.getSnsFeed();
    const post = feed.posts.find((p) => p.id === postId);
    if (!post) return;
    const before = post.replies.length;
    post.replies = post.replies.filter(
      (r) => r.id !== replyId && r.parentId !== replyId
    );
    if (post.replies.length !== before) await store.saveSnsFeed(feed);
  }

  /**
   * 이 계정의 게시글과 (다른 글에 단) 댓글을 **그 서버(리스트) 안에서만** 삭제한다.
   * 같은 캐릭터·핸들이 다른 서버에도 있을 수 있고, 그 서버는 이 화면에서 보이지 않는다
   * (clearSnsFeed·deleteSnsAccount 와 같은 범위 규칙, v3.1).
   */
  async deleteSnsAccountPosts(author: SnsAuthor, listId: string | undefined): Promise<void> {
    const key = snsAuthorKey(author);
    const store = this.plugin.store;
    const feed = await store.getSnsFeed();
    const here = (p: SnsPost) => (p.listId ?? "") === (listId ?? "");
    feed.posts = feed.posts.filter((p) => !(here(p) && snsAuthorKey(p.author) === key));
    for (const p of feed.posts) {
      if (!here(p)) continue;
      // 지워진 댓글의 대댓글은 부모 연결이 끊긴 채 남지 않게 함께 정리.
      const removed = new Set(
        p.replies.filter((r) => snsAuthorKey(r.author) === key).map((r) => r.id)
      );
      if (removed.size === 0) continue;
      p.replies = p.replies.filter(
        (r) => !removed.has(r.id) && !(r.parentId && removed.has(r.parentId))
      );
    }
    await store.saveSnsFeed(feed);
  }

  // ─────────────────────────── 번역 (PH5) ───────────────────────────

  /**
   * 폰 번역이 쓸 로어북 — 폰 전용 목록은 없앴다. 전역 번역 설정의 로어북을
   * 그대로 쓴다(프롬프트/모델과 같은 출처).
   */
  private phoneTranslationLorebookIds(): string[] | undefined {
    return this.plugin.data.current?.translation?.lorebookIds;
  }

  /** 번역 실행 중 가드 키 — 같은 스레드/게시글에 번역이 겹치지 않게. */
  private translatingKeys = new Set<string>();

  /**
   * 스레드의 번역 안 된 문자를 일괄 번역해 각 문자의 translation 으로 저장한다.
   * 원문은 불변 — 이미 번역된 문자는 건너뛴다 (재번역 방지).
   * 프롬프트/모델/로어북은 전역 번역 설정을 그대로 쓴다.
   */
  async translateThread(
    personaId: string,
    target: PhoneSendTarget,
    opts?: { force?: boolean; messageId?: string }
  ): Promise<PhoneSendResult> {
    const key = `tr:${personaId}:${PhoneService.targetKey(target)}`;
    if (this.translatingKeys.has(key)) {
      return { ok: false, error: "이미 번역 중입니다." };
    }
    this.translatingKeys.add(key);
    try {
      const store = this.plugin.store;
      const data = await store.getPhoneMessages(personaId);
      const thread = findTargetThread(data, target);
      // force = 이미 번역된 것도 다시 번역(덮어쓰기), messageId = 그 한 통만.
      const targets = (thread?.messages ?? []).filter(
        (m) =>
          m.text.trim() !== "" &&
          (opts?.force || !m.translation) &&
          (!opts?.messageId || m.id === opts.messageId)
      );
      if (targets.length === 0) return { ok: true };
      const r = await this.plugin.translation.translateItems(
        targets.map((m, i) => ({ id: `m${i}`, source: m.text })),
        this.phoneTranslationLorebookIds(),
        "번역 (스텔라 폰 문자)"
      );
      if (r.results.size > 0) {
        // 번역 중 새 문자가 왔을 수 있으니 다시 읽어 message id 로 매칭해 저장.
        const byMessageId = new Map<string, string>();
        targets.forEach((m, i) => {
          const t = r.results.get(`m${i}`);
          if (t) byMessageId.set(m.id, t);
        });
        const fresh = await store.getPhoneMessages(personaId);
        let changed = false;
        for (const th of fresh.threads) {
          for (const m of th.messages) {
            const t = byMessageId.get(m.id);
            if (t && (opts?.force || !m.translation)) {
              m.translation = { text: t };
              changed = true;
            }
          }
        }
        if (changed) await store.savePhoneMessages(personaId, fresh);
      }
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? "번역 실패" };
    } finally {
      this.translatingKeys.delete(key);
    }
  }

  /**
   * 게시글 본문 + 답글의 번역 안 된 항목을 일괄 번역해 저장한다.
   * force = 이미 번역된 것도 다시 번역(재생성 — 덮어쓰기).
   */
  async translateSnsPost(
    postId: string,
    opts?: { force?: boolean }
  ): Promise<PhoneSendResult> {
    const key = `tr:sns:${postId}`;
    if (this.translatingKeys.has(key)) {
      return { ok: false, error: "이미 번역 중입니다." };
    }
    this.translatingKeys.add(key);
    try {
      const store = this.plugin.store;
      const feed = await store.getSnsFeed();
      const post = feed.posts.find((p) => p.id === postId);
      if (!post) return { ok: false, error: "게시글을 찾을 수 없습니다." };
      const items: { id: string; source: string }[] = [];
      /** 짧은 요청 id → 반영 대상 ("post" 또는 답글 id). */
      const applyTo = new Map<string, string>();
      if ((opts?.force || !post.translation) && post.text.trim()) {
        items.push({ id: "p0", source: post.text });
        applyTo.set("p0", "post");
      }
      post.replies.forEach((rp, i) => {
        if ((opts?.force || !rp.translation) && rp.text.trim()) {
          items.push({ id: `r${i}`, source: rp.text });
          applyTo.set(`r${i}`, rp.id);
        }
      });
      if (items.length === 0) return { ok: true };
      const r = await this.plugin.translation.translateItems(
        items,
        this.phoneTranslationLorebookIds(),
        "번역 (스텔라 폰 SNS 게시글)"
      );
      if (r.results.size > 0) {
        const fresh = await store.getSnsFeed();
        const fp = fresh.posts.find((p) => p.id === postId);
        if (fp) {
          let changed = false;
          for (const [reqId, translated] of r.results) {
            const dest = applyTo.get(reqId);
            if (dest === "post") {
              if (opts?.force || !fp.translation) {
                fp.translation = { text: translated };
                changed = true;
              }
            } else if (dest) {
              const reply = fp.replies.find((rp) => rp.id === dest);
              if (reply && (opts?.force || !reply.translation)) {
                reply.translation = { text: translated };
                changed = true;
              }
            }
          }
          if (changed) await store.saveSnsFeed(fresh);
        }
      }
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? "번역 실패" };
    } finally {
      this.translatingKeys.delete(key);
    }
  }

  /**
   * 피드 전체(모든 게시글 + 답글)를 한 번의 호출로 번역해 저장한다 — "한번에 삭".
   * force = 이미 번역된 것도 다시 번역(전체 재번역), 아니면 아직 안 된 것만
   * (부분 성공 후 실패분 재시도에 그대로 씀). translateItems 가 청크 순차라
   * 큰 피드도 부분 성공을 보존한다.
   */
  async translateFeed(opts?: { force?: boolean }): Promise<PhoneSendResult> {
    const key = "tr:sns:feed";
    if (this.translatingKeys.has(key)) {
      return { ok: false, error: "이미 번역 중입니다." };
    }
    this.translatingKeys.add(key);
    try {
      const store = this.plugin.store;
      const feed = await store.getSnsFeed();
      const items: { id: string; source: string }[] = [];
      /** 짧은 요청 id → 반영 대상 (게시글 id + 답글 id?). */
      const applyTo = new Map<string, { postId: string; replyId?: string }>();
      // 지금 접속한 서버의 글만 — 화면의 '번역할 글' 판정과 같은 범위(다른 서버 글에 비용을 쓰지 않는다).
      this.snsPostsOfActiveList(feed).forEach((p, pi) => {
        if ((opts?.force || !p.translation) && p.text.trim()) {
          const id = `p${pi}`;
          items.push({ id, source: p.text });
          applyTo.set(id, { postId: p.id });
        }
        p.replies.forEach((rp, ri) => {
          if ((opts?.force || !rp.translation) && rp.text.trim()) {
            const id = `p${pi}r${ri}`;
            items.push({ id, source: rp.text });
            applyTo.set(id, { postId: p.id, replyId: rp.id });
          }
        });
      });
      if (items.length === 0) return { ok: true };
      const r = await this.plugin.translation.translateItems(
        items,
        this.phoneTranslationLorebookIds(),
        "번역 (스텔라 폰 SNS 피드)"
      );
      if (r.results.size > 0) {
        // 번역 중 새 글/댓글이 왔을 수 있으니 다시 읽어 id 로 매칭해 저장.
        const fresh = await store.getSnsFeed();
        let changed = false;
        for (const [reqId, translated] of r.results) {
          const dest = applyTo.get(reqId);
          if (!dest) continue;
          const fp = fresh.posts.find((p) => p.id === dest.postId);
          if (!fp) continue;
          if (dest.replyId) {
            const reply = fp.replies.find((rp) => rp.id === dest.replyId);
            if (reply && (opts?.force || !reply.translation)) {
              reply.translation = { text: translated };
              changed = true;
            }
          } else if (opts?.force || !fp.translation) {
            fp.translation = { text: translated };
            changed = true;
          }
        }
        if (changed) await store.saveSnsFeed(fresh);
      }
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? "번역 실패" };
    } finally {
      this.translatingKeys.delete(key);
    }
  }

  /**
   * 방송(스텔라튜브) 채팅 번역 (v2) — 문자/SNS 와 같은 엔진 재사용. 방송 화면은
   * 삽화+채팅뿐이라 번역 대상 = 시청자 채팅 텍스트만(장면 프로즈는 화면에 없음).
   * force = 이미 번역된 것도 다시 번역. 볼트 동시 1방송이라 sessionFile 로 처리.
   */
  async translateStream(
    sessionFile: string,
    opts?: { force?: boolean }
  ): Promise<PhoneSendResult> {
    const key = `tr:stream:${sessionFile}`;
    if (this.translatingKeys.has(key)) {
      return { ok: false, error: "이미 번역 중입니다." };
    }
    this.translatingKeys.add(key);
    try {
      const store = this.plugin.store;
      const stream = await store.getSessionStream(sessionFile);
      if (!stream) return { ok: false, error: "방송을 찾을 수 없습니다." };
      const allChat = Object.values(stream.nodes).flatMap((n) => n.chat);
      const results = await this.runChatTranslation(allChat, opts?.force);
      if (results.size > 0) {
        // 번역 중 새 노드 반응이 왔을 수 있으니 다시 읽어 채팅 id 로 매칭해 저장.
        const fresh = await store.getSessionStream(sessionFile);
        if (fresh) {
          let changed = false;
          for (const node of Object.values(fresh.nodes)) {
            for (const c of node.chat) {
              const t = results.get(c.id);
              if (t && (opts?.force || !c.translation)) {
                c.translation = { text: t };
                changed = true;
              }
            }
          }
          if (changed) await store.saveSessionStream(sessionFile, fresh);
        }
      }
      return { ok: true };
    } finally {
      this.translatingKeys.delete(key);
    }
  }

  /**
   * 채팅 항목 번역 공통 엔진 — 번역 안 된 것만(또는 force 전부) 1회 호출로 번역해
   * `채팅 id → 번역문` 맵을 돌려준다(항목을 직접 바꾸지 않음 — 저장/인라인 반영은 호출자).
   */
  private async runChatTranslation(
    chat: StreamChatItem[],
    force?: boolean
  ): Promise<Map<string, string>> {
    const targets = chat.filter(
      (c) => c.text.trim() !== "" && (force || !c.translation)
    );
    if (targets.length === 0) return new Map();
    // 짧은 요청 id(c0,c1…)를 쓴다 — 긴 uuid 를 그대로 넘기면 모델이 정확히
    // 되돌려주지 못해 매칭이 전부 실패한다(문자 m{i}·SNS p{i} 와 같은 규칙).
    const r = await this.plugin.translation.translateItems(
      targets.map((c, i) => ({ id: `c${i}`, source: c.text })),
      this.phoneTranslationLorebookIds(),
      "번역 (스텔라튜브 채팅)"
    );
    const out = new Map<string, string>();
    targets.forEach((c, i) => {
      const t = r.results.get(`c${i}`);
      if (t) out.set(c.id, t);
    });
    return out;
  }

  /** SNS 활동 실행 중 가드 — 갱신과 게시 직후 반응이 겹치지 않게. */
  private snsBusy = false;

  /**
   * 현재 활성 리스트 (v3) — 없으면 null = "아직 팔로우한 계정이 없습니다"
   * 상태이고 SNS 자동 생성이 돌지 않는다. 활성 id 를 못 찾으면 첫 리스트.
   */
  activeSnsList(): SnsList | null {
    const phone = this.plugin.data.phone;
    const lists = phone?.snsLists ?? [];
    if (lists.length === 0) return null;
    return lists.find((l) => l.id === phone?.activeSnsListId) ?? lists[0];
  }

  /** 활성 리스트의 밴 목록 (인물 축 제외) — 리스트가 없으면 빈 집합. */
  private bannedScenarioIds(): Set<string> {
    return new Set(this.activeSnsList()?.bannedScenarioIds ?? []);
  }

  /** 리스트 전체 (표시 순서). */
  listSnsLists(): SnsList[] {
    return this.plugin.data.phone?.snsLists ?? [];
  }

  /**
   * 현재 접속 중인 서버 id (v3.1) — null 이면 SNS 는 전면 정지다(표시·생성·
   * 세션 주입 모두). 리스트는 서로 단절된 별개 서버라 한 번에 하나만 켜진다.
   */
  activeSnsListId(): string | null {
    return this.activeSnsList()?.id ?? null;
  }

  /** 활성 서버의 글만 (v3.1) — 서버가 없으면 빈 배열. */
  snsPostsOfActiveList(feed: SnsFeedFile, id: string | null = this.activeSnsListId()): SnsPost[] {
    return id ? feed.posts.filter((p) => p.listId === id) : [];
  }

  /** 활성 서버의 주민만 (v3.1). */
  snsAccountsOfActiveList(accounts: PhoneAccountsFile, id: string | null = this.activeSnsListId()): SnsAccount[] {
    return id ? accounts.accounts.filter((a) => a.listId === id) : [];
  }

  /**
   * 이 세계(시나리오)가 활성 서버에 담겨 있는가 (v3.1) — 세션이 SNS 소식을
   * 받을 자격의 유일한 기준. 담겨 있지 않으면 그 세션에는 SNS 가 존재하지
   * 않는다(문자·방송은 서버와 무관하게 계속 동작).
   */
  isScenarioInActiveList(scenarioId: string | undefined): boolean {
    if (!scenarioId) return false;
    return this.activeSnsList()?.scenarioIds.includes(scenarioId) === true;
  }

  /**
   * 이 세션이 지금 접속 중인 서버에 담겨 있는가 (v3.1) — 기준은 참가자다.
   * 호스트 시나리오, 그룹 세션이면 멤버 전원 중 한 명이라도 담겨 있으면 참여.
   */
  async isSessionInActiveServer(session: {
    meta: { scenarioId: string; groupId?: string };
  }): Promise<boolean> {
    if (this.isScenarioInActiveList(session.meta.scenarioId)) return true;
    const groupId = session.meta.groupId;
    if (!groupId) return false;
    try {
      const group = (await this.plugin.store.getGroupById(groupId))?.group;
      return (
        group?.members.some((m) => this.isScenarioInActiveList(m.scenarioId)) ===
        true
      );
    } catch {
      return false;
    }
  }

  /** 파일 경로로 보는 같은 판정 (세션 객체가 없는 트리거 경로용). */
  async isSessionFileInActiveServer(sessionFile: string): Promise<boolean> {
    const session = await this.plugin.store
      .getSession(sessionFile)
      .catch(() => null);
    return session ? this.isSessionInActiveServer(session) : false;
  }

  /**
   * 사건 반영 북마크 키 (v3.1) — 서버마다 따로 센다. 한 세계가 여러 리스트에
   * 담길 수 있으므로, 서버 A 가 소비한 장면을 서버 B 도 "새 사건"으로 봐야 한다.
   */
  snsProgressKey(sessionFile: string, id: string | null = this.activeSnsListId()): string {
    return id ? `${id}|${sessionFile}` : sessionFile;
  }

  /** 활성 서버의 최상단 이슈 상태. */
  private activeBoom(feed: SnsFeedFile, id: string | null = this.activeSnsListId()): SnsBoom | undefined {
    return id ? feed.booms?.[id] : undefined;
  }

  /** 활성 서버의 최상단 이슈 갱신 (undefined = 해제). */
  private setActiveBoom(feed: SnsFeedFile, boom: SnsBoom | undefined, id: string | null = this.activeSnsListId()): void {
    if (!id) return;
    if (boom) feed.booms = { ...(feed.booms ?? {}), [id]: boom };
    else if (feed.booms) delete feed.booms[id];
  }

  /**
   * 서버 분리 이관 (v3.1) — 소속 도장이 없던 옛 글·계정을 현재 서버 소유로
   * 옮긴다. 리스트가 하나도 없으면 글에 등장한 세계들로 서버를 하나 만들어
   * 거기에 담는다(안 그러면 쌓아둔 피드가 통째로 안 보이게 된다).
   * 볼트당 1회, 플러그인 로드 직후 실행.
   */
  async migrateSnsServers(): Promise<void> {
    const plugin = this.plugin;
    if (plugin.data.phone?.snsServersMigrated === true) return;
    // 폰을 쓴 적이 없는 볼트에는 파일을 만들지 않는다 — 플래그만 세운다.
    if (!this.isPhoneInUse()) {
      await plugin.savePluginData({
        phone: { ...(plugin.data.phone ?? {}), snsServersMigrated: true },
      });
      return;
    }
    const store = plugin.store;
    const feed = await store.getSnsFeed().catch(() => null);
    const accounts = await store.getPhoneAccounts().catch(() => null);
    const orphanPosts = (feed?.posts ?? []).filter((p) => !p.listId);
    const orphanAccounts = (accounts?.accounts ?? []).filter((a) => !a.listId);
    if (orphanPosts.length === 0 && orphanAccounts.length === 0) {
      await plugin.savePluginData({
        phone: { ...(plugin.data.phone ?? {}), snsServersMigrated: true },
      });
      return;
    }
    let target = this.activeSnsList();
    if (!target) {
      // 리스트 없이 쌓인 데이터 — 글에 등장한 세계들을 담아 첫 서버를 만든다.
      const worldIds = new Set<string>();
      for (const p of orphanPosts) {
        const authors = [p.author, ...p.replies.map((r) => r.author)];
        for (const a of authors) {
          if ((a.kind === "character" || a.kind === "scenario") && a.id) {
            worldIds.add(a.id);
          }
        }
      }
      for (const a of orphanAccounts) {
        if (a.kind === "character" && a.scenarioId) worldIds.add(a.scenarioId);
      }
      target = await this.createSnsList("내 피드", [...worldIds]);
    }
    for (const p of orphanPosts) p.listId = target.id;
    for (const a of orphanAccounts) a.listId = target.id;
    // 로어북 인물 스캔 기록도 서버별 키로 (안 옮기면 그 세계를 한 번 더 훑는다).
    if (accounts?.castScans) {
      const moved: Record<string, number> = {};
      for (const [key, at] of Object.entries(accounts.castScans)) {
        moved[key.includes(":") ? key : `${target.id}:${key}`] = at;
      }
      accounts.castScans = moved;
    }
    if (feed) {
      // 단일 최상단 이슈 → 그 서버의 최상단 이슈로.
      if (feed.boom) {
        feed.booms = { ...(feed.booms ?? {}), [target.id]: feed.boom };
        delete feed.boom;
      }
      await store.saveSnsFeed(feed);
    }
    if (accounts) await store.savePhoneAccounts(accounts);
    // 사건 반영 북마크도 서버별 키로 (안 옮기면 옛 장면이 새 사건으로 재소비된다).
    const progress = plugin.data.snsProgress;
    let movedProgress: Record<string, string> | undefined;
    if (progress && Object.keys(progress).length > 0) {
      movedProgress = {};
      for (const [key, nodeId] of Object.entries(progress)) {
        movedProgress[key.includes("|") ? key : `${target.id}|${key}`] = nodeId;
      }
    }
    await plugin.savePluginData({
      phone: { ...(plugin.data.phone ?? {}), snsServersMigrated: true },
      ...(movedProgress ? { snsProgress: movedProgress } : {}),
    });
  }

  /** 이 작성자가 그 계정인가 — accountId 우선, 다음 핸들, 다음 (엑스트라) 이름. */
  private authorIsAccount(author: SnsAuthor, acc: SnsAccount): boolean {
    if (author.accountId) return author.accountId === acc.id;
    if (author.handle && acc.handle) {
      return author.handle.toLowerCase() === acc.handle.toLowerCase();
    }
    if (acc.kind === "character" && acc.scenarioId) {
      return author.kind === "character" && author.id === acc.scenarioId;
    }
    return (
      author.kind === "extra" &&
      author.name.trim().toLowerCase() === acc.name.trim().toLowerCase()
    );
  }

  /**
   * 계정 편집 (v3 계정 관리) — 이름/핸들/세계/성향 메모/팔로워. 피드에 이미
   * 올라간 그 계정의 글·댓글 작성자 표기도 함께 바꾼다 (계정을 고쳤는데 옛
   * 글만 옛 이름으로 남으면 "다른 사람"처럼 보인다).
   */
  async updateSnsAccount(
    id: string,
    patch: Partial<
      Pick<SnsAccount, "name" | "handle" | "world" | "persona" | "followers">
    >
  ): Promise<void> {
    const store = this.plugin.store;
    const accounts = await store.getPhoneAccounts();
    const acc = accounts.accounts.find((a) => a.id === id);
    if (!acc) return;
    if (patch.name !== undefined) acc.name = patch.name.trim() || acc.name;
    if (patch.handle !== undefined) {
      const h = patch.handle.trim();
      if (h) acc.handle = h.startsWith("@") ? h : `@${h}`;
      else delete acc.handle;
    }
    if (patch.world !== undefined) {
      if (patch.world.trim()) acc.world = patch.world.trim();
      else delete acc.world;
    }
    if (patch.persona !== undefined) {
      if (patch.persona.trim()) acc.persona = patch.persona.trim();
      else delete acc.persona;
    }
    if (patch.followers !== undefined && Number.isFinite(patch.followers)) {
      acc.followers = Math.max(0, Math.round(patch.followers));
    }
    await store.savePhoneAccounts(accounts);

    const feed = await store.getSnsFeed();
    let changed = false;
    const sync = (author: SnsAuthor) => {
      if (!this.authorIsAccount(author, acc)) return;
      author.name = acc.name;
      if (acc.handle) author.handle = acc.handle;
      else delete author.handle;
      if (acc.world) author.world = acc.world;
      else delete author.world;
      author.accountId = acc.id;
      changed = true;
    };
    // 표기 동기화는 그 계정이 사는 서버 안에서만 (v3.1) — 이름/핸들이 같아도
    // 다른 서버의 동명이인은 남이다.
    for (const p of feed.posts) {
      if (p.listId !== acc.listId) continue;
      sync(p.author);
      for (const r of p.replies) sync(r.author);
    }
    if (changed) await store.saveSnsFeed(feed);
  }

  /**
   * 계정 승격 (§V3-4) — 엑스트라/로어북 인물을 **고정 캐릭터(등급 1)** 로 올린다.
   * 시나리오와 연결되므로 그 뒤로는 세계 메인 캐릭터와 같은 자격(등장 우선·
   * 세션 사건 귀속)을 갖는다. 피드의 옛 글 작성자 표기도 함께 맞춘다.
   */
  async promoteSnsAccount(id: string, scenarioId: string): Promise<void> {
    const store = this.plugin.store;
    const accounts = await store.getPhoneAccounts();
    const acc = accounts.accounts.find((a) => a.id === id);
    if (!acc) return;
    const item = (await store.getScenarios()).find(
      (sc) => sc.scenario.data.extensions?.stella?.id === scenarioId
    );
    if (!item) return;
    acc.kind = "character";
    acc.scenarioId = scenarioId;
    acc.tier = 1;
    delete acc.verified;
    const world = item.scenario.data.name?.trim();
    if (world) acc.world = world;
    await store.savePhoneAccounts(accounts);

    const feed = await store.getSnsFeed();
    let changed = false;
    const sync = (author: SnsAuthor) => {
      if (!this.authorIsAccount(author, acc)) return;
      author.kind = "character";
      author.id = scenarioId;
      if (acc.world) author.world = acc.world;
      author.accountId = acc.id;
      changed = true;
    };
    for (const p of feed.posts) {
      if (p.listId !== acc.listId) continue;
      sync(p.author);
      for (const r of p.replies) sync(r.author);
    }
    if (changed) await store.saveSnsFeed(feed);
  }

  /**
   * 계정 밴 (§V3-4) — 활성 리스트 피드에 이 인물이 더는 등장하지 않게 한다.
   * 시나리오가 연결된 계정은 기존 세계 밴(`bannedScenarioIds`)으로, 그렇지
   * 않은 인물은 계정 밴(`bannedAccountIds`)으로 — 같은 개념을 둘로 나누지 않는다.
   * 이미 올라간 글은 지우지 않는다(삭제는 별도 메뉴).
   */
  async banSnsAccount(id: string): Promise<boolean> {
    const list = this.activeSnsList();
    if (!list) return false;
    const acc = (await this.plugin.store.getPhoneAccounts()).accounts.find(
      (a) => a.id === id
    );
    if (!acc) return false;
    if (acc.scenarioId) {
      const bannedScenarioIds = [
        ...new Set([...(list.bannedScenarioIds ?? []), acc.scenarioId]),
      ];
      await this.updateSnsList(list.id, { bannedScenarioIds });
    } else {
      const bannedAccountIds = [
        ...new Set([...(list.bannedAccountIds ?? []), acc.id]),
      ];
      await this.updateSnsList(list.id, { bannedAccountIds });
    }
    return true;
  }

  /** 이 계정이 활성 리스트에서 밴 상태인가 (세계 밴/계정 밴 둘 다). */
  isSnsAccountBanned(acc: SnsAccount): boolean {
    const list = this.activeSnsList();
    if (!list) return false;
    if (list.bannedAccountIds?.includes(acc.id)) return true;
    return !!acc.scenarioId && !!list.bannedScenarioIds?.includes(acc.scenarioId);
  }

  /** 밴 해제 — 세계 밴이면 세계를, 계정 밴이면 계정을 목록에서 뺀다. */
  async unbanSnsAccount(acc: SnsAccount): Promise<void> {
    const list = this.activeSnsList();
    if (!list) return;
    const patch: Partial<Omit<SnsList, "id">> = {};
    if (list.bannedAccountIds?.includes(acc.id)) {
      patch.bannedAccountIds = list.bannedAccountIds.filter((i) => i !== acc.id);
    }
    if (acc.scenarioId && list.bannedScenarioIds?.includes(acc.scenarioId)) {
      patch.bannedScenarioIds = list.bannedScenarioIds.filter(
        (i) => i !== acc.scenarioId
      );
    }
    if (Object.keys(patch).length > 0) await this.updateSnsList(list.id, patch);
  }

  /**
   * 계정 삭제 (v3 계정 관리) — deletePosts 면 그 계정의 게시글과 (남는 글의)
   * 댓글까지 지운다. 아니면 계정만 지우고 이미 올라간 글은 그대로 남는다.
   */
  async deleteSnsAccount(
    id: string,
    opts: { deletePosts: boolean }
  ): Promise<void> {
    const store = this.plugin.store;
    const accounts = await store.getPhoneAccounts();
    const acc = accounts.accounts.find((a) => a.id === id);
    if (!acc) return;
    accounts.accounts = accounts.accounts.filter((a) => a.id !== id);
    await store.savePhoneAccounts(accounts);
    if (!opts.deletePosts) return;

    // 글 삭제도 그 계정이 사는 서버 안에서만 (v3.1).
    const feed = await store.getSnsFeed();
    const mineHere = (p: SnsPost) => p.listId === acc.listId;
    const before = feed.posts.length;
    feed.posts = feed.posts.filter(
      (p) => !(mineHere(p) && this.authorIsAccount(p.author, acc))
    );
    let changed = feed.posts.length !== before;
    // 최상단 이슈가 지워졌으면 그 서버의 boom 도 함께 정리.
    if (feed.booms) {
      const alive = new Set(feed.posts.map((p) => p.id));
      for (const [listId, b] of Object.entries(feed.booms)) {
        if (!alive.has(b.postId)) {
          delete feed.booms[listId];
          changed = true;
        }
      }
    }
    for (const p of feed.posts) {
      if (!mineHere(p)) continue;
      const kept = p.replies.filter((r) => !this.authorIsAccount(r.author, acc));
      if (kept.length !== p.replies.length) {
        // 지워진 댓글에 달려 있던 대댓글은 최상위로 승격 (고아 parentId 방지).
        const keptIds = new Set(kept.map((r) => r.id));
        for (const r of kept) {
          if (r.parentId && !keptIds.has(r.parentId)) delete r.parentId;
        }
        p.replies = kept;
        changed = true;
      }
    }
    if (changed) await store.saveSnsFeed(feed);
  }

  /** 리스트 목록 저장 + 활성 id 정리 — 화면 갱신은 phone-lists-changed 로 전파. */
  private async saveSnsLists(
    lists: SnsList[],
    activeId?: string
  ): Promise<void> {
    const phone = { ...(this.plugin.data.phone ?? {}) };
    phone.snsLists = lists;
    const active = activeId ?? this.plugin.data.phone?.activeSnsListId;
    phone.activeSnsListId = lists.some((l) => l.id === active)
      ? active
      : lists[0]?.id;
    await this.plugin.savePluginData({ phone });
    this.plugin.store.trigger("phone-lists-changed");
  }

  /** 리스트 만들기 — 만든 리스트를 활성으로 둔다. */
  async createSnsList(name: string, scenarioIds: string[] = []): Promise<SnsList> {
    const list: SnsList = {
      id: uuidv4(),
      name: name.trim() || "새 리스트",
      scenarioIds: [...new Set(scenarioIds)],
    };
    await this.saveSnsLists([...this.listSnsLists(), list], list.id);
    return list;
  }

  /** 리스트 부분 수정 (이름/멤버/밴). */
  async updateSnsList(id: string, patch: Partial<Omit<SnsList, "id">>): Promise<void> {
    const lists = this.listSnsLists().map((l) =>
      l.id === id
        ? {
            ...l,
            ...patch,
            ...(patch.scenarioIds
              ? { scenarioIds: [...new Set(patch.scenarioIds)] }
              : {}),
          }
        : l
    );
    await this.saveSnsLists(lists);
  }

  /**
   * 리스트 삭제 (v3.1) — 리스트는 곧 서버이므로 그 서버의 글·주민도 함께
   * 사라진다. 남겨두면 어느 화면에서도 볼 수 없는 유령 데이터가 된다.
   */
  async deleteSnsList(id: string): Promise<void> {
    const store = this.plugin.store;
    const feed = await store.getSnsFeed().catch(() => null);
    if (feed) {
      const before = feed.posts.length;
      feed.posts = feed.posts.filter((p) => p.listId !== id);
      let changed = feed.posts.length !== before;
      if (feed.booms?.[id]) {
        delete feed.booms[id];
        changed = true;
      }
      if (changed) await store.saveSnsFeed(feed);
    }
    const accounts = await store.getPhoneAccounts().catch(() => null);
    if (accounts) {
      const before = accounts.accounts.length;
      accounts.accounts = accounts.accounts.filter((a) => a.listId !== id);
      if (accounts.accounts.length !== before) {
        await store.savePhoneAccounts(accounts);
      }
    }
    await this.saveSnsLists(this.listSnsLists().filter((l) => l.id !== id));
  }

  /** 활성 리스트 전환. */
  async setActiveSnsList(id: string): Promise<void> {
    await this.saveSnsLists(this.listSnsLists(), id);
  }

  /**
   * 세션 단위 팔로우 — 그 세션의 참가자(호스트 + 그룹 멤버 전원)를 한 번에
   * 리스트에 넣는다. 사용자가 세션을 고르면 "이 이야기에 나오는 사람들"이
   * 통째로 들어오는 게 자연스럽다.
   */
  async participantsOfSession(sessionFile: string): Promise<string[]> {
    const store = this.plugin.store;
    const session = await store.getSession(sessionFile);
    if (!session) return [];
    const ids: string[] = [];
    if (session.meta.scenarioId) ids.push(session.meta.scenarioId);
    const gid = session.meta.groupId;
    if (gid) {
      const group = await store
        .getGroupById(gid)
        .catch(() => null)
        .then((g) => g?.group);
      for (const m of group?.members ?? []) ids.push(m.scenarioId);
    }
    return [...new Set(ids)];
  }

  /** 최근 세션 목록 (표시용) — 세션 단위 팔로우 메뉴에 쓴다. */
  async listRecentSessions(
    limit = 20
  ): Promise<{ sessionFile: string; label: string }[]> {
    const store = this.plugin.store;
    const scenarios = await store
      .getScenarios()
      .catch((): Awaited<ReturnType<typeof store.getScenarios>> => []);
    const rows: { sessionFile: string; label: string; at: number }[] = [];
    for (const sc of scenarios) {
      if (sc.sessionCount === 0) continue;
      const world = sc.scenario.data?.name?.trim() || "세계";
      const sessions = await store.getSessions(sc.folder).catch((): Awaited<ReturnType<typeof store.getSessions>> => []);
      for (const item of sessions) {
        rows.push({
          sessionFile: item.sessionFile,
          label: `${world} — ${item.session.meta.name || "세션"}`,
          at: item.session.meta.modifiedAt ?? 0,
        });
      }
    }
    rows.sort((a, b) => b.at - a.at);
    return rows
      .slice(0, Math.max(1, limit))
      .map(({ sessionFile, label }) => ({ sessionFile, label }));
  }

  /**
   * 최근 세션에 나온 인물들 — "최근 세션 봇 모두 추가" 원클릭용.
   * 수정 시각 최신순 세션 `limit` 개의 참가자 전원.
   */
  async recentSessionParticipants(limit = 10): Promise<string[]> {
    const store = this.plugin.store;
    const scenarios = await store
      .getScenarios()
      .catch((): Awaited<ReturnType<typeof store.getScenarios>> => []);
    const pairs: { file: string; at: number }[] = [];
    for (const sc of scenarios) {
      if (sc.sessionCount === 0) continue;
      const sessions = await store.getSessions(sc.folder).catch((): Awaited<ReturnType<typeof store.getSessions>> => []);
      for (const item of sessions) {
        pairs.push({
          file: item.sessionFile,
          at: item.session.meta.modifiedAt ?? 0,
        });
      }
    }
    pairs.sort((a, b) => b.at - a.at);
    const out: string[] = [];
    for (const p of pairs.slice(0, Math.max(1, limit))) {
      out.push(...(await this.participantsOfSession(p.file)));
    }
    return [...new Set(out)];
  }

  /**
   * SNS 계정 엔진 (v2 §6.1) — 배치 활동의 작성자를 accounts.json 에 귀속한다.
   *  - resolveAuthor: 핸들 참조 매칭(기존 계정의 이름/성향 유지) → 메인 캐릭터
   *    귀속(계정 find-or-create) → 신규 계정(배치당 상한, 넘치면 등록 없는 익명).
   *    press/verified 는 allowVerified(등급 4~5 문맥)에서만 통과.
   *  - recordActivity: lastActive/postCount 갱신 + followers 완만 증가.
   *  - decayInactive: 장기 미활동 계정 followers 완만 감소.
   */
  private makeAccountEngine(opts: {
    accounts: PhoneAccountsFile;
    charByName: Map<string, SnsAuthor>;
    personaName: string;
    newAccountCap: number;
    /**
     * 소속 서버 (v3.1) — 이 배치가 다루는 리스트 id. 매칭도 등록도 이 서버
     * 주민 안에서만 일어난다(서버가 다르면 같은 인물도 다른 계정). undefined =
     * 무소속 풀(활성 서버 없이 도는 방송 시청자 등).
     */
    listId?: string;
    /** 밴된 계정 id (§V3-4 계정 화면 밴) — 그 리스트 피드에 등장 금지. */
    bannedAccountIds?: Set<string>;
    /** 밴된 시나리오 id — 핸들 참조로 우회 등장하는 것도 막는다. */
    bannedScenarioIds?: Set<string>;
    /**
     * 이번 배치에 허용할 등급 3(엑스트라) 활동 수 (§V3-4 배분 강제).
     * 초과분은 작성자 해석 단계에서 폐기된다 — 지시만으로는 안 지켜진다.
     * 미지정 = 무제한(문자/방송 등 배분 규칙이 없는 경로).
     */
    extraQuota?: number;
  }) {
    const { accounts, charByName, personaName } = opts;
    const banned = opts.bannedAccountIds ?? new Set<string>();
    const bannedWorlds = opts.bannedScenarioIds ?? new Set<string>();
    const extraQuota = opts.extraQuota ?? Number.POSITIVE_INFINITY;
    let extraUsed = 0;
    // 서버 분리 (v3.1) — 이 배치가 보는 주민은 같은 서버 소속뿐이다.
    const mine = accounts.accounts.filter((a) => a.listId === opts.listId);
    const byId = new Map(mine.map((a) => [a.id, a]));
    const byKey = new Map<string, SnsAccount>();
    const keyOf = (acc: SnsAccount): string => {
      if (acc.handle) return `h:${acc.handle.toLowerCase()}`;
      if (acc.kind === "character" && acc.scenarioId)
        return `character:${acc.scenarioId}`;
      return `extra:${acc.name.trim().toLowerCase()}`;
    };
    for (const acc of mine) {
      const k = keyOf(acc);
      if (!byKey.has(k)) byKey.set(k, acc);
      // 핸들 계정도 종류 키로 한 번 더 — 캐릭터가 핸들을 가져도 id 로 찾게.
      if (acc.handle && acc.kind === "character" && acc.scenarioId) {
        const ck = `character:${acc.scenarioId}`;
        if (!byKey.has(ck)) byKey.set(ck, acc);
      }
      // 핸들을 가진 인물도 이름 키로 한 번 더 — 모델이 핸들 없이 이름만 쓴
      // 경우에도 기존 계정으로 붙는다(로어북 인물이 매번 새로 태어나던 경로).
      if (acc.handle && acc.kind !== "persona" && acc.kind !== "character") {
        const nk = `extra:${acc.name.trim().toLowerCase()}`;
        if (!byKey.has(nk)) byKey.set(nk, acc);
      }
    }
    let newCount = 0;
    let changed = false;
    const now = Date.now();
    const register = (acc: SnsAccount) => {
      if (opts.listId) acc.listId = opts.listId;
      accounts.accounts.push(acc);
      mine.push(acc);
      byId.set(acc.id, acc);
      byKey.set(keyOf(acc), acc);
      changed = true;
    };
    const initFollowers = (kind: SnsAccount["kind"]): number => {
      if (kind === "press") return 3000 + Math.floor(Math.random() * 20000);
      if (kind === "character") return 150 + Math.floor(Math.random() * 400);
      return 30 + Math.floor(Math.random() * 120);
    };
    const authorOf = (acc: SnsAccount): SnsAuthor => ({
      kind: acc.kind === "press" ? "extra" : acc.kind,
      ...(acc.scenarioId ? { id: acc.scenarioId } : {}),
      name: acc.name,
      ...(acc.handle ? { handle: acc.handle } : {}),
      ...(acc.verified || acc.kind === "press" ? { verified: true } : {}),
      ...(acc.world ? { world: acc.world } : {}),
      accountId: acc.id,
    });

    const resolveRaw = (
      d: {
        account?: string;
        author: string;
        handle?: string;
        verified?: boolean;
        world?: string;
      },
      allowVerified: boolean
    ): SnsAuthor | null => {
      const name = d.author.trim();
      if (!name) return null;
      if (name.toLowerCase() === personaName.toLowerCase()) return null;
      const isPress = (acc: SnsAccount) => acc.kind === "press" || !!acc.verified;

      // 1) 핸들 참조 — 기존 계정 귀속 (이름/성향은 계정 것을 유지).
      const handleRef = normalizeHandle(d.account ?? d.handle ?? "");
      if (handleRef) {
        const acc = byKey.get(`h:${handleRef.toLowerCase()}`);
        if (acc) {
          if (acc.kind === "persona") return null; // 사칭 방지
          if (isPress(acc) && !allowVerified) return null; // §6.1 등급 게이트
          return authorOf(acc);
        }
      }
      // 2) 메인 캐릭터 이름 — 시나리오 귀속 + 계정 find-or-create.
      const known = charByName.get(name.toLowerCase());
      if (known?.id) {
        let acc = byKey.get(`character:${known.id}`);
        if (!acc) {
          acc = {
            id: `acc_${uuidv4()}`,
            kind: "character",
            scenarioId: known.id,
            name: known.name,
            ...(handleRef ? { handle: handleRef } : {}),
            ...(known.world ? { world: known.world } : {}),
            followers: initFollowers("character"),
            tier: 1,
            firstSeen: now,
            lastActive: now,
            postCount: 0,
          };
          register(acc);
        } else if (!acc.handle && handleRef) {
          acc.handle = handleRef;
          byKey.set(`h:${handleRef.toLowerCase()}`, acc);
          changed = true;
        }
        return authorOf(acc);
      }
      // 3) 이름 키 매칭 (핸들 없는 기존 엑스트라).
      const nameAcc = byKey.get(`extra:${name.toLowerCase()}`);
      if (nameAcc && nameAcc.kind !== "persona") {
        if (isPress(nameAcc) && !allowVerified) return null;
        return authorOf(nameAcc);
      }
      // 4) 신규 계정 — 배치당 상한. **넘치면 그 활동을 폐기한다**(§V3-4):
      //    예전의 "등록 없는 익명 작성자" 폴백이 상한을 무력화해 엑스트라가
      //    사실상 무제한으로 판쳤다.
      const verified = d.verified === true;
      if (verified && !allowVerified) return null;
      if (newCount >= opts.newAccountCap) return null;
      newCount++;
      const acc: SnsAccount = {
        id: `acc_${uuidv4()}`,
        kind: verified ? "press" : "extra",
        name,
        ...(handleRef ? { handle: handleRef } : {}),
        ...(verified ? { verified: true } : {}),
        ...(d.world ? { world: d.world } : {}),
        followers: initFollowers(verified ? "press" : "extra"),
        tier: 3,
        firstSeen: now,
        lastActive: now,
        postCount: 0,
      };
      register(acc);
      return authorOf(acc);
    };

    /**
     * 작성자 해석 + 등장 자격 검사 (§V3-4) — 밴된 인물은 등장 자체가 금지이고,
     * 등급 3(엑스트라) 활동은 이번 배치 할당량 안에서만 통과한다.
     */
    const resolveAuthor = (
      d: {
        account?: string;
        author: string;
        handle?: string;
        verified?: boolean;
        world?: string;
      },
      allowVerified: boolean
    ): SnsAuthor | null => {
      const author = resolveRaw(d, allowVerified);
      if (!author) return null;
      const acc = author.accountId ? byId.get(author.accountId) : undefined;
      if (acc) {
        if (banned.has(acc.id)) return null;
        if (acc.scenarioId && bannedWorlds.has(acc.scenarioId)) return null;
      }
      const tier = acc ? accountTier(acc) : 3;
      if (tier === 3) {
        if (extraUsed >= extraQuota) return null;
        extraUsed++;
      }
      return author;
    };

    const recordActivity = (
      author: SnsAuthor,
      o: { isPost: boolean; scale?: number }
    ) => {
      if (!author.accountId) return;
      const acc = byId.get(author.accountId);
      if (!acc) return;
      acc.lastActive = now;
      if (o.isPost) {
        acc.postCount += 1;
        const s = Math.min(5, Math.max(1, o.scale ?? 2));
        acc.followers += s >= 3 ? s * s * 10 : s;
      } else {
        acc.followers += 1;
      }
      changed = true;
    };

    const decayInactive = () => {
      for (const acc of mine) {
        if (acc.followers > 20 && now - acc.lastActive > 30 * 86_400_000) {
          acc.followers = Math.floor(acc.followers * 0.98);
          changed = true;
        }
      }
    };

    return {
      resolveAuthor,
      recordActivity,
      decayInactive,
      wasChanged: () => changed,
    };
  }

  /**
   * 로어북 인물 스캔 (§V3-4) — 한 세계(시나리오)의 로어북에서 "계정을 가질 수
   * 있는 사람"만 AI 로 골라 **등급 2 계정**으로 계정 DB 에 영속시킨다.
   *
   * 시나리오 이름만 인물로 인정하던 탓에 로어북 인물이 전부 신규 엑스트라로
   * 떨어지던 문제의 근원 수정이다. 한 번 등록하면 이후 배치는 그 계정을 그대로
   * 재사용한다(스캔 기록 = `accounts.castScans`, force 로 다시 훑을 수 있음).
   */
  async scanLorebookCast(
    scenarioId: string,
    opts?: { force?: boolean }
  ): Promise<{ ok: boolean; added: number; reason?: string }> {
    const plugin = this.plugin;
    const phone = plugin.data.phone;
    // 인물도 서버 소속이다 (v3.1) — 같은 세계라도 서버가 다르면 따로 훑는다.
    const listId = this.activeSnsListId();
    if (!listId) return { ok: false, added: 0, reason: "리스트가 없습니다." };
    const scanKey = `${listId}:${scenarioId}`;
    const accounts = await plugin.store.getPhoneAccounts();
    if (!opts?.force && accounts.castScans?.[scanKey]) {
      return { ok: true, added: 0, reason: "이미 훑은 세계" };
    }
    if (!plugin.ai.isAvailable()) {
      return { ok: false, added: 0, reason: "AI 를 사용할 수 없습니다." };
    }
    const profile = this.resolvePhoneProfile();
    if (!profile) return { ok: false, added: 0, reason: "폰 모델이 없습니다." };
    const item = (await plugin.store.getScenarios()).find(
      (sc) => sc.scenario.data.extensions?.stella?.id === scenarioId
    );
    if (!item) return { ok: false, added: 0, reason: "시나리오를 찾을 수 없습니다." };
    const world = item.scenario.data.name?.trim() || "";
    const promptItem = resolveMediaPrompt(
      "phoneCast",
      phone?.castPromptId,
      plugin.data.mediaPrompts
    );
    if (!promptItem) return { ok: false, added: 0, reason: "프롬프트가 없습니다." };

    const { profile: persona } = await this.getLoginPersona();
    const personaName = persona.name?.trim() || "User";
    const count = (s: string) => plugin.ai.countTokens(s, profile.id);
    const macroCtx = { char: world, user: personaName, variables: {} };
    const books = await resolveActiveLorebooks(
      plugin.store,
      item.scenario,
      null
    ).catch((): StellaLorebook[] => []);
    const lore = trimToTokens(
      renderAllLore(books, { char: world, user: personaName }),
      Math.max(200, Math.floor(phone?.snsCastTokens ?? SNS_CAST_TOKENS)),
      count,
      "head"
    );
    const card = item.scenario.data as { description?: string };
    const desc = card.description
      ? trimToTokens(
          applyMacros(card.description, macroCtx).trim(),
          SNS_WORLD_REF_TOKENS,
          count,
          "head"
        )
      : "";
    if (!lore && !desc) {
      // 훑을 자료가 없는 세계 — 다시 시도하지 않게 기록만 남긴다.
      await this.markCastScanned(scanKey);
      return { ok: true, added: 0 };
    }
    // 이미 등록된 사람은 다시 만들지 않게 명시 — 중복 계정이 등급을 흐린다.
    const knownOfWorld = this.snsAccountsOfActiveList(accounts)
      .filter((a) => a.kind !== "persona" && (!a.world || a.world === world))
      .map((a) => `- ${a.handle ?? ""} ${a.name}`.trim())
      .join("\n");
    const body =
      `### ${world}\n${desc}` +
      (knownOfWorld ? `\n\n[Known accounts — do NOT list these again]\n${knownOfWorld}` : "");
    const cap = Math.max(1, Math.floor(phone?.snsCastCap ?? SNS_CAST_CAP));
    const behavior = applyMacros(promptItem.prompt, macroCtx).trim();
    const system =
      `${PHONE_CAST_HEADER}\n\n` +
      `${composeMediaPrompt(behavior, body, lore)}\n\n` +
      buildCastIoInstructions({ world, cap }) +
      `\n[BEGIN JSON]`;

    let raw = "";
    try {
      const res = await plugin.ai.chat({
        profileId: profile.id,
        messages: [
          { role: "system", content: system },
          { role: "user", content: "[List the people now.]" },
        ],
        label: `로어북 인물 선별 (${world})`,
      });
      raw = (res.text ?? "").trim();
    } catch (err) {
      console.warn("[GGAI Stella] 로어북 인물 선별 실패:", err);
      return { ok: false, added: 0, reason: "선별에 실패했습니다." };
    }
    const people = parseSnsCast(raw).slice(0, cap);

    // 저장 — 생성 중 다른 저장이 있었을 수 있으니 다시 읽는다.
    const fresh = await plugin.store.getPhoneAccounts();
    const freshMine = this.snsAccountsOfActiveList(fresh);
    const takenNames = new Set(
      freshMine.map((a) => a.name.trim().toLowerCase())
    );
    const takenHandles = new Set(
      freshMine
        .map((a) => a.handle?.toLowerCase())
        .filter((h): h is string => !!h)
    );
    const now = Date.now();
    let added = 0;
    for (const p of people) {
      const name = p.name.trim();
      if (!name || name.toLowerCase() === personaName.toLowerCase()) continue;
      if (takenNames.has(name.toLowerCase())) continue;
      const handle = p.handle ? normalizeHandle(p.handle) : "";
      const useHandle = handle && !takenHandles.has(handle.toLowerCase()) ? handle : "";
      fresh.accounts.push({
        id: `acc_${uuidv4()}`,
        kind: "extra",
        tier: 2,
        name,
        ...(useHandle ? { handle: useHandle } : {}),
        world,
        followers: 80 + Math.floor(Math.random() * 300),
        ...(p.persona ? { persona: p.persona } : {}),
        listId,
        firstSeen: now,
        lastActive: 0,
        postCount: 0,
      });
      takenNames.add(name.toLowerCase());
      if (useHandle) takenHandles.add(useHandle.toLowerCase());
      added++;
    }
    fresh.castScans = { ...(fresh.castScans ?? {}), [scanKey]: now };
    await plugin.store.savePhoneAccounts(fresh);
    return { ok: true, added };
  }

  /** 스캔 기록만 남긴다 (훑을 자료가 없던 세계 — 매 배치 재시도 방지). */
  private async markCastScanned(scanKey: string): Promise<void> {
    const fresh = await this.plugin.store.getPhoneAccounts();
    fresh.castScans = { ...(fresh.castScans ?? {}), [scanKey]: Date.now() };
    await this.plugin.store.savePhoneAccounts(fresh);
  }

  /**
   * SNS 활동 1회 — 최근 플레이한 캐릭터 몇 명을 뽑아 각자의 최근 세션을 재료로
   * 게시글/답글을 **배치 1회 호출**(JSON)로 생성한다. 상한 = `snsPerRefresh`(기본 10).
   * 캐릭터 기억 우선순위 = 로그인 페르소나와의 세션 > 다른 세션 (스펙 원칙 1).
   */
  private async generateSnsActivity(
    persona: StellaUserProfile,
    userFile: string,
    profile: GenerationProfileLite,
    opts: { notify: boolean; reactToPostId?: string; reactedToReply?: boolean }
  ): Promise<void> {
    if (this.snsBusy) return;
    // 리스트(v3) 게이트 — 팔로우한 세계가 하나도 없으면 피드는 조용하다.
    // 사건 재료가 없는 채로 글을 만들게 하면 그게 곧 스토리 발명이 된다.
    const activeList = this.activeSnsList();
    if (!activeList || activeList.scenarioIds.length === 0) return;
    this.snsBusy = true;
    try {
      const plugin = this.plugin;
      const store = plugin.store;
      // 로어북 인물 자동 등록 (§V3-4) — 아직 훑지 않은 세계 하나만, 배치당 1회.
      // 명부에 없는 사람은 모델이 이름을 발명하게 되므로 재료 수집보다 먼저 한다.
      if (plugin.data.phone?.snsCastScan !== false) {
        const scanned = (await store.getPhoneAccounts().catch(() => null))
          ?.castScans;
        const pending = activeList.scenarioIds.find(
          (id) => !scanned?.[`${activeList.id}:${id}`]
        );
        if (pending) {
          await this.scanLorebookCast(pending).catch((err) =>
            console.warn("[GGAI Stella] 로어북 인물 스캔 실패:", err)
          );
        }
      }
      // 상한 = 활동 총합 (게시글 + 댓글). 배치 1회 호출은 동일.
      const cap = Math.min(20, Math.max(1, plugin.data.phone?.snsPerRefresh ?? 10));
      const minNewPosts = Math.max(
        0,
        Math.floor(plugin.data.phone?.snsMinNewPosts ?? 2)
      );
      const newAccountCap = Math.max(
        0,
        Math.floor(plugin.data.phone?.snsNewAccountCap ?? 3)
      );
      // 등급 1·2 비율 하한 (§V3-4) — 지시 + 엔진 강제(초과 엑스트라 폐기) 짝.
      const namedRatioPct = Math.min(
        100,
        Math.max(0, Math.floor(plugin.data.phone?.snsNamedRatio ?? 70))
      );
      // AI 사진 게시 허용 (v2 §5.2) — 끄면 프로토콜에서 photo 를 빼고 엔진도 무시.
      const allowPhoto = plugin.data.phone?.snsPhotoEnabled !== false;
      // 스텔라튜브 자동 시작 판정 (v2 §7.2) — 자동 감지 켬 + 튜브 켬 + 열린
      // 세션 + 진행 중 방송 없음일 때만 모델에게 판정을 맡긴다.
      // 방송 자동 시작 판정 대상 = 지금 열려 있는 세션(그 세션이 방송 중이 아닐 때).
      // 다른 세션의 방송 여부는 무관하다 (세션당 1개, 볼트 전역 제한 없음).
      const openForTube =
        plugin.data.phone?.streamAutoDetect === true &&
        plugin.data.phone?.tubeEnabled !== false &&
        !opts.reactToPostId
          ? this.firstOpenSessionFile()
          : null;
      // 접속 중인 서버 밖 세션의 방송을 이 네트워크가 켜 줄 수는 없다 (v3.1).
      const tubeStartFile =
        openForTube &&
        !this.isSessionLive(openForTube) &&
        (await this.isSessionFileInActiveServer(openForTube))
          ? openForTube
          : null;
      // 방송 스트리머는 그 세션의 "장면 속 인물"만 될 수 있다 — 화면에 없는
      // 딴 세계 인물도, 뷰어(페르소나)도 자동 경로의 스트리머가 될 수 없다
      // (사용자 지적). 명부에서 못 찾으면 방송을 시작하지 않는다.
      const tubeCast = tubeStartFile
        ? await this.collectSceneCast(tubeStartFile).catch(() => null)
        : null;

      // 재료 = 최근 세션 본문(설정 개수/양) + 본문에 걸린 활성 로어북 +
      // 최근 플레이 가중 캐릭터 로스터 10명(프로필) + 뷰어(페르소나) 목록.
      // 시나리오 = 세계이지 계정이 아니다: 작성자는 그 세계의 "인물"이다.
      const personaName = persona.name?.trim() || "User";
      const {
        eventBlocks,
        rosterBlock,
        viewerBlock,
        charByName,
        hasNews,
        consumed,
      } = await this.collectSnsMaterial(persona, personaName, profile, activeList);
      if (eventBlocks.length === 0) return;
      // 일상 축 비율 (v3) — 세션 사건과 무관한 생활글 비중. 진행분이 없으면
      // 100%(잡담 모드): 새 플롯 사건을 발명하지 않고 일상·기존 이슈 반응만.
      const dailyRatio = hasNews
        ? Math.min(100, Math.max(0, Math.floor(plugin.data.phone?.snsDailyRatio ?? 70)))
        : 100;

      // 최근 피드 발췌 (v2 §6.4) — 게시글 누적 기준 최신 창: 표시 순서
      // (붐업 반영) 상위 N개. 단, 댓글이 열린 글은 딱 둘 — 현 최상단 이슈
      // (feed.boom)와 뷰어의 가장 최근 글. 나머지는 이미 완성된 상태로 동결
      // (컨텍스트 전용, 모델이 댓글을 달 수 없고 파서도 폐기 — 이중 방어).
      // 발췌는 **이 서버 글만** (v3.1) — 다른 서버 피드는 존재하지 않는다.
      const feed = await store.getSnsFeed();
      // 생성 도중 서버를 바꿔도 시작한 서버 기준으로 읽고 쓴다.
      const myPosts = this.snsPostsOfActiveList(feed, activeList.id);
      const boom = this.activeBoom(feed, activeList.id);
      const boomPost = boom
        ? myPosts.find((p) => p.id === boom.postId)
        : undefined;
      const boomTurns = boomPost ? boom!.turns : 0;
      // 뷰어의 가장 최근 글 — 최상단 이슈와 겹치면 열린 글은 사실상 1개.
      const viewerLatest = [...myPosts]
        .reverse()
        .find((p) => p.author.kind === "persona" && p.author.id === persona.id);
      const viewerPost =
        viewerLatest && viewerLatest.id !== boomPost?.id
          ? viewerLatest
          : undefined;
      // 사용자가 방금 반응(게시/답글)한 글 — 이 글은 최상단/뷰어 글이 아니어도
      // 댓글을 받을 수 있게 연다(그래야 내 답글에 되받아 답글이 달린다).
      const reactedPost = opts.reactToPostId
        ? myPosts.find((p) => p.id === opts.reactToPostId)
        : undefined;
      const commentableIds = new Set(
        [boomPost?.id, viewerPost?.id, reactedPost?.id].filter(
          (v): v is string => !!v
        )
      );
      const recent = [...myPosts]
        .sort((a, b) => snsEffectiveAt(b) - snsEffectiveAt(a))
        .slice(0, SNS_FEED_EXCERPT);
      // 사용자가 방금 반응한 글은 오래됐어도 발췌에 반드시 넣는다 — 그래야
      // 모델이 내 댓글을 보고 되받아 답글을 달 수 있다.
      if (reactedPost && !recent.some((p) => p.id === reactedPost.id)) {
        recent.push(reactedPost);
      }
      recent.sort((a, b) => a.createdAt - b.createdAt);
      const feedLines =
        recent.length === 0
          ? "The feed is currently empty."
          : recent
              .map((p) => {
                const viewer =
                  p.author.kind === "persona" && p.author.id === persona.id
                    ? " [viewer]"
                    : "";
                const live = p.stream?.live
                  ? " [🔴 LIVE — someone is streaming an ongoing scene]"
                  : p.stream
                    ? " [ended broadcast]"
                    : "";
                const replies = p.replies
                  .slice(-5)
                  .map(
                    (r) =>
                      `    ${r.parentId ? "    ↳↳" : "↳"} ${r.author.name}: ` +
                      firstLine(r.text)
                  )
                  .join("\n");
                // 라이브 방송은 화면(장면)이 핵심 정보 — 한 줄이 아니라 넉넉히.
                const bodyText = p.stream?.live
                  ? p.text.replace(/\s+/g, " ").slice(-400)
                  : firstLine(p.text);
                const photo = p.image ? ` [photo: ${p.image.caption}]` : "";
                const world = p.author.world ? ` (${p.author.world})` : "";
                const scale = ` [scale ${p.issueScale ?? 2}]`;
                const open =
                  p.id === boomPost?.id
                    ? ` [TOP ISSUE — open for comments, top for ${boomTurns} batch(es)]`
                    : opts.reactedToReply && p.id === reactedPost?.id
                      ? ` [${personaName} just commented here — open, reply back to them]`
                      : p.id === viewerPost?.id
                        ? ` [viewer's latest — open for comments]`
                        : "";
                return (
                  `- id=${p.id.slice(0, 8)}${scale}${open} by ${p.author.name}${world}${viewer}${live}: ` +
                  bodyText +
                  photo +
                  (replies ? `\n${replies}` : "")
                );
              })
              .join("\n");

      // 영속 계정 목록 (v2 §6.1) — 페르소나 계정은 사칭 방지를 위해 제외.
      // v3 §V3-4: **캐스트 명부**(등급 1·2 = 이 세계들의 진짜 사람들)와
      // **엑스트라 목록**(등급 3)을 나눠 준다. 명부를 명시하지 않으면 모델이
      // 이름을 스스로 찾아야 하고, 못 찾으면 새 엑스트라를 발명한다.
      const accountsFile = await store.getPhoneAccounts();
      const banned = new Set(activeList.bannedAccountIds ?? []);
      const bannedWorlds = new Set(activeList.bannedScenarioIds ?? []);
      // 명부도 이 서버 주민만 (v3.1).
      const visible = this.snsAccountsOfActiveList(accountsFile, activeList.id).filter(
        (a) =>
          a.kind !== "persona" &&
          !banned.has(a.id) &&
          !(a.scenarioId && bannedWorlds.has(a.scenarioId))
      );
      const line = (a: SnsAccount): string =>
        `- ${[
          a.handle ?? "(no handle yet)",
          `— ${a.name}`,
          a.world ? `(${a.world})` : "",
          `${a.followers} followers`,
          a.kind === "press" || a.verified ? "[press/verified]" : "",
          a.persona ? `— ${a.persona}` : "",
        ]
          .filter(Boolean)
          .join(" ")}`;
      const castLines = visible
        .filter((a) => accountTier(a) <= 2)
        .sort((x, y) => accountTier(x) - accountTier(y) || y.lastActive - x.lastActive)
        .map(line);
      // 계정이 아직 없는 메인 캐릭터도 명부에 올린다 — 첫 등장을 발명 대신
      // 명부에서 고르게 해야 그 사람의 이름/세계가 그대로 계정이 된다.
      const castNamed = new Set(visible.map((a) => a.name.trim().toLowerCase()));
      for (const [key, author] of charByName) {
        if (castNamed.has(key)) continue;
        castLines.push(
          `- (no account yet) — ${author.name}` +
            (author.world ? ` (${author.world})` : "")
        );
      }
      const castBlock = castLines.join("\n");
      const extrasBlock = visible
        .filter((a) => accountTier(a) === 3)
        .sort((x, y) => y.postCount - x.postCount || y.lastActive - x.lastActive)
        .slice(0, 30)
        .map(line)
        .join("\n");

      // 앱 간 공유 허브 (§8.1) — 문자·진행 중 방송 등 피드 밖 소식(자기 앱 제외).
      const sharedDigest = await this.buildSharedDigest(PHONE_APP_SNS);

      const language = plugin.data.phone?.language?.trim();
      // 행동 지시문 = 편집 가능한 phoneSns 프롬프트 ({{user}} = 뷰어 이름).
      // 엔진은 헤더/데이터 블록/JSON 프로토콜(파서와 짝)만 고정으로 붙인다.
      const snsPromptItem = resolveMediaPrompt(
        "phoneSns",
        plugin.data.phone?.snsPromptId,
        plugin.data.mediaPrompts
      );
      if (!snsPromptItem) return;
      const behavior = applyMacros(snsPromptItem.prompt, {
        char: "",
        user: personaName,
        variables: {},
      }).trim();
      const system =
        `${PHONE_SNS_HEADER}\n\n` +
        `${behavior}\n` +
        (castBlock
          ? `\n[THE CAST — the actual people of these worlds. These are who ` +
            `this feed is about: pick posters and commenters from HERE first ` +
            `and refer to them by "account":"@handle" (for someone with no ` +
            `account yet, give their exact name and world and one will be ` +
            `made for them). At least ${namedRatioPct}% of this batch must be ` +
            `these people.]\n${castBlock}\n`
          : "") +
        (extrasBlock
          ? `\n[Recurring extras — bystanders who already exist on the ` +
            `network. Reuse these before inventing anyone new; press/verified ` +
            `accounts only surface for scale 4-5 issues.]\n${extrasBlock}\n`
          : "") +
        (viewerBlock
          ? `\n[Viewers on Stella Network — persona accounts watching the feed. ` +
            `You NEVER post AS them, but characters can address or react to them.]\n` +
            `${viewerBlock}\n`
          : "") +
        (rosterBlock
          ? `\n[Worlds recently in play — each world/scenario with its description ` +
            `and lore, GIVEN ONLY so you can voice the PEOPLE in it in their own ` +
            `character. A world may hold one person or many; treat each named ` +
            `person as their own individual. This is background for writing them, ` +
            `NOT public knowledge — no one else on the network has read these ` +
            `profiles. Use it to voice the cast listed above in their own ` +
            `voice.]\n${rosterBlock}\n`
          : "") +
        `\n[Recent events — the PRIVATE lived experience of the people in the ` +
        `worlds below. This is the raw material for what THOSE people (and only ` +
        `they) know and might choose to post about their own lives. It is NOT ` +
        `public and the network did NOT watch it happen. Nothing here reaches ` +
        `anyone else until someone actually posts it — everyone outside the ` +
        `scene knows ONLY what appears in the feed. Never let an account narrate ` +
        `private details it had no way to witness.]\n` +
        eventBlocks.join("\n\n") +
        (sharedDigest
          ? `\n\n[Elsewhere on the phone — private texts and live broadcasts ` +
            `happening off-feed. NOT public unless someone already posted it; ` +
            `use only as ambient flavor a plugged-in netizen might reference.]\n` +
            `${sharedDigest}`
          : "") +
        `\n\n[Recent feed — the only PUBLIC surface; reply to items by their id]\n${feedLines}\n\n` +
        `${personaName} is the current viewer (their posts are marked [viewer]).\n\n` +
        buildSnsIoInstructions(cap, {
          minNewPosts,
          newAccountCap,
          ...(boomPost
            ? {
                boom: {
                  idShort: boomPost.id.slice(0, 8),
                  scale: boomPost.issueScale ?? 2,
                  turns: boomTurns,
                  mustReplace: boomTurns >= SNS_BOOM_MAX_TURNS,
                },
              }
            : {}),
          ...(viewerPost
            ? { viewerPostIdShort: viewerPost.id.slice(0, 8) }
            : {}),
          allowPhoto,
          dailyRatioPct: dailyRatio,
          namedRatioPct,
          hasNews,
          bystanderCap: Math.max(
            0,
            Math.floor(plugin.data.phone?.snsBystanderCap ?? 1)
          ),
          ...(tubeStartFile && tubeCast && tubeCast.names.length > 0
            ? { tubeStart: { castNames: tubeCast.names } }
            : {}),
        }) +
        (language
          ? `\n- Write ALL text (posts, comments, display names) in ${language}, ` +
            `using that language's natural netizen style — do not mirror the ` +
            `story's language if it differs.`
          : "") +
        `\n[BEGIN JSON]`;

      const userMsg = opts.reactedToReply
        ? `[${personaName} (the viewer) just left a comment on post ` +
          `id=${opts.reactToPostId?.slice(0, 8)}. Generate the feed activity now, ` +
          `including a few natural replies that respond to ${personaName}'s ` +
          `comment (set "kind":"comment","on":"${opts.reactToPostId?.slice(0, 8)}",` +
          `"to":"${personaName}") — the people already in that thread talk back ` +
          `to them. Keep it proportional to the issue (not a crowd). The rest of ` +
          `the batch is normal new posts about the worlds' events.]`
        : opts.reactToPostId
          ? `[${personaName} just posted id=${opts.reactToPostId.slice(0, 8)} ` +
            `moments ago. Generate the feed activity now, including first ` +
            `reactions to that post AT THE LEVEL ITS ISSUE SCALE DESERVES — an ` +
            `everyday post gets 1-3 replies, not a crowd. The rest of the batch ` +
            `is normal new posts about the worlds' events.]`
          : "[Generate the feed activity now.]";
      const callOnce = async (extra?: string): Promise<SnsActivityDraft[]> => {
        try {
          const res = await plugin.ai.chat({
            profileId: profile.id,
            messages: [
              { role: "system", content: system },
              { role: "user", content: extra ? `${userMsg}\n${extra}` : userMsg },
            ],
            label: "스텔라 폰 SNS",
          });
          return parseSnsActivities((res.text ?? "").trim());
        } catch (err) {
          console.warn("[GGAI Stella] SNS 생성 실패:", err);
          return [];
        }
      };
      let activities = await callOnce();
      // 최소 새 글 검증 (v2 §6.6) — 미달이면 1회 재시도(지시 강화), 그래도
      // 미달이면 그대로 수용. 게시 직후 반응 모드는 댓글 위주라 검사하지 않음.
      if (
        !opts.reactToPostId &&
        minNewPosts > 0 &&
        activities.length > 0 &&
        activities.filter((a) => a.kind === "post").length < minNewPosts
      ) {
        const retried = await callOnce(
          `[IMPORTANT: your output MUST contain at least ${minNewPosts} items ` +
            `with "kind":"post" — brand-new posts, not comments.]`
        );
        if (
          retried.filter((a) => a.kind === "post").length >
          activities.filter((a) => a.kind === "post").length
        ) {
          activities = retried;
        }
      }
      if (activities.length === 0) return;

      // 저장 — 생성 중 다른 저장 가능성이 있으니 다시 읽는다.
      // 상한(cap)은 활동 총합(게시글+댓글) 기준. 작성자 해석은 계정 엔진(v2 §6.1)
      // — 핸들 매칭 재등장 우선, 신규 발명은 배치당 상한, 페르소나 사칭 폐기.
      const fresh = await store.getSnsFeed();
      const freshPosts = this.snsPostsOfActiveList(fresh, activeList.id);
      const now = Date.now();
      let budget = cap;
      let seq = 0;
      let photoGenerated = false;
      const engine = this.makeAccountEngine({
        accounts: accountsFile,
        charByName,
        personaName,
        newAccountCap,
        listId: activeList.id,
        bannedAccountIds: banned,
        bannedScenarioIds: bannedWorlds,
        // 배분 강제 (§V3-4) — 이번 배치에 허용되는 엑스트라 활동 수.
        extraQuota: Math.floor(
          (activities.length * (100 - namedRatioPct)) / 100
        ),
      });
      engine.decayInactive();
      const addReply = (
        post: SnsPost,
        c: {
          account?: string;
          author: string;
          handle?: string;
          verified?: boolean;
          world?: string;
          to?: string;
          likes?: number;
        },
        text: string
      ) => {
        if (budget <= 0) return;
        const author = engine.resolveAuthor(c, (post.issueScale ?? 2) >= 4);
        if (!author) return;
        const parentId = findParentReplyId(post, c.to);
        post.replies.push({
          id: uuidv4(),
          author,
          text,
          createdAt: now + seq++,
          ...(parentId ? { parentId } : {}),
          ...(typeof c.likes === "number" && c.likes > 0
            ? { likes: Math.floor(c.likes) }
            : {}),
        });
        // 반응이 달리면 글의 하트도 함께 자란다 (§6.2 — 등급 범위 안에서).
        // 등급 상향 없이는 하트가 죽어 있던 문제의 수정.
        post.likes = clampLikesToScale(
          (post.likes ?? 0) + 1 + Math.floor(Math.random() * 4),
          post.issueScale ?? 2
        );
        engine.recordActivity(author, { isPost: false });
        touchedPostIds.add(post.id);
        budget--;
      };

      // 이번 배치의 새 글 + 모델이 boom 플래그로 지목한 새 최상단 이슈 후보
      // + 현 최상단 이슈가 이번 배치에 받은 반응 수 (성장 게이트).
      const newPosts: SnsPost[] = [];
      // 자동 번역(§4)이 켜져 있으면 이번 배치가 건드린 글만 번역한다.
      const touchedPostIds = new Set<string>();
      let challenger: SnsPost | null = null;
      let boomEngagement = 0;
      let tubeStarted = false;
      for (const act of activities) {
        // 방송 시작 판정 (v2 §7.2) — 활동 상한과 무관, 배치당 1회.
        if (act.kind === "stream_start") {
          if (tubeStartFile && tubeCast && !tubeStarted) {
            // 스트리머 = 장면 속 인물 명부에서 찾은 사람만. 못 찾으면 시작하지
            // 않는다 — 페르소나 폴백은 수동 방송 버튼 전용이다(사용자 지적).
            const streamer = tubeCast.resolve(act.author);
            if (streamer) {
              tubeStarted = true;
              void this.startStream(tubeStartFile, streamer).catch((err) =>
                console.warn("[GGAI Stella] 스텔라튜브 자동 시작 실패:", err)
              );
            }
          }
          continue;
        }
        if (budget <= 0) break;
        if (act.kind === "comment" && act.on) {
          const target = freshPosts.find((p) => p.id.startsWith(act.on!));
          if (target) {
            // 댓글은 열린 두 글(최상단 이슈 + 뷰어 최근 글)에만 — 나머지는
            // 이미 완성된 상태로 동결 (이중 방어).
            if (!commentableIds.has(target.id)) continue;
            // 등급 상향 (§6.2) — 이슈가 커지는 서사. 내리기는 불가, likes 는
            // 새 범위로 성장.
            if (typeof act.issueScale === "number") {
              const newScale = clampIssueScale(act.issueScale);
              if (newScale > (target.issueScale ?? 2)) {
                target.issueScale = newScale;
                target.likes = clampLikesToScale(target.likes, newScale);
              }
            }
            const before = target.replies.length;
            addReply(target, act, act.text);
            if (target.id === boomPost?.id && target.replies.length > before) {
              boomEngagement += 1;
            }
            // 댓글 boom 플래그 = 대상 글(뷰어 글이 터진 경우)의 최상단 도전.
            if (act.boom && target.id !== boomPost?.id && !challenger) {
              challenger = target;
            }
            continue;
          }
          // 대상 게시글이 사라졌으면 새 글로 강등.
        }
        // 게시글 — 등급 판정 클램프 + 등급 범위 likes (§6.2).
        const scale = clampIssueScale(act.issueScale ?? 2);
        const author = engine.resolveAuthor(act, scale >= 4);
        if (!author) continue;
        const post: SnsPost = {
          id: uuidv4(),
          author,
          text: act.text,
          createdAt: now + seq++,
          replies: [],
          issueScale: scale,
          likes: clampLikesToScale(act.likes, scale),
          listId: activeList.id,
        };
        // 캐릭터 사진 (PH5) — 캡션은 항상 저장(캡션 = 정보), 이미지 모델이 있으면
        // 실제 생성 (배치당 1장 — 비용 상한). 사진 게시 허용이 꺼져 있으면 무시.
        if (act.photo && allowPhoto) {
          post.image = { caption: act.photo };
          const imgProfile = this.resolveImageProfile();
          if (imgProfile && !photoGenerated) {
            photoGenerated = true;
            try {
              const res = await plugin.ai.image({
                profileId: imgProfile.id,
                prompt: act.photo,
                label: "스텔라 폰 SNS 사진",
              });
              const data = res.images[0]?.data;
              if (data) {
                const file = await store.savePhoneAsset(
                  `sns-${Date.now()}.png`,
                  base64ToArrayBuffer(data)
                );
                post.image.asset = file;
                await this.addGalleryItem({
                  file,
                  caption: act.photo,
                  source: "sns",
                });
              }
            } catch (err) {
              console.warn("[GGAI Stella] SNS 사진 생성 실패(캡션만 표시):", err);
            }
          }
        }
        fresh.posts.push(post);
        newPosts.push(post);
        touchedPostIds.add(post.id);
        if (act.boom && !challenger) challenger = post;
        engine.recordActivity(author, { isPost: true, scale });
        budget--;
        // 게시글에 이미 달려 나오는 댓글들 — 피드가 살아 있는 느낌의 핵심.
        for (const c of act.comments ?? []) {
          addReply(post, c, c.text);
        }
      }
      if (budget === cap) {
        // 피드에 반영할 활동 없음 — 방송 시작 판정만 있었어도 계정 귀속은 저장.
        if (engine.wasChanged()) await store.savePhoneAccounts(accountsFile);
        return;
      }
      // 최상단 이슈 결정 (§6.4 v2, 사용자 확정) — 피드에서 살아 있는 붐업 글은
      // 항상 1개. 교체 판정은 모델(boom 플래그 = 서사적으로 더 큰 사건)이,
      // 엔진은 성장·수명만 책임진다. 성장은 **반응을 받은 배치에만** +1등급
      // (한도 5) — 아무도 반응 안 한 글이 상단에서 저절로 커지지 않는다.
      // 반응 없는 배치가 2번 이어지거나 10턴이 차면 은퇴/교체.
      // 최상단 이슈는 **서버마다 하나**다 (v3.1) — 다른 서버의 이슈와 자리를
      // 다투지 않는다.
      const freshBoom = this.activeBoom(fresh, activeList.id);
      const cur = freshBoom
        ? fresh.posts.find((p) => p.id === freshBoom.postId)
        : undefined;
      const curTurns = cur ? freshBoom!.turns : 0;
      const engaged = boomEngagement > 0;
      const quietStreak = !cur || engaged ? 0 : (freshBoom!.quiet ?? 0) + 1;
      const expired =
        !!cur &&
        (curTurns >= SNS_BOOM_MAX_TURNS || quietStreak >= SNS_BOOM_QUIET_RETIRE);
      let next = challenger && challenger.id !== cur?.id ? challenger : null;
      if (!next && (!cur || expired)) {
        // 최상단이 비었거나 (수명/무관심으로) 저물었는데 모델 지목이 없으면
        // 이번 배치 최고 등급 새 글로 선정한다.
        next =
          [...newPosts].sort(
            (a, b) => (b.issueScale ?? 2) - (a.issueScale ?? 2)
          )[0] ?? null;
      }
      if (next) {
        this.setActiveBoom(fresh, { postId: next.id, turns: 1 }, activeList.id);
        next.bumpedAt = now + seq;
      } else if (cur) {
        if (expired) {
          // 이슈가 저물었는데 교체 후보도 없음 — 최상단이 빈다.
          this.setActiveBoom(fresh, undefined, activeList.id);
        } else if (engaged) {
          // 반응을 받으며 상단 유지 — 이슈가 커진다 (한도 5).
          this.setActiveBoom(fresh, { postId: cur.id, turns: curTurns + 1 }, activeList.id);
          const grown = Math.min(5, (cur.issueScale ?? 2) + 1);
          if (grown > (cur.issueScale ?? 2)) {
            cur.issueScale = grown;
            cur.likes = clampLikesToScale(cur.likes, grown);
          }
          cur.bumpedAt = now + seq;
        } else {
          // 조용한 배치 — 성장/재부상 없이 자리만 지킨다 (새 글에 밀려
          // 내려가기 시작하고, 한 번 더 조용하면 은퇴).
          this.setActiveBoom(fresh, {
            postId: cur.id,
            turns: curTurns + 1,
            quiet: quietStreak,
          });
        }
      }
      await store.saveSnsFeed(fresh);
      if (engine.wasChanged()) await store.savePhoneAccounts(accountsFile);
      // 사건 반영 북마크 전진 (v3) — 이번에 재료로 쓴 지점까지 소비 처리.
      // 다음 갱신은 이 지점 이후의 새 진행분만 사건으로 본다(같은 장면 재소비 =
      // SNS 가 세션을 앞지르던 원인).
      if (consumed.size > 0) {
        const map = { ...(plugin.data.snsProgress ?? {}) };
        let moved = false;
        for (const [file, nodeId] of consumed) {
          const key = this.snsProgressKey(file, activeList.id);
          if (map[key] !== nodeId) {
            map[key] = nodeId;
            moved = true;
          }
        }
        if (moved) await plugin.savePluginData({ snsProgress: map });
      }
      if (opts.notify) this.notifyIncoming("SNS", "sns");
      // 자동 번역 (§4) — 켜져 있으면 이번 배치가 건드린 글만 바로 번역한다.
      if (this.isAutoTranslateOn()) {
        for (const id of touchedPostIds) {
          await this.translateSnsPost(id).catch(() => {});
        }
      }
    } finally {
      this.snsBusy = false;
    }
  }

  /**
   * 자동 번역 켜짐 여부 (§4) — 폰 화면 번역 사용 = 자동 번역(별도 옵션 없음).
   * 기본 꺼짐: 켜지 않으면 폰은 번역 호출을 하지 않는다.
   */
  isAutoTranslateOn(): boolean {
    return this.plugin.data.phone?.translation?.enabled === true;
  }

  /**
   * SNS 재료 수집 v2 (§6.5) — 네트워크가 볼 "세상"을 통째로 준다.
   *  - eventBlocks: 확정 참가자(가장 최근 세션 참가자 무조건 + 참가율 score 가중
   *    랜덤)별 카드 설명 + 최근 세션 요약/본문 tail + 활성 로어북. 랜덤 세션
   *    (설정 켬 시)도 같은 구성으로 토큰 50%.
   *  - rosterBlock: 확정 제외 나머지에서 score 가중 랜덤으로 뽑은 세계의
   *    설명 + 로어북 head 압축 (총원 = SNS_WORLD_ROSTER − 확정 수).
   *  - viewerBlock: 뷰어(페르소나) 목록 — 절대 그 명의로 글을 쓰지 않게.
   *  - charByName: 세계 메인 캐릭터 작성자 귀속 (확정 + 랜덤 + 로스터 전부).
   */
  private async collectSnsMaterial(
    persona: StellaUserProfile,
    userName: string,
    profile: GenerationProfileLite,
    /** 이번 배치가 시작된 서버 — 도중에 서버를 바꿔도 이 서버 기준으로 모은다. */
    list: SnsList
  ): Promise<{
    eventBlocks: string[];
    rosterBlock: string;
    viewerBlock: string;
    charByName: Map<string, SnsAuthor>;
    /** 이번 배치에 새 진행분(사건)이 있는가 — false 면 잡담 모드. */
    hasNews: boolean;
    /** 사건으로 소비한 세션 → 노드 id. 저장 성공 후 북마크를 여기로 옮긴다. */
    consumed: Map<string, string>;
  }> {
    const store = this.plugin.store;
    const phone = this.plugin.data.phone;
    const count = (s: string) => this.plugin.ai.countTokens(s, profile.id);
    const confirmedCount = Math.max(
      1,
      Math.floor(phone?.snsConfirmedCount ?? SNS_CONFIRMED_COUNT)
    );
    const summaryBudget = Math.max(
      0,
      Math.floor(phone?.snsSummaryTokens ?? SNS_SUMMARY_TOKENS)
    );
    const bodyBudget = Math.max(
      100,
      Math.floor(phone?.snsBodyTokens ?? SNS_BODY_TOKENS)
    );
    const includeLore = phone?.snsIncludeLore !== false;
    // 리스트(v3) — 사건 재료는 리스트에 담은 세계에서만 온다. 밴은 인물 축
    // 제외(등장 자체 금지)이고, 리스트 밖 인물도 답글·잡담으로는 등장한다.
    const listSet = new Set(list?.scenarioIds ?? []);
    const excluded = new Set(list?.bannedScenarioIds ?? []);

    const scenarios = await store
      .getScenarios()
      .catch((): Awaited<ReturnType<typeof store.getScenarios>> => []);
    // 제외(snsExcludedScenarioIds)는 "인물(계정) 축"에만 작용한다 — 확정 참가·
    // 로스터·작성자 귀속에서 빠질 뿐, 그 시나리오의 세션은 장면 재료로 유지된다
    // (세계관 시나리오에서 플레이 중이어도 지금 사건이 피드에 들어가야 한다).
    const named = scenarios.filter((i) => i.scenario.data?.name?.trim());
    type ScItem = (typeof named)[number];
    const stellaIdOf = (sc: ScItem) => sc.scenario.data.extensions?.stella?.id;
    const isExcludedPerson = (sc: ScItem) => {
      const id = stellaIdOf(sc);
      return !!id && excluded.has(id);
    };

    const charByName = new Map<string, SnsAuthor>();
    const registerWorld = (sc: ScItem) => {
      if (isExcludedPerson(sc)) return; // 제외 = 인물로 등장하지 않음
      const world = sc.scenario.data.name!.trim();
      const stellaId = stellaIdOf(sc);
      if (stellaId && !charByName.has(world.toLowerCase())) {
        charByName.set(world.toLowerCase(), {
          kind: "character",
          id: stellaId,
          name: world,
          world,
        });
      }
    };
    const scById = new Map<string, ScItem>();
    for (const sc of named) {
      const id = stellaIdOf(sc);
      if (id && !scById.has(id)) scById.set(id, sc);
    }

    // ── 전체 세션 로드 (재료 첨부 + 참가율 계산 공용) ──
    type SessionItem = Awaited<ReturnType<typeof store.getSessions>>[number];
    const allPairs: { sc: ScItem; item: SessionItem }[] = [];
    for (const sc of named) {
      if (sc.sessionCount === 0) continue;
      const sessions = await store.getSessions(sc.folder).catch((): Awaited<ReturnType<typeof store.getSessions>> => []);
      for (const item of sessions) allPairs.push({ sc, item });
    }

    const groupMembers = new Map<string, string[]>();
    for (const gid of new Set(
      allPairs.map((p) => p.item.session.meta.groupId).filter((g): g is string => !!g)
    )) {
      try {
        const g = (await store.getGroupById(gid))?.group;
        if (g) groupMembers.set(gid, g.members.map((m) => m.scenarioId));
      } catch {
        /* 그룹 로드 실패 — 그 세션은 호스트만 크레딧 */
      }
    }

    // ── 참가율 점수 (§6.5) — score = Σ 0.5^(경과일/14). 많이·최근에 참가할수록
    //    높다. 그룹 세션은 멤버 전원 가산 (사용자 확정).
    const nowT = Date.now();
    const scoreById = new Map<string, number>();
    const credit = (id: string | undefined, t: number) => {
      if (!id || excluded.has(id)) return;
      const days = Math.max(0, (nowT - t) / 86_400_000);
      scoreById.set(id, (scoreById.get(id) ?? 0) + Math.pow(0.5, days / 14));
    };
    for (const { sc, item } of allPairs) {
      const t = item.session.meta.modifiedAt ?? 0;
      const hostId = stellaIdOf(sc);
      credit(hostId, t);
      const gid = item.session.meta.groupId;
      if (gid) {
        for (const mid of groupMembers.get(gid) ?? []) {
          if (mid !== hostId) credit(mid, t);
        }
      }
    }

    // ── 세션 최신순 정렬 + 열린 세션 무조건 앞으로 (미저장 편집도 반영되게) ──
    allPairs.sort(
      (a, b) =>
        (b.item.session.meta.modifiedAt ?? 0) - (a.item.session.meta.modifiedAt ?? 0)
    );
    const openFile = this.firstOpenSessionFile();
    if (openFile) {
      const idx = allPairs.findIndex((p) => p.item.sessionFile === openFile);
      if (idx > 0) allPairs.unshift(allPairs.splice(idx, 1)[0]);
    }

    // 한 세션의 참가자 = 호스트 + (그룹이면) 멤버 전원 — 인물 축에서 제외된
    // 시나리오는 참가자로 세지 않는다 (세션 자체는 재료로 유효).
    const participantsOfPair = (p: (typeof allPairs)[number]): string[] => {
      const ids = [stellaIdOf(p.sc)];
      const gid = p.item.session.meta.groupId;
      if (gid) ids.push(...(groupMembers.get(gid) ?? []));
      return [
        ...new Set(
          ids.filter(
            (id): id is string => !!id && scById.has(id) && !excluded.has(id)
          )
        ),
      ];
    };

    // ── 사건 재료는 리스트 안에서만 (v3) — 리스트에 담긴 세계가 참가한 세션만
    //    장면·사건으로 첨부된다. 리스트 밖 세션은 재료로도 들어가지 않는다
    //    (그래야 팔로우하지 않은 이야기가 피드로 새지 않는다).
    const listPairs = allPairs.filter((p) =>
      participantsOfPair(p).some((id) => listSet.has(id))
    );

    // ── 확정 참가 — 가장 최근 세션의 참가자 무조건 + 남은 슬롯 score 가중 랜덤 ──
    const confirmedIds: string[] = [];
    if (listPairs.length > 0) {
      for (const id of participantsOfPair(listPairs[0])) {
        if (confirmedIds.length >= confirmedCount) break;
        if (listSet.has(id)) confirmedIds.push(id);
      }
    }
    const fillCandidates = [...listSet].filter(
      (id) =>
        scById.has(id) &&
        !excluded.has(id) &&
        (scoreById.get(id) ?? 0) > 0 &&
        !confirmedIds.includes(id)
    );
    confirmedIds.push(
      ...pickWeightedSample(
        fillCandidates,
        fillCandidates.map((id) => scoreById.get(id) ?? 0),
        confirmedCount - confirmedIds.length
      )
    );

    // ── 확정 참가자 블록 — 카드 설명 + 최근 세션 요약/본문 tail + 활성 로어북 ──
    const latestPairOf = (id: string) =>
      listPairs.find((p) => participantsOfPair(p).includes(id));
    const eventBlocks: string[] = [];
    const usedSessions = new Map<string, string>(); // sessionFile → 먼저 첨부한 인물
    // 이번 배치가 "사건"으로 소비한 세션 — 저장 성공 후 북마크를 여기로 옮긴다.
    const consumed = new Map<string, string>(); // sessionFile → 소비한 노드 id
    let hasNews = false;
    const emptyBlock = {
      text: "",
      hasNews: false,
      newsNodeId: undefined as string | undefined,
    };
    const takeBlock = (
      sessionFile: string,
      r: { text: string; hasNews: boolean; newsNodeId?: string }
    ): string => {
      if (r.newsNodeId) consumed.set(sessionFile, r.newsNodeId);
      if (r.hasNews) hasNews = true;
      return r.text;
    };
    for (const id of confirmedIds) {
      const sc = scById.get(id);
      if (!sc) continue;
      registerWorld(sc);
      const pair = latestPairOf(id);
      if (!pair) continue;
      const block = takeBlock(
        pair.item.sessionFile,
        await this.buildParticipantBlock({
          listId: list.id,
          scenario: sc.scenario,
          sessionFile: pair.item.sessionFile,
          session: pair.item.session,
          summaryBudget,
          bodyBudget,
          includeLore,
          userName,
          count,
          usedSessions,
          openFile,
        }).catch(() => emptyBlock)
      );
      if (block) eventBlocks.push(block);
    }

    // ── 현재(가장 최근) 세션 보장 — 인물 확정과 무관하게 지금 장면은 무조건
    //    재료에 들어간다. 호스트가 인물 제외(세계관 시나리오)라도 장면·로어북은
    //    첨부하되 인물 귀속(작성자 노트)만 뺀다 (프로필 축 ≠ 세션 컨텍스트 축).
    if (listPairs.length > 0 && !usedSessions.has(listPairs[0].item.sessionFile)) {
      const anchor = listPairs[0];
      registerWorld(anchor.sc);
      const block = takeBlock(
        anchor.item.sessionFile,
        await this.buildParticipantBlock({
          listId: list.id,
          scenario: anchor.sc.scenario,
          sessionFile: anchor.item.sessionFile,
          session: anchor.item.session,
          summaryBudget,
          bodyBudget,
          includeLore,
          userName,
          count,
          usedSessions,
          openFile,
          personKnown: !isExcludedPerson(anchor.sc),
        }).catch(() => emptyBlock)
      );
      if (block) eventBlocks.unshift(block);
    }

    // ── 랜덤 세션 (설정 켬) — 확정에 안 붙은 세션 중 무작위, 토큰은 확정의 50% ──
    if (phone?.snsRandomSessions === true) {
      const pool = listPairs.filter((p) => !usedSessions.has(p.item.sessionFile));
      for (let i = 0; i < SNS_RANDOM_SESSION_COUNT && pool.length > 0; i++) {
        const pair = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
        registerWorld(pair.sc);
        const block = takeBlock(
          pair.item.sessionFile,
          await this.buildParticipantBlock({
            listId: list.id,
            scenario: pair.sc.scenario,
            sessionFile: pair.item.sessionFile,
            session: pair.item.session,
            summaryBudget: Math.floor(summaryBudget / 2),
            bodyBudget: Math.max(100, Math.floor(bodyBudget / 2)),
            includeLore,
            userName,
            count,
            usedSessions,
            openFile,
            personKnown: !isExcludedPerson(pair.sc),
          }).catch(() => emptyBlock)
        );
        if (block) eventBlocks.push(block);
      }
    }

    // ── 로스터 참고 — 확정 제외 나머지(참가 이력 있는 인물)에서 score 가중 랜덤.
    //    시나리오 = 세계이지 캐릭터가 아니다: 등장인물은 설명·로어북으로 파악한다.
    const rosterCandidates = named.filter((sc) => {
      const id = stellaIdOf(sc);
      return (
        !!id &&
        !excluded.has(id) &&
        !confirmedIds.includes(id) &&
        (scoreById.get(id) ?? 0) > 0
      );
    });
    const roster = pickWeightedSample(
      rosterCandidates,
      rosterCandidates.map((sc) => scoreById.get(stellaIdOf(sc) ?? "") ?? 0),
      Math.max(0, SNS_WORLD_ROSTER - confirmedIds.length)
    );
    const rosterParts: string[] = [];
    for (const sc of roster) {
      registerWorld(sc);
      rosterParts.push(await this.buildWorldReference(sc.scenario, userName, count));
    }
    const rosterBlock = rosterParts.join("\n\n");

    // ── 뷰어(페르소나) 목록 — 계정으로 사칭하지 않게, 로그인 뷰어 표시.
    const users = await store.getUsers().catch((): Awaited<ReturnType<typeof store.getUsers>> => []);
    const viewerBlock = users
      .slice(0, 20)
      .map((u) => {
        const name = u.profile.name?.trim() || "User";
        const mine = u.profile.id === persona.id ? " [current viewer]" : "";
        const d = u.profile.description?.trim();
        const desc = d ? ` — ${trimToTokens(d, SNS_VIEWER_DESC_TOKENS, count, "head")}` : "";
        return `- ${name}${mine}${desc}`;
      })
      .join("\n");

    return { eventBlocks, rosterBlock, viewerBlock, charByName, hasNews, consumed };
  }

  /** 지금 열려 있는 세션 파일 (없으면 null) — 폰 뷰가 방송을 고를 때 쓴다. */
  openSessionFile(): string | null {
    return this.firstOpenSessionFile();
  }

  /** 열려 있는 세션 호스트 뷰의 첫 세션 파일 (없으면 null). */
  private firstOpenSessionFile(): string | null {
    for (const leaf of getSessionHostLeaves(this.plugin.app.workspace)) {
      if (!isSessionHostView(leaf.view)) continue;
      const f = leaf.view.getSessionFile();
      if (f) return f;
    }
    return null;
  }

  /**
   * 한 세계(시나리오)의 레퍼런스 블록 — 설명 + 로어북 전체. 시나리오는 캐릭터가
   * 아니라 세계이므로, 그 안의 등장인물은 설명·로어북에서 파악하게 통째로 준다
   * (본문 매칭 없는 "누가 있는가" 레퍼런스라 이벤트 로어북과 성격이 다르다).
   */
  private async buildWorldReference(
    scenario: StellaScenario,
    userName: string,
    count: (s: string) => number
  ): Promise<string> {
    const world = (scenario.data.name ?? "").trim();
    const macroCtx = { char: world, user: userName, variables: {} };
    const card = scenario.data as { description?: string; personality?: string };
    const parts: string[] = [];
    const desc = card.description ? applyMacros(card.description, macroCtx).trim() : "";
    if (desc) parts.push(desc);
    const perso = card.personality ? applyMacros(card.personality, macroCtx).trim() : "";
    if (perso) parts.push(`Personality: ${perso}`);
    const books = await resolveActiveLorebooks(this.plugin.store, scenario, null).catch(
      (): StellaLorebook[] => []
    );
    const lore = renderAllLore(books, { char: world, user: userName });
    if (lore) parts.push(`Lore:\n${lore}`);

    const ref = trimToTokens(parts.join("\n"), SNS_WORLD_REF_TOKENS, count, "head");
    const header = `### ${world} — a world/scenario (may contain one or many people)`;
    return ref ? `${header}\n${ref}` : header;
  }

  /**
   * 확정 참가자(인물) 블록 v2 (§6.5) — 카드 설명 + 최근 세션 요약 tail +
   * 본문 tail + 그 본문 기준 활성 로어북 전부(상시 + 키워드 매칭, 절단 없음).
   * 같은 세션이 이미 다른 참가자로 첨부됐으면 본문/요약은 중복 첨부하지 않는다.
   *
   * 본문은 두 갈래로 나뉜다 (v3 사건/일상 축):
   *  - **배경**(북마크까지) = 모순되는 글을 쓰지 않기 위한 참고. 이미 지난
   *    갱신에 반영됐으므로 새 사건으로 다루면 안 된다.
   *  - **새 사건**(북마크 이후 진행분) = 이번 배치에서만 뉴스가 되는 부분.
   *    진행이 없으면 이 갈래가 비고, 배치는 잡담 모드가 된다.
   */
  private async buildParticipantBlock(opts: {
    scenario: StellaScenario;
    sessionFile: string;
    session: StellaSession;
    summaryBudget: number;
    bodyBudget: number;
    includeLore: boolean;
    userName: string;
    count: (s: string) => number;
    usedSessions: Map<string, string>;
    openFile: string | null;
    /** 사건 반영 북마크를 읽을 서버. */
    listId: string;
    /**
     * false = 이 세계는 인물(계정)로 등장하지 않는다 (SNS 참가 제외 시나리오) —
     * 장면·로어북은 첨부하되 작성자 귀속 노트를 뺀다.
     */
    personKnown?: boolean;
  }): Promise<{ text: string; newsNodeId?: string; hasNews: boolean }> {
    const { scenario, sessionFile, count, userName } = opts;
    const world = (scenario.data.name ?? "").trim();
    const parts: string[] = [`### World: ${world}`];
    if (scenario.data.extensions?.stella?.id && opts.personKnown !== false) {
      parts.push(
        `(If "${world}" is a person's name, that is this world's main ` +
          `character — they post under this exact name.)`
      );
    }

    // 카드 설명 — 확정 참가자는 "누구인가"를 로스터보다 진하게 안다.
    const macroCtx = { char: world, user: userName, variables: {} };
    const card = scenario.data as { description?: string; personality?: string };
    const desc = card.description
      ? trimToTokens(
          applyMacros(card.description, macroCtx).trim(),
          SNS_WORLD_REF_TOKENS,
          count,
          "head"
        )
      : "";
    if (desc) parts.push(`[Profile]\n${desc}`);

    // 열린 세션은 flush 후 fresh 읽기 (미저장 편집 반영, v1 유지).
    let session = opts.session;
    if (sessionFile === opts.openFile) {
      try {
        await this.plugin.flushSessionEdits(sessionFile);
        const fresh = await this.plugin.store.getSession(sessionFile);
        if (fresh) session = fresh;
      } catch {
        /* flush 실패 — 캐시 본문으로 진행 */
      }
    }

    // 본문은 전부 "AI에게 숨김"을 뺀 기준으로 다룬다 — full/news 가 서로 다른
    // 기준이면 배경 계산(full 길이 − news 길이)이 어긋난다.
    const hidden = await hiddenNodesOf(this.plugin.store, sessionFile);
    const full = sendableText(session, session.meta.activeLeafId, hidden);
    // 새 진행분 = 북마크 이후. 배경은 그 앞부분만 — 겹쳐 붙이지 않는다.
    const news = newTextSinceMark(
      session,
      this.plugin.data.snsProgress?.[this.snsProgressKey(sessionFile, opts.listId)],
      hidden
    ).trim();
    const background = (
      news ? full.slice(0, Math.max(0, full.length - news.length)) : full
    ).trim();
    const body = background || full.trim();
    const tail = trimToTokens(body, opts.bodyBudget, count, "tail");
    const newsTail = news
      ? trimToTokens(news, opts.bodyBudget, count, "tail")
      : "";
    const dupOwner = opts.usedSessions.get(sessionFile);
    if (dupOwner) {
      parts.push(
        `Recent events: shares the same scene already attached under ` +
          `"${dupOwner}" above — they are in it together.`
      );
    } else {
      // 최근 세션 요약 — 누적 요약(압축 + 앵커)의 최근분 우선.
      if (opts.summaryBudget > 0) {
        try {
          const summaries = await this.plugin.store.getSessionSummaries(sessionFile);
          const { events, state } = composeInheritedSummary(
            session as Parameters<typeof composeInheritedSummary>[0],
            summaries
          );
          const sum = [events, state ? `Current state: ${state}` : ""]
            .filter(Boolean)
            .join("\n");
          const trimmed = trimToTokens(sum, opts.summaryBudget, count, "tail");
          if (trimmed) parts.push(`[Story so far — summary]\n${trimmed}`);
        } catch {
          /* 요약 없음/로드 실패 — 본문만으로 진행 */
        }
      }
      if (tail) {
        parts.push(
          `[Where ${world}'s people stand right now — BACKGROUND ONLY. The ` +
            `feed already lived through this; do NOT treat it as news or post ` +
            `about it again. It is here so nobody contradicts their own ` +
            `situation. PRIVATE — only those present know it.]\n${tail}`
        );
      }
      if (newsTail) {
        parts.push(
          `[JUST HAPPENED to ${world}'s people — the only genuinely new ` +
            `event this batch. PRIVATE: only those who were there know it, ` +
            `and only THEY may post about it, in the slice they would ` +
            `actually make public. Everyone else learns it only if one of ` +
            `them posts it.]\n${newsTail}`
        );
      }
      opts.usedSessions.set(sessionFile, world);
    }

    // 로어북 — 첨부한 본문 기준 활성화(상시 + 키워드 매칭)된 엔트리 전부.
    if (opts.includeLore) {
      const books = await resolveActiveLorebooks(
        this.plugin.store,
        scenario,
        session
      ).catch((): StellaLorebook[] => []);
      if (books.length > 0) {
        const scene = [tail, newsTail].filter(Boolean).join("\n") || body;
        const matched = matchLorebookEntries(books, {
          recentMessages: [scene],
          activeText: scene,
          keywordMatching: true,
        });
        const lore = renderMatchedLore(matched, { char: world, user: userName });
        if (lore) parts.push(`[Active lore triggered by this scene]\n${lore}`);
      }
    }

    return {
      text: parts.join("\n"),
      hasNews: !!newsTail && !dupOwner,
      newsNodeId: session.meta.activeLeafId,
    };
  }

  /** 수신 알림 — 인앱 Notice, 클릭하면 폰이 열린다. */
  private notifyIncoming(senderName: string, kind: "text" | "sns" = "text"): void {
    const notice = new Notice(kind === "sns" ? "📱 SNS에 새 글이 올라왔습니다" : `📱 새 문자 — ${senderName}`, 8_000);
    notice.noticeEl.addEventListener("click", () => {
      void this.plugin.openStellaPhone();
      notice.hide();
    });
  }

  // ─────────────────────────── 재료 조립 ───────────────────────────

  /**
   * 열려 있는 세션 뷰 중 이 캐릭터(시나리오)와 이 페르소나의 세션을 찾는다.
   * 로그인 페르소나 ≠ 그 세션의 페르소나면 첨부하지 않는다 (남의 폰으로
   * 로그인했을 때 내 세션 장면이 새어 나가지 않게 — 스펙 원칙 1-1).
   */
  private async findAttachedSession(
    scenarioId: string,
    personaFile: string
  ): Promise<{ sessionFile: string; bodyTail: string } | null> {
    return this.findOpenSession(
      (meta) => meta.scenarioId === scenarioId && meta.personaFile === personaFile
    );
  }

  /** 열려 있는 세션 중 이 페르소나의 세션 (시나리오 무관 — 엑스트라 재료용). */
  private async findAnyOpenSessionOfPersona(
    personaFile: string
  ): Promise<{ sessionFile: string; bodyTail: string } | null> {
    return this.findOpenSession((meta) => meta.personaFile === personaFile);
  }

  private async findOpenSession(
    match: (meta: { scenarioId: string; personaFile?: string }) => boolean
  ): Promise<{ sessionFile: string; bodyTail: string } | null> {
    for (const leaf of getSessionHostLeaves(this.plugin.app.workspace)) {
      if (!isSessionHostView(leaf.view)) continue;
      const sessionFile = leaf.view.getSessionFile();
      if (!sessionFile) continue;
      try {
        const session = await this.plugin.store.getSession(sessionFile);
        if (!session || !match(session.meta)) continue;
        await this.plugin.flushSessionEdits(sessionFile);
        const fresh = (await this.plugin.store.getSession(sessionFile)) ?? session;
        const body = (
          await sendableTextOf(this.plugin.store, sessionFile, fresh)
        ).trim();
        const tailTokens = Math.max(
          100,
          this.plugin.data.phone?.sessionTailTokens ?? SESSION_TAIL_TOKENS
        );
        const profile = this.resolvePhoneProfile();
        const count = (s: string) => this.plugin.ai.countTokens(s, profile?.id);
        return { sessionFile, bodyTail: trimToTokens(body, tailTokens, count, "tail") };
      } catch {
        continue;
      }
    }
    return null;
  }

  /**
   * 앱 간 공유 다이제스트 (v2 §8.1) — 문자/SNS/방송(+ 등록 앱)이 서로의 최근 소식을
   * 맥락으로 나눈다. 각 앱의 `contributeSharedContext` 공급자를 순회하되 `excludeApp`
   * (자기 앱)은 뺀다(자기 재료는 이미 프롬프트에 있음). `knownBy`(시나리오 id)가
   * 주어지면 SNS 공급자가 그 캐릭터의 "봤는지" 판정(§8.2)으로 항목을 거른다(1:1 문자).
   *
   * 세션 전송본(planSessionRequest)이 아니라 폰 내부 생성에만 붙으므로 byte 동일
   * 대전제와 무관하다(시간순 정렬 자유). 파생 데이터라 별도 캐시 파일 없이 매번
   * store 캐시에서 조립한다(볼트 스캔 없음 — 진행 중 방송은 in-memory 추적).
   */
  private async buildSharedDigest(
    excludeApp: string,
    opts?: { knownBy?: string }
  ): Promise<string> {
    const plugin = this.plugin;
    if (plugin.data.phone?.sharedContextEnabled === false) return "";
    const budget = Math.max(
      0,
      Math.floor(plugin.data.phone?.sharedContextTokens ?? 1000)
    );
    if (budget === 0) return "";
    const profile = this.resolvePhoneProfile();
    if (!profile) return "";
    const sections: string[] = [];
    for (const app of this.listApps()) {
      if (app.id === excludeApp || !app.contributeSharedContext) continue;
      try {
        const text = (
          // excludeApp = 자기 앱을 뺀다 = 곧 이 다이제스트를 받아갈 앱이다.
          await app.contributeSharedContext({
            knownBy: opts?.knownBy,
            forApp: excludeApp,
          })
        ).trim();
        if (text) sections.push(text);
      } catch {
        /* 공급자 실패 — 스킵 */
      }
    }
    if (sections.length === 0) return "";
    const count = (s: string) => plugin.ai.countTokens(s, profile.id);
    return trimToTokens(sections.join("\n\n"), budget, count, "tail");
  }

  /** 공유 허브 — 문자 소스(로그인 페르소나의 최근 스레드별 마지막 대화, 상위 5). */
  private async sharedDigestMessages(): Promise<string> {
    const store = this.plugin.store;
    const { profile: persona } = await this.getLoginPersona();
    const data = await store.getPhoneMessages(persona.id);
    const now = Date.now();
    const scenarios = await store
      .getScenarios()
      .catch((): Awaited<ReturnType<typeof store.getScenarios>> => []);
    const nameById = new Map<string, string>();
    for (const sc of scenarios) {
      const id = sc.scenario.data?.extensions?.stella?.id;
      const nm = sc.scenario.data?.name?.trim();
      if (id && nm) nameById.set(id, nm);
    }
    const threads = data.threads
      .map((t) => {
        const last = t.messages[t.messages.length - 1];
        return last ? { t, last } : null;
      })
      .filter((v): v is { t: PhoneThread; last: PhoneMessage } => !!v)
      .sort((a, b) => b.last.createdAt - a.last.createdAt)
      .slice(0, 5);
    if (threads.length === 0) return "";
    const lines = threads.map(({ t, last }) => {
      const name =
        t.kind === "scenario"
          ? nameById.get(t.scenarioId ?? "") ?? "someone"
          : t.extraName ?? "an unknown number";
      const photo = last.image
        ? ` [photo: ${last.image.caption || "photo"}]`
        : "";
      return `- Texts with ${name}: "${firstLine(last.text)}"${photo}`;
    });
    return `[Recent private texts]\n${lines.join("\n")}`;
  }

  /**
   * 공유 허브 — SNS 소스(등급 내림차순 최근 이슈 상위 10, knownBy 면 saw() 필터).
   * 서버 분리 (v3.1): 활성 서버 글만, 그리고 knownBy 인물이 그 서버에 담겨
   * 있을 때만 — 다른 서버 사람은 이 네트워크의 존재 자체를 모른다.
   */
  private async sharedDigestSns(knownBy?: string): Promise<string> {
    if (knownBy && !this.isScenarioInActiveList(knownBy)) return "";
    const feed = await this.plugin.store.getSnsFeed();
    const mine = this.snsPostsOfActiveList(feed);
    const posts = knownBy
      ? mine.filter((p) => sawSnsPost(p, knownBy))
      : mine;
    const top = [...posts]
      .sort(
        (a, b) =>
          (b.issueScale ?? 2) - (a.issueScale ?? 2) ||
          snsEffectiveAt(b) - snsEffectiveAt(a)
      )
      .slice(0, 10);
    if (top.length === 0) return "";
    const lines = top.map((p) => {
      const world = p.author.world ? ` (${p.author.world})` : "";
      const scale = Math.round(p.issueScale ?? 2);
      const live = p.stream?.live ? " [LIVE]" : "";
      return `- [buzz ${scale}] ${p.author.name}${world}${live}: ${firstLine(p.text)}`;
    });
    return `[Trending on Stella Network]\n${lines.join("\n")}`;
  }

  /**
   * 공유 허브 — 방송 소스(진행 중 방송 + 최근 종료분).
   * 네트워크(SNS)로 갈 때는 **접속 중인 서버에 담긴 세션의 방송만** 넘긴다
   * (v3.1) — 다른 서버 세계의 방송은 이 네트워크 사람들이 볼 수 없다.
   * 문자로 갈 때는 서버와 무관하다(개인 대화는 네트워크 밖).
   */
  private async sharedDigestTube(forApp?: string): Promise<string> {
    const store = this.plugin.store;
    const lines: string[] = [];
    const serverOnly = forApp === PHONE_APP_SNS;
    let liveFile: string | undefined;
    for (const f of this.tubeLiveSessions) {
      if (serverOnly && !(await this.isSessionFileInActiveServer(f))) continue;
      liveFile = f;
      break;
    }
    if (liveFile) {
      try {
        const stream = await store.getSessionStream(liveFile);
        if (stream?.live) {
          const nodeVals = Object.values(stream.nodes);
          const viewers =
            nodeVals.length > 0
              ? nodeVals[nodeVals.length - 1].viewers
              : stream.startViewers;
          const scene = await this.sessionSceneText(liveFile);
          lines.push(
            `- ${stream.streamer.name} is LIVE-streaming right now ` +
              `(${viewers} watching): ${firstLine(scene)}`
          );
        }
      } catch {
        /* 방송 소스 실패 — 스킵 */
      }
    }
    const ended = this.lastEndedStream;
    if (
      ended &&
      ended.sessionFile !== liveFile &&
      (!serverOnly || (await this.isSessionFileInActiveServer(ended.sessionFile)))
    ) {
      lines.push(`- ${ended.streamer} finished a broadcast recently.`);
    }
    return lines.length > 0 ? `[On Stella Tube]\n${lines.join("\n")}` : "";
  }

  /** 시나리오 캐릭터 스레드용 시스템 지시문 (답장/선발신 공용). */
  private async buildScenarioSystemPrompt(opts: {
    personaId: string;
    personaFile: string;
    scenarioId: string;
    attachedBodyTail?: string;
    mode: "reply" | "initiate";
  }): Promise<{ text: string; charName: string } | { error: string }> {
    const plugin = this.plugin;
    const persona = await plugin.store.getUserProfile(opts.personaFile);
    const personaName = persona?.name?.trim() || "User";

    const scenarios = await plugin.store
      .getScenarios()
      .catch((): Awaited<ReturnType<typeof plugin.store.getScenarios>> => []);
    const scItem = scenarios.find(
      (i) => i.scenario.data?.extensions?.stella?.id === opts.scenarioId
    );
    if (!scItem) return { error: "캐릭터(시나리오)를 찾을 수 없습니다." };
    const card = scItem.scenario.data;
    const charName = card.name?.trim() || "Character";
    const macroCtx = { char: charName, user: personaName, variables: {} };
    const sub = (s: string | undefined) =>
      s ? applyMacros(s, macroCtx).trim() : "";

    const phoneId = opts.personaId.slice(0, 8);
    // 행동 지시문 = 편집 가능한 phoneText 프롬프트 ({{char}}/{{user}}/{{phoneId}}).
    // 엔진은 캐릭터 카드/장면 등 데이터 블록과 언어 지시만 뒤에 붙인다.
    const promptItem = resolveMediaPrompt(
      "phoneText",
      plugin.data.phone?.textPromptId,
      plugin.data.mediaPrompts
    );
    if (!promptItem) return { error: "문자 프롬프트가 없습니다." };
    const parts: string[] = [];
    parts.push(sub(promptItem.prompt.split("{{phoneId}}").join(phoneId)));
    const desc = sub((card as any).description);
    if (desc) parts.push(`[${charName}'s profile]\n${desc}`);
    const personality = sub((card as any).personality);
    if (personality) parts.push(`[${charName}'s personality]\n${personality}`);
    const scenarioText = sub((card as any).scenario);
    if (scenarioText) parts.push(`[Background]\n${scenarioText}`);
    if (persona?.description?.trim()) {
      parts.push(
        `[About ${personaName}, as ${charName} knows them]\n${sub(persona.description)}`
      );
    }
    if (opts.attachedBodyTail) {
      parts.push(
        `[Current scene — ${charName} and ${personaName} are in this ongoing ` +
          `situation right now:]\n` +
          opts.attachedBodyTail
      );
    }
    if (opts.mode === "initiate") {
      parts.push(
        `[Situation: ${charName} is texting ${personaName} first — there is no ` +
          `unanswered message from ${personaName}.]`
      );
    }
    // 앱 간 공유 허브 (§8.1) — 이 캐릭터가 "봤을" SNS 이슈·진행 중 방송을 맥락으로.
    const digest = await this.buildSharedDigest(PHONE_APP_MESSAGES, {
      knownBy: opts.scenarioId,
    });
    if (digest) {
      parts.push(
        `[Ambient buzz ${charName} may have noticed on their phone lately — ` +
          `mention it only if it fits naturally, and only what they'd plausibly ` +
          `have seen:]\n${digest}`
      );
    }
    const language = plugin.data.phone?.language?.trim();
    if (language) parts.push(`Write the text messages in ${language}.`);
    return { text: parts.join("\n\n"), charName };
  }

  /**
   * 엑스트라(모르는 번호) 스레드용 시스템 지시문.
   * sceneTail 이 있으면 "지금 장면에 리얼리즘을 더하는 발신" (첫 발신),
   * 없으면 스레드 이력이 암시하는 그 인물로 일관되게 답장.
   */
  private async buildExtraSystemPrompt(
    personaFile: string,
    sceneTail: string | null
  ): Promise<{ text: string; charName: null } | { error: string }> {
    const persona = await this.plugin.store.getUserProfile(personaFile);
    const personaName = persona?.name?.trim() || "User";
    // 행동 지시문 = 편집 가능한 phoneExtra 프롬프트. 장면은 데이터 블록으로.
    const promptItem = resolveMediaPrompt(
      "phoneExtra",
      this.plugin.data.phone?.extraPromptId,
      this.plugin.data.mediaPrompts
    );
    if (!promptItem) return { error: "모르는 번호 프롬프트가 없습니다." };
    const macroCtx = { char: "Unknown", user: personaName, variables: {} };
    const parts: string[] = [applyMacros(promptItem.prompt, macroCtx).trim()];
    if (sceneTail) {
      parts.push(`[${personaName}'s current situation]\n${sceneTail}`);
    }
    // 앱 간 공유 허브 (§8.1) — 스팸/사기범이 요즘 화제를 미끼로 쓸 수 있게 맥락 제공.
    const digest = await this.buildSharedDigest(PHONE_APP_MESSAGES);
    if (digest) {
      parts.push(
        `[What is currently going around on the phone/network — usable as ` +
          `bait, pretext, or realism, if it fits:]\n${digest}`
      );
    }
    const language = this.plugin.data.phone?.language?.trim();
    if (language) parts.push(`Write the text messages in ${language}.`);
    return { text: parts.join("\n\n"), charName: null };
  }

  // ─────────────────────────── 생성 공통 ───────────────────────────

  /**
   * 시스템 지시문 + 스레드 이력으로 상대 문자를 생성해 스레드에 저장한다.
   * 빈 줄 = 연속 문자 여러 통 — 말풍선을 나눠 저장.
   */
  private async generateIntoThread(opts: {
    personaId: string;
    target: PhoneSendTarget;
    profile: GenerationProfileLite;
    system: string;
    /** 응답 앞머리에서 벗겨낼 "이름:" 프리픽스 (엑스트라는 null). */
    stripPrefix: string | null;
  }): Promise<PhoneSendResult> {
    const plugin = this.plugin;
    const store = plugin.store;
    const current = await store.getPhoneMessages(opts.personaId);
    const currentThread = resolveTargetThread(current, opts.target);
    if (!currentThread) return { ok: false, error: "스레드를 찾을 수 없습니다." };

    // 말풍선 수 고착 방지 — 모델이 이력의 자기 패턴(항상 2통이면 영원히 2통)을
    // 모방하므로, 매 생성 랜덤 목표 통 수를 힌트로 준다 (2026-07-14 관찰).
    const bubbleTarget = [1, 1, 1, 2, 2, 3][Math.floor(Math.random() * 6)];
    // 답장은 항상 즉시 도착한다 (시간차 배달 폐지 — 사용자 결정 2026-07-27).
    // JSON 프로토콜은 유지: 여러 통 분할과 읽씹(read:false)이 여기 실려 온다.
    const system = `${opts.system}\n\n${buildPhoneTextIoInstructions(bubbleTarget)}`;

    const messages: ChatMessage[] = [{ role: "system", content: system }];
    const historyLimit = Math.max(
      1,
      plugin.data.phone?.replyHistoryLimit ?? REPLY_HISTORY_LIMIT
    );
    const history = currentThread.messages.slice(-historyLimit);
    for (const m of history) {
      // 첨부 사진은 캡션으로 전달 — 이미지 못 보는 모델에게는 캡션이 정보.
      const photo = m.image ? `[photo: ${m.image.caption || "attached photo"}]` : "";
      messages.push({
        role: m.from === "persona" ? "user" : "assistant",
        content: m.text ? (photo ? `${m.text}\n${photo}` : m.text) : photo || m.text,
      });
    }
    // 이력이 assistant 로 끝나거나 비어 있으면(선발신) 진행 지시 user 턴을 붙인다 —
    // 일부 챗 API 는 user 턴 없이 호출할 수 없다.
    if (history.length === 0 || history[history.length - 1].from === "other") {
      messages.push({
        role: "user",
        content: "[Write the sender's next incoming text now.]",
      });
    }

    let replyText = "";
    try {
      const res = await plugin.ai.chat({
        profileId: opts.profile.id,
        messages,
        label: "스텔라 폰 문자",
      });
      replyText = (res.text ?? "").trim();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `문자 생성 실패: ${msg}` };
    }
    if (!replyText) return { ok: false, error: "모델이 빈 응답을 보냈습니다." };

    // JSON 답장 계획 — 파싱 실패는 평문 폴백 (빈 줄로 나눠 여러 통).
    const plan = parsePhoneReplyPlan(replyText);
    const stripPrefix = (s: string) =>
      opts.stripPrefix
        ? s.replace(new RegExp(`^${escapeRegExp(opts.stripPrefix)}\\s*:\\s*`), "")
        : s;
    const bubbles: string[] = (
      plan
        ? plan.bubbles.map(stripPrefix)
        : stripPrefix(replyText)
            .split(/\n{2,}/)
            .map((s) => s.trim())
    )
      .filter(Boolean)
      .slice(0, REPLY_BUBBLE_LIMIT);

    // 생성하는 동안 다른 저장이 있었을 수 있으니 다시 읽는다.
    const data = await store.getPhoneMessages(opts.personaId);
    const thread = resolveTargetThread(data, opts.target);
    if (!thread) return { ok: false, error: "스레드를 찾을 수 없습니다." };
    const now = Date.now();

    // 읽음 (v2 §3.2) — 답장(생성)을 시작했다 = 읽었다. 읽씹(read:false)이면
    // 읽지 않은 채 "1" 유지, 저장할 답장도 없다.
    const read = !plan || plan.read;
    if (read) {
      for (const m of thread.messages) {
        if (m.from === "persona" && !m.readAt) m.readAt = now;
      }
    }
    if (!read || bubbles.length === 0) {
      // 읽씹 — 읽음 표시 변화 없이 종료. 다음 갱신 틱의 밀린 답장 후보가 된다.
      if (!read) {
        await store.savePhoneMessages(opts.personaId, data);
        return { ok: true };
      }
      return { ok: false, error: "모델이 빈 응답을 보냈습니다." };
    }

    // 전부 지금 도착한다 (deliverAt 없음). +i 는 동시각 정렬 안정성.
    for (let i = 0; i < bubbles.length; i++) {
      thread.messages.push({
        id: uuidv4(),
        from: "other",
        text: bubbles[i],
        createdAt: now + i,
      });
    }
    await store.savePhoneMessages(opts.personaId, data);
    // 자동 번역 (§4) — 켜져 있으면 도착한 답장을 바로 번역해 둔다.
    if (this.isAutoTranslateOn()) {
      void this.translateThread(opts.personaId, opts.target).catch(() => {});
    }
    return { ok: true };
  }
}

/**
 * 문자 답장 계획 파서 — JSON {read, messages[]} 를 관대하게 읽는다. JSON 이
 * 아니면 null (평문 폴백). 구버전 프로토콜의 delaySec/replyDelaySec 은 무시 —
 * 시간차 배달은 폐지됐다(답장은 항상 즉시 도착).
 */
function parsePhoneReplyPlan(
  raw: string
): {
  read: boolean;
  bubbles: string[];
} | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const p = parsed as Record<string, unknown>;
  if (!("messages" in p) && !("read" in p)) return null;
  const bubbles: string[] = [];
  for (const m of Array.isArray(p.messages) ? p.messages : []) {
    if (!m || typeof m !== "object") continue;
    const mm = m as { text?: unknown };
    if (typeof mm.text !== "string" || !mm.text.trim()) continue;
    bubbles.push(mm.text.trim());
  }
  return { read: p.read !== false, bubbles };
}

/**
 * 등록된 연락처 id 집합. contacts 배열이 없는 구버전 파일은 "문자 이력이 있는
 * 시나리오 스레드 = 등록됨"으로 간주한다 (기존 대화 유지 마이그레이션).
 */
function effectiveRegisteredIds(data: PhoneMessagesFile): Set<string> {
  if (data.contacts) return new Set(data.contacts);
  return new Set(
    data.threads
      .filter(
        (t) => t.kind === "scenario" && t.messages.length > 0 && t.scenarioId
      )
      .map((t) => t.scenarioId!)
  );
}

// snsAuthorKey 는 v2 에서 types/phone.ts 로 이동 (accounts.json 백필과 공용) —
// 기존 사용처 호환을 위해 재수출.
export { snsAuthorKey };

/** 계정 → 게시글 작성자와 같은 동일성 키 (accounts.json ↔ 피드 매칭). */
function snsAccountKey(acc: SnsAccount): string {
  return snsAuthorKey({
    kind: acc.kind === "press" ? "extra" : acc.kind,
    ...(acc.scenarioId ? { id: acc.scenarioId } : {}),
    name: acc.name,
    ...(acc.handle ? { handle: acc.handle } : {}),
  });
}

/** 대상 스레드를 찾기만 한다 (없으면 null — resolveTargetThread 와 달리 생성하지 않음). */
function findTargetThread(
  data: PhoneMessagesFile,
  target: PhoneSendTarget
): PhoneThread | null {
  if (target.kind === "scenario") {
    return (
      data.threads.find(
        (t) => t.kind === "scenario" && t.scenarioId === target.scenarioId
      ) ?? null
    );
  }
  return data.threads.find((t) => t.id === target.threadId) ?? null;
}

function resolveTargetThread(
  data: PhoneMessagesFile,
  target: PhoneSendTarget
): PhoneThread | null {
  if (target.kind === "scenario") {
    const found = data.threads.find(
      (t) => t.kind === "scenario" && t.scenarioId === target.scenarioId
    );
    if (found) return found;
    const thread: PhoneThread = {
      id: uuidv4(),
      kind: "scenario",
      scenarioId: target.scenarioId,
      messages: [],
      createdAt: Date.now(),
    };
    data.threads.push(thread);
    return thread;
  }
  return data.threads.find((t) => t.id === target.threadId) ?? null;
}

/** 마지막 문자가 수신(from=other)인 채 방치된 스레드 수 — 미응답 상한 판정. */
function countUnansweredThreads(data: PhoneMessagesFile): number {
  let n = 0;
  for (const t of data.threads) {
    const last = t.messages[t.messages.length - 1];
    if (last && last.from === "other") n++;
  }
  return n;
}

/** [min,max] 범위 랜덤. */
function pickRange([min, max]: [number, number]): number {
  return min + Math.random() * (max - min);
}

/** 최근 활동순 목록에서 순위 가중 랜덤 — 앞(최근)일수록 잘 뽑힌다. */
function pickWeightedByRank<T>(items: T[]): T {
  const weights = items.map((_, i) => 1 / (i + 1));
  const total = weights.reduce((a, b) => a + b, 0);
  let roll = Math.random() * total;
  for (let i = 0; i < items.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return items[i];
  }
  return items[items.length - 1];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** @핸들 정규화 — 앞 @ 하나 보장, 공백 제거. 빈 값이면 undefined. */
function normalizeHandle(raw: string): string | undefined {
  const h = raw.trim().replace(/^@+/, "").replace(/\s+/g, "");
  return h ? `@${h}` : undefined;
}

/** 이슈 등급별 게시글 likes 범위 (v2 §6.2). */
const ISSUE_LIKES_RANGE: readonly [number, number][] = [
  [1, 2],
  [3, 99],
  [100, 999],
  [1000, 9999],
  [10000, 99999],
];

/** 게시글 likes 를 등급 범위로 클램프 — 값이 없으면 범위 하한. */
function clampLikesToScale(likes: number | undefined, scale: number): number {
  const [min, max] = ISSUE_LIKES_RANGE[Math.min(5, Math.max(1, scale)) - 1];
  const v =
    typeof likes === "number" && Number.isFinite(likes) ? Math.floor(likes) : min;
  return Math.min(max, Math.max(min, v));
}

/**
 * 피드 표시/발췌 순서 기준 (v2 §6.4) — 붐업된 글은 붐업 시각으로 재부상.
 * 벽시계 창 없음: 세션은 한 번에 며칠씩 지나가고, 사용자 몰입은 몇 시간
 * 단위라 시간이 아니라 "게시글 누적" 기준으로 최신을 정한다 (사용자 확정).
 */
function snsEffectiveAt(post: SnsPost): number {
  return Math.max(post.createdAt, post.bumpedAt ?? 0);
}

/**
 * "to" 이름 → 그 게시글에서 그 사람이 단 마지막 답글의 1단 부모 id.
 * 2단 제한 — 부모가 이미 대댓글이면 그 부모(1단)에 붙인다.
 */
function findParentReplyId(
  post: SnsPost,
  to: string | undefined
): string | undefined {
  if (!to) return undefined;
  const norm = to.trim().toLowerCase();
  if (!norm) return undefined;
  for (let i = post.replies.length - 1; i >= 0; i--) {
    const r = post.replies[i];
    if (r.author.name.trim().toLowerCase() === norm) {
      return r.parentId ?? r.id;
    }
  }
  return undefined;
}

function base64ToArrayBuffer(data: string): ArrayBuffer {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** 비전 호출용 — 첨부 이미지 바이트를 base64 로 (큰 파일도 스택 안 터지게 청크). */
function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** 여러 줄 텍스트의 첫 줄 (피드 발췌용, 120자 캡). */
function firstLine(text: string): string {
  const line = text.split("\n")[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 120)}…` : line;
}

/**
 * 텍스트를 토큰 예산에 맞게 자른다. keep="tail" 이면 뒤(최신)를, "head" 면 앞을
 * 남긴다. 근사 토크나이저를 비례 축소 + 몇 번 보정으로 예산 이하로 맞춘다
 * (정확할 필요 없음 — 재료 첨부용).
 */
function trimToTokens(
  text: string,
  budget: number,
  count: (s: string) => number,
  keep: "head" | "tail"
): string {
  let t = text.trim();
  if (!t) return "";
  let tok = count(t);
  for (let i = 0; i < 5 && tok > budget && t.length > 0; i++) {
    const ratio = budget / tok;
    const targetLen = Math.max(1, Math.floor(t.length * ratio * 0.95));
    t =
      keep === "tail"
        ? t.slice(t.length - targetLen).trimStart()
        : t.slice(0, targetLen).trimEnd();
    tok = count(t);
  }
  return t;
}

/** 로어북 엔트리들을 "- 이름: 내용" 줄로 렌더. 매크로 치환 적용, 빈 내용 스킵. */
function renderLoreLines(
  entries: StellaLorebook["entries"],
  macro: { char: string; user: string }
): string {
  const lines: string[] = [];
  for (const e of entries) {
    const content = applyMacros(e.content ?? "", {
      char: macro.char,
      user: macro.user,
      variables: {},
    }).trim();
    if (!content) continue;
    const title = (e.name || e.keys?.[0] || "").trim();
    lines.push(title ? `- ${title}: ${content}` : `- ${content}`);
  }
  return lines.join("\n");
}

/**
 * 매칭된 로어북 엔트리들을 렌더 (이벤트 블록용 — 활성화 판정은 matchLorebookEntries).
 */
function renderMatchedLore(
  matched: MatchedLorebookEntry[],
  macro: { char: string; user: string }
): string {
  return renderLoreLines(
    matched.map((m) => m.entry),
    macro
  );
}

/** 책들의 활성(enabled) 엔트리 전체를 렌더 (세계 레퍼런스용 — 본문 매칭 없음). */
function renderAllLore(
  books: StellaLorebook[],
  macro: { char: string; user: string }
): string {
  const entries = books.flatMap((b) => b.entries.filter((e) => e.enabled !== false));
  return renderLoreLines(entries, macro);
}

/**
 * 가중 비복원 샘플 k개 — weight 비례 확률로 뽑는다 (§6.5 참가율 score 추출).
 * 전부 0 가중이면 앞에서부터 채운다.
 */
function pickWeightedSample<T>(items: T[], weights: number[], k: number): T[] {
  const pool = items.map((v, i) => ({ v, w: Math.max(0, weights[i] ?? 0) }));
  const out: T[] = [];
  while (out.length < k && pool.length > 0) {
    const total = pool.reduce((a, b) => a + b.w, 0);
    if (total <= 0) {
      out.push(pool.shift()!.v);
      continue;
    }
    let roll = Math.random() * total;
    let idx = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      roll -= pool[i].w;
      if (roll <= 0) {
        idx = i;
        break;
      }
    }
    out.push(pool.splice(idx, 1)[0].v);
  }
  return out;
}

interface SnsCommentDraft {
  /** v2 — 기존 계정 핸들 참조 (accounts.json 매칭 우선). */
  account?: string;
  author: string;
  handle?: string;
  verified?: boolean;
  /** 작성자의 출신 세계 (시나리오 이름). */
  world?: string;
  /** 이 댓글이 답하는 상대(댓글 작성자) 이름 — 대댓글용. */
  to?: string;
  text: string;
  likes?: number;
}

interface SnsActivityDraft {
  /** v2 — 기존 계정 핸들 참조 (accounts.json 매칭 우선). */
  account?: string;
  author: string;
  handle?: string;
  verified?: boolean;
  world?: string;
  /** stream_start (v2 §7.2) — 모델이 "지금 방송 중" 판정, author = 스트리머. */
  kind: "post" | "comment" | "stream_start";
  /** kind=comment — 대상 게시글 피드 id (앞 8자 프리픽스). */
  on?: string;
  to?: string;
  text: string;
  likes?: number;
  /**
   * v2 이슈 등급 — post: 이 글의 등급 판정. comment: 대상 글 등급 상향 요청
   * (내리기 불가). 엔진이 1~5 클램프.
   */
  issueScale?: number;
  /** kind=post — 첨부 사진 캡션 (PH5). */
  photo?: string;
  /** kind=post — 게시글에 이미 달려 나오는 댓글들. */
  comments?: SnsCommentDraft[];
  /**
   * v2 §6.4 — 이 활동이 새 최상단 이슈 선언. post = 이 글 자체가,
   * comment = 대상 글(유저 글이 터진 경우)이 현 최상단 이슈를 서사적으로
   * 이겼다는 모델 판정. 배치당 1개만 반영.
   */
  boom?: boolean;
}

/**
 * 스텔라튜브 반응 파서 (v2 §7.3) — JSON {viewers, streamState, chat[]} 를
 * 관대하게 읽는다. 실패는 null (그 노드 반응 없음).
 */
function parseTubeReaction(raw: string): {
  viewers?: number;
  streamState: "on" | "closing";
  chat: Array<{
    account?: string;
    name?: string;
    handle?: string;
    world?: string;
    text: string;
    donation?: number;
  }>;
} | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const p = parsed as Record<string, unknown>;
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() ? v.trim() : undefined;
  const chat: Array<{
    account?: string;
    name?: string;
    handle?: string;
    world?: string;
    text: string;
    donation?: number;
  }> = [];
  for (const c of Array.isArray(p.chat) ? p.chat : []) {
    if (!c || typeof c !== "object") continue;
    const cc = c as Record<string, unknown>;
    const text = str(cc.text);
    if (!text) continue;
    chat.push({
      account: str(cc.account),
      name: str(cc.name) ?? str(cc.author),
      handle: str(cc.handle),
      world: str(cc.world),
      text,
      donation:
        typeof cc.donation === "number" && Number.isFinite(cc.donation)
          ? cc.donation
          : undefined,
    });
  }
  return {
    viewers:
      typeof p.viewers === "number" && Number.isFinite(p.viewers)
        ? p.viewers
        : undefined,
    streamState: p.streamState === "closing" ? "closing" : "on",
    chat,
  };
}

/**
 * 로어북 인물 선별 응답 파싱 (§V3-4) — `[{name, handle, persona}]` 를 관대하게
 * 읽는다. 형식이 깨졌으면 빈 배열(등록 없음).
 */
function parseSnsCast(
  raw: string
): Array<{ name: string; handle?: string; persona?: string }> {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() ? v.trim() : undefined;
  const out: Array<{ name: string; handle?: string; persona?: string }> = [];
  for (const p of parsed) {
    if (!p || typeof p !== "object") continue;
    const pp = p as Record<string, unknown>;
    const name = str(pp.name);
    if (!name) continue;
    out.push({
      name,
      ...(str(pp.handle) ? { handle: str(pp.handle)! } : {}),
      ...(str(pp.persona) ? { persona: str(pp.persona)! } : {}),
    });
  }
  return out;
}

/**
 * 방송 시작 판정 응답 파싱 (§7.2 자동 경로) — 실패/애매하면 null 이고, null 은
 * "방송 아님"으로 취급된다(오작동보다 침묵이 낫다).
 */
function parseStreamDetect(
  raw: string
): { live: boolean; streamer?: string } | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const p = parsed as Record<string, unknown>;
  const streamer =
    typeof p.streamer === "string" && p.streamer.trim()
      ? p.streamer.trim()
      : undefined;
  return { live: p.live === true, ...(streamer ? { streamer } : {}) };
}

/**
 * SNS 북마크 이후 새로 붙은 본문 = "이번에 새로 벌어진 일" (없으면 "").
 *
 * SNS 가 세션을 앞지르던 원인은 갱신마다 **같은 장면**을 새 사건으로 다시
 * 먹였기 때문이다. 여기서 잘라낸 새 진행분만 사건 재료가 되고, 그 앞은 "이미
 * 반영된 배경"으로 따로 붙는다. 북마크가 없으면(첫 관측) 뉴스 없음 —
 * 북마크만 남기고 다음 진행분부터 사건이 된다.
 */
function newTextSinceMark(
  session: StellaSession,
  markNodeId: string | undefined,
  hidden: ReadonlySet<string> = new Set()
): string {
  const leafId = session.meta.activeLeafId;
  if (!markNodeId || markNodeId === leafId) return "";
  const current = sendableText(session, leafId, hidden);
  const textAt = (nodeId: string) => {
    try {
      return sendableText(session, nodeId, hidden);
    } catch {
      return null;
    }
  };
  const path = pathToLeaf(session, leafId);
  // 1) 북마크가 활성 경로에 있으면 그 지점 이후 전부가 새 진행분.
  if (path.some((n) => n.id === markNodeId)) {
    const prior = textAt(markNodeId);
    if (prior !== null && current.startsWith(prior)) {
      return current.slice(prior.length);
    }
  }
  // 2) 재생성·분기 갈아타기로 북마크가 경로 밖이거나 앞부분이 수정됐으면,
  //    마지막 노드가 더한 만큼만 새 것으로 본다 (통짜 재소비 방지).
  if (path.length >= 2) {
    const prior = textAt(path[path.length - 2].id);
    if (prior !== null && current.startsWith(prior)) {
      return current.slice(prior.length);
    }
  }
  return "";
}

/** 모델 응답에서 SNS 활동 JSON 배열을 관대하게 파싱한다 (실패는 빈 배열). */
function parseSnsActivities(raw: string): SnsActivityDraft[] {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() ? v.trim() : undefined;
  const out: SnsActivityDraft[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    // 방송 시작 판정 (v2 §7.2) — text 없이 스트리머 이름만 온다.
    if (a.kind === "stream_start") {
      const streamer = str(a.streamer) ?? str(a.account) ?? str(a.author);
      if (streamer) out.push({ author: streamer, kind: "stream_start", text: "" });
      continue;
    }
    // v2: account(핸들 참조)만 있고 author 가 없어도 수용 — 엔진이 계정에서 복원.
    const author = str(a.author) ?? str(a.account);
    const text = str(a.text);
    if (!author || !text) continue;
    // 구버전 호환: kind "reply"+replyTo 도 comment 로 받는다.
    const kind = a.kind === "comment" || a.kind === "reply" ? "comment" : "post";
    const num = (v: unknown): number | undefined =>
      typeof v === "number" && Number.isFinite(v) ? v : undefined;
    const comments: SnsCommentDraft[] = [];
    for (const c of Array.isArray(a.comments) ? a.comments : []) {
      if (!c || typeof c !== "object") continue;
      const cc = c as Record<string, unknown>;
      const cAuthor = str(cc.author) ?? str(cc.account);
      const cText = str(cc.text);
      if (!cAuthor || !cText) continue;
      comments.push({
        account: str(cc.account),
        author: cAuthor,
        handle: str(cc.handle),
        verified: cc.verified === true,
        world: str(cc.world),
        to: str(cc.to),
        text: cText,
        likes: num(cc.likes),
      });
    }
    out.push({
      account: str(a.account),
      author,
      handle: str(a.handle),
      verified: a.verified === true,
      world: str(a.world),
      kind,
      on: str(a.on) ?? str(a.replyTo),
      to: str(a.to),
      text,
      likes: num(a.likes),
      issueScale: num(a.issueScale),
      photo: str(a.photo),
      ...(a.boom === true ? { boom: true } : {}),
      ...(comments.length > 0 ? { comments } : {}),
    });
  }
  return out;
}

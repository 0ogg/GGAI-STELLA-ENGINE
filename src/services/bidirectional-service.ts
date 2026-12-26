/**
 * 양방향 번역의 한→영 변환 실행기 (`plugin.bidirectional`).
 *
 * `convertAndSplice` — 저자의 한국어(새 초고/문단 수정)를 영어판 문체를 이어받은 영어
 * 문단으로 변환해 임의 구간에 접합하고, 한국어를 문단 짝(`authored` variant)으로
 * 보존한다. 원고를 부분 반영으로 어긋나게 하지 않는다 — 변환 실패 시 아무것도 저장하지
 * 않는다. `convertChatMessage` — 챗 입력을 같은 방식으로 변환해 돌려준다.
 *
 * 켜짐 판정은 부르는 쪽이 `isBidirectionalActive` 로 한다. 상세는 `양방향 번역 스펙.md`.
 */

import { translationStamp, type TranslationOperation } from "../session/translation-command";
import type StellaEnginePlugin from "../main";
import { TranslationGlossaryService } from "./translation-glossary-service";
import type { Patch, SessionNode, TurnKind } from "../types/session";
import type { SessionTranslations } from "../types/media";
import { isCancelledError } from "./ai-service";
import { sendableTextOf } from "../util/ai-body-text";
import { buildSpans, spansToText } from "../util/session-text";
import { resolveMediaPrompt } from "../util/default-media-prompts";
import { composeMediaPrompt } from "../util/media-prompt-body";
import {
  getScenarioMediaLorebookIds,
  loadMediaLorebooks,
  mergeLorebookIds,
} from "../util/media-lorebook";
import {
  collectParagraphs,
  lastParagraphSource,
  parseTranslationResponse,
  tokenizeParagraphs,
} from "../util/translate-paragraphs";
import {
  assembleConversion,
  buildSpliceRequest,
  collectStylePairs,
  endsWithSceneBreak,
  formatStylePairs,
  CONVERT_IO_INSTRUCTIONS,
  STYLE_PAIRS_DEFAULT,
  sliceStyleTail,
  type ConvertAssembly,
  type SpliceRequest,
} from "../util/bidirectional-convert";
import { uuidv4 } from "../util/uuid";

/** 문체 참조 첨부 기본값 (글자 수) — 설정 UI 로 조절. */
export const STYLE_TAIL_CHARS_DEFAULT = 3000;

/** 변환 형식 오류 시 총 시도 횟수 (첫 호출 포함). */
const CONVERT_MAX_ATTEMPTS = 2;

export interface ConvertResult {
  ok: boolean;
  errors: string[];
  /** 사용자가/Core 가 취소한 경우 true (오류 아님 — 입력을 보존하고 조용히 멈춤). */
  cancelled?: boolean;
  /** Accepted draft baseline, not a disk-atomicity guarantee. */
  draftAfter?: string;
}

/**
 * 접합 연산 하나 — 영어판 [from, to) 구간을 한국어 `ko` 의 변환 결과로 바꾼다.
 * from === to === 본문 길이 = 끝에 덧붙임(새로 쓰기). expect 는 안전 검증용 —
 * 그 구간의 현재 영어 원문과 다르면(그 사이 본문이 바뀜) 전체 반영을 취소한다.
 */
export interface SpliceOp {
  from: number;
  to: number;
  ko: string;
  expect?: string;
}

export class BidirectionalService {
  /** 번역 용어집 자동 수집 — 변환 성공 훅 + 패널 [지금 스캔]이 쓴다. */
  readonly glossary: TranslationGlossaryService;

  constructor(private plugin: StellaEnginePlugin) {
    this.glossary = new TranslationGlossaryService(plugin);
  }

  /**
   * 저자의 한국어를 영어판에 접합한다 — 핵심 프리미티브 "변환-접합-페어링".
   * 전송(끝에 덧붙임)/문단 수정/통째 붙여넣기가 전부 이 한 함수를 지난다.
   *
   *  1. 영어판 꼬리(문체 참조) + 각 op 의 한국어 문단들로 변환 호출 (문단 1:1)
   *  2. 변환 성공 후 공통 편집 명령으로 원문 접합 승인 (교체 = replace / 끝 = append)
   *  3. 승인 뒤 한국어 authored 짝/대기함 반영, 번역 → 원문 순으로 저장 시도.
   * 변환 실패/취소·명령 거절 시 세션·번역은 불변. 저장 실패는 승인된 메모리를
   * 유지하고 기존 WriteQueue 재시도를 사용한다(두 파일 원자적 저장은 아님).
   * opts.origin: 발신 뷰 토큰 — 뷰가 자기 화면을 직접 갱신하므로 자기 에코 skip 용.
   */
  async convertAndSplice(
    sessionFile: string,
    ops: SpliceOp[],
    opts?: { origin?: string; beforeCommit?: () => void | Promise<void>; onAccepted?: (draft: string) => void }
  ): Promise<ConvertResult> {
    if (ops.length === 0) return fail("반영할 내용이 없습니다.");
    if (!this.plugin.ai.isAvailable()) {
      return fail("GGAI Core 가 설치/활성화되어 있지 않습니다.");
    }
    const session = await this.plugin.store.getSession(sessionFile);
    if (!session) return fail("세션을 불러올 수 없습니다.");

    // 구간 검증 — 범위/겹침/원문 일치(expect). 하나라도 어긋나면 전체 취소.
    // body-raw: 반영 구간(from/to) 검증은 저장 원문 오프셋 기준이어야 한다.
    const baseline = spansToText(buildSpans(session));
    const expectedLeafId = session.meta.activeLeafId;
    const sorted = ops.map(op => ({ ...op })).sort((a, b) => a.from - b.from);
    let prevEnd = -1;
    for (const op of sorted) {
      if (op.from < 0 || op.to < op.from || op.to > baseline.length) {
        return fail("반영 구간이 본문 범위를 벗어났습니다.");
      }
      // 챗은 구간 교체(기존 메시지 수정)만 허용한다 — 끝 append 는 마지막 메시지에
      // 텍스트를 덧붙일 뿐 새 메시지 노드가 되지 않는다("노드 1개 = 메시지 1개").
      // 새 메시지는 전송 경로(convertChatMessage + 뷰의 append 노드)가 만든다.
      if (
        session.meta.mode === "chat" &&
        op.from === baseline.length &&
        op.to === baseline.length
      ) {
        return fail("챗 세션에서는 메시지 수정만 반영할 수 있습니다.");
      }
      if (op.from < prevEnd) return fail("반영 구간이 서로 겹칩니다.");
      prevEnd = op.to;
      if (op.expect !== undefined && baseline.slice(op.from, op.to) !== op.expect) {
        return fail("그 사이 본문이 바뀌어 반영을 취소했습니다. 잠시 후 다시 반영됩니다.");
      }
      if (op.ko.trim() === "") return fail("빈 초고는 반영할 수 없습니다.");
    }

    const settings = await this.plugin.resolveActiveSettings(sessionFile);
    const convertSettings = settings.bidirectional ?? {};
    const prompt = resolveMediaPrompt(
      "bidirectionalConvert",
      convertSettings.promptId,
      this.plugin.data.mediaPrompts
    );
    if (!prompt) return fail("변환 프롬프트가 선택되어 있지 않습니다.");
    const profile =
      this.plugin.ai.getProfileById(convertSettings.modelProfileId) ??
      this.plugin.ai.getDefaultGenerationProfile();
    if (!profile) return fail("양방향 변환에 사용할 모델 프로필이 없습니다.");

    // 문체 맥락은 "가장 앞선 접합 지점" 앞을 기준으로 자른다. 끝쓰기(append)면
    // earliestFrom === baseline.length 라 문서 끝(기존 동작 그대로), 중간 문단 수정이면
    // 수정 지점 바로 앞이 참조가 된다(문서 끝 기준의 무관한 참조 방지).
    const earliestFrom = sorted[0].from;
    const styleHead = baseline.slice(0, earliestFrom);
    const styleTail = sliceStyleTail(
      styleHead,
      convertSettings.styleTailChars ?? STYLE_TAIL_CHARS_DEFAULT
    );
    const request = buildSpliceRequest(
      sorted.map((o) => o.ko),
      styleTail
    );
    if (request.perOp.some((p) => !p.koTokens.some((t) => t.kind === "paragraph"))) {
      return fail("변환할 문단이 없습니다.");
    }

    // 페어링 저장/문체 예시에 같은 translations 객체를 쓴다 (store 캐시 공유).
    const translations =
      await this.plugin.store.getSessionTranslations(sessionFile);

    const reflectedHashes = sorted.flatMap(op => op.from === op.to ? [] :
      collectParagraphs(baseline.slice(op.from, op.to), lastParagraphSource(baseline.slice(0, op.from))).map(p => p.hash));
    const expected = reflectedHashes.map(hash => ({ hash, stamp: translationStamp(translations, hash) }));
    const appendOp = sorted.find(op => op.from === baseline.length && op.to === baseline.length);
    const initialDraft = translations.pendingDraft ?? "";

    // 장면 전환(***) 등 리터럴 문단만 있으면 변환할 write 세그먼트가 없다 —
    // AI 호출 없이 그대로 접합한다 (왕복 변환으로 씨름하지 않는다).
    let assemblies: ConvertAssembly[];
    if (request.segments.some((s) => s.role === "write")) {
      const converted = await this.convertWriteSegments({
        sessionFile,
        translationLorebookIds: settings.translation?.lorebookIds,
        stylePairs: convertSettings.stylePairs,
        prompt,
        profile,
        translations,
        request,
        styleHead,
        scanText: sorted.map((o) => o.ko).join("\n"),
      });
      if (!converted.ok) return converted;
      assemblies = converted.assemblies;
    } else {
      assemblies = request.perOp.map((p) => assembleConversion(p, new Map()));
    }

    // patch 는 뒤(from 큰 쪽)부터 — 앞선 patch 가 뒤 구간의 offset 을 바꾸지 않게.
    const patches: Patch[] = [];
    let hasReplace = false;
    for (let i = sorted.length - 1; i >= 0; i--) {
      const op = sorted[i];
      const en = assemblies[i].englishText;
      if (op.from === baseline.length && op.to === baseline.length) {
        const prefix =
          baseline.length === 0 || baseline.endsWith("\n") ? "" : "\n";
        // 끝이 장면 전환(***)이면 문단 구분 줄바꿈 한 줄을 붙인다 — 뒤이을 생성/이어쓰기가
        // 구분선에 한 문단으로 들러붙지 않고 새 문단으로 시작하게(끝 접합 전용).
        // 일반 문단은 붙이지 않는다(대기영역이 이미 다음 줄이라, 붙이면 빈 줄만 생긴다).
        const suffix = !en.endsWith("\n") && endsWithSceneBreak(en) ? "\n" : "";
        patches.push({
          op: "append",
          spans: [{ author: "user", text: prefix + en + suffix }],
        });
      } else {
        hasReplace = true;
        patches.push({
          op: "replace",
          from: op.from,
          to: op.to,
          spans: [{ author: "user", text: en }],
        });
      }
    }
    const kind: TurnKind = hasReplace ? "user-edit" : "user-write";
    const node: SessionNode = {
      id: uuidv4(),
      parent: expectedLeafId,
      kind,
      patches,
      createdAt: Date.now(),
    };
    const operations: TranslationOperation[] = [];

    // 짝 먼저 저장 — 세션 저장 직후 뷰가 번역 보기를 재구성할 때 authored 짝이
    // 이미 있어야 저자의 한국어가 곧바로 보인다 (영어가 스치듯 보이는 것 방지).
    //
    // 문단 키는 앞 문단까지 보므로, 접합 결과 본문을 ops 순서대로 만들어 가며 각
    // 영어 문단의 **실제 앞 문단**으로 키를 계산한다 (patch 적용 결과와 같은 순서).
    const seen = new Set<string>();
    let spliced = "";
    let cursor = 0;
    for (let i = 0; i < sorted.length; i++) {
      const op = sorted[i];
      spliced += baseline.slice(cursor, op.from);
      const en = assemblies[i].englishText;
      const tokens = tokenizeParagraphs(en, lastParagraphSource(spliced)).filter(
        (t) => t.kind === "paragraph"
      );
      assemblies[i].pairs.forEach((pair, k) => {
        const token = tokens[k];
        // 토큰과 짝은 assembleConversion 에서 1:1 로 만들어진다 — 어긋나면
        // 잘못된 자리에 기록하느니 건너뛴다.
        if (!token || token.kind !== "paragraph" || token.source !== pair.en) return;
        if (seen.has(token.hash)) return;
        seen.add(token.hash);
        operations.push({ type: "record", input: {
          hash: token.hash, source: pair.en, text: pair.ko, kind: "authored",
        } });
      });
      spliced += en;
      cursor = Math.max(cursor, op.to);
    }
    // 반영된 옛 영어 문단(교체 대상)의 "반영 대기"(active=user-edit) 표시 해제 —
    // 나중에 그 문단이 있는 옛 노드로 되돌아가도 다시 재변환(재생성)되지 않게 한다
    // (전 노드 복귀 사고). append(초고)는 옛 문단이 없으므로 대상 아님.
    try { await opts?.beforeCommit?.(); }
    catch { return fail("변환 중 편집 충돌이 발생해 반영을 중단했습니다. 작성한 내용을 보관해 주세요."); }
    operations.push({ type: "resolve", hashes: reflectedHashes }, { type: "clear-pending", hashes: reflectedHashes });
    if (appendOp) {
      // A suffix added during conversion is safe; editing the submitted prefix is not.
      if (initialDraft.startsWith(appendOp.ko) && !(translations.pendingDraft ?? "").startsWith(appendOp.ko))
        return fail("변환 중 초고가 수정되어 반영을 취소했습니다. 수정한 초고는 남아 있습니다.");
      operations.push({ type: "consume-draft", prefix: appendOp.ko });
    }
    const accepted = this.plugin.store.applyTranslationCommand(sessionFile, translations, { expected, operations }, {
      session, command: { id: node.id, expectedLeafId, expectedText: baseline, kind, patches, createdAt: node.createdAt },
    });
    if (!accepted.ok) return fail("원문이나 번역이 변경되어 반영을 취소했습니다. 초고는 그대로 남아 있습니다.");
    // Both accepted in-memory documents must enter the retryable write queue even
    // if the first save fails. This is not a two-file disk transaction.
    // Reconcile the local author buffer at memory approval, not after slow disk writes.
    // Even a UI conflict must not prevent either accepted document entering the save queues.
    let uiError: unknown;
    try { opts?.onAccepted?.(accepted.value.draft); } catch (err) { uiError = err; }
    try {
      await this.plugin.store.saveSessionTranslations(sessionFile, translations, {
        origin: opts?.origin,
      });
    } finally {
      await this.plugin.store.saveSession(sessionFile, session, {
        origin: opts?.origin,
      });
    }
    if (uiError) throw uiError;
    // 용어집 자동 수집 — 방금 늘어난 짝을 보고 주기가 찼으면 백그라운드로 스캔.
    void this.glossary.scanIfNeeded(sessionFile);
    return { ok: true, errors: [], draftAfter: accepted.value.draft };
  }

  /**
   * 챗 메시지 양방향 변환 — 입력창의 저자 언어 메시지를 원장(스토리 원문) 언어로
   * 변환하고, 문단 짝을 `authored` variant 로 저장한다(번역 보기에서 내가 쓴 그대로
   * 보임). **세션 노드는 만들지 않는다** — 메시지 append 는 챗 뷰의 몫(노드 1개 =
   * 메시지 1개 대전제). 실패/취소 시 아무것도 저장하지 않는다 — 호출자가 입력을
   * 보존한다. 상세는 `양방향 번역 스펙.md` §2.5.
   */
  async convertChatMessage(
    sessionFile: string,
    ko: string,
    opts?: { origin?: string }
  ): Promise<
    { ok: true; text: string } | { ok: false; errors: string[]; cancelled?: boolean }
  > {
    if (!this.plugin.ai.isAvailable()) {
      return fail("GGAI Core 가 설치/활성화되어 있지 않습니다.");
    }
    if (ko.trim() === "") return fail("빈 메시지는 변환할 수 없습니다.");
    const session = await this.plugin.store.getSession(sessionFile);
    if (!session) return fail("세션을 불러올 수 없습니다.");

    const settings = await this.plugin.resolveActiveSettings(sessionFile);
    const convertSettings = settings.bidirectional ?? {};
    const prompt = resolveMediaPrompt(
      "bidirectionalConvert",
      convertSettings.promptId,
      this.plugin.data.mediaPrompts
    );
    if (!prompt) return fail("변환 프롬프트가 선택되어 있지 않습니다.");
    const profile =
      this.plugin.ai.getProfileById(convertSettings.modelProfileId) ??
      this.plugin.ai.getDefaultGenerationProfile();
    if (!profile) return fail("양방향 변환에 사용할 모델 프로필이 없습니다.");

    const expectedLeafId = session.meta.activeLeafId;
    // body-raw: source revision check and persisted translation keys, never AI prompt context.
    const sourceBaseline = spansToText(buildSpans(session));
    // 문체/언어 참조 = 지금까지의 챗 로그 꼬리 — 출력 언어는 원장이 정한다 (§1.5).
    // "AI에게 숨김" 메시지는 제외 (AI 에게 가는 자료라 전송본과 같은 기준).
    const baseline = await sendableTextOf(this.plugin.store, sessionFile, session);
    const styleTail = sliceStyleTail(
      baseline,
      convertSettings.styleTailChars ?? STYLE_TAIL_CHARS_DEFAULT
    );
    const request = buildSpliceRequest([ko], styleTail);
    if (!request.perOp[0]?.koTokens.some((t) => t.kind === "paragraph")) {
      return fail("변환할 내용이 없습니다.");
    }
    const translations =
      await this.plugin.store.getSessionTranslations(sessionFile);

    let assemblies: ConvertAssembly[];
    if (request.segments.some((s) => s.role === "write")) {
      const converted = await this.convertWriteSegments({
        sessionFile,
        translationLorebookIds: settings.translation?.lorebookIds,
        stylePairs: convertSettings.stylePairs,
        prompt,
        profile,
        translations,
        request,
        styleHead: baseline,
        scanText: ko,
      });
      if (!converted.ok) return converted;
      assemblies = converted.assemblies;
    } else {
      assemblies = request.perOp.map((p) => assembleConversion(p, new Map()));
    }

    // body-raw: reject stale async pairing before any translation mutation.
    if (session.meta.activeLeafId !== expectedLeafId || spansToText(buildSpans(session)) !== sourceBaseline)
      return fail("변환 중 원문이 변경되어 전송하지 않았습니다. 입력은 그대로 남아 있습니다.");
    const operations: TranslationOperation[] = [];
    // 짝 저장 — 챗 번역 보기에서 이 메시지가 내가 쓴 문장 그대로 보이게.
    // 이 메시지는 로그 끝에 붙으므로 앞 문단 = 지금 로그의 마지막 문단.
    const seen = new Set<string>();
    let prevSource = lastParagraphSource(sourceBaseline);
    for (const assembly of assemblies) {
      const tokens = tokenizeParagraphs(assembly.englishText, prevSource).filter(
        (t) => t.kind === "paragraph"
      );
      assembly.pairs.forEach((pair, k) => {
        const token = tokens[k];
        if (!token || token.kind !== "paragraph" || token.source !== pair.en) return;
        if (seen.has(token.hash)) return;
        seen.add(token.hash);
        operations.push({ type: "record", input: {
          hash: token.hash, source: pair.en, text: pair.ko, kind: "authored",
        } });
      });
      prevSource = lastParagraphSource(assembly.englishText) || prevSource;
    }
    const accepted = this.plugin.store.applyTranslationCommand(sessionFile, translations, { operations });
    if (!accepted.ok) return fail("세션 연결이나 번역이 변경되어 전송하지 않았습니다. 입력은 그대로 남아 있습니다.");
    await this.plugin.store.saveSessionTranslations(sessionFile, translations, {
      origin: opts?.origin,
    });
    void this.glossary.scanIfNeeded(sessionFile);
    return { ok: true, text: assemblies[0].englishText };
  }

  /**
   * write 세그먼트 변환 코어 — 문체 예시 쌍 + 용어집 로어북 첨부, 형식 오류 재시도,
   * 세그먼트 1:1 검증까지. 소설 접합(convertAndSplice)과 챗 메시지 변환이 공유한다.
   */
  private async convertWriteSegments(args: {
    sessionFile: string;
    translationLorebookIds: string[] | undefined;
    stylePairs: number | undefined;
    prompt: { prompt: string };
    profile: { id: string; kind: "chat" | "text" };
    translations: SessionTranslations;
    request: SpliceRequest;
    /** 문체 예시 수집 기준 원장 텍스트 (접합 지점 앞 / 챗은 로그 전체). */
    styleHead: string;
    /** 로어북 키워드 매칭 스캔 대상 (저자 입력 전체). */
    scanText: string;
  }): Promise<
    | { ok: true; assemblies: ConvertAssembly[] }
    | { ok: false; errors: string[]; cancelled?: boolean }
  > {
    // 문체 예시 — 최근 authored 문단 쌍 (양방향 자기강화).
    const pairsText = formatStylePairs(
      collectStylePairs(
        args.styleHead,
        args.translations,
        args.stylePairs ?? STYLE_PAIRS_DEFAULT
      )
    );

    // 로어북(용어집)은 번역 설정과 공유한다 — 고유명사 표기의 단일 소스 (양방향 번역 스펙.md §5).
    const scenarioIds = await getScenarioMediaLorebookIds(
      this.plugin.store,
      args.sessionFile,
      "translation"
    );
    const books = await loadMediaLorebooks(
      this.plugin.store,
      mergeLorebookIds(args.translationLorebookIds, scenarioIds)
    );
    const lorebookText = await this.plugin.lorebookPlus.buildTaskLorebookText({
      sessionFile: args.sessionFile,
      books,
      scanText: args.scanText,
      taskPrompt: args.prompt.prompt,
      taskLabel: "양방향 변환",
    });

    let lastError = "";
    for (let attempt = 0; attempt < CONVERT_MAX_ATTEMPTS; attempt++) {
      try {
        const responseText = await this.callModel(
          args.profile,
          args.prompt.prompt,
          args.request,
          lorebookText,
          pairsText
        );
        const parsed = parseTranslationResponse(responseText);
        if (!parsed || parsed.length === 0) {
          lastError = "변환 응답이 올바른 JSON 배열이 아닙니다.";
          continue;
        }
        const byId = new Map(parsed.map((r) => [r.id, r.translation]));
        const candidates = args.request.perOp.map((p) =>
          assembleConversion(p, byId)
        );
        const bad = candidates.find((c) => !c.ok);
        if (!bad) return { ok: true, assemblies: candidates };
        lastError = bad.errors[0] ?? "변환 응답이 불완전합니다.";
      } catch (err) {
        if (isCancelledError(err)) return { ok: false, errors: [], cancelled: true };
        lastError = `변환 호출 실패: ${
          err instanceof Error ? err.message : String(err)
        }`;
      }
    }
    return fail(lastError || "변환에 실패했습니다.");
  }

  private async callModel(
    profile: { id: string; kind: "chat" | "text" },
    instruction: string,
    request: SpliceRequest,
    lorebookText: string,
    pairsText: string
  ): Promise<string> {
    const payload = JSON.stringify(request.segments);
    // 본문(JSON 페이로드)은 지침의 {{main}}, 로어북은 {{lorebook}}, 문체 예시 쌍은
    // {{pairs}} 위치에 결합. JSON 입출력 규약(CONVERT_IO_INSTRUCTIONS)은 엔진 고정 프로토콜.
    const combined = composeMediaPrompt(instruction, payload, lorebookText, pairsText);
    if (profile.kind === "text") {
      const r = await this.plugin.ai.generate({
        profileId: profile.id,
        prompt: `${CONVERT_IO_INSTRUCTIONS}\n\n${combined}`,
        label: "양방향 변환",
      });
      return r.text;
    }
    const r = await this.plugin.ai.chat({
      profileId: profile.id,
      messages: [
        { role: "system", content: CONVERT_IO_INSTRUCTIONS },
        { role: "user", content: combined },
      ],
      label: "양방향 변환",
    });
    return r.text;
  }
}

// 리터럴 ok:false 타입 — ConvertResult 와 판별 유니언 반환 타입 양쪽에 대입 가능.
function fail(message: string): { ok: false; errors: string[]; cancelled?: boolean } {
  return { ok: false, errors: [message] };
}

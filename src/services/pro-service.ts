/**
 * 집필 프로(PRO) 게이트 + 이중 원고 파이프라인 실행기 (`plugin.pro`).
 *
 * 휴면 원칙 (집필 프로 스펙.md §1): 외부(개인 플러그인)가 `activate()` 를 호출하기
 * 전까지 PRO 는 어떤 표면도 드러내지 않는다 — 설정 패널 미등록, 라우팅은 소설 뷰,
 * 확장 목록/명령에도 없음. 뷰 타입 자체는 상시 등록돼 있지만(레이아웃 복원 대비)
 * 라우팅이 이쪽을 고르는 건 활성 상태일 때뿐이다.
 *
 * 파이프라인 (스펙 §3): `convertAndSplice` — 저자의 한국어(새 초고/문단 수정)를
 * 영어판 문체를 이어받은 영어 문단으로 변환해 임의 구간에 접합하고, 한국어를 문단
 * 짝(`authored` variant)으로 보존한다. 원고를 부분 반영으로 어긋나게 하지 않는다 —
 * 변환 실패 시 아무것도 저장하지 않는다.
 *
 * 개인 플러그인과의 접점은 3종으로 고정: activate() / 조회 API / store 이벤트.
 */

import { Notice } from "obsidian";
import { translationStamp, type TranslationOperation } from "../session/translation-command";
import type StellaEnginePlugin from "../main";
import { VIEW_TYPE_PRO_FOCUS } from "../constants";
import { ProGlossaryService } from "./pro-glossary-service";
import type { Patch, SessionNode, TurnKind } from "../types/session";
import type { SessionTranslations } from "../types/media";
import { createProSettingsPanel } from "../views/detail/panels/pro-panel";
import { isCancelledError } from "./ai-service";
import { buildReadingMarkdown } from "../util/export-session";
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
  assembleProConversion,
  buildProSpliceRequest,
  collectStylePairs,
  endsWithSceneBreak,
  formatStylePairs,
  PRO_CONVERT_IO_INSTRUCTIONS,
  PRO_STYLE_PAIRS_DEFAULT,
  sliceStyleTail,
  type ProConvertAssembly,
  type ProSpliceRequest,
} from "../util/pro-convert";
import { uuidv4 } from "../util/uuid";

/** 문체 참조 첨부 기본값 (글자 수) — 설정 UI 로 조절. */
export const PRO_STYLE_TAIL_CHARS_DEFAULT = 3000;

/** 변환 형식 오류 시 총 시도 횟수 (첫 호출 포함). */
const CONVERT_MAX_ATTEMPTS = 2;

export interface ProConvertResult {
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
export interface ProSpliceOp {
  from: number;
  to: number;
  ko: string;
  expect?: string;
}

/** getManuscript 의 meta — 개인 플러그인이 경로 규칙/표시에 쓰는 세션 신원. */
export interface ProManuscriptMeta {
  sessionId: string;
  sessionName: string;
  sessionFile: string;
  scenarioId: string;
  /** 시나리오 폴더명 (경로에서 추출 — 표시/폴더명 씨앗). */
  scenarioName: string;
  /** 시리즈(다음화) 연결 — 없으면 단독 세션. */
  series?: { id: string; name: string; index: number };
  proWriting: boolean;
  modifiedAt: number;
}

export interface ProManuscript {
  /** frontmatter(세션 id/이름/시나리오/시리즈) + 한국어판 활성 경로 전문. */
  markdown: string;
  meta: ProManuscriptMeta;
}

export class ProService {
  private active = false;
  private disposeSurfaces: (() => void) | null = null;
  /** 번역 용어집 자동 수집 (P6) — 집필 변환 성공 훅 + 패널 [지금 스캔]이 쓴다. */
  readonly glossary: ProGlossaryService;

  constructor(private plugin: StellaEnginePlugin) {
    this.glossary = new ProGlossaryService(plugin);
  }

  isActive(): boolean {
    return this.active;
  }

  /**
   * PRO 표면(설정 패널 + 라우팅)을 켠다. 개인 플러그인의 onload 에서 호출.
   * 반환된 핸들을 호출하면 전부 내려간다(개인 플러그인 onunload).
   * 이미 활성 상태면 아무것도 더 등록하지 않고 no-op 핸들을 돌려준다.
   */
  activate(): () => void {
    if (this.active) return () => {};
    this.active = true;
    const unregisterPanel = this.plugin.registerSettingsPanel(
      createProSettingsPanel()
    );
    this.disposeSurfaces = () => {
      unregisterPanel();
    };
    return () => this.deactivate();
  }

  private deactivate(): void {
    if (!this.active) return;
    this.active = false;
    this.disposeSurfaces?.();
    this.disposeSurfaces = null;
  }

  /** 집중 설정 뷰를 우측 사이드바에 연다 (있으면 reveal — revealDetail 패턴). */
  async openFocusView(): Promise<void> {
    if (!this.active) return;
    const workspace = this.plugin.app.workspace;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_PRO_FOCUS);
    if (existing[0]) {
      workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = workspace.getRightLeaf(false);
    if (!leaf) return;
    await leaf.setViewState({ type: VIEW_TYPE_PRO_FOCUS, active: true });
    workspace.revealLeaf(leaf);
  }

  /**
   * 세션의 집필 프로 표시를 켜고/끈다 (meta.proWriting). 저장은 store 경유,
   * 뷰 갈아끼우기는 하지 않는다 — 호출자가 필요하면 세션을 다시 연다.
   * 켤 때는 한국어판이 기본 화면이 되도록 표시 모드를 번역 보기로 전환한다.
   */
  async setSessionPro(sessionFile: string, on: boolean): Promise<boolean> {
    const session = await this.plugin.store.getSession(sessionFile);
    if (!session) {
      new Notice("세션을 불러올 수 없습니다.");
      return false;
    }
    if (session.meta.mode === "chat") {
      new Notice("집필 프로는 소설 세션 전용입니다.");
      return false;
    }
    this.plugin.store.patchSessionMetadata(session, { proWriting: on ? true : undefined });
    if (on) {
      const translations =
        await this.plugin.store.getSessionTranslations(sessionFile);
      if (translations.displayMode !== "translation") {
        this.plugin.store.requireTranslationCommand(sessionFile, translations, { operations: [{ type: "display", mode: "translation" }] });
        await this.plugin.store.saveSessionTranslations(sessionFile, translations);
      }
    }
    await this.plugin.store.saveSession(sessionFile, session, {
      kinds: ["settings"],
    });
    return true;
  }

  /**
   * 마크다운 미러 조회 API (스펙 §4, P3) — 개인 플러그인과의 접점 3종 중 "조회".
   *
   * markdown = 한국어판 활성 경로 전문: 번역 보기와 같은 규칙(번역된 문단은 번역,
   * 미번역 문단은 원문 — `buildReadingMarkdown` 재사용)에 frontmatter(세션 id/이름/
   * 시나리오/시리즈)를 얹는다. 삽화는 넣지 않는다 — 미러/메모보드가 쓰는 건 본문.
   * 변경 신호는 기존 store 이벤트(`session-changed`/`session-translations-changed`)
   * 그대로 — 새 이벤트를 만들지 않는다.
   *
   * 세션이 없으면 null. 챗 세션도 대화록 마크다운으로 동작한다(제한하지 않음).
   */
  async getManuscript(sessionFile: string): Promise<ProManuscript | null> {
    const session = await this.plugin.store.getSession(sessionFile);
    if (!session) return null;
    const translations =
      await this.plugin.store.getSessionTranslations(sessionFile);
    const sessionFolder = sessionFile.replace(/\/session\.json$/, "");

    const body = buildReadingMarkdown({
      session,
      sessionFolder,
      illustrations: null,
      translations,
      mode: "translated",
      title: "",
    });

    const meta: ProManuscriptMeta = {
      sessionId: session.meta.id,
      sessionName: session.meta.name,
      sessionFile,
      scenarioId: session.meta.scenarioId,
      scenarioName:
        sessionFile.match(/(?:^|\/)SCENARIOS\/([^/]+)\//)?.[1] ?? "",
      series: session.meta.series
        ? {
            id: session.meta.series.id,
            name: session.meta.series.name,
            index: session.meta.series.index,
          }
        : undefined,
      proWriting: session.meta.proWriting === true,
      modifiedAt: session.meta.modifiedAt,
    };

    const fm: string[] = ["---"];
    const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    fm.push(`stella-session: ${q(meta.sessionId)}`);
    fm.push(`name: ${q(meta.sessionName)}`);
    fm.push(`scenarioId: ${q(meta.scenarioId)}`);
    if (meta.scenarioName) fm.push(`scenarioName: ${q(meta.scenarioName)}`);
    if (meta.series) {
      fm.push(`seriesId: ${q(meta.series.id)}`);
      fm.push(`seriesName: ${q(meta.series.name)}`);
      fm.push(`episode: ${meta.series.index}`);
    }
    fm.push(`sourcePath: ${q(sessionFile)}`);
    fm.push("---");

    return { markdown: `${fm.join("\n")}\n\n${body}`, meta };
  }

  /**
   * 저자의 한국어를 영어판에 접합한다 — 스펙 §3.1 의 핵심 프리미티브 "변환-접합-페어링".
   * 전송(끝에 덧붙임)/문단 수정/통째 붙여넣기가 전부 이 한 함수를 지난다.
   *
   *  1. 영어판 꼬리(문체 참조) + 각 op 의 한국어 문단들로 집필 변환 호출 (문단 1:1)
   *  2. 변환 성공 후 공통 편집 명령으로 원문 접합 승인 (교체 = replace / 끝 = append)
   *  3. 승인 뒤 한국어 authored 짝/대기함 반영, 번역 → 원문 순으로 저장 시도.
   * 변환 실패/취소·명령 거절 시 세션·번역은 불변. 저장 실패는 승인된 메모리를
   * 유지하고 기존 WriteQueue 재시도를 사용한다(두 파일 원자적 저장은 아님).
   * opts.origin: 발신 뷰 토큰 — 뷰가 자기 화면을 직접 갱신하므로 자기 에코 skip 용.
   */
  async convertAndSplice(
    sessionFile: string,
    ops: ProSpliceOp[],
    opts?: { origin?: string; beforeCommit?: () => void | Promise<void>; onAccepted?: (draft: string) => void }
  ): Promise<ProConvertResult> {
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
    const proSettings = settings.pro ?? {};
    const prompt = resolveMediaPrompt(
      "proConvert",
      proSettings.promptId,
      this.plugin.data.mediaPrompts
    );
    if (!prompt) return fail("집필 변환 프롬프트가 선택되어 있지 않습니다.");
    const profile =
      this.plugin.ai.getProfileById(proSettings.modelProfileId) ??
      this.plugin.ai.getDefaultGenerationProfile();
    if (!profile) return fail("집필 변환에 사용할 모델 프로필이 없습니다.");

    // 문체 맥락은 "가장 앞선 접합 지점" 앞을 기준으로 자른다. 끝쓰기(append)면
    // earliestFrom === baseline.length 라 문서 끝(기존 동작 그대로), 중간 문단 수정이면
    // 수정 지점 바로 앞이 참조가 된다(문서 끝 기준의 무관한 참조 방지).
    const earliestFrom = sorted[0].from;
    const styleHead = baseline.slice(0, earliestFrom);
    const styleTail = sliceStyleTail(
      styleHead,
      proSettings.styleTailChars ?? PRO_STYLE_TAIL_CHARS_DEFAULT
    );
    const request = buildProSpliceRequest(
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
    const initialDraft = translations.proDraft ?? "";

    // 장면 전환(***) 등 리터럴 문단만 있으면 변환할 write 세그먼트가 없다 —
    // AI 호출 없이 그대로 접합한다 (왕복 변환으로 씨름하지 않는다).
    let assemblies: ProConvertAssembly[];
    if (request.segments.some((s) => s.role === "write")) {
      const converted = await this.convertWriteSegments({
        sessionFile,
        translationLorebookIds: settings.translation?.lorebookIds,
        stylePairs: proSettings.stylePairs,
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
      assemblies = request.perOp.map((p) => assembleProConversion(p, new Map()));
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
        // 끝이 장면 전환(***)이면 문단 구분 줄바꿈 한 줄을 붙인다 — 뒤이을 생성/집필이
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
        // 토큰과 짝은 assembleProConversion 에서 1:1 로 만들어진다 — 어긋나면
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
      if (initialDraft.startsWith(appendOp.ko) && !(translations.proDraft ?? "").startsWith(appendOp.ko))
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
    const proSettings = settings.pro ?? {};
    const prompt = resolveMediaPrompt(
      "proConvert",
      proSettings.promptId,
      this.plugin.data.mediaPrompts
    );
    if (!prompt) return fail("집필 변환 프롬프트가 선택되어 있지 않습니다.");
    const profile =
      this.plugin.ai.getProfileById(proSettings.modelProfileId) ??
      this.plugin.ai.getDefaultGenerationProfile();
    if (!profile) return fail("집필 변환에 사용할 모델 프로필이 없습니다.");

    const expectedLeafId = session.meta.activeLeafId;
    // body-raw: source revision check and persisted translation keys, never AI prompt context.
    const sourceBaseline = spansToText(buildSpans(session));
    // 문체/언어 참조 = 지금까지의 챗 로그 꼬리 — 출력 언어는 원장이 정한다 (§1.5).
    // "AI에게 숨김" 메시지는 제외 (AI 에게 가는 자료라 전송본과 같은 기준).
    const baseline = await sendableTextOf(this.plugin.store, sessionFile, session);
    const styleTail = sliceStyleTail(
      baseline,
      proSettings.styleTailChars ?? PRO_STYLE_TAIL_CHARS_DEFAULT
    );
    const request = buildProSpliceRequest([ko], styleTail);
    if (!request.perOp[0]?.koTokens.some((t) => t.kind === "paragraph")) {
      return fail("변환할 내용이 없습니다.");
    }
    const translations =
      await this.plugin.store.getSessionTranslations(sessionFile);

    let assemblies: ProConvertAssembly[];
    if (request.segments.some((s) => s.role === "write")) {
      const converted = await this.convertWriteSegments({
        sessionFile,
        translationLorebookIds: settings.translation?.lorebookIds,
        stylePairs: proSettings.stylePairs,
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
      assemblies = request.perOp.map((p) => assembleProConversion(p, new Map()));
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
    request: ProSpliceRequest;
    /** 문체 예시 수집 기준 원장 텍스트 (접합 지점 앞 / 챗은 로그 전체). */
    styleHead: string;
    /** 로어북 키워드 매칭 스캔 대상 (저자 입력 전체). */
    scanText: string;
  }): Promise<
    | { ok: true; assemblies: ProConvertAssembly[] }
    | { ok: false; errors: string[]; cancelled?: boolean }
  > {
    // 문체 예시 — 최근 authored 문단 쌍 (양방향 자기강화, 스펙 §3.4).
    const pairsText = formatStylePairs(
      collectStylePairs(
        args.styleHead,
        args.translations,
        args.stylePairs ?? PRO_STYLE_PAIRS_DEFAULT
      ),
      "koToEn"
    );

    // 로어북(용어집)은 번역 설정과 공유한다 — 고유명사 표기의 단일 소스 (스펙 §8).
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
      taskLabel: "집필 변환",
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
          assembleProConversion(p, byId)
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
    request: ProSpliceRequest,
    lorebookText: string,
    pairsText: string
  ): Promise<string> {
    const payload = JSON.stringify(request.segments);
    // 본문(JSON 페이로드)은 지침의 {{main}}, 로어북은 {{lorebook}}, 문체 예시 쌍은
    // {{pairs}} 위치에 결합. JSON 입출력 규약(PRO_CONVERT_IO_INSTRUCTIONS)은 엔진 고정 프로토콜.
    const combined = composeMediaPrompt(instruction, payload, lorebookText, pairsText);
    if (profile.kind === "text") {
      const r = await this.plugin.ai.generate({
        profileId: profile.id,
        prompt: `${PRO_CONVERT_IO_INSTRUCTIONS}\n\n${combined}`,
        label: "집필 변환",
      });
      return r.text;
    }
    const r = await this.plugin.ai.chat({
      profileId: profile.id,
      messages: [
        { role: "system", content: PRO_CONVERT_IO_INSTRUCTIONS },
        { role: "user", content: combined },
      ],
      label: "집필 변환",
    });
    return r.text;
  }
}

// 리터럴 ok:false 타입 — ProConvertResult 와 판별 유니언 반환 타입 양쪽에 대입 가능.
function fail(message: string): { ok: false; errors: string[]; cancelled?: boolean } {
  return { ok: false, errors: [message] };
}

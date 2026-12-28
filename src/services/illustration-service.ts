/**
 * IllustrationService — 노드 삽화 생성 실행 진입점 (`plugin.illustration`).
 *
 * 흐름 (미디어 확장 스펙 — 노드 기준):
 *  1. 대상 노드(기본: activeLeaf)까지의 본문 끝 일부(첨부량)를 컨텍스트로 모은다.
 *  2. 삽화 프롬프트 생성 모델(LLM)에 컨텍스트를 넣어 영어 이미지 프롬프트 1개를 받는다.
 *  3. 생성된 장면 프롬프트만 Core image() 로 넘긴다 — 품질태그(메인 프롬프트)와 UC 는
 *     삽화 이미지 프로필(Core)에 등록된 값을 쓰고, Core 가 이 장면 프롬프트 뒤에
 *     프로필 메인 프롬프트를 이어붙여 생성한다 (Core 0.6.2+, NovelAI 이미지 프로필).
 *  4. PNG 를 세션 assets/ 에 저장하고 노드 variant 로 기록 (Store 경유).
 *
 * 원문 세션 노드는 절대 수정하지 않는다. 에러는 throw 대신 결과 객체로 반환한다.
 */

import { isIllustrationActive } from "../util/extension-gates";
import type StellaEnginePlugin from "../main";
import { resolveMediaPrompt } from "../util/default-media-prompts";
import { composeMediaPrompt } from "../util/media-prompt-body";
import {
  getScenarioMediaLorebookIds,
  loadMediaLorebooks,
  mergeLorebookIds,
} from "../util/media-lorebook";
import { illustrationSizeOverride, recordIllustrationVariant } from "../util/illustrations";
import { resolveIllustrationTargetNode } from "../util/illustration-anchors";
import { buildSpans, spansToText } from "../util/session-text";
import { createExtensionRegexApplier } from "../util/session-regex";
import { splitImagePrompt } from "../util/image-char-prompts";

const DEFAULT_CONTEXT_CHARS = 4000;

export interface IllustrateResult {
  ok: boolean;
  assetPath?: string;
  nodeId?: string;
  variantId?: string;
  errors: string[];
}

export class IllustrationService {
  constructor(private plugin: StellaEnginePlugin) {}

  /** 대상 노드(기본 activeLeaf)의 삽화 생성. */
  async generateForNode(
    sessionFile: string,
    nodeId?: string,
    opts?: { signal?: AbortSignal; origin?: string; instruction?: string }
  ): Promise<IllustrateResult> {
    if (!isIllustrationActive(this.plugin)) return fail("설정 › 확장 기능에서 삽화를 켜세요.");
    if (!this.plugin.ai.isAvailable()) {
      return fail("GGAI Core 가 설치/활성화되어 있지 않습니다.");
    }
    const session = await this.plugin.store.getSession(sessionFile);
    if (!session) return fail("세션을 불러올 수 없습니다.");
    // 대상 노드 생략 = "지금 이 자리". 활성 리프가 글자를 안 남기는 노드(끝을 지우기만
    // 한 편집)면 본문 끝을 소유한 노드로 옮긴다 — 인라인이 자리를 찾을 수 있게.
    const targetNode = nodeId ?? resolveIllustrationTargetNode(session);
    if (!session.nodes[targetNode]) return fail("대상 노드를 찾을 수 없습니다.");

    const settings = await this.plugin.resolveActiveSettings(sessionFile);
    const ill = settings.illustration ?? {};

    const imageProfileId =
      ill.imageProfileId ?? this.plugin.ai.listImageProfiles()[0]?.id;
    if (!imageProfileId) {
      return fail("삽화 이미지 모델(NovelAI 이미지 프로필)이 없습니다.");
    }

    const genProfile =
      this.plugin.ai.getProfileById(ill.promptGenModelProfileId) ??
      this.plugin.ai.getDefaultGenerationProfile();
    if (!genProfile) {
      return fail("지시문 작성 모델이 선택되어 있지 않습니다.");
    }

    const genPrompt = resolveMediaPrompt(
      "illustrationPromptGen",
      ill.promptGenPromptId,
      this.plugin.data.mediaPrompts
    );
    const instruction = opts?.instruction ?? genPrompt?.prompt ?? "";

    const contextChars = Math.max(0, ill.contextChars ?? DEFAULT_CONTEXT_CHARS);
    // body-raw: 삽화 프롬프트 재료는 화면에 보이는 그 대목 — 앵커 오프셋과 같은 기준이어야 한다.
    const fullText = spansToText(buildSpans(session, targetNode));
    const context =
      contextChars > 0 ? fullText.slice(-contextChars) : fullText;
    if (!context.trim()) return fail("삽화를 만들 본문이 없습니다.");

    // 본문(발췌)에 매칭되는 삽화용 로어북 —
    // 활성 설정 로어북 + 시나리오 공유 삽화 로어북(시나리오 탭에서 선택, 전 세션 공유).
    const scenarioIds = await getScenarioMediaLorebookIds(
      this.plugin.store,
      sessionFile,
      "illustration"
    );
    const books = await loadMediaLorebooks(
      this.plugin.store,
      mergeLorebookIds(ill.lorebookIds, scenarioIds)
    );
    // 로어북 허브 경유 — AI 선별 "다른 확장에도 적용"이 켜져 있으면 자동 반영.
    const lorebookText = await this.plugin.lorebookPlus.buildTaskLorebookText({
      sessionFile,
      books,
      scanText: context,
      taskPrompt: instruction,
      taskLabel: "삽화 프롬프트",
    });

    // 1) 이미지 프롬프트 생성 (LLM)
    let imagePrompt: string;
    try {
      imagePrompt = await this.generateImagePrompt(
        genProfile,
        instruction,
        context,
        lorebookText,
        opts?.signal
      );
    } catch (err) {
      return fail("삽화 프롬프트 생성 실패: " + msgOf(err));
    }
    // 확장 결과물 정규식 — "저장 원문" 시점 + 삽화 대상 전역 스크립트만.
    // 받은 프롬프트를 이미지 생성/저장 전에 가공(JSON 껍데기 제거 등).
    const applyRegex = await createExtensionRegexApplier(
      this.plugin,
      sessionFile,
      "illustration"
    );
    if (applyRegex) imagePrompt = applyRegex(imagePrompt);
    if (!imagePrompt.trim()) return fail("생성된 삽화 프롬프트가 비어 있습니다.");

    // 품질 태그(메인 프롬프트)와 UC 는 삽화 이미지 프로필(Core)에 등록된 값을 쓴다.
    // Stella 는 장면 프롬프트만 넘기고, Core 가 그 뒤에 프로필 메인 프롬프트를 붙인다.
    return this.renderToVariant(sessionFile, targetNode, {
      prompt: imagePrompt.trim(),
      imageProfileId,
      size: ill.size,
      kind: "ai-illustration",
      signal: opts?.signal,
      origin: opts?.origin,
    });
  }

  /**
   * 사용자가 재생성 UI 에서 다듬은 프롬프트/UC 로 이미지를 다시 만든다 (LLM 생성 단계 skip).
   * 결과는 같은 노드의 새 variant 로 등록된다.
   */
  async regenWithPrompt(
    sessionFile: string,
    nodeId: string,
    input: { prompt: string; negativePrompt?: string },
    opts?: { signal?: AbortSignal; origin?: string }
  ): Promise<IllustrateResult> {
    if (!isIllustrationActive(this.plugin)) return fail("설정 › 확장 기능에서 삽화를 켜세요.");
    if (!this.plugin.ai.isAvailable()) {
      return fail("GGAI Core 가 설치/활성화되어 있지 않습니다.");
    }
    if (!input.prompt.trim()) return fail("프롬프트가 비어 있습니다.");
    const illustrations =
      await this.plugin.store.getSessionIllustrations(sessionFile);
    const entry = illustrations.nodes[nodeId];
    const active = entry?.variants[entry.activeVariantId];
    const settings = await this.plugin.resolveActiveSettings(sessionFile);
    const imageProfileId =
      active?.imageProfileId ??
      settings.illustration?.imageProfileId ??
      this.plugin.ai.listImageProfiles()[0]?.id;
    if (!imageProfileId) return fail("삽화 이미지 모델이 없습니다.");
    return this.renderToVariant(sessionFile, nodeId, {
      prompt: input.prompt,
      // 비우면 프로필에 등록된 UC 를 그대로 쓴다.
      negativePrompt: input.negativePrompt?.trim() || undefined,
      imageProfileId,
      // 크기는 지금 설정을 따른다(삽화마다 크기를 따로 기억하지 않는다).
      size: settings.illustration?.size,
      promptId: active?.promptId,
      kind: "illustration-regen",
      signal: opts?.signal,
      origin: opts?.origin,
    });
  }

  /**
   * 임의 텍스트(장면 묘사)를 본문 삼아 삽화 이미지 프롬프트만 뽑는다 — 스텔라 폰
   * 카메라 공용. 모델/프롬프트/로어북은 전역 삽화 설정(`PluginData.current`)을 쓰고,
   * 세션/variant 에는 아무것도 기록하지 않는다.
   */
  async generatePromptFromText(
    text: string
  ): Promise<{ ok: true; prompt: string } | { ok: false; error: string }> {
    if (!this.plugin.ai.isAvailable()) {
      return { ok: false, error: "GGAI Core 가 설치/활성화되어 있지 않습니다." };
    }
    const body = text.trim();
    if (!body) return { ok: false, error: "장면 묘사가 비어 있습니다." };
    const ill = this.plugin.data.current?.illustration ?? {};
    const genProfile =
      this.plugin.ai.getProfileById(ill.promptGenModelProfileId) ??
      this.plugin.ai.getDefaultGenerationProfile();
    if (!genProfile) {
      return { ok: false, error: "지시문 작성 모델이 없습니다." };
    }
    const genPrompt = resolveMediaPrompt(
      "illustrationPromptGen",
      ill.promptGenPromptId,
      this.plugin.data.mediaPrompts
    );
    const books = await loadMediaLorebooks(
      this.plugin.store,
      ill.lorebookIds ?? []
    );
    // 세션 무관 실행(스텔라 폰 카메라) — 로어북 허브는 전역 설정으로 판단한다.
    const lorebookText = await this.plugin.lorebookPlus.buildTaskLorebookText({
      sessionFile: "",
      books,
      scanText: body,
      taskPrompt: genPrompt?.prompt ?? "",
      taskLabel: "삽화 프롬프트",
    });
    try {
      let prompt = await this.generateImagePrompt(
        genProfile,
        genPrompt?.prompt ?? "",
        body,
        lorebookText
      );
      // 세션 삽화(illustrate)와 동일한 확장 결과물 정규식 후가공 —
      // 삽화 대상 전역 스크립트(JSON 껍데기 제거 등). 세션이 없으므로 파일은
      // 빈 문자열: 매크로 컨텍스트는 char 기본값 + 활성 페르소나로 해석된다.
      const applyRegex = await createExtensionRegexApplier(
        this.plugin,
        "",
        "illustration"
      );
      if (applyRegex) prompt = applyRegex(prompt);
      if (!prompt.trim()) {
        return { ok: false, error: "생성된 삽화 프롬프트가 비어 있습니다." };
      }
      return { ok: true, prompt: prompt.trim() };
    } catch (err) {
      return { ok: false, error: "삽화 프롬프트 생성 실패: " + msgOf(err) };
    }
  }

  /** image() 호출 → assets PNG 저장 → variant 기록 (Store 경유). */
  private async renderToVariant(
    sessionFile: string,
    nodeId: string,
    input: {
      prompt: string;
      negativePrompt?: string;
      imageProfileId: string;
      /** 삽화 크기 설정값. profile·생략이면 프로필 크기 그대로. */
      size?: string;
      promptId?: string;
      kind: "ai-illustration" | "illustration-regen";
      signal?: AbortSignal;
      /** 발신 뷰 토큰 — 뷰가 스스로 갱신하는 경우 자기 이벤트 에코를 skip 시킨다. */
      origin?: string;
    }
  ): Promise<IllustrateResult> {
    if (!isIllustrationActive(this.plugin)) return fail("설정 › 확장 기능에서 삽화를 켜세요.");
    // 프롬프트의 `|` 뒤 덩어리는 캐릭터별 프롬프트로 나눠 보낸다 (NAI 멀티 캐릭터).
    // variant 에는 나누기 전 원본을 그대로 남긴다 — 재생성 UI 에서 다시 편집할 수 있게.
    const split = splitImagePrompt(input.prompt);
    let result;
    try {
      result = await this.plugin.ai.image({
        profileId: input.imageProfileId,
        prompt: split.prompt,
        charCaptions: split.charCaptions.length ? split.charCaptions : undefined,
        negativePrompt: input.negativePrompt,
        paramsOverride: illustrationSizeOverride(input.size),
        signal: input.signal,
        label: "삽화",
      });
    } catch (err) {
      return fail("이미지 생성 실패: " + msgOf(err));
    }
    const img = result.images[0];
    if (!img) return fail("이미지 응답이 비어 있습니다.");

    try {
      const bytes = base64ToArrayBuffer(img.data);
      const filename = `illust-${nodeId.slice(0, 8)}-${Date.now()}.png`;
      const path = await this.plugin.store.saveSessionAsset(
        sessionFile,
        filename,
        bytes
      );
      const illustrations =
        await this.plugin.store.getSessionIllustrations(sessionFile);
      const variantId = recordIllustrationVariant(illustrations, {
        nodeId,
        path,
        imageProfileId: input.imageProfileId,
        promptId: input.promptId,
        prompt: input.prompt,
        negativePrompt: input.negativePrompt,
        kind: input.kind,
      });
      await this.plugin.store.saveSessionIllustrations(
        sessionFile,
        illustrations,
        input.origin ? { origin: input.origin } : undefined
      );
      return { ok: true, nodeId, variantId, assetPath: path, errors: [] };
    } catch (err) {
      return fail("삽화 저장 실패: " + msgOf(err));
    }
  }

  private async generateImagePrompt(
    profile: { id: string; kind: "chat" | "text" },
    instruction: string,
    context: string,
    lorebookText: string,
    signal?: AbortSignal
  ): Promise<string> {
    // 본문(컨텍스트)은 지침의 {{main}}, 로어북은 {{lorebook}} 위치에 결합.
    const combined = composeMediaPrompt(instruction, context, lorebookText);
    if (profile.kind === "text") {
      const r = await this.plugin.ai.generate({
        profileId: profile.id,
        prompt: combined,
        signal,
        label: "삽화 프롬프트",
      });
      return r.text;
    }
    const r = await this.plugin.ai.chat({
      profileId: profile.id,
      messages: [{ role: "user", content: combined }],
      signal,
      label: "삽화 프롬프트",
    });
    return r.text;
  }
}

function base64ToArrayBuffer(data: string): ArrayBuffer {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function msgOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fail(message: string): IllustrateResult {
  return { ok: false, errors: [message] };
}

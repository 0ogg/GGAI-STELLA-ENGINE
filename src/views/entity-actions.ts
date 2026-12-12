/**
 * 시나리오/세션/페르소나/로어북 공용 액션 (사이드바/대시보드 공유).
 *
 * 생성/이름변경/삭제/임포트/세션 돌입처럼 "어느 화면에서든 같은 뜻"인 동작을
 * 한 곳에 둔다. 전부 store/plugin 경유 — view 별 후처리(목록 갱신, 탭 전환)는
 * 호출부 콜백으로 잇는다. 목록 재렌더 자체는 store 이벤트가 이미 전파한다.
 */

import { Menu, Notice, Platform, TFile } from "obsidian";
import {
  buildDefaultPromptPreset,
  NEW_PRESET_BASE_NAME,
} from "../util/default-prompt-preset";
import type { ReadingExportMode } from "../util/export-session";
import { buildCharacterCardExport } from "../export/to-character-card";
import { embedCharacterCardInPng, toPngBytes } from "../export/png-card";
import type { ImportResult } from "../import";
import type { NaiStoryProgress } from "../import/parse-nai-story";
import {
  isSillyTavernChat,
  parseSillyTavernChat,
  type ParsedStChat,
} from "../import/parse-sillytavern-chat";
import { buildChatImportSession } from "../util/build-chat-import";
import type { SessionSeed } from "../util/new-session";
import { buildMediaEpisodeTail } from "../session/episode-media";
import { seedSessionTail } from "../session/seed-command";
import { selectPromptSummaries } from "../session/summary-contribution";
import {
  createBlankSession,
  planChatEpisodeTail,
} from "../util/new-session";
import type { SessionMode, StellaSession } from "../types/session";
import type { ActiveSettings } from "../types/preset";
import type { RegexScript } from "../types/regex";
import { runAutoQuickRepliesFor } from "./session-host";
import type StellaEnginePlugin from "../main";
import { createEmptySessionSummaries } from "../types/summary";
import { buildSpans, pathToLeaf, spansToText } from "../util/session-text";
import {
  composeInheritedSummary,
  extractNewPassage,
  recordSummaryAnchor,
} from "../util/summarize-session";
import { uuidv4 } from "../util/uuid";
import type { LorebookListItem } from "../util/scan-lorebooks";
import {
  collectLorebookLinks,
  describeLinkCounts,
} from "../util/lorebook-owners";
import type { ScenarioListItem } from "../util/scan-scenarios";
import type { SessionListItem } from "../util/scan-sessions";
import type { UserListItem } from "../util/scan-users";
import {
  defaultSessionName,
  firstMessageBranches,
} from "../util/scenario-list-helpers";
import { SESSION_SEED_SPLIT_MIN } from "../util/split-passage";
import {
  ChoiceModal,
  ConfirmModal,
  PromptModal,
  ScenarioSessionCopyModal,
  StChatImportModal,
  type StChatImportChoice,
} from "./modals";
import { GroupMemberModal, type GroupMemberRow } from "./group-member-modal";
import { GroupInviteModal, type GroupInviteRow } from "./group-invite-modal";
import {
  GroupCreateModal,
  type GroupCreateRow,
} from "./group-create-modal";

// ─── 세션 돌입 ────────────────────────────────────────

export async function openSessionByPath(
  plugin: StellaEnginePlugin,
  sessionFile: string,
  opts?: { focusIllustrationNode?: string }
): Promise<void> {
  try {
    await plugin.store.touchSessionPlayed(sessionFile);
  } catch (err) {
    console.warn("[GGAI Stella] touch session played failed:", err);
  }
  // 세션이 기억하는 페르소나 → 전용 시나리오 페르소나 → 현재 활성 순으로 결정.
  await plugin.activateSessionPersona(sessionFile);
  await plugin.openStellaSession(sessionFile, opts);
}

/**
 * 기본 이름으로 새 세션을 만들어 바로 돌입. opts 는 임포트 진행분(씨드/메모리/작가노트) 오버라이드.
 * mode: 생략 = 소설(기존 동작). "ask" = 소설/채팅 선택 모달 (명시적 "새 세션" UI 전용 —
 * 임포트 후속 자동 생성 경로는 절대 "ask" 를 쓰지 않는다).
 */
export async function createAndOpenSession(
  plugin: StellaEnginePlugin,
  item: ScenarioListItem,
  opts?: {
    seed?: SessionSeed;
    memory?: string;
    authorNote?: string;
    mode?: SessionMode | "ask";
  }
): Promise<void> {
  let mode: SessionMode = opts?.mode === "chat" ? "chat" : "novel";
  if (opts?.mode === "ask") {
    const picked = await new Promise<string | null>((resolve) => {
      new ChoiceModal(
        plugin.app,
        "새 세션",
        "어떤 방식으로 시작할까요?",
        [
          { text: "소설", value: "novel", cta: true },
          { text: "채팅", value: "chat" },
        ],
        resolve
      ).open();
    });
    if (picked == null) return;
    mode = picked === "chat" ? "chat" : "novel";
  }
  const name = defaultSessionName(item);
  try {
    const scenarioId = await plugin.store.ensureScenarioId(item.scenarioFile);
    if (!scenarioId) {
      new Notice("시나리오 ID 를 결정할 수 없습니다.");
      return;
    }
    const activePersona = await plugin.resolveActiveUserProfile();
    const result = await plugin.store.createSession(
      item.folder,
      scenarioId,
      name,
      opts?.seed ?? firstMessageBranches(item),
      plugin.data.current,
      mode,
      undefined,
      {
        personaFile: activePersona.userFile,
        personaIds: activePersona.profile.id ? [activePersona.profile.id] : undefined,
        ...(opts?.memory ? { memory: opts.memory } : {}),
        ...(opts?.authorNote ? { authorNote: opts.authorNote } : {}),
      }
    );
    await openSessionByPath(plugin, result.sessionFile);
    new Notice(`세션 생성: ${name}`);
    // "새 세션을 시작할 때" 자동 실행 QR — 세션창이 열린 뒤에 돈다(기다리지 않는다).
    void runAutoQuickRepliesFor(
      plugin.app.workspace,
      result.sessionFile,
      "executeOnNewChat"
    );
  } catch (err) {
    new Notice(
      `세션 생성 실패: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/** 세션 이름에서 시리즈 표시명 유도 — 끝의 "N화"를 떼어낸다. 비면 원래 이름. */
function baseSeriesName(name: string): string {
  const base = name.replace(/\s*\d+\s*화\s*$/, "").trim();
  return base || name.trim() || "시리즈";
}

/**
 * 시리즈 계획(읽기 전용) — 다음 화의 시리즈명과 화 번호를 정한다.
 * seriesId 가 null 이면 아직 시리즈가 아니라서 실행 시 이 세션이 1화로 승격된다.
 *
 * 화 번호는 항상 **만드는 화 + 1** — 3화는 2화에서 만들어야 3화다. 1화에서 다음화를
 * 두 번 만들면 3화가 아니라 **다른 루트의 2화**가 된다(alternates 로 알려 경고 표시).
 * 실행(startNextEpisode)과 미리보기(NextEpisodeModal)가 같은 계산을 쓴다.
 */
export function resolveSeriesPlan(
  prev: StellaSession,
  siblings: SessionListItem[]
): {
  seriesId: string | null;
  seriesName: string;
  newIndex: number;
  /** 새 화와 같은 번호를 이미 가진 화들 — 있으면 이번 생성은 루트 분기다. */
  alternates: SessionListItem[];
} {
  if (prev.meta.series) {
    const seriesId = prev.meta.series.id;
    const newIndex = prev.meta.series.index + 1;
    const alternates = siblings.filter((it) => {
      const s = it.session.meta.series;
      return s && s.id === seriesId && s.index === newIndex;
    });
    return {
      seriesId,
      seriesName: prev.meta.series.name,
      newIndex,
      alternates,
    };
  }
  return {
    seriesId: null,
    seriesName: baseSeriesName(prev.meta.name),
    newIndex: 2,
    alternates: [],
  };
}

/** 세션의 최근성 — 루트가 갈릴 때 "가장 최근에 플레이한 쪽"을 고르는 기준. */
function seriesRecency(it: SessionListItem): number {
  const m = it.session.meta;
  return m.lastPlayedAt || m.modifiedAt || m.createdAt || 0;
}

/**
 * 시리즈 루트(경로) 계산 — 현재 화에서 prevId 를 따라 과거로, 자식 화(여럿이면
 * 가장 최근 플레이)를 따라 미래로 걸어, 현재 세션이 속한 한 루트를 화 순서대로
 * 돌려준다. prevId 없는 구버전 데이터는 인접 index 로 잇는다(선형 시리즈 가정).
 */
export function collectSeriesRoute(
  currentFile: string,
  episodes: SessionListItem[]
): SessionListItem[] {
  const cur = episodes.find((e) => e.sessionFile === currentFile);
  if (!cur) {
    return episodes
      .slice()
      .sort(
        (a, b) =>
          (a.session.meta.series?.index ?? 0) -
          (b.session.meta.series?.index ?? 0)
      );
  }
  const byId = new Map(episodes.map((e) => [e.session.meta.id, e]));
  const pickRecent = (cands: SessionListItem[]): SessionListItem | null =>
    cands.length === 0
      ? null
      : cands.reduce((a, b) => (seriesRecency(b) > seriesRecency(a) ? b : a));

  const prevOf = (e: SessionListItem): SessionListItem | null => {
    const s = e.session.meta.series;
    if (!s) return null;
    if (s.prevId) return byId.get(s.prevId) ?? null;
    return pickRecent(
      episodes.filter((x) => x.session.meta.series?.index === s.index - 1)
    );
  };
  const nextOf = (e: SessionListItem): SessionListItem | null => {
    const id = e.session.meta.id;
    const idx = e.session.meta.series?.index ?? 0;
    return pickRecent(
      episodes.filter((x) => {
        const s = x.session.meta.series;
        if (!s) return false;
        if (s.prevId) return s.prevId === id;
        return s.index === idx + 1;
      })
    );
  };

  const visited = new Set<string>([cur.sessionFile]);
  const route: SessionListItem[] = [cur];
  for (let e = prevOf(cur); e && !visited.has(e.sessionFile); e = prevOf(e)) {
    visited.add(e.sessionFile);
    route.unshift(e);
  }
  for (let e = nextOf(cur); e && !visited.has(e.sessionFile); e = nextOf(e)) {
    visited.add(e.sessionFile);
    route.push(e);
  }
  return route;
}

/**
 * 최근 N 노드 경계와 그 이후 본문(tail) — 다음 화 시작 부분에 그대로 심는 구간.
 * 경계가 없으면(count ≥ 경로 길이) 전체 본문이 tail. 실행/미리보기 공용.
 */
export function planEpisodeTail(
  prev: StellaSession,
  count: number
): { boundaryNodeId: string | null; tail: string } {
  const path = pathToLeaf(prev, prev.meta.activeLeafId);
  const boundaryIndex = path.length - 1 - count;
  const boundaryNodeId = boundaryIndex >= 0 ? path[boundaryIndex].id : null;
  const fullText = spansToText(buildSpans(prev, prev.meta.activeLeafId));
  let tail = fullText;
  if (boundaryNodeId) {
    const prefix = spansToText(buildSpans(prev, boundaryNodeId));
    tail = extractNewPassage(prefix, fullText);
  }
  return { boundaryNodeId, tail };
}

// 챗 세션의 다음화 인계 계획(planChatEpisodeTail)은 순수 로직이라
// src/util/new-session.ts 에 있다 — buildChatEpisodeTailNodes 와 한 쌍.

/**
 * 다음화 — 지금 세션이 너무 길어졌을 때, **누적 요약 + 최근 노드 N개 + 모든 설정**을
 * 물려받은 새 세션(다음 화)을 만들어 바로 이어쓰게 한다. 두 세션은 시리즈로 연결된다.
 * 이름은 묻지 않고 바로 "N화"로 붙인다(우측 디테일 시나리오 탭에서 노드 수만 지정).
 *
 * 흐름:
 *  1. 열린 편집을 커밋(flush)하고, 최근 N 노드 직전까지 요약을 정리(catch-up)한다 —
 *     그래야 물려주는 요약이 최근 노드 앞까지 빈틈없이 커버된다.
 *  2. 새 세션 = 빈 root(상속 요약 앵커) + 최근 N 노드 본문(tail) 체인. 설정/메모리/
 *     작가노트/로어북/페르소나까지 전부 복사. 시리즈 index 를 붙여 연결.
 */
export async function startNextEpisode(
  plugin: StellaEnginePlugin,
  sessionFile: string,
  recentCount: number
): Promise<boolean> {
  const count = Math.max(1, Math.floor(recentCount) || 3);
  // 실패 시 어느 단계였는지 알리기 위한 태그 — 사용자 Notice 와 콘솔에 함께 표시.
  let step = "편집 저장";
  let createdFile: string | undefined;
  try {
    // 열린 세션의 미저장 편집을 먼저 커밋 — 방금 친 문단까지 물려주도록.
    await plugin.flushSessionEdits(sessionFile);
    step = "세션 읽기";
    const prev = await plugin.store.getSession(sessionFile);
    if (!prev) {
      new Notice("세션을 불러올 수 없습니다.");
      return false;
    }

    step = "본문 경계 계산";
    const sourceCheckpoint = plugin.store.getSessionDocument(prev).checkpoint;
    // 챗 세션은 메시지 단위(역할 유지)로, 소설은 평문 tail 로 인계한다.
    const chatPlan =
      prev.meta.mode === "chat" ? planChatEpisodeTail(prev, count) : null;
    const { boundaryNodeId, tail } = chatPlan
      ? { boundaryNodeId: chatPlan.boundaryNodeId, tail: "" }
      : planEpisodeTail(prev, count);

    // 최근 노드 앞까지 요약 정리 (요약 사용 중일 때만) — 빈틈없이 물려주기 위해.
    step = "설정 읽기";
    const settings = await plugin.resolveActiveSettings(sessionFile);
    if (boundaryNodeId && settings.summarize?.enabled === true) {
      // 진행 안내는 Core 가 label + 모델명으로 띄운다 (CLAUDE.md 7).
      try {
        await plugin.summary.summarize(sessionFile, boundaryNodeId);
      } catch (err) {
        console.warn("[GGAI Stella] 다음화 요약 정리 실패:", err);
      }
    }
    step = "요약 상속";
    const summaries = await plugin.store.getSessionSummaries(sessionFile);
    const inherited = boundaryNodeId
      ? composeInheritedSummary(prev, selectPromptSummaries(prev, summaries, prev.meta.activeLeafId,
          leaf => plugin.store.getSessionDocument(prev, leaf)), boundaryNodeId)
      : { events: "", state: "" };

    // 시리즈 결정 — 화 번호는 만드는 화 + 1. 같은 번호가 이미 있으면 루트 분기.
    step = "시리즈 계산";
    const scenarioFolder = sessionFile.split("/SESSIONS/")[0];
    const siblings = await plugin.store
      .getSessions(scenarioFolder)
      .catch((): SessionListItem[] => []);
    const plan = resolveSeriesPlan(prev, siblings);
    const seriesName = plan.seriesName;
    const newIndex = plan.newIndex;
    let seriesId = plan.seriesId;
    if (!seriesId) {
      step = "1화 승격 저장";
      seriesId = uuidv4();
      plugin.store.patchSessionMetadata(prev, { series: { id: seriesId, name: seriesName, index: 1 } });
      await plugin.store.saveSession(sessionFile, prev);
    }

    // 새 세션 — 활성 설정 상속.
    const initial: ActiveSettings = {
      modelProfileId: prev.meta.modelProfileId,
      params: prev.meta.params ? { ...prev.meta.params } : undefined,
      promptSetId: prev.meta.promptSetId,
      translation: prev.meta.translation ? { ...prev.meta.translation } : undefined,
      illustration: prev.meta.illustration
        ? { ...prev.meta.illustration }
        : undefined,
      summarize: prev.meta.summarize ? { ...prev.meta.summarize } : undefined,
      naiFormat: prev.meta.naiFormat,
      continueAnchor: prev.meta.continueAnchor,
      trimIncomplete: prev.meta.trimIncomplete,
    };
    // 루트 분기면 제목에 루트 번호를 붙여 목록에서 구분되게 한다.
    const newName =
      plan.alternates.length > 0
        ? `${seriesName} ${newIndex}화 (루트 ${plan.alternates.length + 1})`
        : `${seriesName} ${newIndex}화`;
    // 미디어 인계 사전 검사 — 새 화를 만들기 전에, 같은 본문을 담은 미리보기 세션으로 확인한다.
    // 실패하면 아무것도 만들지 않는다(반쪽 화가 시리즈에 끼어 '루트 N'이 늘던 문제).
    step = "첨부·삽화·번역·노트 사전 검사";
    {
      const preview = createBlankSession(newName, prev.meta.scenarioId, "", initial, prev.meta.mode);
      const previewTail = buildMediaEpisodeTail(prev, preview.meta.rootId, chatPlan ? { messages: chatPlan.messages } : { tail }, Date.now());
      const seeded = seedSessionTail(preview, { expectedRootId: preview.meta.rootId, nodes: previewTail.nodes, leafId: previewTail.leafId });
      if (!seeded.ok) throw new Error("새 화의 본문 인계를 준비하지 못했습니다.");
      await plugin.store.preflightSessionMediaInheritance(sessionFile, preview, previewTail.nodeMap);
    }

    step = "새 세션 생성";
    const result = await plugin.store.createSession(
      scenarioFolder,
      prev.meta.scenarioId,
      newName,
      "",
      initial,
      prev.meta.mode
    );
    const ns = result.session;
    createdFile = result.sessionFile;
    step = "본문 인계";
    const now = Date.now();
    const rootId = ns.meta.rootId;
    const tailBuilt = buildMediaEpisodeTail(prev, rootId, chatPlan ? { messages: chatPlan.messages } : { tail }, now);
    const accepted = plugin.store.seedSessionTail(ns, {
      expectedRootId: rootId, nodes: tailBuilt.nodes, leafId: tailBuilt.leafId,
    });
    if (!accepted.ok) throw new Error("새 화의 본문 인계를 승인하지 못했습니다.");

    // 본문 귀속과 미디어 대응표는 공통 인계 계층이 소유한다.
    plugin.store.patchSessionMetadata(ns, {
      memory: prev.meta.memory, authorNote: prev.meta.authorNote,
      disabledScenarioLorebookIds: prev.meta.disabledScenarioLorebookIds,
      extraLorebookIds: prev.meta.extraLorebookIds, variables: prev.meta.variables,
      personaFile: prev.meta.personaFile, personaIds: prev.meta.personaIds,
      enabledAgents: prev.meta.enabledAgents,
      groupId: prev.meta.groupId,
    });
    // 자동 제목 생성이 "n화" 이름을 덮어쓰지 않게.
    plugin.store.patchSessionMetadata(ns, { autoTitleGenerated: true });
    await plugin.store.saveSession(result.sessionFile, ns);

    step = "첨부·삽화·번역·노트 인계";
    await plugin.store.inheritSessionMedia(sessionFile, result.sessionFile, tailBuilt.nodeMap, sourceCheckpoint);

    // 상속 요약을 새 화 root 앵커로 심는다 (tail 은 root 자식이라 새 화에서 정상 요약됨).
    if (inherited.events.trim() !== "" || inherited.state.trim() !== "") {
      step = "요약 앵커 저장";
      const sum = createEmptySessionSummaries();
      recordSummaryAnchor(sum, {
        nodeId: rootId,
        events: inherited.events,
        state: inherited.state,
        now,
      });
      await plugin.store.saveSessionSummaries(result.sessionFile, sum);
    }

    // 시리즈 소속은 인계가 모두 끝난 뒤 마지막에 붙인다 — 중간에 실패한 화는 시리즈에 끼지 않는다.
    // prevId = 만든 화의 세션 id — 루트 분기 시 어느 루트인지 식별.
    step = "시리즈 등록";
    plugin.store.patchSessionMetadata(ns, { series: {
      id: seriesId,
      name: seriesName,
      index: newIndex,
      prevId: prev.meta.id,
    } });
    await plugin.store.saveSession(result.sessionFile, ns);

    step = "새 화 열기";
    await openSessionByPath(plugin, result.sessionFile);
    new Notice(`다음화 생성: ${newName}`);
    return true;
  } catch (err) {
    console.error(`[GGAI Stella] 다음화 생성 실패 (${step}):`, err);
    new Notice(
      `다음화 생성 실패 (${step}): ${err instanceof Error ? err.message : String(err)}${createdFile ? `\n이전 화는 보존되어 있습니다. 미완료 새 화: ${createdFile}` : ""}`
    );
    return false;
  }
}

/**
 * 시나리오 복사 — 포함할 세션을 고르는 모달을 띄운 뒤 새 시나리오(새 고유 id)로 복사한다.
 * 세션을 하나도 안 고르면 시나리오만 복사된다. store 이벤트가 목록을 자동 갱신한다.
 */
export async function copyScenarioWithPrompt(
  plugin: StellaEnginePlugin,
  item: ScenarioListItem
): Promise<void> {
  const sessions = await plugin.store.getSessions(item.folder).catch((): Awaited<ReturnType<typeof plugin.store.getSessions>> => []);
  new ScenarioSessionCopyModal(
    plugin.app,
    item.scenario.data.name || item.folderName,
    sessions,
    async (selected) => {
      try {
        await plugin.store.copyScenario(item.scenarioFile, selected);
        new Notice(
          selected.length > 0
            ? `시나리오 복사 완료 · 세션 ${selected.length}개 포함`
            : "시나리오 복사 완료"
        );
      } catch (err) {
        new Notice(
          `시나리오 복사 실패: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  ).open();
}

/**
 * 내보낸 파일을 **기기에 다운로드**한다(vault 안이 아니라 OS 다운로드 폴더 —
 * 실리태번 등 외부 앱으로 바로 옮길 수 있게). 모든 익스포트가 이 함수를 쓴다.
 */
export function downloadExport(
  filename: string,
  data: string | Uint8Array,
  mime: string
): void {
  const part: BlobPart =
    typeof data === "string" ? data : (data.slice().buffer as ArrayBuffer);
  const url = URL.createObjectURL(new Blob([part], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  new Notice(`다운로드: ${filename}`);
}

/**
 * 프롬프트 세트를 SillyTavern 호환 JSON 파일로 다운로드한다.
 * 사이드바/디테일/대시보드 공유.
 */
export async function exportPromptPreset(
  plugin: StellaEnginePlugin,
  presetFile: string
): Promise<void> {
  try {
    const { name, json } = await plugin.store.buildPromptPresetExportJson(
      presetFile
    );
    downloadExport(`${name}.json`, json, "application/json");
  } catch (err) {
    new Notice(
      `내보내기 실패: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * 정규식 스크립트 한 개를 SillyTavern 호환 JSON 파일로 다운로드한다.
 * ST 도 파일 하나 = 스크립트 하나로 내보내고, 우리 `RegexScript` 가 곧 ST 의
 * `RegexScriptData` 라 그대로 직렬화하면 왕복이 맞는다(`maxDepth: NaN` 은
 * JSON 에서 `null` 이 되는데 ST 의 "무제한" 표현과 같다).
 */
export function exportRegexScript(script: RegexScript): void {
  const name = script.scriptName.trim() || "정규식";
  downloadExport(
    `${sanitizeFileName(name)}.json`,
    JSON.stringify(script, null, 2),
    "application/json"
  );
}

/**
 * 다운로드 파일명에 못 쓰는 글자만 걷어낸다.
 * store 의 익스포트(프롬프트/로어북/카드)는 vault 경로용 `sanitizeFolderName` 을
 * 이미 통과한 이름을 돌려주지만, 정규식은 store 소유 데이터가 아니라 여기서 처리한다.
 */
function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\n\r]/g, "_").trim().slice(0, 80);
}

/**
 * 시나리오를 캐릭터카드로 다운로드한다 — PNG 카드 / JSON 중 선택.
 * 썸네일이 없으면 PNG 를 만들 수 없으므로 JSON 만 내보낸다.
 * 연결된 로어북은 카드 안(character_book)에 함께 들어간다.
 */
export async function exportScenarioCard(
  plugin: StellaEnginePlugin,
  scenarioFile: string
): Promise<void> {
  let source: Awaited<ReturnType<typeof plugin.store.buildScenarioExportSource>>;
  try {
    source = await plugin.store.buildScenarioExportSource(scenarioFile);
  } catch (err) {
    new Notice(
      `내보내기 실패: ${err instanceof Error ? err.message : String(err)}`
    );
    return;
  }

  const writeJson = () => {
    const { v3 } = buildCharacterCardExport(source.scenario, source.books, false);
    downloadExport(
      `${source.name}.json`,
      JSON.stringify(v3, null, 2),
      "application/json"
    );
  };

  const writePng = async () => {
    if (!source.thumbnail) return;
    try {
      const base = await toPngBytes(
        new Uint8Array(source.thumbnail.bytes),
        source.thumbnail.ext
      );
      const { v3, v2 } = buildCharacterCardExport(source.scenario, source.books, true);
      const png = embedCharacterCardInPng(base, {
        ccv3: JSON.stringify(v3),
        chara: JSON.stringify(v2),
      });
      downloadExport(`${source.name}.png`, png, "image/png");
    } catch (err) {
      new Notice(
        `PNG 카드 생성 실패: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  if (!source.thumbnail) {
    new Notice("썸네일 이미지가 없어 JSON 카드로 내보냅니다.");
    writeJson();
    return;
  }

  new ChoiceModal(
    plugin.app,
    "시나리오 내보내기",
    "실리태번 등에서 읽을 캐릭터카드로 내보냅니다. 연결된 로어북도 카드 안에 함께 들어갑니다.",
    [
      { text: "PNG 카드", value: "png", cta: true },
      { text: "JSON", value: "json" },
    ],
    (value) => {
      if (value === "png") void writePng();
      else if (value === "json") writeJson();
    }
  ).open();
}

/** 로어북을 SillyTavern 월드인포 JSON 파일로 다운로드한다. */
export async function exportLorebook(
  plugin: StellaEnginePlugin,
  lorebookFile: string
): Promise<void> {
  try {
    const { name, json } = await plugin.store.buildLorebookExportJson(lorebookFile);
    downloadExport(`${name}.json`, json, "application/json");
  } catch (err) {
    new Notice(
      `내보내기 실패: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * 세션의 현재 분기를 읽기 모드 마크다운으로 내보낸다.
 * 원문/번역을 고른 뒤 store 가 파일을 만들고, 만든 문서를 새 탭으로 연다.
 * 저장 위치는 설정의 내보내기 폴더(비면 vault 루트).
 */
export function exportSessionReading(
  plugin: StellaEnginePlugin,
  s: SessionListItem
): void {
  new ChoiceModal(
    plugin.app,
    "읽기 모드로 내보내기",
    "현재 분기의 본문과 삽화를 마크다운 문서로 내보냅니다. 어떤 버전으로 내보낼까요?",
    [
      { text: "원문", value: "source", cta: true },
      { text: "번역", value: "translated" },
    ],
    (value) => {
      if (!value) return;
      void (async () => {
        try {
          const path = await plugin.store.exportSessionReading(
            s.sessionFile,
            value as ReadingExportMode,
            plugin.data.settings?.exportFolder || undefined
          );
          new Notice(`내보내기 완료: ${path}`);
          const file = plugin.app.vault.getAbstractFileByPath(path);
          if (file instanceof TFile) {
            await plugin.app.workspace.getLeaf(true).openFile(file);
          }
        } catch (err) {
          new Notice(
            `내보내기 실패: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      })();
    }
  ).open();
}

/** 세션을 복사한다. onDone 에 새 세션 파일 경로를 넘긴다 (열기 등 후처리용). */
export async function copySession(
  plugin: StellaEnginePlugin,
  s: SessionListItem,
  onDone?: (newSessionFile: string) => void | Promise<void>
): Promise<void> {
  try {
    const result = await plugin.store.copySession(s.sessionFile);
    await onDone?.(result.sessionFile);
    new Notice(`세션 복사: ${result.session.meta.name}`);
  } catch (err) {
    new Notice(
      `세션 복사 실패: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

// ─── 그룹 초대 (G1) ───────────────────────────────────

/**
 * 사이드바 시나리오 우클릭 메뉴의 "현재 세션에 초대" 항목 정보.
 * 초대 가능하면 { label, run } — 라벨에 대상 세션(시나리오:세션명)을 박아 오초대 방지.
 * 활성 세션이 없거나, 자기 자신이거나, 이미 멤버면 null (항목 미노출).
 */
export async function getInviteToActiveSession(
  plugin: StellaEnginePlugin,
  item: ScenarioListItem
): Promise<{ label: string; run: () => Promise<void> } | null> {
  const sessionFile = plugin.getActiveOrLastSessionFile();
  if (!sessionFile) return null;
  const session = await plugin.store.getSession(sessionFile).catch(() => null);
  if (!session) return null;

  const invitedId = item.scenario.data?.extensions?.stella?.id;
  if (!invitedId || invitedId === session.meta.scenarioId) return null;
  if (session.meta.groupId) {
    const g = await plugin.store.getGroupById(session.meta.groupId);
    if (g?.group.members.some((m) => m.scenarioId === invitedId)) return null;
  }

  const hostName = await resolveScenarioNameById(plugin, session.meta.scenarioId);
  const label = `현재 세션에 초대: ${hostName}:${session.meta.name}`;
  return {
    label,
    run: () => inviteScenarioToSession(plugin, item, sessionFile),
  };
}

/**
 * 세션에 시나리오들을 합류시키는 공용 경로 (초대 = 그룹 자동 생성/확장).
 *  - 세션에 그룹이 없으면: 호스트+대상 멤버로 새 그룹 생성 후 세션에 링크(groupId).
 *  - 이미 그룹 세션이면: 그 그룹에 멤버 추가 (같은 그룹을 쓰는 다른 세션에도 반영).
 * 합류 시점 이후 생성부터 멤버 프로필이 컨텍스트에 합류한다 (util/group-lorebook.ts).
 * 반환 = 실제로 새로 합류한 scenarioId (주인공·이미 멤버는 제외). 실패는 throw — 안내는 호출부가 맡는다.
 */
async function joinScenariosToSession(
  plugin: StellaEnginePlugin,
  sessionFile: string,
  scenarioIds: string[]
): Promise<string[]> {
  const session = await plugin.store.getSession(sessionFile);
  if (!session) throw new Error("세션을 불러올 수 없습니다.");
  const hostId = session.meta.scenarioId;
  const existing = session.meta.groupId
    ? await plugin.store.getGroupById(session.meta.groupId)
    : null;
  const present = new Set<string>([
    hostId,
    ...(existing?.group.members.map((m) => m.scenarioId) ?? []),
  ]);
  const added: string[] = [];
  for (const id of scenarioIds) {
    if (!id || present.has(id)) continue;
    present.add(id);
    added.push(id);
  }
  if (added.length === 0) return added;

  if (existing) {
    for (const id of added) existing.group.members.push({ scenarioId: id });
    await plugin.store.saveGroup(existing.groupFile, existing.group);
  } else {
    // 그룹이 없던(또는 삭제된) 세션 — 호스트+합류 멤버로 그룹 자동 생성.
    const created = await plugin.store.createGroup(session.meta.name, [
      hostId,
      ...added,
    ]);
    plugin.store.patchSessionMetadata(session, { groupId: created.group.id });
    await plugin.store.saveSession(sessionFile, session, {
      kinds: ["settings"],
    });
  }
  return added;
}

/** 사이드바 "현재 세션에 초대" — 시나리오 하나를 세션에 중간 합류시킨다. */
export async function inviteScenarioToSession(
  plugin: StellaEnginePlugin,
  item: ScenarioListItem,
  sessionFile: string
): Promise<void> {
  try {
    const session = await plugin.store.getSession(sessionFile);
    if (!session) throw new Error("세션을 불러올 수 없습니다.");
    const invitedId = item.scenario.data?.extensions?.stella?.id;
    if (!invitedId) throw new Error("이 시나리오에는 고유 ID가 없습니다.");
    if (invitedId === session.meta.scenarioId) {
      new Notice("이 세션의 주인공은 이미 참여 중입니다.");
      return;
    }
    const added = await joinScenariosToSession(plugin, sessionFile, [
      invitedId,
    ]);
    if (added.length === 0) {
      new Notice("이미 이 세션에 참여 중입니다.");
      return;
    }
    new Notice(
      `「${item.scenario.data.name}」이(가) 「${session.meta.name}」 세션에 합류했습니다.`
    );
  } catch (err) {
    new Notice(`초대 실패: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * 세션 메뉴 [그룹 채팅 만들기](일반 세션) / [캐릭터 초대](그룹 세션) — 세션 안에서 캐릭터를 합류시킨다.
 * 고른 캐릭터는 사이드바 초대와 같은 경로(`joinScenariosToSession`)로 들어간다:
 * 그룹이 없으면 그룹을 만들어 세션에 연결하고, 있으면 그 그룹에 멤버를 더한다. 세션의 주인공은 그대로다.
 */
export async function openSessionGroupInvite(
  plugin: StellaEnginePlugin,
  sessionFile: string
): Promise<void> {
  const session = await plugin.store.getSession(sessionFile).catch(() => null);
  if (!session) {
    new Notice("세션을 불러올 수 없습니다.");
    return;
  }
  const groupItem = session.meta.groupId
    ? await plugin.store.getGroupById(session.meta.groupId).catch(() => null)
    : null;
  const scenarios: ScenarioListItem[] = await plugin.store
    .getScenarios()
    .catch((): Awaited<ReturnType<typeof plugin.store.getScenarios>> => []);
  const byId = new Map<string, ScenarioListItem>();
  for (const i of scenarios) {
    const id = i.scenario.data?.extensions?.stella?.id;
    if (id) byId.set(id, i);
  }
  const hostId = session.meta.scenarioId;
  // 이미 참여 중 = 주인공 먼저, 그다음 그룹 멤버 순서.
  const presentIds = [
    hostId,
    ...(groupItem?.group.members.map((m) => m.scenarioId) ?? []).filter(
      (id) => id !== hostId
    ),
  ];
  const present: GroupInviteRow[] = presentIds.map((id) => {
    const sc = byId.get(id);
    return {
      scenarioId: id,
      name:
        sc?.scenario.data.name?.trim() ||
        (id === hostId ? "주인공" : "(사라진 캐릭터)"),
      thumbnailPath: sc?.thumbnailPath ?? null,
      badge: id === hostId ? "주인공" : "참여 중",
    };
  });
  const presentSet = new Set(presentIds);
  const rows: GroupInviteRow[] = [];
  for (const [id, i] of byId) {
    if (presentSet.has(id)) continue;
    rows.push({
      scenarioId: id,
      name: i.scenario.data.name?.trim() || i.folderName,
      thumbnailPath: i.thumbnailPath,
    });
  }
  if (rows.length === 0) {
    new Notice(
      groupItem
        ? "더 초대할 시나리오가 없습니다."
        : "함께할 다른 시나리오가 없습니다. 시나리오를 먼저 추가하세요."
    );
    return;
  }

  const creating = !groupItem;
  new GroupInviteModal(
    plugin.app,
    creating
      ? {
          title: "그룹 채팅 만들기",
          description: `"${session.meta.name}" 세션에 함께 등장할 캐릭터를 고르세요. 지금까지의 내용은 그대로 두고, 다음 생성부터 합류합니다.`,
          submit: "만들기",
        }
      : {
          title: "캐릭터 초대",
          description: `"${session.meta.name}" 세션에 더 부를 캐릭터를 고르세요. 다음 생성부터 합류합니다.`,
          submit: "초대",
        },
    present,
    rows,
    async (ids) => {
      try {
        const added = await joinScenariosToSession(plugin, sessionFile, ids);
        if (added.length === 0) return;
        const names = rows
          .filter((r) => added.includes(r.scenarioId))
          .map((r) => r.name)
          .join(", ");
        new Notice(
          creating
            ? `「${session.meta.name}」 세션이 그룹 채팅이 되었습니다 — ${names} 합류.`
            : `「${names}」이(가) 「${session.meta.name}」 세션에 합류했습니다.`
        );
      } catch (err) {
        new Notice(
          `${creating ? "그룹 채팅 만들기" : "초대"} 실패: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  ).open();
}

/**
 * 그룹 멤버 관리 팝업 열기 (G1) — 세션 메뉴에서 호출.
 * 그룹 세션의 멤버 목록을 모달로 띄우고, 체크 해제된 멤버를 그룹에서 뺀다.
 * 주인공(세션 scenarioId)은 항상 남는다.
 */
export async function openGroupMemberManager(
  plugin: StellaEnginePlugin,
  sessionFile: string
): Promise<void> {
  const session = await plugin.store.getSession(sessionFile).catch(() => null);
  if (!session?.meta.groupId) {
    new Notice("그룹 세션이 아닙니다.");
    return;
  }
  const groupItem = await plugin.store.getGroupById(session.meta.groupId);
  if (!groupItem) {
    new Notice("그룹 정보를 찾을 수 없습니다.");
    return;
  }
  const scenarios: ScenarioListItem[] = await plugin.store
    .getScenarios()
    .catch((): Awaited<ReturnType<typeof plugin.store.getScenarios>> => []);
  const byId = new Map<string, ScenarioListItem>();
  for (const i of scenarios) {
    const id = i.scenario.data?.extensions?.stella?.id;
    if (id) byId.set(id, i);
  }
  const hostId = session.meta.scenarioId;

  const rows: GroupMemberRow[] = groupItem.group.members.map((m) => {
    const sc = byId.get(m.scenarioId);
    return {
      scenarioId: m.scenarioId,
      name: sc?.scenario.data.name?.trim() || "(사라진 캐릭터)",
      thumbnailPath: sc?.thumbnailPath ?? null,
      isHost: m.scenarioId === hostId,
      muted: m.muted === true,
    };
  });
  // 안전장치 — 멤버 목록에 주인공이 없으면 맨 앞에 넣는다.
  if (!rows.some((r) => r.isHost)) {
    const sc = byId.get(hostId);
    rows.unshift({
      scenarioId: hostId,
      name: sc?.scenario.data.name?.trim() || "주인공",
      thumbnailPath: sc?.thumbnailPath ?? null,
      isHost: true,
      muted: false,
    });
  }

  new GroupMemberModal(
    plugin.app,
    session.meta.name,
    rows,
    session.meta.mode === "chat",
    {
      autoChainMax: groupItem.group.autoChainMax ?? 0,
      maxConsecutiveSpeaker: groupItem.group.maxConsecutiveSpeaker ?? 1,
    },
    async ({ keptScenarioIds, settings }) => {
      const kept = new Set(keptScenarioIds);
      kept.add(hostId); // 주인공은 무조건 유지
      const next = groupItem.group.members.filter((m) => kept.has(m.scenarioId));
      if (!next.some((m) => m.scenarioId === hostId)) {
        next.unshift({ scenarioId: hostId });
      }
      groupItem.group.members = next;
      groupItem.group.autoChainMax =
        settings.autoChainMax > 0 ? settings.autoChainMax : undefined;
      groupItem.group.maxConsecutiveSpeaker =
        settings.maxConsecutiveSpeaker > 1
          ? settings.maxConsecutiveSpeaker
          : undefined;
      try {
        await plugin.store.saveGroup(groupItem.groupFile, groupItem.group);
        new Notice("그룹 설정을 저장했습니다.");
      } catch (err) {
        new Notice(
          `저장 실패: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  ).open();
}

/**
 * 그룹 멤버 뮤트 토글 — 자동 발화자 판결에서만 빼고, 지목하면 여전히 말한다.
 * 세션창 발화자 버튼 메뉴에서 호출. 결과는 `groups-changed` 로 전파된다.
 */
export async function setGroupMemberMuted(
  plugin: StellaEnginePlugin,
  groupId: string,
  scenarioId: string,
  muted: boolean
): Promise<void> {
  const item = await plugin.store.getGroupById(groupId).catch(() => null);
  if (!item) {
    new Notice("그룹 정보를 찾을 수 없습니다.");
    return;
  }
  const member = item.group.members.find((m) => m.scenarioId === scenarioId);
  if (!member) return;
  member.muted = muted ? true : undefined;
  try {
    await plugin.store.saveGroup(item.groupFile, item.group);
  } catch (err) {
    new Notice(
      `뮤트 저장 실패: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * 그룹에서 멤버 1명 내보내기 (발화자 버튼 메뉴 → 확인 후). 주인공은 뺄 수 없다
 * — 세션이 주인공 시나리오 폴더에 살기 때문(회귀금지.md 시리즈/그룹/메뉴).
 */
export function removeGroupMember(
  plugin: StellaEnginePlugin,
  groupId: string,
  scenarioId: string,
  hostScenarioId: string,
  name: string
): void {
  if (scenarioId === hostScenarioId) {
    new Notice("주인공 캐릭터는 내보낼 수 없습니다.");
    return;
  }
  new ConfirmModal(
    plugin.app,
    "그룹에서 내보내기",
    `"${name}" 을(를) 이 그룹에서 내보냅니다. 지금까지의 대화는 그대로 남습니다.`,
    "내보내기",
    (ok) => {
      if (!ok) return;
      void (async () => {
        const item = await plugin.store.getGroupById(groupId).catch(() => null);
        if (!item) {
          new Notice("그룹 정보를 찾을 수 없습니다.");
          return;
        }
        item.group.members = item.group.members.filter(
          (m) => m.scenarioId !== scenarioId
        );
        try {
          await plugin.store.saveGroup(item.groupFile, item.group);
          new Notice(`"${name}" 을(를) 그룹에서 내보냈습니다.`);
        } catch (err) {
          new Notice(
            `내보내기 실패: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      })();
    }
  ).open();
}

/**
 * 홈 [그룹 만들기] 진입점 (G1) — 시나리오 다중 선택 → 그룹 생성 → 새 그룹 세션 시작.
 * 세션은 주인공(첫 멤버) 시나리오 밑에 만들어지고 meta.groupId 로 그룹에 링크된다.
 * 시작 방식 3택: 멤버 첫 대사 / 오프닝 직접 쓰기 / 빈 시작. 모두 루트 노드로 수렴.
 */
export async function openGroupCreator(
  plugin: StellaEnginePlugin
): Promise<void> {
  const scenarios: ScenarioListItem[] = await plugin.store
    .getScenarios()
    .catch((): Awaited<ReturnType<typeof plugin.store.getScenarios>> => []);
  const withId = scenarios.filter(
    (i) => !!i.scenario.data?.extensions?.stella?.id
  );
  if (withId.length < 2) {
    new Notice("그룹을 만들려면 시나리오가 2개 이상 필요합니다.");
    return;
  }

  const byId = new Map<string, ScenarioListItem>();
  const rows: GroupCreateRow[] = withId.map((i) => {
    const id = i.scenario.data.extensions!.stella!.id;
    byId.set(id, i);
    return {
      scenarioId: id,
      name: i.scenario.data.name?.trim() || i.folderName,
      thumbnailPath: i.thumbnailPath,
      hasFirstMes: !!(i.scenario.data?.first_mes ?? "").trim(),
    };
  });

  new GroupCreateModal(plugin.app, rows, async (result) => {
    try {
      const hostId = result.memberScenarioIds[0];
      const host = byId.get(hostId);
      if (!host) throw new Error("주인공 시나리오를 찾을 수 없습니다.");

      let seed: SessionSeed = "";
      if (result.opening.kind === "member") {
        const m = byId.get(result.opening.scenarioId);
        seed = m ? firstMessageBranches(m) : "";
      } else if (result.opening.kind === "text") {
        seed = result.opening.text;
      }

      // 그룹/페르소나 연결은 세션을 만든 뒤 덧씌우지 않고 첫 쓰기에 함께 넣는다.
      // 이 사이의 저장 실패로 일반 세션만 남는 반쪽 생성 상태를 막는다.
      const activePersona = await plugin.resolveActiveUserProfile();
      const group = await plugin.store.createGroup(
        result.groupName,
        result.memberScenarioIds
      );
      let created: Awaited<ReturnType<typeof plugin.store.createSession>>;
      try {
        created = await plugin.store.createSession(
          host.folder,
          hostId,
          result.groupName,
          seed,
          plugin.data.current,
          result.mode,
          undefined,
          {
            groupId: group.group.id,
            personaFile: activePersona.userFile,
            personaIds: [activePersona.profile.id],
          }
        );
      } catch (err) {
        // 그룹만 생기고 세션이 없는 잔재도 남기지 않는다.
        try {
          await plugin.store.deleteGroup(group.folder);
        } catch (rollbackErr) {
          console.warn("[GGAI Stella] 그룹 생성 롤백 실패:", rollbackErr);
        }
        throw err;
      }
      await openSessionByPath(plugin, created.sessionFile);
      new Notice(`그룹 세션 생성: ${result.groupName}`);
    } catch (err) {
      new Notice(
        `그룹 생성 실패: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }).open();
}

/** 시나리오 stella.id → 표시 이름. 못 찾으면 "시나리오". */
async function resolveScenarioNameById(
  plugin: StellaEnginePlugin,
  scenarioId: string
): Promise<string> {
  const list: ScenarioListItem[] = await plugin.store
    .getScenarios()
    .catch((): Awaited<ReturnType<typeof plugin.store.getScenarios>> => []);
  const found = list.find(
    (i) => i.scenario.data?.extensions?.stella?.id === scenarioId
  );
  return found?.scenario.data.name?.trim() || "시나리오";
}

// ─── 생성 ─────────────────────────────────────────────

/**
 * 공용 "새로 만들기" 메뉴 — 좌측 사이드바 [추가]와 대시보드 홈 [+ NEW]가 같은 목록을
 * 쓰도록 항목/라벨/아이콘을 한 곳에서 정의한다. 아이콘은 대시보드 탭 아이콘과 일치.
 * 새 생성 항목이 늘면 여기만 고치면 두 화면에 동시에 반영된다.
 */
export function populateCreateMenu(
  plugin: StellaEnginePlugin,
  menu: Menu
): Menu {
  menu.addItem((i) =>
    i
      .setTitle("시나리오")
      .setIcon("scroll-text")
      .onClick(() => promptNewScenario(plugin))
  );
  menu.addItem((i) =>
    i
      .setTitle("그룹")
      .setIcon("users")
      .onClick(() => void openGroupCreator(plugin))
  );
  menu.addItem((i) =>
    i
      .setTitle("페르소나")
      .setIcon("user")
      .onClick(() => promptNewUser(plugin))
  );
  menu.addItem((i) =>
    i
      .setTitle("로어북")
      .setIcon("book-open")
      .onClick(() => promptNewLorebook(plugin))
  );
  menu.addItem((i) =>
    i
      .setTitle("프롬프트 세트")
      .setIcon("list-tree")
      .onClick(() => void createPromptSet(plugin))
  );
  return menu;
}

/**
 * 프롬프트 세트 생성 — 이름은 묻지 않고 기본 이름으로 만든 뒤 편집기를 연다
 * (다른 생성 항목과 달리 세트는 편집기에서 이름을 바꾸는 흐름). 사이드바/대시보드 공유.
 */
export async function createPromptSet(
  plugin: StellaEnginePlugin
): Promise<void> {
  try {
    const init = buildDefaultPromptPreset(NEW_PRESET_BASE_NAME);
    const result = await plugin.store.createPromptPreset(
      NEW_PRESET_BASE_NAME,
      init
    );
    await plugin.openStellaEditor("prompt", result.presetFile);
    new Notice(`프롬프트 세트 생성: ${NEW_PRESET_BASE_NAME}`);
  } catch (err) {
    new Notice(
      `세트 생성 실패: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export function promptNewScenario(plugin: StellaEnginePlugin): void {
  new PromptModal(plugin.app, "새 시나리오", "시나리오 이름", "새 시나리오", (name) => {
    if (name == null || !name.trim()) return;
    void (async () => {
      try {
        const result = await plugin.store.createScenario(name.trim());
        await plugin.openStellaEditor("scenario", result.scenarioFile);
        new Notice(`시나리오 생성: ${name.trim()}`);
      } catch (err) {
        new Notice(
          `시나리오 생성 실패: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    })();
  }).open();
}

export function promptNewUser(
  plugin: StellaEnginePlugin,
  onCreated?: () => void | Promise<void>
): void {
  new PromptModal(plugin.app, "새 페르소나", "페르소나 이름", "User", (name) => {
    if (name == null || !name.trim()) return;
    void (async () => {
      try {
        const result = await plugin.store.createUserProfile(name.trim());
        await plugin.openStellaEditor("user", result.userFile);
        new Notice(`페르소나 생성: ${name.trim()}`);
        await onCreated?.();
      } catch (err) {
        new Notice(
          `페르소나 생성 실패: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    })();
  }).open();
}

export function promptNewLorebook(plugin: StellaEnginePlugin): void {
  new PromptModal(plugin.app, "새 로어북", "로어북 이름", "새 로어북", (name) => {
    if (name == null || !name.trim()) return;
    void (async () => {
      try {
        const result = await plugin.store.createLorebook(name.trim());
        new Notice(`로어북 생성: ${name.trim()}`);
        // 자동으로 편집기 열기 — 빈 책 만든 직후 사용자가 바로 채울 수 있게.
        await plugin.openStellaEditor("lorebook", result.lorebookFile);
      } catch (err) {
        new Notice(
          `로어북 생성 실패: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    })();
  }).open();
}

// ─── 이름 변경 ────────────────────────────────────────

export function promptRenameSession(
  plugin: StellaEnginePlugin,
  s: SessionListItem,
  onRenamed?: (oldFile: string, newFile: string) => void | Promise<void>
): void {
  new PromptModal(
    plugin.app,
    "세션 제목 변경",
    "세션 제목",
    s.session.meta.name || s.folderName,
    (value) => {
      const name = value?.trim();
      if (!name) return;
      if (name === s.session.meta.name && s.folderName === name) return;
      void (async () => {
        try {
          const result = await plugin.renameSession(s.sessionFile, name);
          await onRenamed?.(result.oldSessionFile, result.newSessionFile);
          new Notice(`세션 제목 변경: ${name}`);
        } catch (err) {
          new Notice(
            `세션 제목 변경 실패: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      })();
    }
  ).open();
}

// ─── 삭제 (확인 다이얼로그 포함) ──────────────────────

export function confirmDeleteScenario(
  plugin: StellaEnginePlugin,
  item: ScenarioListItem
): void {
  new ConfirmModal(
    plugin.app,
    "시나리오 삭제",
    `"${item.scenario.data.name || item.folderName}" 폴더를 휴지통으로 옮깁니다. 계속할까요?`,
    "삭제",
    (confirmed) => {
      if (!confirmed) return;
      void (async () => {
        try {
          await plugin.store.deleteScenario(item.folder);
          new Notice(`삭제됨: ${item.folder} · 휴지통에서 복구할 수 있어요`);
        } catch (err) {
          new Notice(
            `삭제 실패: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      })();
    }
  ).open();
}

export function confirmDeleteSession(
  plugin: StellaEnginePlugin,
  s: SessionListItem
): void {
  new ConfirmModal(
    plugin.app,
    "세션 삭제",
    `"${s.session.meta.name || s.folderName}" 세션을 휴지통으로 옮깁니다. 계속할까요?`,
    "삭제",
    (confirmed) => {
      if (!confirmed) return;
      void (async () => {
        try {
          await plugin.store.deleteSession(s.folder);
          new Notice(`삭제됨: ${s.folder} · 휴지통에서 복구할 수 있어요`);
          await askDeleteSessionAutoLorebook(plugin, s);
        } catch (err) {
          new Notice(
            `삭제 실패: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      })();
    }
  ).open();
}

/**
 * 세션 삭제 후 딸린 자동 생성 북(세션 기억) 처리 확인.
 * "아니오"여도 영구 잔류가 아니다 — 그 책은 고아가 되어 로어북 탭의 일괄 정리 대상이 된다.
 * 보관(meta.keep) 표시된 책은 묻지 않는다.
 */
async function askDeleteSessionAutoLorebook(
  plugin: StellaEnginePlugin,
  s: SessionListItem
): Promise<void> {
  const bookId = s.session.meta.autoLorebookId;
  if (!bookId) return;
  const item = await plugin.store.getLorebookById(bookId).catch(() => null);
  if (!item || item.lorebook.meta.keep === true) return;
  new ConfirmModal(
    plugin.app,
    "딸린 로어북 삭제",
    `이 세션이 자동으로 만든 로어북 "${item.lorebook.meta.name || item.folderName}"(${item.lorebook.entries.length} 항목)이 남았습니다. 함께 삭제할까요? 남겨두면 로어북 탭의 "고아" 구역에서 언제든 정리할 수 있습니다.`,
    "함께 삭제",
    (confirmed) => {
      if (!confirmed) return;
      void (async () => {
        try {
          await plugin.store.deleteLorebook(item.folder.path);
          new Notice(`로어북도 삭제됨 · 휴지통에서 복구할 수 있어요`);
        } catch (err) {
          new Notice(
            `로어북 삭제 실패: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      })();
    }
  ).open();
}

export function confirmDeleteUser(
  plugin: StellaEnginePlugin,
  item: UserListItem
): void {
  new ConfirmModal(
    plugin.app,
    "페르소나 삭제",
    `"${item.profile.name}" 페르소나를 휴지통으로 옮깁니다. 계속할까요?`,
    "삭제",
    (confirmed) => {
      if (!confirmed) return;
      void (async () => {
        try {
          await plugin.store.deleteUserProfile(item.userFile);
          new Notice(`삭제됨: ${item.profile.name} · 휴지통에서 복구할 수 있어요`);
        } catch (err) {
          new Notice(
            `삭제 실패: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      })();
    }
  ).open();
}

export function confirmDeleteLorebook(
  plugin: StellaEnginePlugin,
  item: LorebookListItem
): void {
  void (async () => {
    const links = await collectLorebookLinks(
      plugin.store,
      item.lorebook.meta.id
    ).catch((): Awaited<ReturnType<typeof collectLorebookLinks>> => []);
    const used = describeLinkCounts(links);
    openLorebookDeleteConfirm(plugin, item, used);
  })();
}

/** 삭제 확인 — 사용처가 있으면 어디서 쓰는지 개수를 함께 보여준다. */
function openLorebookDeleteConfirm(
  plugin: StellaEnginePlugin,
  item: LorebookListItem,
  used: string
): void {
  const usage = used
    ? `이 책은 현재 ${used}에서 사용 중입니다 — 삭제하면 그 연결이 끊깁니다. `
    : "이 책을 사용하는 시나리오/세션은 없습니다. ";
  new ConfirmModal(
    plugin.app,
    "로어북 삭제",
    `"${item.lorebook.meta.name || item.folderName}" 폴더를 휴지통으로 옮깁니다. ${usage}계속할까요?`,
    "삭제",
    (confirmed) => {
      if (!confirmed) return;
      void (async () => {
        try {
          await plugin.store.deleteLorebook(item.folder.path);
          new Notice(`삭제됨: ${item.folder.path} · 휴지통에서 복구할 수 있어요`);
        } catch (err) {
          new Notice(
            `삭제 실패: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      })();
    }
  ).open();
}

// ─── 임포트 ───────────────────────────────────────────

/** 파일 선택창을 띄워 임포트하고 결과 Notice + 시나리오면 에디터 자동 열기. */
export function runImportPicker(plugin: StellaEnginePlugin): void {
  const input = document.createElement("input");
  input.type = "file";
  // 모바일 파일 선택창은 커스텀 확장자(.jsonl/.lorebook/.scenario/.story/.charx)를
  // 알려진 MIME 로 매핑하지 못해 목록에서 숨긴다. 선택 후 내용으로 형식을 판별하므로
  // 모바일에서는 필터를 풀어 모든 파일이 보이게 둔다.
  if (!Platform.isMobile) {
    input.accept = ".json,.jsonl,.lorebook,.scenario,.story,.png,.apng,.charx";
  }
  input.style.display = "none";

  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // 실리태번 채팅(.jsonl) — 시나리오/세션 임포트와 경로가 다르다(세션만 생성, 카드 없음).
      if (file.name.toLowerCase().endsWith(".jsonl")) {
        const text = new TextDecoder("utf-8").decode(bytes);
        if (!isSillyTavernChat(text)) {
          new Notice("실리태번 채팅(.jsonl) 형식이 아닙니다.");
          return;
        }
        await openStChatImport(plugin, text);
        return;
      }
      const result = await plugin.store.importFile(bytes, file.name);
      // 정규식은 vault 파일이 아니라 설정이라 디스패처가 기록하지 못한다 — 여기서
      // 전역 목록에 얹는다(특정 시나리오/후가공 목록으로는 정규식 패널에서 가져오기).
      if (result.kind === "regex") {
        await plugin.savePluginData({
          regexScripts: [...(plugin.data.regexScripts ?? []), result.script],
        });
      }
      reportImportResult(plugin, file.name, result);
      // 시나리오 임포트는 후속 열기까지 처리 (진행분이 있으면 세션으로 바로 돌입).
      if (result.kind === "scenario" && result.write.ok) {
        await openImportedScenario(plugin, result.write.scenarioFile, result.story);
      }
      // store 가 vault 이벤트 받아 자동 갱신함.
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`임포트 실패: ${msg}`);
      console.error("[GGAI Stella] import failed:", err);
    }
  });

  document.body.appendChild(input);
  input.click();
}

/**
 * 임포트된 시나리오의 후속 열기.
 *  - NAI .story 임포트면 출처(ai/user) 보존 씨드 + 메모리/작가노트 내용으로
 *    세션을 바로 만들어 연다 (크기 무관 — 스토리 파일 = 진행 기록이므로).
 *  - 진행분(큰 first_mes)이 있으면 그 진행을 이어받는 세션을 바로 만들어 열어
 *    사용자가 NAI 등에서 하던 이야기를 곧장 이어쓰게 한다.
 *  - 진행분이 없으면(짧은 도입부/캐릭터 카드) 기존대로 시나리오 에디터를 연다.
 */
async function openImportedScenario(
  plugin: StellaEnginePlugin,
  scenarioFile: string,
  story?: NaiStoryProgress
): Promise<void> {
  let item: ScenarioListItem | undefined;
  try {
    const scenarios = await plugin.store.getScenarios();
    item = scenarios.find((s) => s.scenarioFile === scenarioFile);
  } catch {
    item = undefined;
  }

  if (item && story) {
    await createAndOpenSession(plugin, item, {
      seed: story.seed,
      memory: story.memory,
      authorNote: story.authorNote,
    });
    return;
  }

  const firstMes = item?.scenario.data?.first_mes ?? "";
  if (item && firstMes.length > SESSION_SEED_SPLIT_MIN) {
    await createAndOpenSession(plugin, item);
    return;
  }

  await plugin.openStellaEditor("scenario", scenarioFile);
}

// ─── 실리태번 채팅(.jsonl) 임포트 ───────────────────────

/** 채팅을 파싱하고 등록 창(모드/시나리오 선택)을 띄운다. */
async function openStChatImport(
  plugin: StellaEnginePlugin,
  text: string
): Promise<void> {
  const parsed = parseSillyTavernChat(text);
  if (parsed.messages.length === 0) {
    new Notice("가져올 메시지가 없습니다.");
    return;
  }
  const scenarios = await plugin.store.getScenarios();
  new StChatImportModal(plugin.app, parsed, scenarios, (choice) => {
    if (!choice) return;
    void performStChatImport(plugin, parsed, choice);
  }).open();
}

/** 선택된 모드/시나리오로 세션(+번역)을 만들어 연다. */
async function performStChatImport(
  plugin: StellaEnginePlugin,
  parsed: ParsedStChat,
  choice: StChatImportChoice
): Promise<void> {
  try {
    // 1) 붙일 시나리오 결정 (없으면 캐릭터명으로 새로 만든다).
    let scenarioFile = choice.scenarioFile;
    let scenarioFolder: string;
    if (!scenarioFile) {
      const created = await plugin.store.createScenario(
        parsed.characterName || "가져온 채팅"
      );
      scenarioFile = created.scenarioFile;
      scenarioFolder = created.folder;
    } else {
      scenarioFolder = scenarioFile.replace(/\/scenario\.json$/, "");
    }

    const scenarioId = await plugin.store.ensureScenarioId(scenarioFile);
    if (!scenarioId) {
      new Notice("시나리오 ID 를 결정할 수 없습니다.");
      return;
    }

    // 2) 대화 트리를 먼저 다 만들어 **세션 생성 첫 쓰기에 통째로** 심는다.
    //    만들고 나서 두 번째 저장으로 채우면, 그 사이 어디서든 실패했을 때 대화가
    //    하나도 없는 빈 세션만 디스크에 남는다(임포트한 세션이 텅 비던 원인).
    const now = Date.now();
    const built = buildChatImportSession(parsed, choice.mode, now);
    const scenarios = await plugin.store.getScenarios();
    const item = scenarios.find((s) => s.scenarioFile === scenarioFile);
    const name = item ? defaultSessionName(item) : parsed.characterName || "채팅";
    const persona = await plugin.resolveActiveUserProfile();

    const result = await plugin.store.createSession(
      scenarioFolder,
      scenarioId,
      name,
      "",
      plugin.data.current,
      choice.mode,
      { ...built, personaFile: persona.userFile, personaIds: [persona.profile.id] }
    );
    // ST 에서 숨겼던 메시지는 화면에 남기고 전송본에서만 뺀다(ST /hide 와 같은 의미).
    for (const nodeId of built.hiddenNodeIds) {
      await plugin.store.patchSessionNodeMeta(result.sessionFile, nodeId, { hidden: true });
    }

    await openSessionByPath(plugin, result.sessionFile);
    new Notice(
      `채팅 가져오기 완료: 메시지 ${parsed.messages.length}개 (${
        choice.mode === "chat" ? "채팅" : "소설"
      })`
    );
  } catch (err) {
    new Notice(
      `채팅 가져오기 실패: ${err instanceof Error ? err.message : String(err)}`
    );
    console.error("[GGAI Stella] st chat import failed:", err);
  }
}

function reportImportResult(
  plugin: StellaEnginePlugin,
  filename: string,
  result: ImportResult
): void {
  if (result.kind === "error") {
    new Notice(`임포트 실패 (${filename}): ${result.error}`);
    return;
  }
  if (result.kind === "lorebook") {
    const w = result.write;
    if (w.ok) {
      new Notice(`로어북 임포트: ${w.folder}`);
    } else {
      new Notice(`로어북 임포트 중단 (${filename}): ${w.reason}`);
    }
    return;
  }
  if (result.kind === "scenario") {
    const w = result.write;
    const loreTxt = w.lorebook
      ? w.lorebook.ok
        ? " + 로어북"
        : " (로어북 중단)"
      : "";
    new Notice(
      w.ok
        ? `시나리오 임포트: ${w.folder}${loreTxt}`
        : `시나리오 일부 실패: ${w.folder}${loreTxt}`
    );
    return;
  }
  if (result.kind === "prompt") {
    const w = result.write;
    if (w.ok) {
      new Notice(`프롬프트 세트 임포트: ${w.file.split("/").pop()}`);
    } else {
      new Notice(`프롬프트 임포트 중단 (${filename}): ${w.reason}`);
    }
    return;
  }
  if (result.kind === "quick-reply") {
    new Notice(`빠른 답장 임포트: ${result.name}`);
    return;
  }
  if (result.kind === "regex") {
    new Notice(
      `정규식 임포트: ${result.script.scriptName} · 확장 탭 → 정규식 치환 (모든 세션 공통)`
    );
    return;
  }
  if (result.kind === "user") {
    const w = result.write;
    if (w.created.length === 0 && w.skipped.length === 0) {
      new Notice("페르소나 백업에 가져올 페르소나가 없습니다.");
      return;
    }
    const parts: string[] = [];
    if (w.created.length > 0) {
      parts.push(`페르소나 ${w.created.length}개 임포트: ${w.created.map((c) => c.name).join(", ")}`);
    }
    if (w.skipped.length > 0) {
      parts.push(`${w.skipped.length}개 건너뜀(이름 겹침): ${w.skipped.map((s) => s.name).join(", ")}`);
    }
    new Notice(parts.join(" · "));
  }
}

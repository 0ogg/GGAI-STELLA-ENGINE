import {
  CCv3Lorebook,
  ImportedScenario,
  StellaScenario,
} from "../types/scenario";
import type { StellaLorebook } from "../types/lorebook";
import { uuidv4 } from "../util/uuid";
import { normalizeLineEndings } from "../util/line-endings";
import { parseSillyTavernWorldInfo } from "./parse-sillytavern";

/**
 * 캐릭터카드 JSON (V3 / V2 / V1) → 통합 시나리오.
 *
 * V2/V1 은 V3 형태로 마이그레이션해 저장한다:
 *  - spec: 'chara_card_v3', spec_version: '3.0' 강제
 *  - group_only_greetings 없으면 [] 로 보강
 *  - 알 수 없는 필드는 extensions/그대로 보존
 *
 * character_book 이 있으면 통합 로어북으로도 변환해 같이 반환.
 */
export function parseCharacterCard(data: any): ImportedScenario {
  const spec = data?.spec;
  let src: any;
  if (spec === "chara_card_v3" || spec === "chara_card_v2") {
    src = data.data ?? {};
  } else {
    // V1: 탑레벨 필드를 그대로 사용
    src = data ?? {};
  }

  const now = Math.floor(Date.now() / 1000);

  const scenario: StellaScenario = {
    spec: "chara_card_v3",
    spec_version: "3.0",
    data: {
      name: str(src.name),
      description: text(src.description),
      tags: arr(src.tags).map(String),
      creator: str(src.creator),
      character_version: str(src.character_version) || "1.0",
      mes_example: text(src.mes_example),
      extensions: {
        ...(isObj(src.extensions) ? src.extensions : {}),
        stella: {
          id: uuidv4(),
          favorite: false,
          lastPlayedAt: 0,
          playCount: 0,
          thumbnail: null,
        },
      },
      system_prompt: text(src.system_prompt),
      post_history_instructions: text(src.post_history_instructions),
      first_mes: text(src.first_mes),
      alternate_greetings: arr(src.alternate_greetings).map((v) => text(String(v))),
      personality: text(src.personality),
      scenario: text(src.scenario),

      creator_notes: text(src.creator_notes),
      character_book: isObj(src.character_book) ? (src.character_book as CCv3Lorebook) : undefined,
      assets: Array.isArray(src.assets) ? src.assets : undefined,
      nickname: typeof src.nickname === "string" ? src.nickname : undefined,
      creator_notes_multilingual: isObj(src.creator_notes_multilingual)
        ? src.creator_notes_multilingual
        : undefined,
      source: Array.isArray(src.source) ? src.source.map(String) : undefined,
      group_only_greetings: arr(src.group_only_greetings).map((v) => text(String(v))),
      creation_date:
        typeof src.creation_date === "number" ? src.creation_date : now,
      modification_date: now,
    },
  };

  const lorebook = scenario.data.character_book
    ? ccv3BookToUnified(scenario.data.character_book, scenario.data.name)
    : undefined;

  return { scenario, lorebook };
}

/**
 * CCv3 character_book → 통합 로어북.
 *
 * ST 의 convertCharacterBook(world-info.js) 과 같은 대응으로 먼저 월드인포 항목을 만들고,
 * 월드인포 가져오기(parseSillyTavernWorldInfo)를 그대로 태운다. 카드 경로가 따로 필드를
 * 고르면 깊이·확률·재귀·그룹·스티키·아울렛 같은 extensions 설정이 빠진다.
 */
function ccv3BookToUnified(book: CCv3Lorebook, fallbackName: string): StellaLorebook {
  const worldEntries: Record<string, Record<string, unknown>> = {};
  const sources = book.entries ?? [];
  sources.forEach((e, index) => {
    const x = (e.extensions ?? {}) as Record<string, any>;
    const id = e.id != null ? String(e.id) : String(index);
    worldEntries[id] = {
      key: Array.isArray(e.keys) ? e.keys : [],
      keysecondary: Array.isArray(e.secondary_keys) ? e.secondary_keys : [],
      comment: e.comment || e.name || "",
      content: normalizeLineEndings(e.content ?? ""),
      constant: e.constant || false,
      selective: e.selective || false,
      order: typeof e.insertion_order === "number" ? e.insertion_order
        : typeof e.priority === "number" ? e.priority : undefined,
      position: x.position ?? (e.position === "before_char" ? 0 : 1),
      excludeRecursion: x.exclude_recursion ?? false,
      preventRecursion: x.prevent_recursion ?? false,
      delayUntilRecursion: x.delay_until_recursion ?? false,
      disable: e.enabled === false,
      addMemo: !!(e.comment || e.name),
      probability: x.probability ?? 100,
      depth: x.depth,
      selectiveLogic: x.selectiveLogic ?? 0,
      outletName: x.outlet_name ?? "",
      group: x.group ?? "",
      groupWeight: x.group_weight,
      scanDepth: x.scan_depth ?? null,
      caseSensitive: x.case_sensitive ?? (typeof e.case_sensitive === "boolean" ? e.case_sensitive : null),
      matchWholeWords: x.match_whole_words ?? null,
      role: x.role ?? 0,
      sticky: x.sticky ?? undefined,
      cooldown: x.cooldown ?? undefined,
      delay: x.delay ?? undefined,
    };
  });
  const parsed = parseSillyTavernWorldInfo({ entries: worldEntries }, book.name ?? fallbackName);
  // 카드 스펙의 use_regex(슬래시 없는 패턴)는 ST 월드인포에 없는 필드라 따로 옮긴다.
  // 객체 키 순서는 숫자 키가 정렬되므로 배열 순번이 아니라 id 로 원본 항목을 찾는다.
  const useRegexById = new Map(sources.map((e, index) => [e.id != null ? String(e.id) : String(index), !!e.use_regex]));
  const entries = parsed.entries.map((entry) => ({
    ...entry,
    _source: "charactercard" as const,
    useRegex: useRegexById.get(entry.uid) ?? false,
  }));

  return {
    meta: {
      id: uuidv4(),
      name: book.name ?? fallbackName,
      description: book.description ?? "",
      thumbnail: null,
      scanDepth: typeof book.scan_depth === "number" ? book.scan_depth : null,
      tokenBudget: typeof book.token_budget === "number" ? book.token_budget : null,
      recursiveScanning: !!book.recursive_scanning,
      _source: "charactercard",
    },
    entries,
  };
}

// --- helpers ---

function str(v: any): string {
  return typeof v === "string" ? v : "";
}
/**
 * 카드 본문 필드 — Windows 카드의 `\r\n` 을 `\n` 으로 통일해 저장한다. 그대로 두면
 * 첫 메시지가 세션 본문이 되면서 `\r` 이 전송본·AI 응답으로 번진다(line-endings.ts).
 */
function text(v: any): string {
  return normalizeLineEndings(str(v));
}
function arr(v: any): any[] {
  return Array.isArray(v) ? v : [];
}
function isObj(v: any): v is Record<string, any> {
  return v != null && typeof v === "object" && !Array.isArray(v);
}

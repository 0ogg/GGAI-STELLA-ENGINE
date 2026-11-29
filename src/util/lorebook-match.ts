/**
 * 로어북 키워드 매칭.
 *
 * - constant=true 항목은 무조건 포함.
 * - 일반 항목은 최근 N 메시지(scanDepth) + 활성 본문에서 keys 매칭.
 * - selective / probability / recursion 은 이 단계에서 stub — 필드는 보존.
 */

import type { StellaLorebook, StellaLorebookEntry } from "../types/lorebook";

export interface LorebookMatchContext {
  /** 세션 최근 N 메시지 텍스트. 끝이 가장 최신. */
  recentMessages: string[];
  /** 깊이와 무관하게 늘 검색에 넣는 글 (QR /inject scan=true 등). */
  alwaysScanTexts?: string[];
  /** 현재 편집 중인 본문 (마지막 메시지와 중복될 수 있지만 포함). */
  activeText?: string;
  /** 엔트리의 scanDepth 가 null 일 때 쓸 기본값. */
  defaultScanDepth?: number;
  /** 현재 턴 번호. delay 계산에 사용한다. */
  turnNumber?: number;
  /** 엔트리별 sticky/cooldown 상태. 호출 후 in-place 로 갱신된다. */
  timingStates?: Map<string, EntryTimingState>;
  /** false 면 키워드 매칭을 끈다 — constant/sticky/강제 활성만 들어간다. 생략 시 true. */
  keywordMatching?: boolean;
  /** AI 선별 등으로 강제 활성화할 엔트리 키(`${lorebookId}:${uid}`). 키워드 없이 활성. */
  forcedEntryKeys?: Set<string>;
}

/**
 * 로어북 항목의 시간 효과 기록 (ST timedWorldInfo 와 같은 의미).
 * 켜진 시점의 메시지 수(`lastActivatedAt`)와 그때의 유지·대기 길이를 담는다. 남은 턴은 저장된 값을
 * 깎아서가 아니라 **지금 메시지 수 − 켜진 시점**으로 계산한다 — 재생성처럼 메시지 수가 그대로인
 * 생성이 턴을 소모하지 않는다. 필드 이름은 저장 형식 호환을 위해 그대로 둔다.
 */
export interface EntryTimingState {
  /** 켜진 시점의 메시지 수. */
  lastActivatedAt: number;
  /** 켜진 시점부터의 유지(sticky) 길이. */
  stickyRemaining: number;
  /** 대기(cooldown) 길이 — 유지가 있으면 유지가 끝난 뒤부터 센다. */
  cooldownRemaining: number;
}

/** 이 시점(메시지 수)에 유지·대기 중인가. 대화가 켜진 시점보다 진행되지 않았으면 둘 다 아니다. */
function timingWindow(state: EntryTimingState, turn: number): { sticky: boolean; cooldown: boolean; over: boolean } {
  const start = state.lastActivatedAt;
  const stickyEnd = start + state.stickyRemaining;
  const cooldownStart = state.stickyRemaining > 0 ? stickyEnd : start;
  const cooldownEnd = cooldownStart + state.cooldownRemaining;
  if (turn <= start) return { sticky: false, cooldown: false, over: true };
  return {
    sticky: state.stickyRemaining > 0 && turn < stickyEnd,
    cooldown: state.cooldownRemaining > 0 && turn >= cooldownStart && turn < cooldownEnd,
    over: turn >= Math.max(stickyEnd, cooldownEnd),
  };
}

export interface MatchedLorebookEntry {
  entry: StellaLorebookEntry;
  bookName: string;
}

type InternalMatch = MatchedLorebookEntry & {
  entryKey: string;
  isSticky: boolean;
};

export function matchLorebookEntries(
  books: StellaLorebook[],
  ctx: LorebookMatchContext
): MatchedLorebookEntry[] {
  const defaultDepth = ctx.defaultScanDepth ?? 4;
  const turnNumber = ctx.turnNumber ?? ctx.recentMessages.length;
  const keywordOn = ctx.keywordMatching !== false;
  const matched: InternalMatch[] = [];
  const matchedIds = new Set<string>();
  let recursiveText = "";

  for (let pass = 0; pass < 3; pass++) {
    const passMatched: InternalMatch[] = [];
    const recursiveParts: string[] = [];

    for (const book of books) {
      const bookDefaultDepth = book.meta.scanDepth ?? defaultDepth;

      for (const entry of book.entries) {
        const entryKey = `${book.meta.id}:${entry.uid}`;
        if (!entry.enabled || matchedIds.has(entryKey)) continue;
        if (pass === 0 && entry.delayUntilRecursion) continue;
        if (pass > 0 && entry.preventRecursion) continue;

        const timing = passesTimingGate(entry, entryKey, turnNumber, ctx.timingStates);
        if (!timing.pass) continue;

        const depth = entry.scanDepth ?? bookDefaultDepth;
        const haystack = buildHaystack(ctx, depth, recursiveText);
        // AI 선별 등으로 강제 활성화된 엔트리 — 확률/키워드 게이트 없이 포함.
        const forced = ctx.forcedEntryKeys?.has(entryKey) === true;
        if (!timing.isSticky && !forced && !passesProbability(entry, haystack)) continue;

        if (
          timing.isSticky ||
          entry.constant ||
          forced ||
          (keywordOn && haystackMatchesEntry(entry, haystack))
        ) {
          matchedIds.add(entryKey);
          passMatched.push({
            entry,
            bookName: book.meta.name,
            entryKey,
            isSticky: timing.isSticky,
          });
          if (book.meta.recursiveScanning && !entry.excludeRecursion && entry.content.trim()) {
            recursiveParts.push(entry.content);
          }
        }
      }
    }

    if (passMatched.length === 0) break;
    matched.push(...passMatched);

    const newlyRecursive = recursiveParts.join("\n");
    if (!newlyRecursive.trim()) break;
    recursiveText = recursiveText ? `${recursiveText}\n${newlyRecursive}` : newlyRecursive;
  }

  const selected = applyGroupSelection(matched);
  updateTimingStates(ctx.timingStates, selected, turnNumber);
  return selected.map(({ entry, bookName }) => ({ entry, bookName }));
}

function applyGroupSelection(
  matched: InternalMatch[]
): InternalMatch[] {
  const groups = new Map<string, InternalMatch[]>();
  const ungrouped: InternalMatch[] = [];

  for (const item of matched) {
    const group = item.entry.group.trim();
    if (!group) {
      ungrouped.push(item);
      continue;
    }
    const members = groups.get(group) ?? [];
    members.push(item);
    groups.set(group, members);
  }

  const selected = [...ungrouped];
  for (const members of groups.values()) {
    members.sort(
      (a, b) =>
        b.entry.groupWeight - a.entry.groupWeight ||
        b.entry.order - a.entry.order
    );
    selected.push(members[0]);
  }
  return selected;
}

function passesTimingGate(
  entry: StellaLorebookEntry,
  entryKey: string,
  turnNumber: number,
  states?: Map<string, EntryTimingState>
): { pass: boolean; isSticky: boolean } {
  if ((entry.delay ?? 0) > 0 && turnNumber < (entry.delay ?? 0)) {
    return { pass: false, isSticky: false };
  }

  const state = states?.get(entryKey);
  const window = state ? timingWindow(state, turnNumber) : null;
  if (window?.sticky) return { pass: true, isSticky: true };
  if (window?.cooldown) return { pass: false, isSticky: false };
  return { pass: true, isSticky: false };
}

function updateTimingStates(
  states: Map<string, EntryTimingState> | undefined,
  activated: InternalMatch[],
  turnNumber: number
): void {
  if (!states) return;

  // 기간이 지났거나, 대화가 켜진 시점보다 진행되지 않은(재생성·되돌아간 분기) 기록은 지운다
  // — ST timedWorldInfo 의 'chat not advanced'·'interval passed' 정리와 같다.
  for (const [key, state] of states) {
    if (timingWindow(state, turnNumber).over) states.delete(key);
  }

  for (const item of activated) {
    if (item.isSticky) continue;
    const stickyRemaining = Math.max(0, item.entry.sticky ?? 0);
    const cooldownRemaining = Math.max(0, item.entry.cooldown ?? 0);
    if (stickyRemaining === 0 && cooldownRemaining === 0) continue;
    states.set(item.entryKey, {
      lastActivatedAt: turnNumber,
      stickyRemaining,
      cooldownRemaining,
    });
  }
}

function buildHaystack(
  ctx: LorebookMatchContext,
  depth: number,
  recursiveText: string
): string {
  const scanned = ctx.recentMessages.slice(-depth);
  if (ctx.activeText && scanned[scanned.length - 1] !== ctx.activeText) {
    scanned.push(ctx.activeText);
  }
  if (recursiveText.trim()) scanned.push(recursiveText);
  for (const extra of ctx.alwaysScanTexts ?? []) if (extra.trim()) scanned.push(extra);
  return scanned.join("\n");
}

function passesProbability(entry: StellaLorebookEntry, haystack: string): boolean {
  if (entry.probability <= 0) return false;
  if (entry.probability >= 100) return true;
  return stablePercent(`${entry.uid}\n${haystack}`) < entry.probability;
}

function stablePercent(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100;
}

function haystackMatchesEntry(
  entry: StellaLorebookEntry,
  haystack: string
): boolean {
  if (entry.keys.length === 0) return false;

  const primaryHit = entry.keys.some((k) => testKey(k, haystack, entry));
  if (!primaryHit) return false;

  if (entry.selective && entry.secondaryKeys.length > 0) {
    // ST world_info_logic 와 같은 네 가지 판정 (world-info.js matchSecondaryKeys).
    const hits = entry.secondaryKeys.map((k) => testKey(k, haystack, entry));
    const any = hits.some(Boolean);
    const all = hits.every(Boolean);
    switch (entry.selectiveLogic) {
      case 1: return !all; // NOT ALL
      case 2: return !any; // NOT ANY
      case 3: return all;  // AND ALL
      default: return any; // AND ANY
    }
  }

  return true;
}

/**
 * ST parseRegexFromString 과 같은 규칙: '/패턴/플래그' 모양이면 정규식, 아니면 null.
 * 구분자 슬래시가 이스케이프되지 않았거나 문법이 틀리면 정규식으로 보지 않는다.
 */
export function parseStRegexKey(input: string): RegExp | null {
  const match = input.match(/^\/([\w\W]+?)\/([gimsuy]*)$/);
  if (!match) return null;
  let pattern = match[1];
  const flags = match[2];
  if (/(^|[^\\])\//.test(pattern)) return null;
  pattern = pattern.replace("\\/", "/");
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

function testKey(
  key: string,
  text: string,
  entry: StellaLorebookEntry
): boolean {
  // ST: '/패턴/플래그' 키워드는 다른 설정과 무관하게 정규식으로 판정한다.
  const stRegex = parseStRegexKey(key);
  if (stRegex) {
    stRegex.lastIndex = 0;
    return stRegex.test(text);
  }

  const caseSensitive = entry.caseSensitive ?? false;
  const wholeWords = entry.matchWholeWords ?? false;

  // Stella·캐릭터 카드의 use_regex 플래그 — 슬래시 없이 쓴 패턴.
  if (entry.useRegex) {
    try {
      return new RegExp(key, caseSensitive ? "" : "i").test(text);
    } catch {
      return false;
    }
  }

  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? key : key.toLowerCase();
  if (wholeWords) {
    // ST 와 같은 경계: 여러 단어면 포함 검사, 한 단어면 비단어 문자·양끝을 경계로 본다.
    // \b 는 한글 같은 비ASCII 글자 옆에서 경계를 못 찾아 한국어 키워드가 걸리지 않는다.
    if (needle.split(/\s+/).length > 1) return hay.includes(needle);
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|\\W)(${escaped})(?:$|\\W)`).test(hay);
  }
  return hay.includes(needle);
}

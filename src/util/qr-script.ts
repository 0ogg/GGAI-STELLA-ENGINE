/**
 * 빠른 답장(QR) 스크립트 파서 — 순수 함수, DOM/플러그인 의존 없음.
 *
 * 실물 QR 파일은 커맨드 나열이 아니라 작은 스크립트 언어를 쓴다(QR 스펙.md 실측):
 *
 *   /input 소재는? | /setvar key=소재 {{pipe}} ||
 *   /if left={{getvar::소재}} right="" rule=eq {: /echo 취소 | /abort :} ||
 *
 * 그래서 커맨드를 하나씩 늘리는 게 아니라 **문법이 먼저** 있어야 한다:
 *   - `|` 파이프 연결(앞 결과를 `{{pipe}}` 로 전달) / `||` 는 **맨 인자 자동 주입만** 끊는다
 *     (ST 원본: 값 자체는 남아서 손으로 적은 `{{pipe}}` 로 계속 읽힌다)
 *   - `{: ... :}` 클로저 블록 (조건문 몸통, 중첩 가능)
 *   - `key=value` 이름붙은 인자 (따옴표 또는 공백까지의 맨 토큰)
 *   - `\|` `\{` `\}` 이스케이프
 *
 * 매크로({{pipe}}/{{getvar::x}})는 여기서 풀지 않는다 — 실행 시점마다 값이 달라지므로
 * 실행기(`services/qr-runner.ts`)가 커맨드 단위로 치환한다. 파서는 원문을 그대로 넘긴다.
 */

/** 파이프라인의 커맨드 하나. */
export interface QrCommand {
  /** 슬래시를 뗀 소문자 이름. 커맨드가 아니면 "" (실행기가 건너뛴다). */
  name: string;
  /** 이름붙은 인자 — 값은 매크로 치환 전 원문(따옴표는 벗겨진 상태). */
  named: Record<string, string>;
  /** 이름붙은 인자와 클로저를 뺀 나머지 본문 (매크로 치환 전 원문). */
  body: string;
  /** 본문에 있던 `{: :}` 블록 안쪽 원문 — 등장 순서 그대로. */
  closures: string[];
  /** `||` 로 끝났다 = 다음 커맨드의 **맨 인자 자동 주입**만 끈다(값은 그대로 남는다). */
  breaksPipe: boolean;
  /** 파싱 전 원문 조각 — 오류 안내용. */
  raw: string;
}

/** 스크립트 전체 = 커맨드 파이프라인. */
export function parseQrScript(text: string): QrCommand[] {
  return splitPipeline(text).map((seg) => parseQrCommand(seg.raw, seg.breaksPipe));
}

/** `message` 가 커맨드 스크립트인가 — `/` 로 시작하면 커맨드(ST 규칙). */
export function isQrCommandScript(message: string): boolean {
  return message.trim().startsWith("/");
}

interface PipelineSegment {
  raw: string;
  breaksPipe: boolean;
}

/**
 * 최상위 `|` / `||` 로 자른다.
 * 클로저 `{: :}` 안, 매크로 `{{ }}` 안, 따옴표 안의 파이프는 자르지 않는다.
 */
function splitPipeline(text: string): PipelineSegment[] {
  const out: PipelineSegment[] = [];
  let buf = "";
  let closure = 0;
  let macro = 0;
  let quote = false;
  let i = 0;

  const push = (breaksPipe: boolean) => {
    if (buf.trim()) out.push({ raw: buf.trim(), breaksPipe });
    buf = "";
  };

  while (i < text.length) {
    const c = text[i];
    if (c === "\\" && i + 1 < text.length) {
      buf += c + text[i + 1];
      i += 2;
      continue;
    }
    if (c === '"') {
      quote = !quote;
      buf += c;
      i++;
      continue;
    }
    if (!quote) {
      if (c === "{" && text[i + 1] === ":") {
        closure++;
        buf += "{:";
        i += 2;
        continue;
      }
      if (c === ":" && text[i + 1] === "}" && closure > 0) {
        closure--;
        buf += ":}";
        i += 2;
        continue;
      }
      if (c === "{" && text[i + 1] === "{") {
        macro++;
        buf += "{{";
        i += 2;
        continue;
      }
      if (c === "}" && text[i + 1] === "}" && macro > 0) {
        macro--;
        buf += "}}";
        i += 2;
        continue;
      }
      if (c === "|" && closure === 0 && macro === 0) {
        const double = text[i + 1] === "|";
        push(double);
        i += double ? 2 : 1;
        continue;
      }
    }
    buf += c;
    i++;
  }
  push(false);
  return out;
}

const NAME_RE = /^\/([A-Za-z_][A-Za-z0-9_-]*\??|=|\$\$?)/;
const NAMED_ARG_RE = /^([A-Za-z_][A-Za-z0-9_-]*)=/;

/** 커맨드 조각 하나 파싱. */
export function parseQrCommand(raw: string, breaksPipe = false): QrCommand {
  const trimmed = raw.trim();
  const empty: QrCommand = {
    name: "",
    named: {},
    body: trimmed,
    closures: [],
    breaksPipe,
    raw: trimmed,
  };
  const nameMatch = NAME_RE.exec(trimmed);
  if (!nameMatch) return empty;

  let rest = trimmed.slice(nameMatch[0].length);
  const named: Record<string, string> = {};

  // 이름붙은 인자는 **앞쪽에 연속으로만** 온다 (ST 규칙). 본문 중간의 `a=b` 는 본문이다.
  for (;;) {
    const lead = rest.match(/^\s+/);
    if (!lead) break;
    const after = rest.slice(lead[0].length);
    const argMatch = NAMED_ARG_RE.exec(after);
    if (!argMatch) break;
    const valueStart = argMatch[0].length;
    const { value, end } = readArgValue(after, valueStart);
    named[argMatch[1]] = value;
    rest = after.slice(end);
  }

  const { body, closures } = extractClosures(rest);
  return {
    name: nameMatch[1].toLowerCase(),
    named,
    body: unescapeQr(body.trim()),
    closures,
    breaksPipe,
    raw: trimmed,
  };
}

/** 인자 값 하나 읽기 — `"따옴표"` 또는 공백까지의 맨 토큰(매크로 중괄호 존중). */
function readArgValue(text: string, from: number): { value: string; end: number } {
  let i = from;
  if (text[i] === '"') {
    i++;
    let value = "";
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\\" && i + 1 < text.length) {
        value += text[i] + text[i + 1];
        i += 2;
        continue;
      }
      value += text[i];
      i++;
    }
    return { value: unescapeQr(value), end: i < text.length ? i + 1 : i };
  }
  let macro = 0;
  // `labels=["학생 정보","자유게시판"]` 처럼 값이 배열이면 그 안의 공백은
  // 구분자가 아니다 — 대괄호/따옴표 안에서는 토큰을 끊지 않는다.
  let bracket = 0;
  let object = 0;
  let quote = false;
  let value = "";
  while (i < text.length) {
    const c = text[i];
    if (c === "\\" && i + 1 < text.length) {
      value += c + text[i + 1];
      i += 2;
      continue;
    }
    if (c === '"') {
      quote = !quote;
      value += c;
      i++;
      continue;
    }
    if (!quote) {
      if (c === "{" && text[i + 1] === "{") {
        macro++;
        value += "{{";
        i += 2;
        continue;
      }
      if (c === "}" && text[i + 1] === "}" && macro > 0) {
        macro--;
        value += "}}";
        i += 2;
        continue;
      }
      if (c === "[") bracket++;
      else if (c === "]" && bracket > 0) bracket--;
      if (c === "{") object++;
      else if (c === "}" && object > 0) object--;
    }
    if (macro === 0 && bracket === 0 && object === 0 && !quote && /\s/.test(c)) break;
    value += c;
    i++;
  }
  return { value: unescapeQr(value), end: i };
}

/** 첫 인자와 나머지 원문. 따옴표·JSON·매크로 안의 공백을 보존한다. */
export function splitQrFirstArgument(text: string): { first: string; rest: string } {
  const source = text.trimStart();
  const { value, end } = readArgValue(source, 0);
  return { first: value, rest: source.slice(end).trimStart() };
}

/** 본문에서 최상위 `{: :}` 블록을 떼어낸다 — 중첩은 안쪽 원문에 그대로 남긴다. */
function extractClosures(text: string): { body: string; closures: string[] } {
  const closures: string[] = [];
  let body = "";
  let i = 0;
  let quote = false;
  while (i < text.length) {
    if (text[i] === "\\" && i + 1 < text.length) {
      body += text[i] + text[i + 1];
      i += 2;
      continue;
    }
    if (text[i] === '"') quote = !quote;
    if (!quote && text[i] === "{" && text[i + 1] === ":") {
      let depth = 1;
      let j = i + 2;
      let inner = "";
      let innerQuote = false;
      while (j < text.length && depth > 0) {
        if (text[j] === "\\" && j + 1 < text.length) {
          inner += text[j] + text[j + 1]; j += 2; continue;
        }
        if (text[j] === '"') innerQuote = !innerQuote;
        if (!innerQuote && text[j] === "{" && text[j + 1] === ":") {
          depth++;
          inner += "{:";
          j += 2;
          continue;
        }
        if (!innerQuote && text[j] === ":" && text[j + 1] === "}") {
          depth--;
          if (depth === 0) {
            j += 2;
            break;
          }
          inner += ":}";
          j += 2;
          continue;
        }
        inner += text[j];
        j++;
      }
      if (depth !== 0) throw new Error("QR 클로저의 닫는 :}가 없습니다.");
      closures.push(inner.trim());
      i = j;
      continue;
    }
    body += text[i];
    i++;
  }
  return { body, closures };
}

/** 클로저 선두의 인자 선언만 분리한다. 내부 클로저는 원문으로 남긴다. */
export function parseQrClosure(text: string): { defaults: Record<string, string>; script: string } {
  let rest = text.trimStart();
  const defaults: Record<string, string> = Object.create(null);
  for (;;) {
    const match = NAMED_ARG_RE.exec(rest);
    if (!match) break;
    const { value, end } = readArgValue(rest, match[0].length);
    defaults[match[1]] = value;
    rest = rest.slice(end).trimStart();
  }
  return { defaults, script: rest };
}

/**
 * ST 이스케이프 해제 — **파싱 단계**용. 여기서 푸는 것은 `\|` 하나뿐이다.
 * `\{` `\}` 는 "매크로로 풀지 말고 글자 그대로"라는 뜻이라 파싱에서 풀면 안 된다 —
 * 파싱에서 풀어 버리면 뒤이은 매크로 치환이 `{{user}}` 를 진짜 이름으로 바꿔, 카드
 * 내보내기가 매크로 대신 페르소나 이름이 박힌 파일을 만든다. 브레이스 해제는
 * 매크로 치환을 **끝낸 뒤** `unescapeQrBraces` 가 맡는다.
 */
export function unescapeQr(text: string): string {
  return text.replace(/\\(\|)/g, "$1");
}

/** 매크로 치환을 끝낸 뒤 푸는 브레이스 이스케이프 — `\{` `\}`. */
export function unescapeQrBraces(text: string): string {
  return text.replace(/\\([{}])/g, "$1");
}

/**
 * 본문 앞뒤 따옴표 벗기기 — `/echo color=blue "작성 취소!"` 처럼 맨 인자가
 * 통째로 따옴표에 싸인 관례를 위한 것. 안쪽에 따옴표가 또 있으면 건드리지 않는다.
 */
export function unquoteQrBody(text: string): string {
  const t = text.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1);
  }
  return t;
}

/** `/if rule=` 비교 — ST 규칙. 아는 규칙이 아니면 null(실행기가 건너뛴다). */
export function compareQrRule(
  left: string,
  right: string,
  rule: string
): boolean | null {
  const l = left ?? "";
  const r = right ?? "";
  const ln = Number.parseFloat(l);
  const rn = Number.parseFloat(r);
  const bothNum = Number.isFinite(ln) && Number.isFinite(rn);
  switch ((rule || "eq").toLowerCase()) {
    case "eq":
      return bothNum ? ln === rn : l === r;
    case "neq":
      return bothNum ? ln !== rn : l !== r;
    case "lt":
      return bothNum ? ln < rn : l < r;
    case "gt":
      return bothNum ? ln > rn : l > r;
    case "lte":
      return bothNum ? ln <= rn : l <= r;
    case "gte":
      return bothNum ? ln >= rn : l >= r;
    case "in":
      return l.includes(r);
    case "nin":
      return !l.includes(r);
    case "not":
      return !isTruthyQr(l);
    default:
      return null;
  }
}

/** ST 진리값 — 빈 문자열/`0`/`false`/`null`/`undefined` 가 거짓. */
export function isTruthyQr(value: string): boolean {
  const v = (value ?? "").trim().toLowerCase();
  return v !== "" && v !== "0" && v !== "false" && v !== "null" && v !== "undefined";
}

/**
 * `/buttons labels=[...]` 의 labels 인자 파싱 — JSON 배열이 원칙이지만 실물 파일은
 * 작은따옴표·홑따옴표가 섞이므로 실패 시 손으로 쪼갠다. 빈 배열이면 커맨드를 건너뛴다.
 */
export function parseQrLabels(raw: string): string[] {
  const text = (raw ?? "").trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.map((v) => String(v).trim()).filter((v) => v.length > 0);
    }
  } catch {
    /* JSON 이 아니면 아래 수동 분해 */
  }
  return text
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((v) => v.trim().replace(/^["']|["']$/g, "").trim())
    .filter((v) => v.length > 0);
}

/** LALib makeRegex: 플래그를 추가하지 않는다. 잘못된 패턴은 실행 오류다. */
export function makeQrRegex(value: string): RegExp {
  return new RegExp(
    value.replace(/^\/(.+)\/([a-z]*)$/, "$1"),
    value.replace(/^\/(.+)\/([a-z]*)$/, "$2")
  );
}

/** LALib /re-exec: 캡처 번호·이름·위치·입력을 가진 JSON 객체(또는 배열). */
export function runQrRegex(
  find: string,
  input: string,
  first: boolean
): string {
  const re = makeQrRegex(find);
  const out: Record<string, string | number | undefined>[] = [];
  let previousIndex = -1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(input)) !== null && match.index !== previousIndex) {
    previousIndex = match.index;
    const item: Record<string, string | number | undefined> = {};
    match.forEach((value, index) => { item[index] = value; });
    for (const [key, value] of Object.entries(match.groups ?? {})) item[`:${key}`] = value;
    item.index = match.index;
    item.input = match.input;
    out.push(item);
  }
  return first ? (out.length ? JSON.stringify(out[0]) : "") : JSON.stringify(out);
}

export function runQrRegexTest(find: string, input: string): string {
  return JSON.stringify(makeQrRegex(find).test(input));
}

/** LALib /getat: JSON 객체·배열, 음수 인덱스와 중첩 경로를 처리한다. */
export function runQrGetAt(input: string, index: string): string {
  const parse = (value: any): any => {
    try { return JSON.parse(value); } catch { return value; }
  };
  let result = parse(input);
  if (result === null || typeof result !== "object") return "";
  const parsedIndex = parse(index);
  const path = Array.isArray(parsedIndex) ? parsedIndex : [parsedIndex];
  for (const key of path) {
    if (result === undefined) break;
    result = parse(Array.isArray(result) ? result.slice(key)[0] : result[key]);
  }
  return typeof result === "string" ? result : JSON.stringify(result) ?? "";
}

/**
 * ST 스타일 on/off 인자. `ephemeral=on` `ephemeral=true` `ephemeral=1` 은 물론
 * 값 없이 이름만 적은 플래그(`ephemeral`)도 켬으로 본다. `off/false/0/no` 만 끔.
 * 인자 자체가 없으면 끔(ST 기본 = 지속 주입).
 */
export function isQrFlagOn(
  rawValue: string | undefined,
  expanded: string
): boolean {
  if (rawValue === undefined) return false;
  const v = (expanded ?? "").trim().toLowerCase();
  if (v === "") return true;
  return !/^(off|false|0|no)$/.test(v);
}

/**
 * `/re-replace find="/pattern/flags" replace="..."` 의 치환 (ST 정규식 확장 호환).
 * 기존 Stella 동작: 슬래시 감싼 패턴·플래그 또는 일반 패턴을 받고 g를 추가한다.
 * 패턴이 깨졌으면 입력을 그대로 돌려준다 — 스크립트가 죽는 것보다 원문 통과가 낫다.
 *
 * `replace` 안의 `\{` `\}` 는 escape 를 푼다: 실물 QR 이 `\{\{user\}\}` 로 적어
 * "매크로로 풀리지 말고 글자 그대로 넣어라"를 표현한다(카드 JSON 내보내기).
 */
export function runQrRegexReplace(
  find: string,
  replace: string,
  input: string
): string {
  const raw = (find ?? "").trim();
  if (!raw) return input ?? "";
  const m = /^\/([\s\S]*)\/([a-z]*)$/i.exec(raw);
  const source = m ? m[1] : raw;
  let flags = m ? m[2] : "";
  if (!flags.includes("g")) flags += "g";
  let re: RegExp;
  try {
    re = new RegExp(source, flags);
  } catch {
    return input ?? "";
  }
  return (input ?? "").replace(re, replace ?? "");
}

/**
 * `/hide 2-5` 의 대상 지정 파싱 — `2` / `2-5` / `1,3, 7-9` / `-1`(끝에서 첫 번째).
 * ST 는 "message index 또는 `start-finish` 포함 범위"를 받는다. 음수 순번과 여러 개
 * 나열은 **우리 추가**(끝 메시지를 번호 없이 집을 방법이 필요하다).
 * 범위를 벗어난 번호는 조용히 버린다 — 잘못 적은 스크립트가 엉뚱한 걸 숨기지 않게.
 */
export function parseMessageIndices(spec: string, count: number): number[] {
  const out: number[] = [];
  const norm = (n: number) => (n < 0 ? count + n : n);
  for (const part of (spec ?? "").split(/[,\s]+/)) {
    if (!part) continue;
    const range = /^(-?\d+)\s*-\s*(-?\d+)$/.exec(part);
    if (range) {
      const a = norm(Number.parseInt(range[1], 10));
      const b = norm(Number.parseInt(range[2], 10));
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
        if (i >= 0 && i < count) out.push(i);
      }
      continue;
    }
    const single = norm(Number.parseInt(part, 10));
    if (Number.isFinite(single) && single >= 0 && single < count) out.push(single);
  }
  return out;
}

/**
 * `<details><summary>제목</summary>본문</details>` 에서 제목/본문만 뽑는다.
 * 원시 HTML 을 렌더하지 않는다(QR 스펙.md) — 뜻하는 건 "제목 달린 접이식 블록" 하나뿐이라
 * 우리 접이식 위젯으로 그린다. details 가 없으면 제목 없는 블록으로 본다.
 */
export function parseDetailsBlock(text: string): { title: string; body: string } {
  const src = text ?? "";
  const details = /<details[^>]*>([\s\S]*?)<\/details>/i.exec(src);
  const inner = details ? details[1] : src;
  const summary = /<summary[^>]*>([\s\S]*?)<\/summary>/i.exec(inner);
  const title = summary ? stripTags(summary[1]).trim() : "";
  const body = (summary ? inner.replace(summary[0], "") : inner).trim();
  return { title, body: stripTags(body).trim() };
}

/** 남은 HTML 태그 제거 — AI 생성물에 섞인 마크업이 글자로 보이지 않게. */
function stripTags(text: string): string {
  return text.replace(/<\/?[A-Za-z][^>]*>/g, "");
}

/**
 * 빠른 답장(QR) 스크립트 실행기 — 파서(`util/qr-script.ts`)가 만든 파이프라인을 돌린다.
 *
 * **모르는 커맨드는 조용히 건너뛰고 끝에 한 번만 안내한다** — 임포트한 세트가 지원 밖
 * 커맨드를 써도 버튼 전체가 죽지 않게.
 *
 * 상태:
 *  - 세션 변수는 `session.meta.variables`(변수 확장이 켜져 있으면 가지별 되짚기 기록),
 *    전역 변수는 `plugin.variables` — 매크로 맵에는 `global::` 접두로 얹힌다.
 *  - `{{pipe}}` 는 직전 커맨드의 결과. **`||` 로도 지워지지 않는다**(ST 원본) —
 *    `||` 가 막는 것은 "맨 인자를 안 적었을 때 자동으로 끼워 넣기"뿐이고,
 *    `{{pipe}}` 를 손으로 적으면 값은 그대로 읽힌다.
 *  - **본문(맨 인자)이 없는 커맨드는 `{{pipe}}` 를 본문으로 받는다** (ST 암묵적 파이프).
 *    `/gen … | /sendas name="{{char}}"` 처럼 결과를 그대로 넘기는 관용구가 이것에 기댄다.
 *
 * AI 호출은 전부 `plugin.ai` 경유, 저장은 전부 `plugin.store` 경유 (CLAUDE.md 6·7).
 */

import { Notice, Platform } from "obsidian";
import type StellaEnginePlugin from "../main";
import type { SessionNode, StellaSession } from "../types/session";
import { planSessionRequest } from "../util/build-session-context";
import { buildChatMessages, CHAT_MESSAGE_SEPARATOR } from "../util/chat-messages";
import { withoutOutputCap } from "../util/generation-params";
import { applyMacros, type MacroContext } from "../util/macros";
import { resolveMediaPrompt } from "../util/default-media-prompts";
import { finishSingleMessage } from "../session/generation-postprocess";
import {
  compareQrRule,
  parseDetailsBlock,
  parseMessageIndices,
  parseQrLabels,
  parseQrScript,
  parseQrClosure,
  splitQrFirstArgument,
  isQrFlagOn,
  runQrRegex,
  runQrRegexTest,
  runQrGetAt,
  runQrRegexReplace,
  makeQrRegex,
  unescapeQrBraces,
  unquoteQrBody,
  type QrCommand,
} from "../util/qr-script";
import { buildChatLog } from "../util/chat-messages";
import { nodeOwnText, pathToLeaf } from "../util/session-text";
import { buildSpans, spansToText } from "../util/session-text";
import { downloadExport } from "../views/entity-actions";
import {
  diffVariables,
  GLOBAL_VAR_PREFIX,
  withGlobalScope,
  addStVariable,
} from "../util/variables";
import { uuidv4 } from "../util/uuid";
import { ChoiceModal, PromptModal } from "../views/modals";
import { detectFormat, type ImportFormat } from "../import/detect";
import { flushQrInjections, setQrInjection } from "./qr-injections";
import { applyRawRegexToGeneration } from "../util/session-regex";
import type { GenerationProfileLite } from "./ai-service";
import { runQrIllustration } from "./qr-illustration";
import { setQrEntryField } from "./qr-world-info";
import { findQrCall } from "../util/qr-call";
import { QrScope, convertQrValue, qrText, type QrValue } from "../util/qr-scope";
import { LALIB_VALUE_COMMANDS, runLalibValueCommand } from "../util/qr-lalib";
import { compileQrExpression } from "../util/qr-expression";
import { QR_DATA_COMMANDS, runQrDataCommand } from "./qr-data";

/** 실행 호스트 — 커맨드가 아닌 텍스트를 세션에 넣는 방법(뷰마다 다르다). */
export interface QrRunHost {
  /** 외부 실행 화면 종료 시 다음 명령부터 중단한다. 이미 완료한 변경은 보존한다. */
  signal?: AbortSignal;
  strictCommands?: boolean;
  /** 세션 파일 경로. 없으면 세션이 필요한 커맨드는 건너뛴다. */
  sessionFile(): string | null;
  /** 입력/전송 — 커맨드가 아닌 평문 버튼과 같은 경로. */
  runText(text: string, send: boolean): void | Promise<void>;
  /**
   * `/trigger` — 유저 메시지 없이 생성 1회. 챗은 전송 버튼과 같은 경로,
   * 소설은 이어쓰기와 같은 경로다(별도 생성 경로를 만들지 않는다).
   * @param speaker 그룹 챗 발화자 지목 (멤버 이름 또는 순번). 없으면 평소 판정.
   */
  triggerGeneration?(speaker?: string): void | Promise<void>;
}

export interface QrRunResult {
  /** 마지막 명령 반환값. */
  pipe: QrValue;
  /** `/abort` 로 중단됐는가. */
  aborted: boolean;
  /** 건너뛴(모르는) 커맨드 이름들. */
  skipped: string[];
}

/** 실행 중 공유 상태. */
interface QrRunState {
  plugin: StellaEnginePlugin;
  host: QrRunHost;
  vars: Record<string, string>;
  /** 전역 변수 (접두 없는 이름 → 값). 생성을 넘기기 전과 끝에 바뀐 이름만 저장한다. */
  globals: Record<string, string>;
  /** 마지막으로 저장·다시 읽은 시점의 값 — 저장은 이것과 다른 이름만 한다. */
  varsBaseline: Record<string, string>;
  globalsBaseline: Record<string, string>;
  sessionFile: string | null;
  useVariableLog: boolean;
  macro: MacroContext;
  pipe: QrValue;
  /**
   * 직전 커맨드가 `||` 로 끝났는가 = **맨 인자 자동 주입만** 막는다.
   * `state.pipe` 자체는 건드리지 않는다 — 손으로 적은 `{{pipe}}` 는 계속 읽혀야 한다.
   */
  implicitPipe: boolean;
  aborted: boolean;
  skipped: Set<string>;
  /** 변수를 실제로 건드렸는가 — 안 건드렸으면 세션을 저장하지 않는다. */
  varsDirty: boolean;
  globalsDirty: boolean;
  scope: { locals: QrScope; macros: Record<string, string> };
  callDepth: number;
  breakRequested: boolean;
  breakDepth: number;
}

/** 스크립트 하나 실행. 예외는 삼키지 않고 호출자(바)가 안내한다. */
export async function runQuickReplyScript(
  plugin: StellaEnginePlugin,
  host: QrRunHost,
  script: string
): Promise<QrRunResult> {
  const sessionFile = host.sessionFile();
  const session = sessionFile
    ? await plugin.store.getSession(sessionFile).catch(() => null)
    : null;

  // 변수 확장이 켜져 있으면 **지금 지점의 값**을 읽고, 바뀐 만큼만 그 지점에 기록한다
  // (게임형 카드 지원 스펙.md U1). 과거로 되돌아간 상태에서 QR 이 미래 값을 보면 안 되고,
  // QR 이 meta.variables 에 직접 쓰면 되짚기 기록과 어긋나 전송본에서 값이 사라진다.
  // 꺼져 있으면 예전 그대로 meta.variables 를 읽고 쓴다(롤백 경계).
  const useVariableLog =
    !!session && !!sessionFile && plugin.isExtensionEnabled("stella:variables");
  const initialVars =
    useVariableLog && session && sessionFile
      ? plugin.variables.resolveFor(
          session,
          await plugin.variables.getLog(sessionFile)
        )
      : { ...(session?.meta.variables ?? {}) };

  const initialGlobals = plugin.variables.getGlobals();
  const state: QrRunState = {
    plugin,
    host,
    vars: { ...initialVars },
    globals: { ...initialGlobals },
    varsBaseline: { ...initialVars },
    globalsBaseline: { ...initialGlobals },
    sessionFile: sessionFile ?? null,
    useVariableLog,
    macro: await buildQrMacroContext(plugin, sessionFile),
    pipe: "",
    implicitPipe: true,
    aborted: false,
    skipped: new Set(),
    varsDirty: false,
    globalsDirty: false,
    scope: { locals: new QrScope(), macros: Object.create(null) },
    callDepth: 0,
    breakRequested: false,
    breakDepth: 0,
  };

  try {
    await runPipeline(state, parseQrScript(script));
  } finally {
    // ST 명령의 앞선 부작용은 뒤 명령의 실패로 되돌아가지 않는다.
    // 하위 QR 이름 오류가 이미 바꾼 변수만 유실시키지 않게 저장한다.

    await flushQrVariables(state);
  }

  if (state.skipped.size > 0) {
    new Notice(
      `지원하지 않는 커맨드는 건너뛰었습니다: ${[...state.skipped]
        .map((n) => `/${n}`)
        .join(" ")}`
    );
  }
  return { aborted: state.aborted, skipped: [...state.skipped], pipe: state.pipe };
}

/** 파이프라인 하나 — 마지막 커맨드 결과를 반환한다(클로저의 반환값). */
/**
 * 생성(프롬프트 조립)을 거치는 명령. ST 는 setvar 가 즉시 chat_metadata 에 반영되므로, 같은 버튼의
 * 앞 명령이 바꾼 변수를 생성이 봐야 한다 — 넘기기 전에 저장하고, 끝난 뒤 그 사이 생성·자동 QR 이
 * 바꾼 값을 다시 읽는다.
 */
const QR_HANDOFF_COMMANDS = new Set(["gen", "send", "sendas", "impersonate", "trigger"]);

/** 마지막 저장 이후 바꾼 이름만 저장한다 — 실행 중 다른 곳에서 바꾼 다른 이름을 되돌리지 않는다. */
async function flushQrVariables(state: QrRunState): Promise<void> {
  const { plugin, sessionFile } = state;
  if (state.globalsDirty) {
    const patch = diffVariables(state.globalsBaseline, state.globals);
    if (Object.keys(patch).length) await plugin.variables.setGlobals(patch);
    state.globalsBaseline = { ...state.globals };
    state.globalsDirty = false;
  }
  if (state.varsDirty && sessionFile) {
    const patch = diffVariables(state.varsBaseline, state.vars);
    if (Object.keys(patch).length) {
      if (state.useVariableLog) {
        await plugin.variables.setSessionVars(sessionFile, patch);
      } else {
        // 저장 직전에 다시 읽는다 — 실행 중(모달 대기 / AI 생성) 세션이 바뀌었을 수 있다.
        const fresh = await plugin.store.getSession(sessionFile).catch(() => null);
        if (fresh) {
          const merged = { ...(fresh.meta.variables ?? {}) };
          for (const [key, value] of Object.entries(patch)) {
            if (value === null) delete merged[key];
            else merged[key] = value;
          }
          plugin.store.patchSessionMetadata(fresh, { variables: merged });
          await plugin.store.saveSession(sessionFile, fresh, { kinds: ["settings"] });
        }
      }
    }
    state.varsBaseline = { ...state.vars };
    state.varsDirty = false;
  }
}

/** 넘겨준 생성이 끝난 뒤 저장소의 현재 값을 다시 읽는다(그 사이 바뀐 값을 이어서 쓴다). */
async function reloadQrVariables(state: QrRunState): Promise<void> {
  const { plugin, sessionFile } = state;
  state.globals = plugin.variables.getGlobals();
  state.globalsBaseline = { ...state.globals };
  if (!sessionFile) return;
  const session = await plugin.store.getSession(sessionFile).catch(() => null);
  if (!session) return;
  const vars = state.useVariableLog
    ? plugin.variables.resolveFor(session, await plugin.variables.getLog(sessionFile))
    : { ...(session.meta.variables ?? {}) };
  state.vars = { ...vars };
  state.varsBaseline = { ...vars };
}

async function runPipeline(
  state: QrRunState,
  commands: QrCommand[]
): Promise<QrValue> {
  let last: QrValue = "";
  for (const cmd of commands) {
    if (state.host.signal?.aborted) state.aborted = true;
    if (state.aborted || state.breakRequested) break;
    const handoff = QR_HANDOFF_COMMANDS.has(cmd.name);
    if (handoff) await flushQrVariables(state);
    try {
      last = await runCommand(state, cmd);
    } finally {
      if (handoff) await reloadQrVariables(state);
    }
    // `||` 는 파이프 **값**을 지우지 않는다 — 자동 주입만 끈다(ST 원본).
    // 값까지 비우면 `/input … || /setvar key=x {{pipe}}` 같은 흔한 관용구에서
    // 입력값이 통째로 증발한다.
    state.pipe = last;
    state.implicitPipe = !cmd.breaksPipe;
  }
  return last;
}

/** 커맨드 하나. 반환값이 곧 다음 커맨드의 `{{pipe}}`. */
async function runCommand(state: QrRunState, cmd: QrCommand): Promise<QrValue> {
  if (!cmd.name) return "";
  const arg = (key: string): string =>
    cmd.named[key] === undefined ? "" : expand(state, cmd.named[key]);
  /**
   * 맨 인자(본문). **적혀 있지 않으면 `{{pipe}}` 가 그 자리에 온다** — ST 의 암묵적
   * 파이프다. 이게 없으면 `/gen … | /sendas name="X"` 처럼 앞 결과를 그대로 넘기는
   * 관용구가 빈 값으로 조용히 통과해 결과가 증발한다.
   * 적혀 있는데 매크로가 빈 값으로 풀린 경우(`{{pipe}}` 를 손으로 쓴 경우 포함)는
   * 그대로 빈 값이다 — "안 적음"과 "비어 있음"을 뭉개지 않는다.
   * 앞 커맨드가 `||` 로 끝났으면 이 자동 주입만 꺼진다(값은 `{{pipe}}` 로 여전히 읽힌다).
   */
  const body = () =>
    cmd.body.trim() === ""
      ? state.implicitPipe
        ? qrText(state.pipe)
        : ""
      : expand(state, cmd.body);
  /**
   * 암묵적 파이프를 **적용하지 않는** 맨 인자 — 인자가 "내용"이 아니라 **대상 지정**인
   * 커맨드용(`/hide 2-5`, `/trigger 캐릭터명`, `/flushvar 이름`, `/flushinject id`,
   * `/getglobalvar 이름`). 여기에 앞 결과가 흘러들면 `/gen … | /hide` 가 엉뚱한 메시지를
   * 숨기고 `/gen … | /flushinject` 가 아무것도 못 지운다. `{{pipe}}` 를 손으로 쓰면 통한다.
   * (원본과 다른 점 — ST 는 모든 맨 인자에 파이프를 흘린다.)
   */
  const rawBody = () => expand(state, cmd.body);

  if (QR_DATA_COMMANDS.has(cmd.name)) {
    return runQrDataCommand(state.plugin, state.host.sessionFile(), cmd.name, unquoteQrBody(body()),
      Object.fromEntries(Object.keys(cmd.named).map(key => [key, arg(key)])));
  }

  if (LALIB_VALUE_COMMANDS.has(cmd.name)) {
    const args = Object.fromEntries(Object.keys(cmd.named).map(key => [key, arg(key)]));
    const setLocal = (name: string, value: string) => { state.vars[name] = value; state.varsDirty = true; };
    const setGlobal = (name: string, value: string) => { state.globals[name] = value; state.globalsDirty = true; };
    return runLalibValueCommand(cmd.name, args, body(), {
      read: name => state.scope.locals.has(name) ? qrText(state.scope.locals.get(name)) : state.vars[name] ?? state.globals[name],
      write: (name, value) => {
        if (state.scope.locals.has(name)) state.scope.locals.set(name, value);
        else if (state.vars[name] !== undefined) setLocal(name, value);
        else setGlobal(name, value);
      },
      local: name => state.vars[name], global: name => state.globals[name], setLocal, setGlobal,
    });
  }

  switch (cmd.name) {
    case "=": {
      const value = expressionFor(state, cmd, cmd.body.trim() ? cmd.body : qrText(state.pipe))();
      return value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);
    }
    case "test": {
      const verdict = compareQrRule(arg("left"), arg("right"), arg("rule") || "eq");
      if (verdict === null) throw new Error("/test: 비교 규칙을 확인해 주세요.");
      return JSON.stringify(verdict);
    }
    case "substitute":
      return expandValue(state, body());
    case "run":
      return await runQrCall(state, cmd, arg);

    case "let":
    case "var":
      return runScopedVariable(state, cmd, arg);

    case "foreach":
    case "map":
    case "reduce":
      return await runCollection(state, cmd, arg);

    case "filter": case "find": case "groupby": case "sorte":
      return await runSelection(state, cmd, arg);

    case "try": {
      try { return JSON.stringify({ isException: false, result: await executeCallback(state, cmd) }); }
      catch (error) { return JSON.stringify({ isException: true, exception: error instanceof Error ? error.message : String(error) }); }
    }
    case "catch": {
      let result: any;
      try { result = JSON.parse(qrText(state.pipe)); } catch { return ""; }
      return result?.isException
        ? await executeCallback(state, cmd, { exception: String(result.exception), error: String(result.exception) })
        : result?.result ?? "";
    }
    case "whilee": {
      const source = cmd.closures.at(-1);
      if (source === undefined) throw new Error("/whilee: 반복할 클로저가 필요합니다.");
      const condition = cmd.closures.length > 1 ? cmd.closures[0] : undefined;
      const expression = condition === undefined ? expressionFor(state, cmd, cmd.body) : undefined;
      let result: QrValue = "";
      state.breakDepth++;
      try {
        for (let count = 0; ; count++) {
          if (count >= 10000) throw new Error("/whilee: 반복 10,000회 제한을 초과했습니다.");
          const test = expression ? expression() : isTrueResult(await runClosure(state, condition!));
          if (!test || state.aborted) break;
          result = await runClosure(state, source);
          if (state.aborted || state.breakRequested) break;
          if (count % 100 === 99) await new Promise(resolve => setTimeout(resolve, 0));
        }
        return result;
      } finally { state.breakDepth--; state.breakRequested = false; }
    }
    case "switch":
      return JSON.stringify({ switch: (arg("var") ? state.vars[arg("var")] : undefined)
        ?? (arg("globalvar") ? state.globals[arg("globalvar")] : undefined) ?? body(), break: false });
    case "case": {
      let data: any;
      try { data = JSON.parse(qrText(state.pipe)); } catch { return state.pipe; }
      if (data?.break || data?.switch === undefined) return state.pipe;
      const value = cmd.named.value !== undefined ? arg("value") : cmd.body.trim() ? expand(state, cmd.body) : undefined;
      if (value !== undefined && data.switch != unquoteQrBody(value)) return state.pipe;
      state.pipe = JSON.stringify({ ...data, break: true });
      return await executeCallback(state, { ...cmd, body: "" }, { value: String(data.switch) });
    }
    case "ife": case "elseif": case "else": case "then":
      return await runConditional(state, cmd);

    case "break":
      if (!state.breakDepth) throw new Error("/break: 중단할 클로저가 없습니다.");
      state.breakRequested = true;
      return body();

    case "listvar": {
      if (arg("return") !== "object") {
        state.skipped.add("listvar(return=object만 지원)");
        return "";
      }
      const scope = (arg("scope") || "all").trim().toLowerCase();
      const rows = [];
      if (scope === "all" || scope === "local") {
        rows.push(...Object.entries(state.vars).map(([key, value]) => ({ key, value, scope: "local" })));
      }
      if (scope === "all" || scope === "global") {
        rows.push(...Object.entries(state.globals).map(([key, value]) => ({ key, value, scope: "global" })));
      }
      return JSON.stringify(rows);
    }

    case "abort":
      state.aborted = true;
      return "";

    case "echo": {
      const text = unquoteQrBody(body());
      if (text) new Notice(text, 5000);
      return text;
    }

    case "comment":
      return await runComment(state, unquoteQrBody(body()));

    case "input": {
      // ST inputCallback: 취소해도 스크립트는 멈추지 않고 빈 값으로 계속한다. onCancel/onSuccess 클로저를 실행한다.
      const value = await runInput(state, unquoteQrBody(body()), arg("default"));
      const handler = value === null ? cmd.named.onCancel : cmd.named.onSuccess;
      if (handler !== undefined && handler.trim()) await runClosure(state, unwrapQrClosure(handler));
      return value ?? "";
    }

    case "setvar": {
      const key = (arg("key") || arg("name")).trim();
      if (!key) return "";
      const hasValueArg = cmd.named.value !== undefined;
      const value = hasValueArg ? arg("value") : body();
      // 값 인자 자체가 없으면 대입하지 않는다 (ST 동작).
      // `/setvar key=소재 {{pipe}}` 는 pipe 가 비면 `/setvar key=소재` — 즉 값 인자가
      // 사라진 형태다. 이때 ""(빈 문자열)로 덮어쓰면 아직 한 번도 안 정해진 변수와
      // "비워둔 변수"가 구별되지 않아, `{{getvar::소재}}` 가 ""로 풀리며 스크립트의
      // 취소 판정(`rule=eq right=""`)이 잘못 발동한다. 비우는 건 `/flushvar` 담당.
      if (!hasValueArg && value === "") return "";
      if (cmd.named.index !== undefined) {
        // ST setLocalVariable(index=) — JSON 배열·객체의 한 칸만 바꾼다. 없던 변수는 숫자 인덱스면
        // 배열, 아니면 객체로 만든다. JSON 이 아니면 원본처럼 아무것도 바꾸지 않는다.
        const index = arg("index");
        const numeric = Number(index);
        let container: any;
        try { container = JSON.parse(state.vars[key] ?? "null"); } catch { return value; }
        if (container === null) container = Number.isNaN(numeric) ? {} : [];
        if (typeof container !== "object") return value;
        container[Number.isNaN(numeric) ? index : numeric] =
          convertQrValue(value, cmd.named.as !== undefined ? arg("as") : undefined);
        state.vars[key] = JSON.stringify(container);
        state.varsDirty = true;
        return value;
      }
      state.vars[key] = value;
      state.varsDirty = true;
      return value;
    }

    case "flushvar": {
      // `/flushvar 이름` — 변수를 지운다(빈 값으로 덮는 게 아니라 없앤다).
      // 이름이 없으면 아무것도 하지 않는다 — 전부 지우는 사고를 막는다.
      const key = (arg("key") || unquoteQrBody(rawBody())).trim();
      if (!key || state.vars[key] === undefined) return "";
      delete state.vars[key];
      state.varsDirty = true;
      return "";
    }

    case "addvar": {
      // `/addvar key=이름 값` — ST addLocalVariable: 숫자는 더하고, 글자는 이어 붙이고,
      // JSON 배열 변수면 항목을 추가한다. 글자·목록 변수를 "0" 으로 덮지 않는다.
      const key = (arg("key") || arg("name")).trim();
      if (!key) return "";
      const { stored, result } = addStVariable(state.vars[key], body());
      state.vars[key] = stored;
      state.varsDirty = true;
      return result;
    }

    case "setglobalvar": {
      // `/setglobalvar key=이름 값` — 전역 값(모든 세션 공통). 세션 변수와 이름
      // 공간이 아예 다르다(ST 와 같은 의미) — 세션에 새어 들어가지 않는다.
      const key = arg("key").trim();
      if (!key) return "";
      const value = cmd.named.value !== undefined ? arg("value") : body();
      state.globals[key] = value;
      state.globalsDirty = true;
      return value;
    }

    case "getglobalvar": {
      const key = (arg("key") || unquoteQrBody(rawBody())).trim();
      return key ? state.globals[key] ?? "" : "";
    }

    case "rand":
      return runRand(state, cmd, arg);

    case "if":
      return await runIf(state, cmd, arg);

    case "imagine": {
      const unknown = Object.keys(cmd.named).filter((key) => key !== "instruction");
      if (unknown.length) throw new Error("/imagine: 지원하지 않는 인자: " + unknown.join(", "));
      // 미디어 매크로는 IllustrationService가 본문·로어북으로 결합한다.
      return runQrIllustration(state.plugin, state.host.sessionFile(), {
        instruction: cmd.named.instruction,
        prompt: cmd.named.instruction === undefined ? unquoteQrBody(body()) : unquoteQrBody(cmd.body),
        signal: state.host.signal,
      });
    }

    case "gen":
      return await runGen(state, body());

    case "buttons":
      return await runButtons(state, cmd, unquoteQrBody(body()));

    case "re-exec": {
      // 정규식 실행 — AI 응답에서 값을 뽑는 용도.
      // `first=` 는 LALib 원본이 `first=true|false` 로 쓴다 — 있기만 하면 참으로 보면
      // `first=false`(원본 기본값을 명시한 것)가 참이 되어 매치를 하나만 돌려준다.
      if (cmd.named.find === undefined) throw new Error("/re-exec: find 인자가 필요합니다.");
      const find = expand(state, cmd.named.find);
      const first = cmd.named.first !== undefined && ["on", "true", "1"].includes((arg("first") || "true").trim().toLowerCase());
      return runQrRegex(find, body(), first);
    }

    case "re-test": {
      const value = (arg("var") ? state.vars[arg("var")] : undefined)
        ?? (arg("globalvar") ? state.globals[arg("globalvar")] : undefined) ?? body();
      try { return runQrRegexTest(arg("find"), String(value)); }
      catch { new Notice("/re-test: 정규식 형식을 확인해 주세요."); return ""; }
    }

    case "getat": {
      if (cmd.named.index === undefined) throw new Error("/getat: index 인자가 필요합니다.");
      const candidates = [arg("var") ? state.vars[arg("var")] : undefined,
        arg("globalvar") ? state.globals[arg("globalvar")] : undefined];
      const value = candidates.find(candidate => {
        try { return !!JSON.parse(candidate ?? ""); } catch { return false; }
      }) ?? body();
      return runQrGetAt(String(value), arg("index"));
    }

    case "setentryfield": {
      const error = await setQrEntryField(state.plugin.store, arg("file"), arg("uid"),
        arg("field") || "content", unquoteQrBody(body()));
      if (error) new Notice(error);
      return "";
    }

    case "re-replace": {
      if (cmd.named.find === undefined) throw new Error("/re-replace: find 인자가 필요합니다.");
      const find = arg("find");
      const text = (arg("var") ? state.vars[arg("var")] : undefined)
        ?? (arg("globalvar") ? state.globals[arg("globalvar")] : undefined) ?? body();
      if (cmd.named.cmd !== undefined) {
        const callback = expandValue(state, cmd.named.cmd);
        const regex = makeQrRegex(find);
        const jobs: { source: string; macros: Record<string, string> }[] = [];
        text.replace(regex, (...args: any[]) => {
          const named = typeof args.at(-1) === "object" ? args.pop() : {};
          const input = args.pop(), index = args.pop();
          const macros: Record<string, string> = { $index: String(index), $input: input, "$*": "" };
          args.forEach((value, index) => { macros[`$${index}`] = value ?? ""; });
          Object.entries(named).forEach(([key, value]) => { macros[`$:${key}`] = String(value ?? ""); });
          jobs.push({ source: typeof callback === "string"
            ? callback.replace(/\$(\d+)/g, (_, index) => String(args[index])) : callback.source, macros });
          return "";
        });
        const replacements: string[] = [];
        for (const job of jobs) {
          replacements.push(qrText(await runClosure(state, job.source, {}, job.macros)));
          if (state.aborted || state.breakRequested) return "";
        }
        return text.replace(regex, () => replacements.shift()!);
      }
      if (cmd.named.replace === undefined) throw new Error("/re-replace: replace 또는 cmd 인자가 필요합니다.");
      return runQrRegexReplace(find, arg("replace"), text);
    }

    case "send":
      // ST `/send` = 유저 발화를 대화에 남기기만 한다(생성 없음).
      return await runSend(state, unquoteQrBody(body()));

    case "download":
      return await runDownload(state, arg("name"), arg("ext"), body());

    case "inject":
      return runInject(state, cmd, arg, body());

    case "flushinject": {
      const file = state.host.sessionFile();
      if (file) flushQrInjections(file, unquoteQrBody(rawBody()).trim() || undefined);
      return "";
    }

    case "sendas":
      return await runSendAs(state, arg("name").trim(), unquoteQrBody(body()));

    case "impersonate":
      return await runImpersonate(state, unquoteQrBody(body()));

    case "trigger":
      return await runTrigger(state, unquoteQrBody(rawBody()).trim());

    case "hide":
      return await runHide(state, unquoteQrBody(rawBody()), true);

    case "unhide":
      return await runHide(state, unquoteQrBody(rawBody()), false);

    default:
      if (state.host.strictCommands) throw new Error(`지원하지 않는 커맨드입니다: /${cmd.name}`);
      state.skipped.add(cmd.name);
      return "";
  }
}

/** `/if left= right= rule= {: 참 :} {: 거짓 :}` — 클로저는 같은 변수/중단 상태를 공유한다. */
async function runIf(
  state: QrRunState,
  cmd: QrCommand,
  arg: (key: string) => string
): Promise<QrValue> {
  // ST variables.js ifCallback/parseBooleanOperands/evalBoolean 와 같은 의미.
  const leftKey = ["a", "left", "first", "x"].find((k) => cmd.named[k] !== undefined);
  const rightKey = ["b", "right", "second", "y"].find((k) => cmd.named[k] !== undefined);
  const left = leftKey === undefined ? undefined : resolveIfOperand(state, arg(leftKey));
  const right = rightKey === undefined ? undefined : resolveIfOperand(state, arg(rightKey));
  const rule = cmd.named.rule !== undefined ? arg("rule").trim().toLowerCase() : undefined;
  const verdict = left === undefined ? null : evalQrBoolean(rule, left, right);
  if (verdict === null) {
    // 원본은 오류로 멈춘다(왼쪽 값 없음·모르는 규칙). 몸통을 잘못 실행하지 않도록 건너뛰고 기록한다.
    state.skipped.add(`if(rule=${rule ?? ""})`);
    return "";
  }
  if (verdict) {
    const then = cmd.closures[0] ?? (cmd.body.trim() || undefined);
    return then ? await runClosure(state, then) : "";
  }
  // else= 가 원본의 else 자리다. 두 번째 클로저는 Stella 추가 형식으로 계속 받는다.
  const elseArg = cmd.named.else;
  const otherwise = elseArg !== undefined && elseArg.trim() !== ""
    ? unwrapQrClosure(elseArg)
    : cmd.closures[1];
  return otherwise ? await runClosure(state, otherwise) : "";
}

/** ST parseBooleanOperands — 숫자 → 클로저 변수 → 세션 변수 → 전역 변수 → 글자 순서로 해석한다. */
function resolveIfOperand(state: QrRunState, operand: string): string | number {
  if (operand === "") return "";
  const numeric = operand.trim().length ? Number(operand) : NaN;
  if (!Number.isNaN(numeric)) return numeric;
  const typed = (v: string) => (v.trim() === "" || Number.isNaN(Number(v)) ? v : Number(v));
  if (state.scope.locals.has(operand)) return typed(qrText(state.scope.locals.get(operand)));
  if (state.vars[operand] !== undefined) return typed(state.vars[operand]);
  if (state.globals[operand] !== undefined) return typed(state.globals[operand]);
  return operand;
}

/** ST evalBoolean. 판정할 수 없으면(모르는 규칙) null. */
function evalQrBoolean(rule: string | undefined, a: string | number, b: string | number | undefined): boolean | null {
  if (b === undefined) {
    // 오른쪽 값이 없으면 왼쪽의 참/거짓만 본다.
    if (rule !== undefined && rule !== "not") return null;
    const yes = rule !== "not";
    const text = String(a).trim().toLowerCase();
    if (["on", "true", "1"].includes(text)) return yes;   // ST isTrueBoolean
    if (["off", "false", "0"].includes(text)) return !yes; // ST isFalseBoolean
    return a ? yes : !yes;
  }
  const r = rule ?? "eq";
  if (typeof a === "number" && typeof b === "number") {
    switch (r) {
      case "gt": return a > b;
      case "gte": return a >= b;
      case "lt": return a < b;
      case "lte": return a <= b;
      case "eq": return a === b;
      case "neq": return a !== b;
      case "in": case "nin": break; // 글자 비교로 넘어간다.
      default: return null;
    }
  }
  const as = typeof a === "string" ? a.toLowerCase() : JSON.stringify(a).toLowerCase();
  const bs = typeof b === "string" ? b.toLowerCase() : JSON.stringify(b).toLowerCase();
  switch (r) {
    case "in": return as.includes(bs);
    case "nin": return !as.includes(bs);
    case "eq": return as === bs;
    case "neq": return as !== bs;
    default: return null;
  }
}

/** `{: ... :}` 인자는 안쪽만, 그 밖의 글자는 명령 원문으로 실행한다(ST else 는 둘 다 받는다). */
function unwrapQrClosure(text: string): string {
  const t = text.trim();
  return t.startsWith("{:") && t.endsWith(":}") ? t.slice(2, -2).trim() : t;
}

/** 호출 프레임만 교체한다. 세션/전역 변수와 중단 상태는 같은 실행을 공유한다. */
async function runClosure(
  state: QrRunState,
  source: string,
  provided: Record<string, QrValue> = {},
  macros: Record<string, string> = {},
  independent = false,
  breakBoundary = false
): Promise<QrValue> {
  if (state.callDepth >= 64) throw new Error("QR 호출이 64단계를 초과했습니다. 순환 호출을 확인해 주세요.");
  const declaration = parseQrClosure(source);
  const previous = { scope: state.scope, pipe: state.pipe, implicitPipe: state.implicitPipe,
    breakDepth: state.breakDepth, breakRequested: state.breakRequested };
  const locals = new QrScope(independent ? undefined : state.scope.locals);
  state.scope = { locals, macros: { ...(independent ? {} : state.scope.macros), ...macros } };
  state.pipe = independent ? "" : previous.pipe;
  state.implicitPipe = true;
  if (independent) { state.breakDepth = 0; state.breakRequested = false; }
  state.callDepth++;
  if (breakBoundary) state.breakDepth++;
  try {
    for (const [name, value] of Object.entries(declaration.defaults)) locals.declare(name, expandValue(state, value));
    for (const [name, value] of Object.entries(provided)) {
      if (Object.prototype.hasOwnProperty.call(declaration.defaults, name)) locals.set(name, value);
      else locals.declare(name, value);
    }
    return await runPipeline(state, parseQrScript(declaration.script));
  } finally {
    state.callDepth--;
    if (breakBoundary) { state.breakDepth--; state.breakRequested = false; }
    state.scope = previous.scope;
    state.pipe = previous.pipe;
    state.implicitPipe = previous.implicitPipe;
    if (independent) { state.breakDepth = previous.breakDepth; state.breakRequested = previous.breakRequested; }
  }
}

async function runQrCall(state: QrRunState, cmd: QrCommand, arg: (key: string) => string): Promise<QrValue> {
  const call = async (source: string) => {
    const provided: Record<string, QrValue> = Object.create(null);
    for (const key of Object.keys(parseQrClosure(source).defaults)) {
      if (cmd.named[key] !== undefined) provided[key] = expandValue(state, cmd.named[key]);
    }
    return runClosure(state, source, provided, {}, false, true);
  };
  if (cmd.closures.length) {
    if (cmd.closures.length !== 1 || cmd.body.trim()) throw new Error("/run: 클로저 하나를 지정해 주세요.");
    return await call(cmd.closures[0]);
  }
  const targetValue = cmd.body.trim() ? expandValue(state, cmd.body) : state.implicitPipe ? state.pipe : "";
  if (typeof targetValue !== "string") return await call(targetValue.source);
  const name = unquoteQrBody(targetValue);
  if (!name) throw new Error("/run: 호출할 QR 이름이 필요합니다.");
  if (state.scope.locals.has(name)) {
    const closure = state.scope.locals.get(name);
    if (typeof closure === "string") throw new Error(`/run: 호출할 수 없는 변수입니다: ${name}`);
    return await call(closure.source);
  }
  const all = await state.plugin.store.getQuickReplySets();
  const file = state.host.sessionFile();
  const session = file ? await state.plugin.store.getSession(file) : null;
  const ids = session?.meta.quickReply?.setIds ?? state.plugin.data.current?.quickReply?.setIds ?? [];
  const target = findQrCall(name.trim(), all.map(item => item.set), ids);
  if (!target) throw new Error(`/run: QR을 찾을 수 없습니다: ${name}`);
  const message = target.qr.message;
  if (!message) return "";
  if (!target.set.disableSend && message.startsWith("/")) {
    const macros: Record<string, string> = Object.create(null);
    for (const key of Object.keys(cmd.named)) {
      if (!key.startsWith("_") && key !== "isAutoExecute") macros[`arg::${key}`] = arg(key);
    }
    return await runClosure(state, message, {}, macros, true);
  }
  await state.host.runText(expand(state, `${message} `), !target.set.disableSend);
  return "";
}

async function runCollection(state: QrRunState, cmd: QrCommand, arg: (key: string) => string): Promise<QrValue> {
  const legacyList = cmd.named.var !== undefined || cmd.named.globalvar !== undefined || cmd.named.list !== undefined;
  const parts = splitQrFirstArgument(cmd.body);
  let closureSource = cmd.closures[0];
  if (!cmd.closures.length) {
    const value = expandValue(state, legacyList ? cmd.body : parts.rest);
    if (typeof value !== "string") closureSource = value.source;
  }
  if (cmd.closures.length > 1 || closureSource === undefined) throw new Error(`/${cmd.name}: 실행할 클로저 하나가 필요합니다.`);
  const body = legacyList ? "" : expand(state, cmd.closures.length ? cmd.body : parts.first);
  const source = arg("var") ? state.vars[arg("var")]
    : arg("globalvar") ? state.globals[arg("globalvar")] : cmd.named.list !== undefined ? arg("list") : body;
  let list: unknown;
  try { list = JSON.parse(source); } catch { throw new Error(`/${cmd.name}: JSON 배열 또는 객체가 필요합니다.`); }
  if (!list || typeof list !== "object") throw new Error(`/${cmd.name}: JSON 배열 또는 객체가 필요합니다.`);
  const names = Object.keys(parseQrClosure(closureSource).defaults);
  const toValue = (value: unknown): string => typeof value === "string" ? value : JSON.stringify(value);
  if (cmd.name === "reduce") {
    if (!Array.isArray(list)) throw new Error("/reduce: JSON 배열이 필요합니다.");
    const initial = cmd.named.initial !== undefined;
    if (!initial && !list.length) throw new Error("/reduce: 빈 배열에는 initial 인자가 필요합니다.");
    let result: QrValue = initial ? arg("initial") : toValue(list[0]);
    for (let index = initial ? 0 : 1; index < list.length; index++) {
      const values = [result, toValue(list[index]), String(index)];
      const provided: Record<string, QrValue> = Object.create(null);
      names.slice(0, 3).forEach((name, position) => { provided[name] = values[position]; });
      result = await runClosure(state, closureSource, provided);
      if (state.aborted || state.breakRequested) break;
    }
    return result;
  }
  if (!names.length) names.push("item");
  if (names.length === 1) names.push("index");
  let result: QrValue = "";
  const mapped: any[] | Record<string, unknown> = Array.isArray(list) ? [] : Object.create(null);
  // 매 반복은 같은 바깥 파이프에서 시작한다(ST 클로저는 실행할 때 복제됨).
  state.breakDepth++;
  try {
    for (const [index, item] of Object.entries(list)) {
      const value = typeof item === "string" ? item : JSON.stringify(item);
      const next = await runClosure(state, closureSource, { [names[0]]: value, [names[1]]: index }, { item: value, index });
      if (state.aborted || state.breakRequested) break;
      result = next;
      if (cmd.name === "map") {
        const text = qrText(next);
        let value: unknown = text;
        try { value = JSON.parse(text); } catch { /* JSON 이외 결과는 문자열 */ }
        Object.defineProperty(mapped, index, { value, writable: true, enumerable: true, configurable: true });
      }
    }
    if (cmd.name === "map") {
      const key = cmd.named.aslist === undefined ? "asList" : "aslist";
      const asList = cmd.named[key] !== undefined && ["true", "1", "on"].includes((arg(key) || "true").trim().toLowerCase());
      return JSON.stringify(asList && !Array.isArray(list) ? Object.values(mapped) : mapped);
    }
    return result;
  } finally { state.breakDepth--; state.breakRequested = false; }
}

const isTrueResult = (value: QrValue) => typeof value === "string" && ["true", "on", "1"].includes(value.trim().toLowerCase());

async function executeCallback(state: QrRunState, cmd: QrCommand, macros: Record<string, string> = {}): Promise<QrValue> {
  if (cmd.closures.length === 1) return runClosure(state, cmd.closures[0], {}, macros);
  if (cmd.closures.length > 1) throw new Error(`/${cmd.name}: 실행할 클로저는 하나여야 합니다.`);
  const value = expandValue(state, cmd.body);
  return runClosure(state, typeof value === "string" ? unquoteQrBody(value) : value.source, {}, macros);
}

async function runConditional(state: QrRunState, cmd: QrCommand): Promise<QrValue> {
  let data: any;
  try { data = JSON.parse(qrText(state.pipe)); } catch { /* 첫 조건 */ }
  const key = "_LALIB_ife_scope";
  if (cmd.name === "ife") {
    const id = uuidv4();
    if (state.scope.locals.hasOwn(key)) state.scope.locals.set(key, id); else state.scope.locals.declare(key, id);
    data = { if: false, isHandled: false, scope: id };
  } else {
    if (data?.if === undefined) return state.pipe;
    if (cmd.name !== "then" && data.scope !== state.scope.locals.get(key)) return "";
    if (data.isHandled) return state.pipe;
  }
  if (cmd.name === "else" || cmd.name === "then") {
    return Boolean(data.if) === (cmd.name === "then") ? executeCallback(state, cmd) : state.pipe;
  }
  if (cmd.name === "elseif" && data.if) return state.pipe;
  let condition: unknown;
  let then: string | undefined;
  if (cmd.body.trim()) {
    condition = expressionFor(state, cmd, cmd.body)();
    then = cmd.closures[0];
  } else {
    if (!cmd.closures.length) throw new Error(`/${cmd.name}: 조건이 필요합니다.`);
    condition = isTrueResult(await runClosure(state, cmd.closures[0]));
    then = cmd.closures[1];
  }
  data.if = condition;
  data.isHandled = false;
  if (condition && then !== undefined) return runClosure(state, then);
  return JSON.stringify(data);
}

async function runSelection(state: QrRunState, cmd: QrCommand, arg: (key: string) => string): Promise<QrValue> {
  const parts = splitQrFirstArgument(cmd.body);
  const legacy = cmd.named.var !== undefined || cmd.named.globalvar !== undefined || cmd.named.list !== undefined;
  const targetName = expand(state, parts.first);
  const stored = cmd.name === "sorte" ? state.scope.locals.has(targetName) ? qrText(state.scope.locals.get(targetName)) : state.vars[targetName] ?? state.globals[targetName] : undefined;
  const input = legacy ? (arg("var") ? state.vars[arg("var")] : undefined) ?? (arg("globalvar") ? state.globals[arg("globalvar")] : undefined) ?? arg("list") : stored ?? targetName;
  const list = JSON.parse(input);
  if (!list || typeof list !== "object" || (["sorte", "groupby"].includes(cmd.name) && !Array.isArray(list))) throw new Error(`/${cmd.name}: 올바른 JSON 컬렉션이 필요합니다.`);
  let closure = cmd.closures[0];
  const tail = legacy ? cmd.body : parts.rest;
  if (closure === undefined && /^\{\{(?:var::|pipe)/.test(tail.trim())) {
    const value = expandValue(state, tail);
    if (typeof value !== "string") closure = value.source;
  }
  const names = closure === undefined ? [] : Object.keys(parseQrClosure(closure).defaults);
  if (cmd.name === "sorte") {
    const values = list.map((value: any) => typeof value === "string" && value.length && !Number.isNaN(Number(value)) ? Number(value) : value);
    const items = values.map((value: any, index: number) => ({ value, key: value, index }));
    if (cmd.named.key !== undefined) {
      const key = expandValue(state, cmd.named.key);
      if (typeof key !== "string") {
        for (const item of items) {
          item.key = await runClosure(state, key.source, {}, {
            item: typeof item.value === "string" ? item.value : JSON.stringify(item.value), index: String(item.index),
          });
          if (state.aborted || state.breakRequested) return "";
        }
      }
    }
    const extras: Record<string, unknown> = {};
    const expression = closure === undefined ? expressionFor(state, cmd, tail || "a <=> b", extras) : undefined;
    const lookup: number[][] = [];
    if (closure !== undefined) {
      if (names.length < 2) throw new Error("/sorte: 비교 클로저에 두 인자를 선언해 주세요.");
      for (let a = 0; a < values.length; a++) {
        lookup[a] = [];
        for (let b = 0; b < values.length; b++) {
          if (a === b) continue;
          const encode = (value: any) => typeof value === "string" ? value : JSON.stringify(value);
          lookup[a][b] = Number(await runClosure(state, closure, { [names[0]]: encode(items[a].key), [names[1]]: encode(items[b].key) }));
          if (state.aborted) return "";
        }
      }
    }
    items.sort((a: any, b: any) => {
      if (closure !== undefined) return lookup[a.index][b.index] ?? 0;
      extras.a = a.key; extras.b = b.key; return Number(expression!());
    });
    const result = JSON.stringify(items.map((item: any) => item.value));
    if (stored !== undefined) {
      if (state.scope.locals.has(targetName)) state.scope.locals.set(targetName, result);
      else if (state.vars[targetName] !== undefined) { state.vars[targetName] = result; state.varsDirty = true; }
      else { state.globals[targetName] = result; state.globalsDirty = true; }
    }
    return result;
  }
  if (!names.length) names.push("item");
  if (names.length === 1) names.push("index");
  const extras: Record<string, unknown> = {};
  const expression = closure === undefined ? expressionFor(state, cmd, tail, extras) : undefined;
  const entries = Object.entries(list);
  if (cmd.name === "find" && isTrueResult((arg("last") || (cmd.named.last !== undefined ? "true" : "false")))) entries.reverse();
  const output: any = cmd.name === "groupby" || !Array.isArray(list) ? Object.create(null) : [];
  state.breakDepth++;
  try {
    for (const [index, item] of entries) {
      const value = typeof item === "string" ? item : JSON.stringify(item);
      extras.item = value; extras.index = index;
      const outcome = closure !== undefined ? await runClosure(state, closure, { [names[0]]: value, [names[1]]: index }, { item: value, index }) : String(expression!());
      if (state.aborted || state.breakRequested) break;
      if (cmd.name === "groupby") {
        const key = qrText(outcome);
        if (!Object.prototype.hasOwnProperty.call(output, key)) output[key] = [];
        output[key].push(item);
      } else if (isTrueResult(outcome)) {
        if (cmd.name === "find") return isTrueResult(arg("index") || (cmd.named.index !== undefined ? "true" : "false")) ? index : value;
        if (Array.isArray(output)) output.push(item); else output[index] = item;
      }
    }
    return cmd.name === "find" ? "" : JSON.stringify(output);
  } finally { state.breakDepth--; state.breakRequested = false; }
}

/**
 * `/input <질문>` — ST 동작 그대로 **확인과 취소를 구별한다**.
 *  - 확인: 적은 값을 반환. **비워 둔 채 확인해도 스크립트는 계속 간다**(빈 값이 곧 답).
 *  - 취소(Esc/닫기/취소 버튼): 스크립트 전체를 중단한다. 뒤 커맨드를 돌리지 않는다.
 *
 * 둘 다 ""로 뭉개면 "안 적고 확인"과 "그만두기"가 같아져, 확인을 눌러도 취소처럼
 * 끝나 버린다.
 */
function runInput(
  state: QrRunState,
  question: string,
  initial: string
): Promise<string | null> {
  // 취소는 null 로 돌려준다(호출부가 onCancel 을 고른다). 스크립트를 중단하지 않는다(ST 와 같다).
  return new Promise((resolve) => {
    new PromptModal(
      state.plugin.app,
      question || "입력",
      "",
      initial,
      (value) => resolve(value)
    ).open();
  });
}

/**
 * `/buttons labels=["A","B"] <질문>` — 버튼 팝업을 띄우고 **누른 버튼의 라벨**을
 * 돌려준다. 취소/닫기는 ""(스크립트는 계속) — 실물 QR 은 그 뒤 `/if` 로 빈 값을
 * 판정하는 구조라 여기서 중단하면 취소 안내가 안 뜬다(`/input` 과 다른 점).
 */
function runButtons(
  state: QrRunState,
  cmd: QrCommand,
  question: string
): Promise<string> {
  const labels = parseQrLabels(
    cmd.named.labels === undefined ? "" : expand(state, cmd.named.labels)
  );
  if (labels.length === 0) return Promise.resolve("");
  return new Promise((resolve) => {
    new ChoiceModal(
      state.plugin.app,
      question || "선택",
      "",
      labels.map((text) => ({ text, value: text })),
      (value) => resolve(value ?? "")
    ).open();
  });
}

/**
 * `/inject id= position= depth= role= ephemeral= <텍스트>` — 다음 생성에 얹을
 * 지시문을 심는다. 삽입 자체는 `planSessionRequest` 가 확장 custom 슬롯과 같은
 * 기계로 처리한다(QR 전용 삽입 경로 없음). 메모리 전용이라 껐다 켜면 사라진다.
 */
function runInject(
  state: QrRunState,
  cmd: QrCommand,
  arg: (key: string) => string,
  text: string
): string {
  const file = state.host.sessionFile();
  if (!file) return "";
  const pos = arg("position").trim().toLowerCase();
  const depthArg = Number(arg("depth") || "4");
  const roleArg = arg("role").trim().toLowerCase();
  // ST injectCallback: id 가 없으면 새 id(겹쳐 쓰지 않는다), 기본 위치 after·깊이 4, 반환값은 id.
  const id = arg("id").trim() || uuidv4().slice(0, 8);
  setQrInjection(file, {
    id,
    text,
    // before = 메인 프롬프트·캐릭터 정의 앞, after(기본) = 캐릭터 정의 뒤, chat = 히스토리 깊이,
    // none = 프롬프트에 넣지 않음(scan 이면 로어북 키워드 검색에만 쓰인다).
    position: pos === "chat" ? "at_depth" : pos === "before" ? "before_char" : pos === "none" ? "none" : "after_char",
    depth: Number.isFinite(depthArg) ? Math.max(0, depthArg) : 4,
    role: roleArg === "user" || roleArg === "assistant" ? roleArg : "system",
    scan: isQrFlagOn(cmd.named.scan, arg("scan")),
    // ST 기본은 지속. `ephemeral` 이 켜져 있으면 다음 생성 한 번 뒤 사라진다.
    // 실물 QR 은 `ephemeral=on` 으로 적는다 — `true|1` 만 보면 **영구 주입**이 되어
    // 버튼을 한 번 누른 뒤 모든 생성에 그 지시가 계속 따라붙는다(세션 오염).
    ephemeral: isQrFlagOn(cmd.named.ephemeral, arg("ephemeral")),
  });
  return id;
}

/**
 * `/sendas name="X" <내용>` — 그 인물의 발화로 세션에 남긴다(AI 호출 없음).
 * 챗 세션은 말풍선 하나, 소설 세션은 본문에 이어지는 한 문단이다.
 *
 * 이름 처리 두 갈래:
 *  - 그룹 멤버와 이름이 맞으면 발화자 귀속(`node.speaker`) — 라벨·아바타·다음 발화자
 *    판정이 일반 생성과 같아진다.
 *  - 멤버가 아니면(가십지·마법 신문 같은 **익명 발화자**) 이름을 `node-meta.json` 에
 *    이름표로 남긴다. 예전엔 이 이름이 그냥 버려져 캐릭터 본인의 말풍선으로 떴다.
 *    **본문에 `이름:` 접두어를 박지 않는다** — 본문은 문자 오프셋 기준이라 접두어가
 *    편집/번역/삽화 앵커를 전부 밀어낸다.
 */
/**
 * `/send <내용>` — 유저 발화로 대화에 남긴다. **생성은 하지 않는다**(ST 동작 그대로).
 * `/sendas` 의 유저 판이라 같은 append 경로를 쓰고 author/kind 만 다르다.
 */
async function runSend(state: QrRunState, text: string): Promise<string> {
  const file = state.host.sessionFile();
  if (!file || !text.trim()) return text;
  const appended = await appendSessionMessage(state, file, text, "user");
  // 유저 발화는 생성이 아니므로 유저 입력 훅 — 뷰의 입력 경로와 같은 규약.
  if (appended) {
    await state.plugin.extensions.runUserText({
      sessionFile: file,
      nodeId: appended.nodeId,
      text: appended.text,
    });
  }
  return text;
}

/** 임포트 형식 → 사용자에게 보일 이름. */
const IMPORT_FORMAT_LABELS: Partial<Record<ImportFormat, string>> = {
  "charactercard-v3": "캐릭터 카드",
  "charactercard-v2": "캐릭터 카드",
  "charactercard-v1": "캐릭터 카드",
  charx: "캐릭터 카드(CHARX)",
  "sillytavern-worldinfo": "로어북",
  "novelai-lorebook": "로어북",
  "sillytavern-prompt-preset": "프롬프트 세트",
  "sillytavern-quick-reply": "빠른 답장 세트",
  "sillytavern-regex": "정규식 스크립트",
  "novelai-scenario": "시나리오",
  "novelai-story": "세션",
};

/**
 * `/download name=<파일명> ext=<확장자>` — 앞 커맨드가 넘긴 텍스트를 파일로 만든다.
 *
 * **저장은 언제나 볼트 안**(`GGAI/DOWNLOADS/`)이다 — 브라우저 다운로드는 모바일
 * 옵시디언에서 막히지만 볼트 파일은 어느 기기에서나 열고 옮길 수 있다. 저장한 뒤
 * 내용이 우리가 아는 형식이면(캐릭터 카드/로어북/프롬프트 세트 등) 그 자리에서
 * **바로 임포트**할지 물어본다 — 카드를 뽑아 놓고 다시 가져오기를 찾아 헤매지 않게.
 * 데스크톱에서는 OS 다운로드 폴더로 보내는 선택지도 함께 준다(외부 앱으로 옮기기).
 */
async function runDownload(
  state: QrRunState,
  name: string,
  ext: string,
  text: string
): Promise<string> {
  if (!text.trim()) {
    new Notice("내보낼 내용이 없습니다.");
    return text;
  }
  // 파일명에 경로 구분자가 섞이면 저장이 실패한다 — 이름만 남긴다.
  const base =
    unquoteQrBody(name).trim().replace(/[\\\/:*?"<>|]/g, "_") || "download";
  const suffix = unquoteQrBody(ext).trim().replace(/^\./, "") || "txt";
  const filename = `${base}.${suffix}`;

  let path: string;
  try {
    path = await state.plugin.store.saveDownloadFile(base, suffix, text);
  } catch (err) {
    new Notice(
      `저장 실패: ${err instanceof Error ? err.message : String(err)}`
    );
    return text;
  }

  const format = detectDownloadFormat(text);
  const label = format ? IMPORT_FORMAT_LABELS[format] : undefined;
  const buttons: { text: string; value: string; cta?: boolean }[] = [];
  if (label) buttons.push({ text: `${label}로 가져오기`, value: "import", cta: true });
  // 파일을 **밖으로** 빼는 길은 기기마다 다르다 — 플랫폼으로 단정하지 않고 실제로
  // 쓸 수 있는 수단만 띄운다. 데스크톱은 OS 다운로드 폴더, 모바일은 공유 시트.
  // 둘 다 없어도 볼트 파일은 이미 저장돼 있으므로 파일을 잃지 않는다.
  if (!Platform.isMobile) {
    buttons.push({ text: "다운로드 폴더로 보내기", value: "download" });
  } else if (canShareFile()) {
    buttons.push({ text: "다른 앱으로 보내기", value: "share" });
  }
  if (buttons.length === 0) {
    new Notice(`저장했습니다: ${path}`);
    return text;
  }

  const choice = await new Promise<string | null>((resolve) => {
    new ChoiceModal(
      state.plugin.app,
      "내보내기 완료",
      `볼트에 저장했습니다: ${path}` +
        (label ? ` · ${label} 형식이라 바로 가져올 수 있습니다.` : ""),
      buttons,
      resolve
    ).open();
  });

  if (choice === "import") {
    const result = await state.plugin.store.importFile(
      new TextEncoder().encode(text),
      filename
    );
    new Notice(
      result.kind === "error"
        ? `가져오기 실패: ${result.error}`
        : `가져왔습니다: ${filename}`
    );
  } else if (choice === "download") {
    downloadExport(filename, text, mimeOfExt(suffix));
  } else if (choice === "share") {
    await shareFile(filename, text, mimeOfExt(suffix), path);
  } else {
    new Notice(`저장했습니다: ${path}`);
  }
  return text;
}

function mimeOfExt(ext: string): string {
  return ext.toLowerCase() === "json" ? "application/json" : "text/plain";
}

/**
 * 모바일 공유 시트를 쓸 수 있는가 — **플랫폼이 아니라 기능으로** 판단한다.
 * 옵시디언 모바일은 웹뷰라 브라우저 다운로드(`<a download>`)가 통하지 않는 대신
 * 공유 시트가 열리는 경우가 있고, 버전/OS 마다 다르다. 있으면 쓰고 없으면 안 띄운다.
 */
function canShareFile(): boolean {
  const nav = navigator as Navigator & {
    canShare?: (data: unknown) => boolean;
  };
  return typeof nav.share === "function";
}

/**
 * 만든 파일을 다른 앱으로 보낸다(모바일 공유 시트). 파일 공유가 막혀 있으면 텍스트
 * 공유로 내려앉고, 그마저 안 되면 볼트 경로를 안내한다 — 어느 경우에도 파일은
 * 이미 볼트에 저장돼 있다.
 */
async function shareFile(
  filename: string,
  text: string,
  mime: string,
  path: string
): Promise<void> {
  const nav = navigator as Navigator & {
    canShare?: (data: unknown) => boolean;
    share?: (data: unknown) => Promise<void>;
  };
  try {
    const file = new File([text], filename, { type: mime });
    if (nav.canShare?.({ files: [file] })) {
      await nav.share?.({ files: [file], title: filename });
      return;
    }
    await nav.share?.({ title: filename, text });
  } catch (err) {
    // 사용자가 공유 시트를 닫은 것도 여기로 온다 — 실패로 떠들지 않는다.
    new Notice(`볼트에 저장돼 있습니다: ${path}`);
  }
}

/** 내용이 우리가 아는 임포트 형식인가 — JSON 이 아니거나 모르는 형식이면 null. */
function detectDownloadFormat(text: string): ImportFormat | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const format = detectFormat(data);
  return format === "unknown" ? null : format;
}

async function runSendAs(
  state: QrRunState,
  name: string,
  text: string
): Promise<string> {
  const file = state.host.sessionFile();
  if (!file || !text.trim()) return text;
  const appended = await appendSessionMessage(state, file, text);
  if (!appended) return text;

  const { session, nodeId } = appended;
  const expectedSpeaker = session.nodes[nodeId]?.speaker;
  const speakerId = await resolveSpeakerId(state, session, name);
  if (speakerId) {
    const accepted = state.plugin.store.setSessionNodeSpeaker(session, {
      nodeId, expectedSpeaker, speaker: speakerId,
    });
    if (!accepted.ok) throw new Error("QR 메시지의 발화자를 지정하지 못했습니다.");
    await state.plugin.store.saveSession(file, session);
  } else if (name && name !== (state.macro.char ?? "")) {
    await state.plugin.store.patchSessionNodeMeta(file, nodeId, {
      speakerName: name,
    });
  }
  // 발화자 귀속까지 확정한 뒤 마무리 파이프 — 이어쓰기와 같은 후처리를 받는다.
  await runGenerationPipe(state, file, appended);
  return text;
}

/** `appendSessionMessage` 결과 — 호출부가 노드에 더 얹고 마무리 파이프를 돌릴 재료. */
interface AppendedMessage {
  session: StellaSession;
  nodeId: string;
  /** 붙기 직전까지의 본문 — 생성-완료 훅이 "이번에 새로 생긴 구간"을 가르는 기준. */
  parentText: string;
  /** 실제로 저장된 텍스트 (AI 발화는 저장 원문 정규식이 적용된 뒤). */
  text: string;
}

/**
 * 본문 끝에 발화 노드 하나를 붙인다 (`/sendas` `/comment` `/impersonate` `/send` 공용).
 *
 * AI 발화는 **저장 전에 저장 원문(raw) 정규식**을 거친다 — 소설 뷰·챗 뷰·선채팅의
 * 생성 마무리와 같은 처리다. QR 산출물만 정규식을 안 타면 마법 신문·가십지 같은
 * 결과물에서 사용자가 걸어 둔 치환이 통째로 빠진다.
 */
async function appendSessionMessage(
  state: QrRunState,
  file: string,
  text: string,
  /** 누구의 발화로 남길지. 기본은 AI(`/sendas` `/comment` `/impersonate`), `/send` 만 유저다. */
  author: "ai" | "user" = "ai"
): Promise<AppendedMessage | null> {
  const plugin = state.plugin;
  await plugin.flushSessionEdits(file);
  const session = await plugin.store.getSession(file).catch(() => null);
  if (!session) return null;

  const saved =
    author === "ai" ? await applyRawRegexToGeneration(plugin, file, text) : text;
  if (!saved.trim()) return null;

  const parentId = session.meta.activeLeafId;
  // body-raw: 앞에 구분자를 넣을지만 본다(본문이 비었는가) — 저장 원문 기준.
  const parentText = spansToText(buildSpans(session, parentId));
  const sep =
    parentText.length === 0
      ? ""
      : session.meta.mode === "chat"
        ? CHAT_MESSAGE_SEPARATOR
        : "\n";
  const node: SessionNode = {
    id: uuidv4(),
    parent: parentId,
    kind: author === "user" ? "user-write" : "ai-continue",
    patches: [{ op: "append", spans: [{ author, text: sep + saved }] }],
    createdAt: Date.now(),
  };
  const accepted = plugin.store.appendSessionMessage(session, {
    expectedLeafId: parentId, expectedText: parentText, node,
  });
  if (!accepted.ok) throw new Error("세션이 변경되었거나 생성 중이어서 QR 메시지를 추가하지 못했습니다.");
  await plugin.store.saveSession(file, session);
  return { session, nodeId: node.id, parentText, text: saved };
}

/**
 * QR 이 남긴 AI 발화의 **마무리 파이프** — 이어쓰기가 끝날 때 도는 것과 같은 훅
 * (자동 번역·자동 삽화·자동 요약·로어북 자동 생성·반복 표현·폰·알림).
 * 선채팅 서비스와 같은 규약이다 — 확장마다 별도 실행 경로를 만들지 않는다.
 *
 * `/comment` 처럼 AI 에게 숨긴 노드도 그대로 통과시킨다: 숨김은 "전송본에서 빼기"라
 * 요약·로어북 자동 생성은 본문 통로에서 알아서 빠지고, 화면에 보이는 번역·삽화만 붙는다.
 */
async function runGenerationPipe(
  state: QrRunState,
  file: string,
  appended: AppendedMessage
): Promise<void> {
  await state.plugin.extensions.runGenerationComplete({
    sessionFile: file,
    nodeId: appended.nodeId,
    generatedText: appended.text,
    parentText: appended.parentText,
    profile: resolveSessionProfile(state, appended.session),
  });
}

/** 훅에 실어 보낼 생성 프로필 — 세션 활성 프로필 → 기본 프로필 순. */
function resolveSessionProfile(
  state: QrRunState,
  session: StellaSession
): GenerationProfileLite {
  const ai = state.plugin.ai;
  const found =
    ai.getProfileById(session.meta.modelProfileId) ??
    ai.getDefaultChatProfile() ??
    ai.getDefaultGenerationProfile();
  return (
    found ?? { id: "", name: "", kind: "chat", provider: "", model: "" }
  );
}

/** `/sendas name=` 의 이름 → 그룹 멤버 시나리오 id (아니면 null = 호스트 발화). */
async function resolveSpeakerId(
  state: QrRunState,
  session: { meta: { groupId?: string } },
  name: string
): Promise<string | null> {
  const groupId = session.meta.groupId;
  if (!groupId || !name) return null;
  const group = await state.plugin.store.getGroupById(groupId).catch(() => null);
  if (!group) return null;
  const scenarios = await state.plugin.store.getScenarios().catch((): Awaited<ReturnType<typeof state.plugin.store.getScenarios>> => []);
  const lower = name.trim().toLowerCase();
  for (const member of group.group.members) {
    const sc = scenarios.find(
      (i) => i.scenario.data.extensions?.stella?.id === member.scenarioId
    );
    if ((sc?.scenario.data.name ?? "").trim().toLowerCase() === lower) {
      return member.scenarioId;
    }
  }
  return null;
}

/**
 * `/impersonate <지시>` — AI 가 **유저 대신** 다음 발언을 써 준다(대필).
 *
 * 결과는 **AI 생성 노드**로 본문에 남는다 — 프롬프트만 다를 뿐 이어쓰기와 같은 생성이라,
 * 정규식·자동 번역·자동 삽화·요약이 이어쓰기와 똑같이 붙고 분기 지도에서 재생성도 된다.
 * (예전엔 유저 초고로만 붙어 이 파이프들과 따로 놀았다.)
 *
 * 챗 세션에서는 말풍선이 캐릭터 쪽에 서므로 **누구의 말인지 이름표**를 달아 준다
 * (`/sendas` 의 익명 발화자와 같은 기계 — 본문에는 접두어를 박지 않는다).
 */
async function runImpersonate(state: QrRunState, extra: string): Promise<string> {
  const macro = state.macro;
  // 지시문은 편집 가능한 미디어 프롬프트(impersonate)에서 온다 — 코드에 숨긴 지시문을 쓰지 않는다.
  const template = resolveMediaPrompt("impersonate", state.plugin.data.impersonatePromptId,
    state.plugin.data.mediaPrompts)?.prompt ?? "";
  const instruction = applyMacros(template.split("{{extra}}").join(extra ? ` ${extra}` : ""),
    { ...macro, user: macro.user || "the user" });
  const text = await runGen(state, instruction, { asMessage: true });
  if (!text) return "";
  const file = state.host.sessionFile();
  if (!file) return text;
  const appended = await appendSessionMessage(state, file, text);
  if (!appended) return text;
  if (appended.session.meta.mode === "chat" && macro.user) {
    await state.plugin.store.patchSessionNodeMeta(file, appended.nodeId, {
      speakerName: macro.user,
    });
  }
  await runGenerationPipe(state, file, appended);
  return text;
}

/**
 * `/comment <내용>` — 그 스토리 지점에 **본문으로** 남기되 AI 에는 안 보낸다
 * (ST: "adds a hidden comment that is displayed in the chat but is not visible to
 * the prompt"). 그래서 다른 발화와 똑같이 말풍선/문단으로 보이고, 전송본에서만 빠진다.
 *
 * 예전에는 본문 밖 노트(`notes.json`)로 남겼는데, 그러면 QR 을 "프롬프트 숏컷"으로 쓰는
 * 카드들이 기대하는 자리(대화 로그)에 결과가 없어 호환이 깨졌다. 이미 쌓인 노트는
 * 그대로 표시된다(레거시 유지) — 새로 만들지 않을 뿐이다.
 *
 * `<details><summary>` 는 원시 HTML 로 렌더하지 않고 제목/본문만 뽑는다(QR 스펙.md).
 */
async function runComment(state: QrRunState, text: string): Promise<string> {
  const file = state.host.sessionFile();
  if (!file || !text.trim()) return text;
  const { title, body } = parseDetailsBlock(text);
  const content = title ? `${title}\n${body}` : body;
  if (!content.trim()) return text;
  const appended = await appendSessionMessage(state, file, content);
  if (!appended) return text;
  await state.plugin.store.patchSessionNodeMeta(file, appended.nodeId, {
    hidden: true,
  });
  // 숨김을 확정한 뒤 파이프 — 요약/로어북은 본문 통로에서 알아서 빠지고,
  // 화면에 보이는 번역·삽화만 붙는다.
  await runGenerationPipe(state, file, appended);
  return text;
}

/**
 * `/trigger [발화자]` — 유저 메시지 없이 생성 1회 (ST: 전송 버튼을 누른 것과 같다).
 * 앞에 `/inject` 로 심어 둔 지시문이 이번 전송에 그대로 실린다.
 * 실행 경로는 뷰가 소유한다 — 챗은 전송, 소설은 이어쓰기. 별도 생성 경로를 만들지 않는다.
 */
async function runTrigger(state: QrRunState, speaker: string): Promise<string> {
  if (!state.host.sessionFile()) return "";
  if (!state.host.triggerGeneration) {
    // 세션창이 아닌 데서 실행된 경우 — 조용히 넘기지 않고 건너뜀 안내에 합류시킨다.
    state.skipped.add("trigger");
    return "";
  }
  await state.host.triggerGeneration(speaker || undefined);
  return "";
}

/**
 * `/hide <번호|시작-끝>` / `/unhide …` — 그 메시지를 화면에는 남기고 **전송본에서만**
 * 뺀다(ST 와 같은 의미, `node-meta.json`). 번호는 챗 메시지 순번(0부터, 음수는 끝에서).
 *
 * 우리 추가: **번호를 안 적으면 마지막으로 붙은 본문 덩어리**를 대상으로 한다 —
 * 소설 모드에는 메시지 번호 개념이 없어 이 형태가 유일한 진입점이다.
 * 번호를 적었는데 해석되는 메시지가 없으면 아무것도 하지 않는다.
 */
async function runHide(
  state: QrRunState,
  spec: string,
  hidden: boolean
): Promise<string> {
  const file = state.host.sessionFile();
  if (!file) return "";
  const plugin = state.plugin;
  await plugin.flushSessionEdits(file);
  const session = await plugin.store.getSession(file).catch(() => null);
  if (!session) return "";

  const trimmed = spec.trim();
  let targets: string[];
  if (!trimmed) {
    const msgs = buildChatMessages(session);
    targets = [msgs[msgs.length - 1]?.nodeId ?? session.meta.activeLeafId];
  } else {
    const msgs = buildChatMessages(session);
    targets = [
      ...new Set(
        parseMessageIndices(trimmed, msgs.length)
          .map((i) => msgs[i]?.nodeId)
          .filter((id): id is string => !!id)
      ),
    ];
  }
  for (const nodeId of targets) {
    await plugin.store.patchSessionNodeMeta(file, nodeId, { hidden });
  }
  return "";
}

/**
 * `/rand [round=round|ceil|floor] [from=0] [to=1] [최대값]` — ST 그대로.
 * 맨 인자 하나는 `to` 다(`/rand 10` = 0~10). 범위는 양끝 포함이고 기본은 소수다 —
 * 정수가 필요하면 `round=` 를 쓴다(ST 문서와 같은 규칙).
 */
function runRand(
  state: QrRunState,
  cmd: QrCommand,
  arg: (key: string) => string
): string {
  const num = (raw: string, fallback: number) => {
    const n = Number.parseFloat(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  const bare = unquoteQrBody(expand(state, cmd.body)).trim();
  const from = num(arg("from"), 0);
  const to = num(arg("to"), bare ? num(bare, 1) : 1);
  const value = from + Math.random() * (to - from);
  switch (arg("round").trim().toLowerCase()) {
    case "ceil":
      return String(Math.ceil(value));
    case "floor":
      return String(Math.floor(value));
    case "round":
      return String(Math.round(value));
    default:
      return String(value);
  }
}

/**
 * `/gen <지시문>` — 세션의 평소 컨텍스트 뒤에 지시문을 얹어 한 번 생성한다.
 * 결과는 세션에 저장하지 않고 파이프로만 넘긴다(ST `/gen` 과 같은 성격).
 * 전송본은 `planSessionRequest` 단일 경로 — 미리보기와 같은 payload 를 그대로 쓴다.
 */
async function runGen(state: QrRunState, prompt: string, opts?: { asMessage?: boolean }): Promise<string> {
  const file = state.host.sessionFile();
  if (!file || !prompt.trim()) return "";
  const plugin = state.plugin;
  if (!plugin.ai.isAvailable()) {
    new Notice("GGAI Core 가 활성화되어 있지 않습니다.");
    state.aborted = true;
    return "";
  }
  // 열린 세션창의 미저장 편집 커밋 — 방금 쓴 본문이 컨텍스트에서 빠지지 않게.
  await plugin.flushSessionEdits(file);
  const plan = await planSessionRequest(plugin, file);
  if ("error" in plan) {
    new Notice(plan.error);
    state.aborted = true;
    return "";
  }

  // 본문 출력 제한은 물려받지 않는다 — 그건 "본문을 한 번에 이만큼만 써라"는
  // 분량 설정이고, /gen 은 용도가 다른 부산물이라 긴 결과가 중간에 잘린다.
  // 샘플링(temperature 등)은 세션 느낌을 유지하려고 그대로 쓴다.
  const params = withoutOutputCap(plan.paramsOverride);

  // "생성 중" 토스트는 만들지 않는다 — Core 가 `label` + 모델명으로 띄운다(CLAUDE.md 7).
  const res =
    plan.payload.kind === "chat"
      ? await plugin.ai.chat({
          profileId: plan.profile.id,
          messages: [...plan.payload.messages, { role: "user", content: prompt }],
          paramsOverride: params,
          label: "빠른 답장 /gen",
        })
      : // 텍스트 컴플리션 프로필 — 전송본 문자열 뒤에 지시문을 이어 붙인다.
        await plugin.ai.generate({
          profileId: plan.profile.id,
          prompt: `${plan.payload.prompt}\n\n${prompt}`,
          paramsOverride: params,
          label: "빠른 답장 /gen",
        });
  if (!opts?.asMessage) return (res.text ?? "").trim();
  // 본문 메시지로 붙일 결과(/impersonate)는 생성 엔진과 같은 마무리를 받는다(그룹 이름 턴·미완성 문장).
  // 저장 원문 정규식은 뒤의 appendSessionMessage 가 적용한다.
  const session = await plugin.store.getSession(file);
  return finishSingleMessage({
    text: res.text ?? "",
    names: plan.payload.kind === "chat" ? plan.payload.names : undefined,
    trimIncomplete: session?.meta.trimIncomplete === true,
  });
}

/**
 * 매크로 치환 — 현재 변수 + 실행 시점 값. `{{setvar::}}` 로 바뀐 값도 되돌려 받는다.
 *
 * 실행 시점 값(`{{pipe}}` / `{{groupnotmuted}}`)은 변수처럼 넘기되 **세션 변수로
 * 되돌려 쓰지 않는다** — 스크립트가 저장하지 않은 값이 변수 목록에 눌러앉으면 안 된다.
 * `{{groupnotmuted}}`(ST: 지금 말할 차례인 멤버)는 실물 QR 이 `/sendas name=` 에 쓴다 —
 * 우리는 그 세션의 캐릭터 이름으로 푼다(그룹이면 호스트).
 */
const RUNTIME_MACRO_KEYS = new Set(["pipe", "groupnotmuted"]);

function expressionFor(state: QrRunState, cmd: QrCommand, source: string, extra: Record<string, unknown> = {}): () => unknown {
  const args = Object.fromEntries(Object.keys(cmd.named).filter(key => !key.startsWith("_")).map(key => [key, expandValue(state, cmd.named[key])]));
  const read = (name: string): unknown => {
    if (Object.prototype.hasOwnProperty.call(extra, name)) return extra[name];
    if (Object.prototype.hasOwnProperty.call(args, name)) return args[name];
    if (name === "pipe") return state.pipe;
    if (state.scope.locals.has(name)) return state.scope.locals.get(name);
    return state.vars[name] ?? state.globals[name] ?? "";
  };
  return compileQrExpression(source, {
    read,
    macro: text => expand(state, text),
    write: (name, value, increment) => {
      if (increment && Object.prototype.hasOwnProperty.call(extra, name)) { extra[name] = value; return; }
      if (increment && Object.prototype.hasOwnProperty.call(args, name)) { args[name] = value; return; }
      if (increment && name === "pipe") { args.pipe = value; return; }
      const [base, ...parts] = name.split(".");
      let result = value;
      if (parts.length) {
        let root: any;
        try { root = JSON.parse(String(read(base))); } catch { root = /^\d+$/.test(parts[0]) ? [] : {}; }
        let target = root;
        parts.forEach((part, index) => {
          if (index === parts.length - 1) Object.defineProperty(target, part, { value, writable: true, configurable: true, enumerable: true });
          else {
            if (!Object.prototype.hasOwnProperty.call(target, part)) Object.defineProperty(target, part, { value: {}, writable: true, configurable: true, enumerable: true });
            target = target[part];
          }
        });
        result = JSON.stringify(root);
      }
      if (state.scope.locals.has(base)) state.scope.locals.set(base, result);
      else if (state.vars[base] !== undefined) { state.vars[base] = result; state.varsDirty = true; }
      else if (state.globals[base] !== undefined) { state.globals[base] = result; state.globalsDirty = true; }
      else state.scope.locals.declare(base, result);
    },
  });
}

/** 완전한 값 매크로는 문자열로 바꾸지 않고 클로저 정체성을 유지한다. */
function expandValue(state: QrRunState, source: string): QrValue {
  if (source.trim().startsWith("{:")) {
    const parsed = parseQrScript(`/run ${source}`);
    if (parsed.length !== 1 || parsed[0].body || parsed[0].closures.length !== 1) throw new Error("클로저 값의 형식이 올바르지 않습니다.");
    return { kind: "closure", source: parsed[0].closures[0] };
  }
  const match = /^\{\{(pipe|var::([^{}]+))\}\}$/.exec(source.trim());
  if (match?.[1] === "pipe") return state.pipe;
  if (match?.[2]) {
    const [name, ...index] = match[2].split("::");
    return state.scope.locals.get(name, index.length ? index.join("::") : undefined);
  }
  return expand(state, source);
}

function runScopedVariable(state: QrRunState, cmd: QrCommand, arg: (key: string) => string): QrValue {
  if (cmd.closures.length > 1) throw new Error(`/${cmd.name}: 값은 클로저 하나여야 합니다.`);
  const named = cmd.named.key !== undefined;
  const parts = named ? { first: arg("key"), rest: cmd.body } : splitQrFirstArgument(cmd.body);
  const name = named ? parts.first : expand(state, parts.first);
  if (!name) throw new Error(`/${cmd.name}: 변수 이름이 필요합니다.`);
  const explicitValue = parts.rest.trim() !== "" || cmd.closures.length > 0;
  const hasPipeValue = named && !cmd.body.trim() && !cmd.closures.length && state.implicitPipe;
  const hasValue = explicitValue || hasPipeValue;
  const value: QrValue = cmd.closures.length
    ? { kind: "closure", source: cmd.closures[0] }
    : hasPipeValue ? state.pipe : unquoteScopedValue(expandValue(state, parts.rest));
  if (cmd.name === "let") {
    state.scope.locals.declare(name, hasValue ? value : "");
    return hasValue ? value : "";
  }
  const index = cmd.named.index === undefined ? undefined : arg("index");
  if (!hasValue) return state.scope.locals.get(name, index);
  state.scope.locals.set(name, value, index, cmd.named.as === undefined ? undefined : arg("as"));
  return value;
}

function unquoteScopedValue(value: QrValue): QrValue {
  return typeof value === "string" ? unquoteQrBody(value) : value;
}

function expand(state: QrRunState, text: string): string {
  if (!text) return "";
  if (typeof state.pipe !== "string" && /(?<!\\)\{\{pipe\}\}/.test(text)) {
    throw new Error("클로저 파이프를 문자열에 삽입할 수 없습니다. 값으로 전달하거나 /run으로 실행해 주세요.");
  }
  // 스코프 매크로를 임시 토큰으로 보호한다. 삽입된 값 안의 매크로를 재실행하지 않는다.
  const replacements: string[] = [];
  let prefix = "";
  const scoped = text.replace(/(?<!\\)\{\{(arg::[^{}]+|var::[^{}]+|\$[^{}]+|item|index|exception|error|value)\}\}/g, (match, key: string) => {
    let value: string | undefined;
    if (key.startsWith("var::")) {
      const [name, ...index] = key.slice(5).split("::");
      value = qrText(state.scope.locals.get(name, index.length ? index.join("::") : undefined));
    }
    else value = state.scope.macros[key];
    if (value === undefined && !key.startsWith("arg::")) return match;
    if (!prefix) prefix = `\uE000${uuidv4()}:`;
    const token = `${prefix}${replacements.length}\uE001`;
    replacements.push(value ?? "");
    return token;
  });
  const variables: Record<string, string> = {
    // 전역 값은 `global::` 접두를 달고 얹힌다 — `{{getglobalvar::x}}` 가 이 자리를 읽는다.
    ...withGlobalScope(state.vars, state.globals),
    pipe: typeof state.pipe === "string" ? state.pipe : "",
    groupnotmuted: state.macro.char ?? "",
  };
  // 매크로 치환 **뒤에** 브레이스 이스케이프를 푼다 — `\{\{user\}\}` 는 "매크로로
  // 풀지 말고 글자 그대로"라는 뜻이라, 파싱에서 미리 풀면 여기서 진짜 이름으로 바뀐다
  // (카드 내보내기가 매크로 대신 페르소나 이름이 박힌 파일을 만든다).
  let out = unescapeQrBraces(applyMacros(scoped, { ...state.macro, variables }));
  replacements.forEach((value, index) => { out = out.split(`${prefix}${index}\uE001`).join(value); });
  for (const [k, v] of Object.entries(variables)) {
    if (RUNTIME_MACRO_KEYS.has(k)) continue;
    // 전역 값은 세션 변수로 되돌려 쓰지 않는다 — 넣는 순간 `global::x` 라는 이름의
    // 세션 변수가 생겨 session.json 에 새어 들어간다.
    if (k.startsWith(GLOBAL_VAR_PREFIX)) continue;
    if (state.vars[k] !== v) {
      state.vars[k] = v;
      state.varsDirty = true;
    }
  }
  return out;
}

/** 이름 매크로 재료 — `{{user}}` / `{{char}}` 만 있으면 실측 QR 은 충분히 돈다. */
async function buildQrMacroContext(
  plugin: StellaEnginePlugin,
  sessionFile: string | null
): Promise<MacroContext> {
  const { profile: user } = await plugin.resolveActiveUserProfile();
  const ctx: MacroContext = {
    user: user?.name?.trim() || "User",
    persona: user?.description ?? "",
  };
  if (!sessionFile) return ctx;
  // `{{lastMessage}}` / `{{lastCharMessage}}` — 실물 QR 이 "짱돌이가 방금 뽑아준 것"을
  // 그대로 집어 다음 커맨드로 넘길 때 쓴다(카드 JSON 내보내기).
  const session = await plugin.store.getSession(sessionFile).catch(() => null);
  if (session) {
    const { last, lastChar } = lastMessagesOf(session);
    ctx.lastMessage = last;
    ctx.lastCharMessage = lastChar;
  }
  const scenarioFile = scenarioFileOfSessionFile(sessionFile);
  if (!scenarioFile) return ctx;
  const scenarios = await plugin.store.getScenarios().catch((): Awaited<ReturnType<typeof plugin.store.getScenarios>> => []);
  const item = scenarios.find((i) => i.scenarioFile === scenarioFile);
  const data = item?.scenario.data;
  if (data) {
    ctx.char = (data.name ?? "").trim() || "Character";
    ctx.description = data.description ?? "";
    ctx.personality = data.personality ?? "";
    ctx.scenario = data.scenario ?? "";
  }
  return ctx;
}

/**
 * 활성 경로의 마지막 발화 / 마지막 **캐릭터(AI)** 발화.
 * 챗은 말풍선 단위, 소설은 노드가 스스로 붙인 글 단위다(노드 = 한 번의 생성).
 */
function lastMessagesOf(session: StellaSession): {
  last: string;
  lastChar: string;
} {
  if (session.meta.mode === "chat") {
    const log = buildChatLog(session);
    const lastChar = [...log].reverse().find((m) => m.role === "assistant");
    return {
      last: log[log.length - 1]?.content ?? "",
      lastChar: lastChar?.content ?? "",
    };
  }
  const path = pathToLeaf(session, session.meta.activeLeafId);
  let last = "";
  let lastChar = "";
  for (let i = path.length - 1; i >= 0; i--) {
    const text = nodeOwnText(path[i]).trim();
    if (!text) continue;
    if (!last) last = text;
    if (!lastChar && path[i].kind !== "user-write" && path[i].kind !== "user-edit") {
      lastChar = text;
    }
    if (last && lastChar) break;
  }
  return { last, lastChar };
}

/** GGAI/SCENARIOS/X/SESSIONS/Y/session.json → GGAI/SCENARIOS/X/scenario.json */
function scenarioFileOfSessionFile(sessionFile: string): string | null {
  const parts = sessionFile.split("/");
  if (parts.length < 6 || parts[parts.length - 3] !== "SESSIONS") return null;
  return parts.slice(0, -3).join("/") + "/scenario.json";
}

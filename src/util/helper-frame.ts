export interface HelperMessage {
  message_id: number; name: string; role: "user" | "assistant" | "system";
  is_hidden: boolean; message: string; data: Record<string, unknown>; extra: Record<string, unknown>;
}
export interface HelperFrameContext { messageId: number; iframeName: string; messages: HelperMessage[] }

/** 이 함수는 iframe 내부에 직렬화된다. 외부 모듈/호스트 객체를 참조하지 않는다. */
export function helperFrameBootstrap(initial: HelperFrameContext): void {
  let context = initial;
  let port: MessagePort | undefined;
  let disposed = false;
  let sequence = 0;
  const waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const queue: unknown[] = [];
  const send = (value: unknown) => { if (port) port.postMessage(value); else queue.push(value); };
  const request = (method: string, args: unknown[]): Promise<any> => {
    if (disposed) return Promise.reject(new Error("카드 스크립트 실행 화면이 종료되었습니다."));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error("Helper 요청의 응답 시간이 초과되었습니다.")); }, 300000);
      waiting.set(id, { resolve, reject, timer });
      send({ kind: "request", id, method, args });
    });
  };
  const fail = (message: string) => send({ kind: "error", message });
  window.addEventListener("error", event => fail(event.message));
  window.addEventListener("unhandledrejection", event => fail(String(event.reason?.message ?? event.reason)));
  const dispose = () => {
    if (disposed) return;
    send({ kind: "unload" });
    disposed = true;
    for (const item of waiting.values()) { clearTimeout(item.timer); item.reject(new Error("카드 스크립트 실행 화면이 종료되었습니다.")); }
    waiting.clear(); queue.length = 0; port?.close();
  };
  window.addEventListener("pagehide", dispose, { once: true });
  window.addEventListener("message", event => {
    if (event.source !== window.parent || event.data?.kind !== "stella-helper-connect" || !event.ports[0] || port || disposed) return;
    port = event.ports[0];
    port.onmessage = ({ data }) => {
      if (data?.kind === "context") { context = data.context; return; }
      if (data?.kind === "dispose") { dispose(); return; }
      if (data?.kind !== "response") return;
      const item = waiting.get(data.id);
      if (!item) return;
      waiting.delete(data.id); clearTimeout(item.timer);
      if (data.error) item.reject(new Error(data.error)); else item.resolve(data.value);
    };
    port.start();
    queue.splice(0).forEach(value => port!.postMessage(value));
    reportHeight();
  });
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  const api = {
    triggerSlash: (command: string) => {
      if (typeof command !== "string") return Promise.reject(new Error("슬래시 명령은 문자열이어야 합니다."));
      return request("triggerSlash", [command]);
    },
    getCurrentMessageId: () => context.messageId,
    getIframeName: () => context.iframeName,
    getLastMessageId: () => context.messages.length - 1,
    getScriptId: () => { throw new Error("메시지 화면에서는 getScriptId를 사용할 수 없습니다."); },
    reloadIframe: () => { void request("reloadIframe", []); },
    getChatMessages: (range: string | number, options: { role?: string; hide_state?: string; include_swipes?: boolean } = {}) => {
      if (options.include_swipes) throw new Error("getChatMessages의 스와이프 조회는 아직 지원하지 않습니다.");
      const match = /^(-?\d+)(?:-(-?\d+))?$/.exec(String(range));
      if (!match) throw new Error("메시지 범위가 올바르지 않습니다.");
      const length = context.messages.length;
      const index = (value: string) => Number(value) < 0 ? length + Number(value) : Number(value);
      const start = index(match[1]), end = index(match[2] ?? match[1]);
      return clone(context.messages.filter(message => message.message_id >= start && message.message_id <= end
        && (!options.role || options.role === "all" || message.role === options.role)
        && (!options.hide_state || options.hide_state === "all" || message.is_hidden === (options.hide_state === "hidden"))));
    },
  };
  Object.assign(window, api, { TavernHelper: api });
  let lastHeight = 0;
  function reportHeight() {
    const height = Math.ceil(Math.max(document.body?.scrollHeight ?? 0, document.documentElement?.scrollHeight ?? 0));
    if (height !== lastHeight) { lastHeight = height; send({ kind: "height", height }); }
  }
  window.addEventListener("DOMContentLoaded", () => {
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(reportHeight).observe(document.body);
    reportHeight();
  }, { once: true });
  window.addEventListener("load", reportHeight);
  // module의 top-level await가 triggerSlash를 기다려도 load 이벤트와 교착되지 않게 한다.
  window.parent.postMessage({ kind: "stella-helper-ready" }, "*");
}

export type HelperHtmlPart = { kind: "text" | "html"; content: string };
/** 코드펜스 또는 독립 HTML 문서만 실행 경계로 분리한다. 원문은 저장하지 않는다. */
export function splitHelperHtml(text: string): HelperHtmlPart[] {
  const parts: HelperHtmlPart[] = [];
  const fence = /^(`{3,}|~{3,})html[^\S\r\n]*\r?\n([\s\S]*?)^\1[^\S\r\n]*(?:\r?\n|$)/gim;
  let start = 0;
  for (const match of text.matchAll(fence)) {
    if (match.index! > start) parts.push({ kind: "text", content: text.slice(start, match.index) });
    parts.push({ kind: "html", content: match[2] }); start = match.index! + match[0].length;
  }
  if (!parts.length && /^\s*(?:<!doctype\s+html\b|<html\b)/i.test(text)) return [{ kind: "html", content: text }];
  if (start < text.length) parts.push({ kind: "text", content: text.slice(start) });
  return parts;
}

export function helperFrameDocument(html: string, context: HelperFrameContext): string {
  const json = JSON.stringify(context).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:0;max-width:100%;overflow-x:hidden}*{box-sizing:border-box}</style><script>(${helperFrameBootstrap.toString()})(${json});</script></head><body>${html}</body></html>`;
}

import { helperFrameDocument, splitHelperHtml, type HelperFrameContext } from "../util/helper-frame";

interface Frame {
  element: HTMLIFrameElement;
  port?: MessagePort;
  abort: AbortController;
  source: string;
  context: HelperFrameContext;
  disposed: boolean;
  disconnect?: () => void;
}
export interface HelperRuntimeHost {
  /** 렌더 시점의 세션/메시지가 아직 유효하고, 편집·생성과 충돌하지 않는가. */
  canRun(): boolean;
  triggerSlash(command: string, signal: AbortSignal): Promise<string | undefined>;
  renderText(target: HTMLElement, text: string): void;
}

/** View 소유 수명. iframe에는 host 객체를 넘기지 않고 허용된 호출만 포트로 받는다. */
export class HelperRuntime {
  private readonly mounts = new Map<HTMLElement, Frame[]>();
  private closed = false;

  render(bubble: HTMLElement, text: string, context: HelperFrameContext, host: HelperRuntimeHost): boolean {
    if (this.closed) return false;
    const previous = this.mounts.get(bubble);
    if (previous) {
      for (const frame of previous) {
        frame.context = { ...context, iframeName: frame.context.iframeName };
        frame.port?.postMessage({ kind: "context", context: frame.context });
      }
      return true;
    }
    const parts = splitHelperHtml(text);
    if (!parts.some(part => part.kind === "html")) return false;
    const frames: Frame[] = [];
    this.mounts.set(bubble, frames);
    bubble.replaceChildren();
    for (const part of parts) {
      if (part.kind === "text") {
        const section = bubble.ownerDocument.createElement("div"); bubble.append(section);
        host.renderText(section, part.content); continue;
      }
      const element = bubble.ownerDocument.createElement("iframe");
      element.setAttribute("sandbox", "allow-scripts");
      element.setAttribute("referrerpolicy", "no-referrer");
      element.setAttribute("title", "카드 실행 화면");
      element.style.cssText = "display:block;width:100%;height:150px;border:0;";
      const status = bubble.ownerDocument.createElement("div");
      status.setAttribute("role", "status"); status.hidden = true;
      const frame: Frame = { element, abort: new AbortController(), source: part.content,
        context: { ...context, iframeName: `TH-message--${context.messageId}--${frames.length}` }, disposed: false };
      element.name = frame.context.iframeName;
      frames.push(frame);
      let chain = Promise.resolve();
      let pending = 0;
      let version = 0;
      const fail = (message: string) => {
        if (frame.disposed) return;
        status.hidden = false; status.textContent = `카드 실행 오류: ${message.slice(0, 1000)}`;
      };
      const owner = bubble.ownerDocument.defaultView!;
      const connect = (event: MessageEvent) => {
        if (event.source !== element.contentWindow || event.data?.kind !== "stella-helper-ready") return;
        if (frame.disposed) return;
        const revision = ++version;
        frame.abort.abort(); frame.abort = new AbortController();
        frame.port?.close();
        const channel = new MessageChannel(); frame.port = channel.port1;
        channel.port1.onmessage = event => {
          if (frame.disposed || !element.isConnected) return;
          const message = event.data;
          if (message?.kind === "unload") { version++; frame.abort.abort(); channel.port1.close(); return; }
          if (message?.kind === "height") {
            const height = Number(message.height);
            if (Number.isFinite(height)) element.style.height = `${Math.max(40, Math.min(20000, height))}px`;
            return;
          }
          if (message?.kind === "error") { fail(String(message.message)); return; }
          if (message?.kind !== "request" || !Number.isSafeInteger(message.id)) return;
          const reply = (value?: unknown, error?: string) => {
            if (!frame.disposed) channel.port1.postMessage({ kind: "response", id: message.id, value, error });
          };
          if (++pending > 128) { pending--; reply(undefined, "대기 중인 Helper 요청이 너무 많습니다."); return; }
          chain = chain.then(async () => {
            if (frame.disposed || revision !== version) { pending--; return; }
            try {
              if (!host.canRun()) throw new Error("세션이 변경되었거나 편집·생성이 진행 중입니다.");
              if (!Array.isArray(message.args)) throw new Error("Helper 호출 인자가 올바르지 않습니다.");
              switch (message.method) {
                case "triggerSlash": {
                  const command = message.args[0];
                  if (typeof command !== "string" || command.length > 1_000_000) throw new Error("슬래시 명령의 형식이나 길이를 확인해 주세요.");
                  reply(await host.triggerSlash(command, frame.abort.signal)); break;
                }
                case "reloadIframe":
                  reply(); version++; frame.abort.abort(); element.srcdoc = helperFrameDocument(frame.source, frame.context); break;
                default: throw new Error(`지원하지 않는 Helper API입니다: ${String(message.method)}`);
              }
            } catch (error) {
              const text = error instanceof Error ? error.message : String(error);
              reply(undefined, text); fail(text);
            } finally { pending--; }
          });
        };
        channel.port1.start();
        element.contentWindow?.postMessage({ kind: "stella-helper-connect" }, "*", [channel.port2]);
      };
      owner.addEventListener("message", connect);
      frame.disconnect = () => owner.removeEventListener("message", connect);
      element.srcdoc = helperFrameDocument(part.content, frame.context);
      bubble.append(element, status);
    }
    return true;
  }

  /** 행 교체·편집·세션 전환 뒤 연결이 끊긴 프레임을 종료한다. */
  release(bubble: HTMLElement): void {
    this.mounts.get(bubble)?.forEach(frame => this.disposeFrame(frame)); this.mounts.delete(bubble);
  }
  sweep(): void {
    for (const [bubble, frames] of this.mounts) {
      if (bubble.isConnected && frames.every(frame => frame.element.isConnected)) continue;
      frames.forEach(frame => this.disposeFrame(frame)); this.mounts.delete(bubble);
    }
  }
  dispose(): void {
    this.closed = true;
    for (const frames of this.mounts.values()) frames.forEach(frame => this.disposeFrame(frame));
    this.mounts.clear();
  }
  private disposeFrame(frame: Frame): void {
    frame.disposed = true; frame.abort.abort();
    frame.disconnect?.();
    frame.port?.postMessage({ kind: "dispose" }); frame.port?.close(); frame.element.remove();
  }
}

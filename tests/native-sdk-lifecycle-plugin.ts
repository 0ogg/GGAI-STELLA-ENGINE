/** Opt-in, read-only package lifecycle probe. Never shipped with the engine. */
import { Plugin } from "obsidian";
import type { SessionViewConnection } from "../src/session/view-sdk";
import type { SessionViewEngine } from "../src/examples/session-sdk-view";

declare global { interface WindowEventMap { "ggai-stella-engine-ready": CustomEvent; } }

const file = "GGAI/SCENARIOS/런타임 20단계 검증 전용/SESSIONS/런타임 20단계 검증 전용 261012/session.json";
const sessionId = "b9491e68-fc96-4e26-bb9a-b0f53574dc7d";
const presentation = { id: "stage20:package-lifecycle", viewType: "stage20-package-route-probe" };

export default class NativeSdkLifecycleProbe extends Plugin {
  report: { events: string[]; errors: string[] } = { events: [], errors: [] };
  private connection?: SessionViewConnection;
  private remove?: () => void;
  private epoch = 0;
  private stopped = false;

  async onload() {
    if (this.app.vault.getName() !== "t") throw new Error("t 검증 볼트 전용입니다.");
    // In-memory evidence survives package unload, but not a full window reload.
    (window as any).__stellaLifecycleReport = this.report;
    this.registerDomEvent(window, "ggai-stella-engine-ready", () => { void this.connect(); });
    this.report.events.push("package-loaded");
    await this.connect();
  }

  private teardown() {
    const old = this.connection;
    this.connection = undefined;
    old?.dispose();
    this.remove?.(); this.remove = undefined;
    if (old) {
      let rejected = false;
      try { old.document(); } catch { rejected = true; }
      if (!rejected) throw new Error("종료된 연결이 조회를 허용했습니다.");
      this.report.events.push("old-connection-closed");
    }
  }

  private async connect() {
    const epoch = ++this.epoch;
    let candidate: SessionViewConnection | undefined;
    try {
      this.teardown();
      if (this.stopped) return;
      const engine = (this.app as any).plugins.plugins["ggai-stella-engine"] as SessionViewEngine | undefined;
      if (!engine || engine.sessionViewApiVersion !== 1) {
        this.report.events.push("waiting-for-engine"); return;
      }
      candidate = await engine.connectSessionView(file);
      if (this.stopped || epoch !== this.epoch) { candidate.dispose(); return; }
      if (candidate.snapshot().session.meta.id !== sessionId) throw new Error("검증 세션 ID 불일치");
      this.remove = engine.registerSessionPresentation(presentation);
      this.connection = candidate; candidate = undefined;
      this.report.events.push("engine-connected-and-route-registered");
    } catch (error) {
      candidate?.dispose();
      this.report.errors.push(String(error));
      console.error("Stella lifecycle probe", error);
    }
  }

  onunload() {
    this.stopped = true; ++this.epoch;
    try { this.teardown(); } catch (error) { this.report.errors.push(String(error)); }
    this.report.events.push("package-unloaded");
  }
}

/** Opt-in diagnostics for the explicitly approved synthetic t sessions only.
 * Not shipped in main.js. Uses the running engine, never constructs a store.
 * DOM-dispatched input is NOT a native IME test.
 */
import { SessionSdkExampleView, SDK_EXAMPLE_VIEW } from "../src/examples/session-sdk-view";

const root = "GGAI/SCENARIOS/런타임 20단계 검증 전용/SESSIONS/";
const novel = root + "런타임 20단계 검증 전용 261012/session.json";
const chat = root + "런타임 20단계 검증 전용 261012-2/session.json";
const ids = { [novel]: "b9491e68-fc96-4e26-bb9a-b0f53574dc7d", [chat]: "a4c38d74-f3de-4d96-b1a9-bb9326aed1f2" };
const pause = (ms = 250) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, label: string): asserts value { if (!value) throw new Error(label); }

export function createChecks(app: any, engine: any, PluginBase: any, checkpoint: (report: Record<string, unknown>) => void = () => {}) {
  check(app.vault.getName() === "t", "검증 볼트가 아닙니다.");
  check(engine.sessionViewApiVersion === 1, "실행 엔진 SDK 버전 불일치");
  const report: Record<string, unknown> = { sdkVersion: 1, vault: "t", checks: [], runs: [] };
  const passed = (label: string) => { (report.checks as string[]).push(label); checkpoint(report); };
  let helper: any;
  async function connect(file: string) {
    check(ids[file], "허용되지 않은 파일");
    await engine.flushSessionEdits(file, { convert: false });
    const c = await engine.connectSessionView(file);
    check(c.snapshot().session.meta.id === ids[file], "합성 세션 ID 불일치");
    return c;
  }
  function leafFor(file: string, type?: string) {
    const matches: any[] = [];
    app.workspace.iterateAllLeaves((leaf: any) => {
      if (leaf.view.getSessionFile?.() === file && (!type || leaf.view.getViewType() === type)) matches.push(leaf);
    });
    const visible = matches.filter(leaf => {
      const rect = leaf.view.contentEl.getBoundingClientRect();
      return rect.width > 100 && rect.height > 100;
    });
    check(visible.length === 1, "충분한 크기의 검증 뷰가 정확히 하나 열려 있어야 합니다.");
    return visible[0];
  }
  async function append(c: any, text: string) {
    const d = c.document();
    const id = crypto.randomUUID();
    const result = await c.append({ expectedLeafId: d.leafId, expectedText: d.text,
      node: { id, parent: d.leafId, kind: "user-write", role: "user", createdAt: Date.now(),
        patches: [{ op: "append", spans: [{ author: "user", text }] }] } });
    check(result.ok, JSON.stringify(result)); return id;
  }
  const checks = {
    report,
    async run(name: "sdk" | "illustration" | "longNovel" | "bidirectional" | "prepareHelper" | "verifyHelper" | "cleanupHelper", paragraphs = 300) {
      const run: Record<string, unknown> = { name, status: "running" };
      (report.runs as unknown[]).push(run); checkpoint(report);
      try {
        const result = name === "longNovel" ? await checks.longNovel(paragraphs) : await checks[name]();
        run.status = "passed"; return result;
      } catch (error) {
        run.status = "failed";
        run.error = error instanceof Error ? error.message : String(error);
        throw error;
      } finally { checkpoint(report); }
    },
    async longNovel(paragraphs = 300) {
      check(Number.isInteger(paragraphs) && paragraphs > 0 && paragraphs <= 30000, "장편 검사 크기 범위 초과");
      const c = await connect(novel), original = c.document(), tr = await c.translations();
      let latest: string | undefined;
      try {
        check((await c.translate(tr.version, { operations: [{ type: "display", mode: "source" }] })).ok, "원문 표시 실패");
        await engine.openStellaSession(novel);
        const leaf = leafFor(novel), editor = leaf.view.novelEditor;
        check(editor && !editor.dirty, "실제 소설 편집기가 준비되지 않았습니다.");
        const text = "\n" + Array.from({ length: paragraphs }, (_, i) => `장편 검증 ${i}: 여행자는 창밖을 바라보며 다음 길을 천천히 계획했다.`).join("\n");
        const started = performance.now();
        latest = await append(c, text);
        // Store persistence and its asynchronous view subscription are distinct boundaries.
        for (let i = 0; i < 40 && leaf.view.baselineText !== c.document().text; i++) await pause(50);
        check(c.document().text === original.text + text, "장편 저장 원문 불일치");
        check(leaf.view.baselineText === c.document().text, "장편 뷰 구독 갱신 시간 초과");
        // The editor owns macro-expanded display text, not raw source coordinates.
        check(editor.view.state.doc.toString() === leaf.view.displayText, "장편 표시 문서 불일치");
        await pause(400);
        const mounted = leaf.view.contentEl.querySelectorAll(".cm-line").length;
        check(mounted > 0 && mounted < 300, "실제 앱 장편 DOM 가상화 실패 또는 숨겨진 편집기");
        const loadedMs = performance.now() - started, typed = performance.now();
        editor.view.dispatch({ changes: { from: editor.length, insert: "\n[장편 끝 저장 검증]" } });
        await leaf.view.flushPendingEdits({ convert: false });
        latest = c.document().leafId;
        check(c.document().text.endsWith("[장편 끝 저장 검증]"), "실제 장편 입력 저장 실패");
        const savedMs = performance.now() - typed;
        for (const fraction of [0, .5, 1]) { editor.scroll(Math.floor(editor.length * fraction)); await pause(100); }
        const reconnected = await engine.connectSessionView(novel);
        check(reconnected.document().text === c.document().text, "장편 재조회 불일치"); reconnected.dispose();
        report.longNovel = { paragraphs, utf16Length: c.document().length, displayLength: editor.length, mountedLines: mounted,
          appendSaveRenderIncluding400msWait: loadedMs, dispatchAndFlushMs: savedMs };
        passed("native-long-novel-render-edit-save-scroll-reconnect");
      } finally {
        try {
          if (latest && c.document().leafId === latest) check((await c.navigate({ action: "select", expectedLeafId: latest, nodeId: original.leafId })).ok, "장편 검사 원문 복귀 실패");
          const current = await c.translations();
          check((await c.translate(current.version, { operations: [{ type: "display", mode: tr.document.displayMode }] })).ok, "장편 검사 표시 복귀 실패");
        } finally { c.dispose(); }
      }
      return report;
    },
    async bidirectional() {
      const c = await connect(novel), session = await engine.store.getSession(novel);
      const old = JSON.parse(JSON.stringify(session.meta.translation ?? {}));
      const tr = await c.translations(), source = c.document().text;
      check(!tr.document.pendingDraft, "기존 초고가 있어 검사 중단");
      try {
        engine.store.patchSessionActiveSettings(session, { translation: { ...old, bidirectional: true } });
        await engine.store.saveSession(novel, session, { kinds: ["settings"] });
        check((await c.translate((await c.translations()).version, { operations: [{ type: "display", mode: "translation" }] })).ok, "번역 표시 실패");
        await engine.openStellaSession(novel); await pause();
        const leaf = leafFor(novel), pending = leaf.view.contentEl.querySelector(".ggai-tr-pending");
        check(pending, "양방향 초고 입력칸 없음");
        const draft = "저녁이 되어 여행자는 지도를 접고 방을 나섰다. 양방향 원고 반영 검증.";
        pending.textContent = draft;
        pending.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: draft }));
        await leaf.view.flushPendingEdits({ convert: false });
        const savedDraft = await c.translations();
        check(savedDraft.document.pendingDraft === draft, "양방향 초고 저장 실패");
        check(c.document().text === source, "명시 변환 전 원문 변경됨");
        passed("native-novel-bidirectional-draft-saved-source-unchanged");
        await leaf.view.flushPendingEdits({ convert: true });
        const converted = await c.translations();
        check(c.document().text !== source && !converted.document.pendingDraft, "양방향 명시 변환 미완료");
        const variants = Object.values(converted.document.paragraphs).flatMap((p: any) => Object.values(p.variants)) as any[];
        check(variants.some(v => v.kind === "authored" && v.text.includes("양방향 원고 반영 검증")), "저자 초고 짝 보존 실패");
        passed("native-novel-bidirectional-api-convert-authored-preserved");
      } finally {
        try {
          engine.store.patchSessionActiveSettings(session, { translation: old });
          await engine.store.saveSession(novel, session, { kinds: ["settings"] });
          const current = await c.translations();
          check((await c.translate(current.version, { operations: [{ type: "display", mode: tr.document.displayMode }] })).ok, " 양방향 검사 표시 복귀 실패");
        } finally { c.dispose(); }
      }
      return report;
    },
    async sdk() {
      const c = await connect(novel), before = c.snapshot().session, original = c.document();
      const oldView = before.meta.presentation?.viewId, id = "stella-test:sdk";
      const owner = new PluginBase(app, { id: "stella-native-test", name: "검증 전용", version: "0", minAppVersion: "1.5.7" });
      let leaf: any, remove: (() => void) | undefined, changedLeaf: string | undefined;
      try {
        owner.load();
        owner.registerView(SDK_EXAMPLE_VIEW, (l: any) => new SessionSdkExampleView(l, engine));
        remove = engine.registerSessionPresentation({ id, viewType: SDK_EXAMPLE_VIEW });
        check((await c.selectPresentation(oldView, id)).ok, "SDK 표시 선택 저장 실패");
        check(engine.getSessionPresentationType(c.snapshot().session.meta) === SDK_EXAMPLE_VIEW, "SDK 라우팅 실패");
        leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({ type: SDK_EXAMPLE_VIEW, active: true, state: { sessionFile: novel } });
        await app.workspace.revealLeaf(leaf);
        const input = leaf.view.contentEl.querySelector("textarea");
        check(input?.value === original.text, "실제 SDK 뷰 원문 로드 실패");
        passed("native-sdk-view-load");
        input.value += "\n[SDK 실제 앱 편집 검증]";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await leaf.view.flushPendingEdits();
        changedLeaf = c.document().leafId;
        const reopened = await engine.connectSessionView(novel);
        check(reopened.document().text.endsWith("[SDK 실제 앱 편집 검증]"), "SDK 저장 재조회 실패");
        reopened.dispose(); passed("native-sdk-input-flush-reconnect");
        const stale = await c.edit({ id: crypto.randomUUID(), createdAt: Date.now(), kind: "user-edit",
          expectedLeafId: original.leafId, expectedText: original.text, patches: [{ op: "append", spans: [{ author: "user", text: "금지" }] }] });
        check(!stale.ok && !stale.applied, "낡은 SDK 편집 승인됨"); passed("native-sdk-stale-write-rejected");
        const addons = await c.addons();
        check(addons.snapshot.addons.some((a: any) => a.type === "stella.illustration"), "SDK 삽화 조회 누락");
        check(addons.snapshot.addons.some((a: any) => a.type === "stella.translation"), "SDK 번역 조회 누락");
        passed("native-sdk-addon-read");
        await leaf.setViewState({ type: "empty" });
        await leaf.setViewState({ type: SDK_EXAMPLE_VIEW, active: true, state: { sessionFile: novel } });
        check(leaf.view.contentEl.querySelector("textarea")?.value.endsWith("[SDK 실제 앱 편집 검증]"), "SDK 뷰 재열기 실패");
        passed("native-sdk-view-reopen");
        check((await c.navigate({ action: "undo", expectedLeafId: changedLeaf })).ok, "SDK undo 실패");
        check(c.document().text === original.text, "SDK undo 본문 불일치");
        check((await c.navigate({ action: "redo", expectedLeafId: original.leafId })).ok, "SDK redo 실패");
        check(c.document().leafId === changedLeaf, "SDK redo 대상 불일치");
        check((await c.navigate({ action: "undo", expectedLeafId: changedLeaf })).ok, "SDK 원문 복귀 실패");
        changedLeaf = undefined; passed("native-sdk-undo-redo-source-restored");
        check(remove, "SDK 등록 해제 함수 누락");
        remove(); remove = undefined;
        check(c.snapshot().session.meta.presentation?.viewId === id, "등록 해제 시 선택 소거됨");
        check(engine.getSessionPresentationType(c.snapshot().session.meta) !== SDK_EXAMPLE_VIEW, "미등록 뷰 폴백 실패");
        passed("native-sdk-unregistered-fallback-selection-preserved");
        for (const [key, value] of Object.entries(before.nodes)) check(JSON.stringify(c.snapshot().session.nodes[key]) === JSON.stringify(value), "기존 노드 변경: " + key);
        check(c.snapshot().session.meta.mode === before.meta.mode, "생성 mode 변경됨");
        passed("native-sdk-original-nodes-and-mode-preserved");
      } finally {
        if (changedLeaf && c.document().leafId === changedLeaf) await c.navigate({ action: "select", expectedLeafId: changedLeaf, nodeId: original.leafId });
        const current = c.snapshot().session.meta.presentation?.viewId;
        if (current === id) check((await c.selectPresentation(id, oldView)).ok, "표시 선택 원복 실패");
        if (leaf) { await leaf.view.flushPendingEdits?.(); await leaf.setViewState({ type: "empty" }); leaf.detach(); }
        remove?.(); owner.unload(); c.dispose();
        await engine.openStellaSession(novel);
      }
      return report;
    },
    async illustration() {
      const c = await connect(novel);
      try {
        await engine.openStellaSession(novel); await pause();
        const leaf = leafFor(novel), carousel = leaf.view.contentEl.querySelector(".ggai-illus-carousel");
        check(carousel, "삽화 캐러셀 없음");
        const images = [...carousel.querySelectorAll("img")] as HTMLImageElement[];
        check(images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0), "삽화 2개 로드 실패");
        const before = c.document().text, active = carousel.querySelector(".ggai-illus-counter")?.getAttribute("data-count");
        carousel.querySelector(".ggai-illus-prev")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await pause();
        check(carousel.querySelector(".ggai-illus-counter")?.getAttribute("data-count") !== active, "삽화 variant 선택 실패");
        check(c.document().text === before, "삽화 선택이 원문 변경");
        passed("native-illustration-two-images-select-source-preserved");
        return report;
      } finally { c.dispose(); }
    },
    async prepareHelper() {
      check(!helper, "이미 Helper 검증 중");
      const c = await connect(chat), translation = await c.translations();
      helper = { c, oldEnabled: engine.isExtensionEnabled("stella:helper-runtime"), oldDisplay: translation.document.displayMode,
        originalLeaf: c.document().leafId, token: crypto.randomUUID(), messages: [] };
      check((await c.translate(translation.version, { operations: [{ type: "display", mode: "source" }] })).ok, "원문 보기 실패");
      await engine.openStellaSession(chat);
      await engine.setExtensionEnabled("stella:helper-runtime", true);
      const token = JSON.stringify(helper.token);
      const html = '<!doctype html><html><body><button id="test">Helper 검증 0</button><output id="result"></output><script>' +
        'let count=0;const boot=Math.random().toString(36);function ping(){parent.postMessage({kind:"stella-native-check",token:' + token + ',boot,count},"*")}ping();' +
        'document.getElementById("test").onclick=async()=>{count++;document.getElementById("test").textContent="Helper 검증 "+count;document.getElementById("result").textContent=await triggerSlash("/echo STELLA_HELPER_OK");ping()};' +
        'addEventListener("message",e=>{if(e.data?.token===' + token + ')ping()});</script></body></html>';
      helper.listener = (event: MessageEvent) => {
        if (event.data?.kind === "stella-native-check" && event.data.token === helper?.token) helper.messages.push({ ...event.data, source: event.source });
      };
      window.addEventListener("message", helper.listener);
      helper.node = await append(c, "\n\n```html\n" + html + "\n```\n");
      await pause(700);
      helper.leaf = leafFor(chat);
      helper.frame = [...helper.leaf.view.contentEl.querySelectorAll('iframe[title="카드 실행 화면"]')].find((f: any) => f.srcdoc.includes(helper.token));
      check(helper.frame, "실제 챗 Helper iframe 없음");
      check(helper.frame.getAttribute("sandbox") === "allow-scripts", "Helper sandbox 변경됨");
      helper.frame.scrollIntoView({ block: "center" });
      passed("native-helper-frame-mounted-sandboxed");
      return { ready: true, click: "Helper 검증 0" };
    },
    async verifyHelper() {
      check(helper?.frame?.isConnected, "Helper 연결 유실");
      const events = helper.messages.filter((m: any) => m.source === helper.frame.contentWindow);
      const clicked = events.find((m: any) => m.count === 1);
      check(clicked, "Helper 버튼/QR 호출 완료가 관측되지 않음");
      passed("native-helper-script-and-triggerSlash");
      await append(helper.c, "\nHelper 뒤 일반 메시지 상태 보존 검증.");
      await pause(700);
      check(helper.frame.isConnected, "새 메시지가 기존 Helper iframe 제거");
      helper.frame.contentWindow.postMessage({ token: helper.token }, "*");
      await pause(300);
      const last = helper.messages.filter((m: any) => m.source === helper.frame.contentWindow).at(-1);
      check(last?.boot === clicked.boot && last?.count === 1, "Helper 실행 상태 초기화됨");
      passed("native-helper-following-message-retains-frame-and-state");
      await engine.setExtensionEnabled("stella:helper-runtime", false); await pause();
      check(!helper.frame.isConnected, "Helper OFF 뒤 실행 iframe 남음");
      passed("native-helper-disable-removes-frame");
      return report;
    },
    async cleanupHelper() {
      if (!helper) return report;
      const h = helper;
      window.removeEventListener("message", h.listener);
      await engine.setExtensionEnabled("stella:helper-runtime", h.oldEnabled);
      const tr = await h.c.translations();
      check((await h.c.translate(tr.version, { operations: [{ type: "display", mode: h.oldDisplay }] })).ok, "번역 보기 복원 실패");
      check((await h.c.navigate({ action: "select", expectedLeafId: h.c.document().leafId, nodeId: h.originalLeaf })).ok, "챗 원문 경로 복원 실패");
      h.c.dispose(); helper = undefined;
      passed("native-helper-settings-and-original-branch-restored");
      return report;
    },
  };
  return checks;
}

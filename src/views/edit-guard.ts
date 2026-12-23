/**
 * 편집 보호 가드 — "입력 중 재렌더로 포커스가 날아가는" 회귀의 공용 방어막.
 *
 * 모든 편집 UI(전용 편집기, 대시보드 편입 섹션, 우측 디테일의 메모리/작가노트)가
 * 같은 세 겹 가드를 써야 한다. 뷰마다 복붙하면 복사 과정에서 한 조각씩 빠져
 * 같은 버그가 계속 재발한다 (2026-07-06 재발 원인) — 반드시 이 모듈을 재사용한다.
 *
 * 세 겹:
 *  1. composing — IME(한글) 조합 중. activeElement 확인만으로는 조합 중 포커스가
 *     순간 흔들리는 것을 못 막는다. 조합 중에는 절대 DOM 을 갈아엎지 않는다.
 *  2. isEditing — 포커스가 편집 영역 안에 있으면 외부발 재렌더를 미룬다.
 *  3. runSave — 자기 저장이 발행한 store 이벤트를 무시하는 savingSelf 플래그.
 *     리셋은 setTimeout(0) 으로 미뤄 저장 직후 마이크로태스크로 도착하는
 *     이벤트까지 흡수한다 (동기 리셋은 경쟁에 진다).
 *
 * 사용: 뷰 생성 시 `guard.attach(rootEl)` (rootEl 은 empty() 로 비워질 뿐 교체되지
 * 않는 요소여야 리스너가 살아남는다), store 이벤트 핸들러 첫 줄에서
 * `if (guard.isSavingSelf || guard.isEditing()) return;`, 저장은 `guard.runSave(...)`.
 *
 * 설정 화면처럼 갱신을 건너뛰지 않고 나중에라도 그려야 하는 곳은 `guard.attachRepaint(rootEl)` 로 달고
 * 그리기를 `guard.repaint(() => …)` 로 부른다. 쓰는 중·누르는 중이면 끝난 뒤에 한 번만 그린다.
 */
// ─── 전역 IME 조합 추적 (2026-07-06 입력 마비 사고 대응, 회귀 금지) ───
//
// 어느 입력칸에서든 한글 조합이 진행 중일 때, 다른 뷰(특히 배경 세션창)가
// 본문 DOM 이나 문서 선택영역(Selection.removeAllRanges/addRange)을 건드리면
// Chromium 이 진행 중인 조합을 통째로 얼려버린다 — 포커스는 남아 있는데
// 커서가 사라지고 키 입력이 전부 삼켜지는 "입력 마비" 증상 (창 전환해야 풀림).
// 배경 갱신은 반드시 runWhenImeIdle 로 조합 종료 뒤로 미룬다.
let imeComposing = false;
let imeIdleQueue: (() => void)[] = [];
let imeTrackerInstalled = false;

/** 전역 조합 추적 시작 — main.ts onload 에서 1회. register 로 unload 정리를 위임. */
export function installGlobalImeTracker(
  register: (cleanup: () => void) => void
): void {
  if (imeTrackerInstalled) return;
  imeTrackerInstalled = true;
  const onStart = (): void => {
    imeComposing = true;
  };
  const onEnd = (): void => {
    imeComposing = false;
    if (imeIdleQueue.length === 0) return;
    const queue = imeIdleQueue;
    imeIdleQueue = [];
    // 조합 확정 직후의 input 이벤트까지 지나가도록 한 틱 미룬다.
    window.setTimeout(() => {
      for (const fn of queue) fn();
    }, 0);
  };
  document.addEventListener("compositionstart", onStart, true);
  document.addEventListener("compositionend", onEnd, true);
  register(() => {
    imeTrackerInstalled = false;
    imeComposing = false;
    imeIdleQueue = [];
    document.removeEventListener("compositionstart", onStart, true);
    document.removeEventListener("compositionend", onEnd, true);
  });
}

/** 지금 어딘가에서 IME(한글) 조합이 진행 중인가. */
export function isImeComposing(): boolean {
  return imeComposing;
}

/** 조합 중이 아니면 즉시 실행, 조합 중이면 조합 종료 직후로 미룬다. */
export function runWhenImeIdle(fn: () => void): void {
  if (!imeComposing) {
    fn();
    return;
  }
  imeIdleQueue.push(fn);
}

/** 손을 뗀 뒤 click 이 도착할 때까지 기다리는 시간. 터치는 pointerup 과 click 이 따로 온다. */
const PRESS_SETTLE_MS = 50;

const NON_ENTRY_INPUT_TYPES = new Set([
  "button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit",
]);

/** 다시 그리면 쓰던 글이나 열린 목록이 사라지는 칸인가. 버튼·스위치·슬라이더는 포커스가 있어도 아니다. */
export function isEntryField(el: Element | null | undefined): boolean {
  if (!el) return false;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName === "INPUT") return !NON_ENTRY_INPUT_TYPES.has((el as HTMLInputElement).type);
  return (el as HTMLElement).isContentEditable === true;
}

export class EditGuard {
  private composing = false;
  private savingSelf = false;
  private roots: HTMLElement[] = [];

  /** 편집 영역 루트에 조합 추적 리스너를 단다. 여러 루트 attach 가능. */
  attach(root: HTMLElement): void {
    this.roots.push(root);
    root.addEventListener("compositionstart", () => {
      this.composing = true;
    });
    root.addEventListener("compositionend", () => {
      this.composing = false;
    });
  }

  /** IME(한글 등) 조합 진행 중. */
  get isComposing(): boolean {
    return this.composing;
  }

  /** runSave 진행 중 (자기 저장 이벤트 무시용). */
  get isSavingSelf(): boolean {
    return this.savingSelf;
  }

  /** 조합 중이거나 포커스가 attach 된 루트 안에 있으면 true. */
  isEditing(): boolean {
    if (this.composing) return true;
    const active = document.activeElement;
    return !!active && this.roots.some((r) => r.contains(active));
  }

  // ─── 다시 그리기 미루기 ───────────────────────────────────

  /** 진행 중인 누름의 번호. 0 = 누르고 있지 않다. */
  private press = 0;
  private pressSeq = 0;
  /** 칸에서 막 빠져나왔고, 다음 칸으로 옮겨 가는 중일 수 있다. */
  private leaving = false;
  /** 방금 고르기를 마친 목록 칸 — 포커스는 남아 있어도 쓰는 중이 아니다. */
  private settledSelect: EventTarget | null = null;
  private pendingRepaint: (() => void) | null = null;

  /** `attach` + `repaint` 가 기다릴 신호(누름·칸 이동·조합 끝)를 단다. */
  attachRepaint(root: HTMLElement): void {
    this.attach(root);
    root.addEventListener("compositionend", () => this.flushRepaintSoon());
    // 누르는 도중에 그 버튼을 새로 만들면 click 이 오지 않는다 — 손을 떼고 click 이 지나갈 때까지 기다린다.
    root.addEventListener(
      "pointerdown",
      () => {
        this.settledSelect = null;
        const id = (this.press = ++this.pressSeq);
        const doc = root.ownerDocument;
        const release = (): void => {
          doc.removeEventListener("pointerup", release, true);
          doc.removeEventListener("pointercancel", release, true);
          window.setTimeout(() => {
            if (this.press === id) this.press = 0;
            this.flushRepaint();
          }, PRESS_SETTLE_MS);
        };
        doc.addEventListener("pointerup", release, true);
        doc.addEventListener("pointercancel", release, true);
      },
      true
    );
    // blur 순간에는 다음 칸이 아직 포커스를 받지 않았다. 한 틱 뒤에 다시 판단한다.
    root.addEventListener(
      "blur",
      () => {
        this.leaving = true;
        window.setTimeout(() => {
          this.leaving = false;
          this.flushRepaint();
        }, 0);
      },
      true
    );
    root.addEventListener(
      "change",
      (e) => {
        if ((e.target as Element | null)?.tagName !== "SELECT") return;
        this.settledSelect = e.target;
        // 목록이 떠 있는 동안의 pointerup 은 문서에 오지 않을 수 있다.
        this.press = 0;
        this.flushRepaintSoon();
      },
      true
    );
    // iOS 는 버튼을 눌러도 쓰던 칸의 포커스를 거두지 않는다 — 다른 기기처럼 쓰던 값을 먼저 확정한다.
    root.addEventListener(
      "click",
      (e) => {
        const active = root.ownerDocument.activeElement as HTMLElement | null;
        const target = e.target as Element | null;
        if (!target || !active || !isEntryField(active) || !root.contains(active)) return;
        if (active.contains(target) || isEntryField(target)) return;
        if (target.closest("label")?.contains(active)) return;
        active.blur();
      },
      true
    );
  }

  /**
   * 화면을 다시 그린다. 이 영역에서 쓰는 중이거나 누르는 중이면 끝난 뒤로 미룬다.
   * 미뤄 둔 것이 있으면 새 것으로 바꾼다 — fn 은 그 순간의 최신 상태를 그려야 한다.
   */
  repaint(fn: () => void): void {
    this.pendingRepaint = fn;
    this.flushRepaint();
  }

  private flushRepaintSoon(): void {
    window.setTimeout(() => this.flushRepaint(), 0);
  }

  private flushRepaint(): void {
    if (!this.pendingRepaint) return;
    if (this.composing || this.press !== 0 || this.leaving || this.isEntering()) return;
    if (isImeComposing()) {
      runWhenImeIdle(() => this.flushRepaint());
      return;
    }
    const fn = this.pendingRepaint;
    this.pendingRepaint = null;
    fn();
  }

  /** 글을 쓰는 칸·열린 목록 칸에 포커스가 있는가. */
  private isEntering(): boolean {
    return this.roots.some((root) => {
      const active = root.ownerDocument?.activeElement;
      return !!active && active !== this.settledSelect && isEntryField(active) && root.contains(active);
    });
  }

  /**
   * 자기 저장 실행 — 실행 중 + 직후 틱까지 isSavingSelf 가 유지된다.
   * 저장 실패는 그대로 throw 하니 호출부가 Notice 처리.
   */
  async runSave<T>(fn: () => Promise<T>): Promise<T> {
    this.savingSelf = true;
    try {
      return await fn();
    } finally {
      window.setTimeout(() => {
        this.savingSelf = false;
      }, 0);
    }
  }
}

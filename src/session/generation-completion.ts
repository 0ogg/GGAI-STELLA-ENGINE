export type GenerationCompletionResult = {
  status: "completed" | "skipped" | "save-failed" | "stale";
  saved: boolean;
};

/**
 * Save once, then run completion effects. Retry ownership stays with the store.
 *
 * 두 종류의 판정을 나눈다.
 *  - 세션 쪽(저장 `canSave`, 생성 후처리 `canComplete`): 결과가 그 세션에 남아 있으면 실행한다.
 *    화면이 닫히거나 사용자가 곧바로 이어 쓰거나 되돌려 화면 위치가 바뀌어도, 저장된 결과의
 *    자동 번역·삽화·요약(확장 훅)은 빠지면 안 된다 — 결과의 귀속은 세션 파일 + 노드로 이미 정해졌다.
 *  - 화면 쪽(`isCurrent`): 다시 그리기(afterSave)·제목(beforeComplete)·자동 이어말하기(afterComplete)는
 *    그 화면이 여전히 같은 대상을 보고 있을 때만.
 * 세션 쪽 판정이 없으면 화면 판정을 따른다(이전 동작).
 */
export async function completeSessionGeneration(ports: {
  /** 화면 쪽 후속 효과(다시 그리기·제목·자동 이어말하기)를 계속해도 되는지. */
  isCurrent: () => boolean;
  /**
   * 남긴 결과를 저장해도 되는지 — 화면이 닫히거나 바뀌어도 세션이 살아 있으면 저장한다.
   * 없으면 isCurrent 를 따른다. 화면 판정에 저장을 묶으면 탭을 닫는 순간 받은 글이 유실된다.
   */
  canSave?: () => boolean;
  /** 생성 후처리(확장 훅)를 실행해도 되는지 — 결과 노드가 그 세션에 남아 있는가. 없으면 isCurrent. */
  canComplete?: () => boolean;
  save: () => Promise<boolean>;
  afterSave?: () => void;
  hasContent: boolean;
  aborted: boolean;
  emptyResponse?: boolean;
  beforeComplete?: () => Promise<void>;
  complete: () => Promise<void>;
  afterComplete?: () => void;
}): Promise<GenerationCompletionResult> {
  if (!(ports.canSave ?? ports.isCurrent)()) return { status: "stale", saved: false };
  const saved = await ports.save();
  const viewCurrent = ports.isCurrent();
  if (viewCurrent) ports.afterSave?.();
  if (!saved) return { status: viewCurrent ? "save-failed" : "stale", saved };
  if (!ports.hasContent || ports.aborted || ports.emptyResponse) {
    return { status: viewCurrent && ports.isCurrent() ? "skipped" : "stale", saved };
  }
  if (ports.beforeComplete && ports.isCurrent()) await ports.beforeComplete();
  if (!(ports.canComplete ?? ports.isCurrent)()) return { status: "stale", saved };
  await ports.complete();
  if (!ports.isCurrent()) return { status: "stale", saved };
  ports.afterComplete?.();
  return { status: "completed", saved };
}

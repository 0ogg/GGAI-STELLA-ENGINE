export type GenerationCompletionResult = {
  status: "completed" | "skipped" | "save-failed" | "stale";
  saved: boolean;
};

/** Save once, then gate completion effects. Retry ownership stays with the store. */
export async function completeSessionGeneration(ports: {
  /** 화면 쪽 후속 효과(제목·확장·자동 이어말하기)를 계속해도 되는지. */
  isCurrent: () => boolean;
  /**
   * 남긴 결과를 저장해도 되는지 — 화면이 닫히거나 바뀌어도 세션이 살아 있으면 저장한다.
   * 없으면 isCurrent 를 따른다. 화면 판정에 저장을 묶으면 탭을 닫는 순간 받은 글이 유실된다.
   */
  canSave?: () => boolean;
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
  if (!ports.isCurrent()) return { status: "stale", saved };
  ports.afterSave?.();
  if (!ports.isCurrent()) return { status: "stale", saved };
  if (!saved) return { status: "save-failed", saved };
  if (!ports.hasContent || ports.aborted || ports.emptyResponse) {
    return { status: "skipped", saved };
  }
  if (ports.beforeComplete) {
    await ports.beforeComplete();
    if (!ports.isCurrent()) return { status: "stale", saved };
  }
  await ports.complete();
  if (!ports.isCurrent()) return { status: "stale", saved };
  ports.afterComplete?.();
  return { status: "completed", saved };
}

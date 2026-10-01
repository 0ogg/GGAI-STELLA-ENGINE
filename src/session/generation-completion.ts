export type GenerationCompletionResult = {
  status: "completed" | "skipped" | "save-failed" | "stale";
  saved: boolean;
};

/** Save once, then gate completion effects. Retry ownership stays with the store. */
export async function completeSessionGeneration(ports: {
  isCurrent: () => boolean;
  save: () => Promise<boolean>;
  afterSave?: () => void;
  hasContent: boolean;
  aborted: boolean;
  emptyResponse?: boolean;
  beforeComplete?: () => Promise<void>;
  complete: () => Promise<void>;
  afterComplete?: () => void;
}): Promise<GenerationCompletionResult> {
  if (!ports.isCurrent()) return { status: "stale", saved: false };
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

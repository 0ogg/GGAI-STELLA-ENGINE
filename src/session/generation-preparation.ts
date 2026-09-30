export interface GenerationDocumentSnapshot {
  expectedLeafId: string;
  expectedParentText: string;
}

/** Owns preparation order; injected ports retain existing request and mode policies. */
export async function prepareSessionGeneration<Context, Preset, Plan>(ports: {
  isCurrent: () => boolean;
  beforeGeneration: () => Promise<void>;
  captureDocument: () => GenerationDocumentSnapshot;
  readContext: () => Promise<Context>;
  pickPreset: () => Promise<Preset>;
  plan: (context: Context, preset: Preset) => Promise<Plan>;
}): Promise<
  | { ok: true; context: Context; plan: Plan; snapshot: GenerationDocumentSnapshot }
  | { ok: false; reason: "stale-generation" }
> {
  const stale = { ok: false, reason: "stale-generation" } as const;
  if (!ports.isCurrent()) return stale;
  await ports.beforeGeneration();
  if (!ports.isCurrent()) return stale;
  // QR may intentionally change the source text; capture the baseline after it finishes.
  const snapshot = { ...ports.captureDocument() };
  const context = await ports.readContext();
  if (!ports.isCurrent()) return stale;
  const preset = await ports.pickPreset();
  if (!ports.isCurrent()) return stale;
  const plan = await ports.plan(context, preset);
  if (!ports.isCurrent()) return stale;
  return { ok: true, context, plan, snapshot };
}

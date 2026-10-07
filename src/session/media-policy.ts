/** Payload policy shared by addon assessment and existing view consumers. */
const record = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value);
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
export function activeMediaEntry(entry: unknown) {
  if (!record(entry) || !record(entry.variants) || typeof entry.activeVariantId !== "string")
    return { status: "invalid", reason: "invalid-variants", value: null } as const;
  if (!entry.activeVariantId) return { status: "detached", reason: "no-active-variant", value: null } as const;
  const value = own(entry.variants, entry.activeVariantId) ? entry.variants[entry.activeVariantId] : undefined;
  if (!record(value)) return { status: "invalid", reason: "missing-active-variant", value: null } as const;
  return { status: "valid", reason: "active-variant", value } as const;
}
export function translationEntryPolicy(entry: unknown, source?: string) {
  const active = activeMediaEntry(entry);
  if (source !== undefined && (!record(entry) || entry.source !== source))
    return { status: "invalid", reason: "source-mismatch", value: null } as const;
  if (active.status !== "valid") return active;
  if (typeof active.value.text !== "string") return { status: "invalid", reason: "missing-active-variant", value: null } as const;
  if (!active.value.text.trim()) return { status: "detached", reason: "empty-active-translation", value: null } as const;
  return active;
}
export function illustrationEntryPolicy(entry: unknown, nodeId: string) {
  const active = activeMediaEntry(entry);
  if (active.status !== "valid") return active;
  if (typeof active.value.path !== "string" || !active.value.path)
    return { status: "invalid", reason: "missing-active-variant", value: null } as const;
  if (active.value.sourceNodeId !== undefined && active.value.sourceNodeId !== nodeId)
    return { status: "invalid", reason: "node-mismatch", value: null } as const;
  return active;
}

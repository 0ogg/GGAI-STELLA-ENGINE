import { Notice } from "obsidian";
import type StellaEnginePlugin from "../../main";
import { mergeRemoteItemLabels } from "../../util/remote-item-ids";

/**
 * 설정 리모컨의 구성 — 무엇을 올렸는지와 그 순서 (설정 스펙.md).
 * 저장 자리는 `PluginData.remote.items`(항목 id 의 순서 목록)와 `labels`(항목 id → 보이는 이름). 항목을 그리는 일은 `remote-items.ts` 가 한다.
 */

export const REMOTE_CHANGED = "remote-changed";

const ILLUSTRATION_PANEL_ID = "stella:illustration";

// ─── 항목 id ─────────────────────────────────────────────

export const PRESET_REMOTE_ITEM_ID = "preset";
export const MODEL_REMOTE_ITEM_ID = "model";

export function paramRemoteItemId(key: string): string {
  return `param:${key}`;
}

/** 프롬프트 항목 — ST 의 항목 식별자(identifier)로 맞춘다. 세트를 바꿔도 같은 식별자면 이어진다. */
export function promptRemoteItemId(identifier: string): string {
  return `prompt:${identifier}`;
}

/** 확장 설정으로 가는 바로가기. */
export function panelRemoteItemId(panelId: string): string {
  return `panel:${panelId}`;
}

/** 확장 설정의 줄 하나. key 는 `panel-rows.ts` 의 줄 열쇠. */
export function rowRemoteItemId(panelId: string, key: string): string {
  return `row:${panelId}::${key}`;
}

/** 처음 설치했을 때 리모컨에 올라가 있는 것. */
export const DEFAULT_REMOTE_ITEM_IDS: readonly string[] = [
  PRESET_REMOTE_ITEM_ID,
  MODEL_REMOTE_ITEM_ID,
  rowRemoteItemId(ILLUSTRATION_PANEL_ID, "illustration.imageProfileId"),
  rowRemoteItemId(ILLUSTRATION_PANEL_ID, "illustration.size"),
];

// ─── 고정(핀) ─────────────────────────────────────────────

/** 프리셋 알약이 바꾸는 설정 전부 — 모두 고정돼 있어야 프리셋이 고정된 것이다. */
export const PRESET_PIN_PATHS: readonly string[] = [
  "modelProfileId", "naiFormat", "params", "promptSetId", "continueAnchor", "trimIncomplete",
];

// ─── 저장 ────────────────────────────────────────────────

/** 리모컨에 올린 항목 id — 순서 = 표시 순서. */
export function readRemoteItemIds(plugin: StellaEnginePlugin): string[] {
  const stored = plugin.data.remote?.items;
  return Array.isArray(stored)
    ? [...new Set(stored.filter((id): id is string => typeof id === "string"))]
    : [...DEFAULT_REMOTE_ITEM_IDS];
}

/**
 * 리모컨 구성을 저장하고 열린 리모컨·별 표시에 알린다. 저장하지 못했으면 구성을 되돌리고 false.
 * named 는 이번에 이름을 알게 된 항목(새로 올린 것).
 */
export async function saveRemoteItemIds(
  plugin: StellaEnginePlugin,
  ids: string[],
  named: Iterable<{ id: string; label: string }> = []
): Promise<boolean> {
  const before = plugin.data.remote;
  const items = [...new Set(ids)];
  const next = { ...before, items, labels: mergeRemoteItemLabels(before?.labels, items, named) };
  let saved = true;
  try {
    await plugin.savePluginData({ remote: next });
  } catch (err) {
    console.warn("[GGAI Stella] 리모컨 구성 저장 실패:", err);
    new Notice("리모컨 구성을 저장하지 못했습니다.");
    // 그 사이 다른 변경이 이어졌으면(그 저장이 이 변경까지 담는다) 건드리지 않는다.
    if (plugin.data.remote === next) plugin.data.remote = before;
    saved = false;
  }
  plugin.store.trigger(REMOTE_CHANGED);
  return saved;
}

/** 그려진 항목의 이름을 기억해 둔다 — 나중에 쓸 수 없게 되어도 그 이름으로 보여 준다. 달라졌을 때만 저장한다. */
export function rememberRemoteItemLabels(
  plugin: StellaEnginePlugin,
  shown: Iterable<{ id: string; label: string }>
): void {
  const current = plugin.data.remote?.labels;
  const labels = mergeRemoteItemLabels(current, readRemoteItemIds(plugin), shown);
  if (labels === current) return;
  void plugin
    .savePluginData({ remote: { ...plugin.data.remote, labels } })
    .catch((err) => console.warn("[GGAI Stella] 리모컨 항목 이름 저장 실패:", err));
}

/** 별을 찍거나 뺀다. 저장하지 못했으면 false. */
export async function setRemoteItemStarred(
  plugin: StellaEnginePlugin,
  id: string,
  starred: boolean,
  label?: string
): Promise<boolean> {
  const ids = readRemoteItemIds(plugin);
  const has = ids.includes(id);
  if (starred === has) return true;
  return starred
    ? saveRemoteItemIds(plugin, [...ids, id], label ? [{ id, label }] : [])
    : saveRemoteItemIds(plugin, ids.filter((x) => x !== id));
}

/**
 * 프롬프트 항목을 지운 뒤 — 같은 식별자가 어느 프롬프트 세트에도 남아 있지 않으면 리모컨에서도 뺀다.
 * 다른 세트에 남아 있으면 그 세트를 쓸 때 이어지므로 둔다.
 */
export async function dropDeletedPromptItem(plugin: StellaEnginePlugin, identifier: string): Promise<void> {
  await dropDeletedPromptItems(plugin, [identifier]);
}

/** 프롬프트 세트를 통째로 지운 뒤 — 그 세트에 있던 식별자들에 같은 규칙을 한 번에 적용한다. */
export async function dropDeletedPromptItems(
  plugin: StellaEnginePlugin,
  identifiers: readonly string[]
): Promise<void> {
  const starred = new Set(readRemoteItemIds(plugin));
  const candidates = identifiers.filter((identifier) => starred.has(promptRemoteItemId(identifier)));
  if (candidates.length === 0) return;
  const left = new Set<string>();
  for (const set of await plugin.store.getPromptPresets()) {
    for (const prompt of set.preset.prompts) left.add(prompt.identifier);
  }
  const gone = new Set(candidates.filter((identifier) => !left.has(identifier)).map(promptRemoteItemId));
  if (gone.size === 0) return;
  await saveRemoteItemIds(plugin, readRemoteItemIds(plugin).filter((id) => !gone.has(id)));
}

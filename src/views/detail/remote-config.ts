import { Notice } from "obsidian";
import type StellaEnginePlugin from "../../main";

/**
 * 설정 리모컨의 구성 — 무엇을 올렸는지와 그 순서 (설정 스펙.md).
 * 저장 자리는 `PluginData.remote.items`(항목 id 의 순서 목록). 항목을 그리는 일은 `remote-items.ts` 가 한다.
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

// ─── 저장 ────────────────────────────────────────────────

/** 리모컨에 올린 항목 id — 순서 = 표시 순서. */
export function readRemoteItemIds(plugin: StellaEnginePlugin): string[] {
  const stored = plugin.data.remote?.items;
  return Array.isArray(stored)
    ? [...new Set(stored.filter((id): id is string => typeof id === "string"))]
    : [...DEFAULT_REMOTE_ITEM_IDS];
}

/** 리모컨 구성을 저장하고 열린 리모컨·별 표시에 알린다. */
export async function saveRemoteItemIds(plugin: StellaEnginePlugin, ids: string[]): Promise<void> {
  try {
    await plugin.savePluginData({ remote: { ...(plugin.data.remote ?? {}), items: [...new Set(ids)] } });
  } catch (err) {
    console.warn("[GGAI Stella] 리모컨 구성 저장 실패:", err);
    new Notice("리모컨 구성을 저장하지 못했습니다.");
  }
  plugin.store.trigger(REMOTE_CHANGED);
}

export async function setRemoteItemStarred(
  plugin: StellaEnginePlugin,
  id: string,
  starred: boolean
): Promise<void> {
  const ids = readRemoteItemIds(plugin);
  const has = ids.includes(id);
  if (starred === has) return;
  await saveRemoteItemIds(plugin, starred ? [...ids, id] : ids.filter((x) => x !== id));
}

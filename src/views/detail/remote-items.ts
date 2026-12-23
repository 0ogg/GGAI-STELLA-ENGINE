import { Notice } from "obsidian";
import type StellaEnginePlugin from "../../main";
import type { GenerationProfileLite } from "../../services/ai-service";
import type { ActiveSettings } from "../../types/preset";
import { defaultMarkerName, type StellaPromptItem } from "../../types/prompt";
import { editCoreProfile, openCoreSettings, selectActiveModel } from "./model-actions";
import type { PanelRowSource } from "./panel-rows";
import { PARAM_SPECS, ParamsSection, isParamAllowed } from "./params-section";
import { PresetSection } from "./preset-section";
import {
  MODEL_REMOTE_ITEM_ID,
  PRESET_REMOTE_ITEM_ID,
  panelRemoteItemId,
  paramRemoteItemId,
  promptRemoteItemId,
  rowRemoteItemId,
} from "./remote-config";
import { renderModelPicker } from "./setting-controls";

/**
 * 설정 리모컨의 항목 (설정 스펙.md).
 *
 * 사용자가 설정 옆의 별을 눌러 올린 것만 리모컨(우측 패널 탭)에 순서대로 보인다. 항목은 자기 컨트롤을
 * 스스로 그린다 — 알약(프리셋·모델)은 알약 그대로, 스위치는 스위치, 숫자는 슬라이더.
 * 확장 설정의 줄은 다시 만들지 않고 그 확장의 설정 패널이 그린 줄을 그대로 가져온다(`panel-rows.ts`).
 */

export interface RemoteItemContext {
  plugin: StellaEnginePlugin;
  sessionFile: string | null;
  /** 이 세션에 지금 쓰이는 활성 설정. */
  settings: ActiveSettings;
  /** 스텔라 설정 창을 연다. panelId 를 주면 확장 기능 탭의 그 확장으로 간다. */
  openSettings(panelId?: string): void;
  /** 확장 설정 패널이 그린 줄을 꺼내 오는 곳. */
  rows: PanelRowSource;
  /**
   * block 항목 전용 — 컨트롤이 그린 제 이름을 넘기면 꾹 누르기(고정)와 핀 표시가 붙는다.
   * 고정할 설정 경로를 그릴 때에야 아는 항목(확장 설정의 줄)은 pinPaths 로 함께 넘긴다.
   */
  bindLabel(el: HTMLElement, pinPaths?: readonly string[]): void;
}

export interface RemoteItemHandle {
  /** 값만 제자리에서 맞춘다. 없으면 호스트가 항목을 다시 그린다. */
  update?(ctx: RemoteItemContext): void;
  /** 아직 저장하지 않은 변경을 바로 저장한다(탭 전환·창 숨김 직전). */
  flush?(): void;
}

export interface RemoteItem {
  id: string;
  label: string;
  /** 어디서 온 설정인지 — 설정 › 리모컨의 목록에서 이름 옆에 흐리게 보인다. */
  group: string;
  /** pills = 이름표 뒤에 알약이 이어진다. row = 이름표와 컨트롤이 한 줄. block = 컨트롤이 제 이름을 그린다. */
  layout: "pills" | "row" | "block";
  /** 이 세션에 고정(핀)할 수 있는 설정 경로. 없으면 핀이 없는 항목이다. */
  pinPaths?: readonly string[];
  render(el: HTMLElement, ctx: RemoteItemContext): RemoteItemHandle | void;
}

/**
 * 올린 항목 id 를 지금 그릴 수 있는 항목으로 바꾼다. 지금 쓸 수 없는 것(꺼진 확장, 이 프롬프트 세트에 없는 항목,
 * 조건에 따라 숨은 줄, 지금 모델이 안 쓰는 파라미터)은 결과에 없다. 프롬프트 항목은 지금 쓰는 프롬프트 세트에서 나온다.
 */
export async function resolveRemoteItems(
  plugin: StellaEnginePlugin,
  settings: ActiveSettings,
  ids: readonly string[],
  rows: PanelRowSource
): Promise<Map<string, RemoteItem>> {
  const out = new Map<string, RemoteItem>();
  const panels = plugin.settingsPanels.list();
  let prompts: Map<string, RemoteItem> | null = null;
  for (const id of ids) {
    let item: RemoteItem | undefined;
    if (id === PRESET_REMOTE_ITEM_ID) item = presetItem();
    else if (id === MODEL_REMOTE_ITEM_ID) item = modelItem();
    else if (id.startsWith("param:")) {
      const spec = PARAM_SPECS.find((s) => paramRemoteItemId(s.key) === id);
      const allowed = plugin.ai.getProfileById(settings.modelProfileId)?.allowedParams;
      if (spec && isParamAllowed(spec.key, allowed)) item = paramItem(spec.key, spec.label);
    } else if (id.startsWith("prompt:")) {
      prompts ??= await promptItems(plugin, settings.promptSetId);
      item = prompts.get(id);
    } else if (id.startsWith("panel:")) {
      const panel = panels.find((p) => panelRemoteItemId(p.id) === id);
      if (panel) item = panelShortcutItem(panel.id, panel.title);
    } else if (id.startsWith("row:")) {
      // 패널 id 에도 ':' 가 들어 있어, 등록된 패널 id 로 앞을 맞춰 가른다.
      const panel = panels.find((p) => id.startsWith(rowRemoteItemId(p.id, "")));
      const key = panel ? id.slice(rowRemoteItemId(panel.id, "").length) : "";
      const row = panel ? rows.find(panel.id, key) : null;
      if (panel && row) item = panelRowItem(panel.id, panel.title, key, row.label);
    }
    if (item) out.set(id, item);
  }
  return out;
}

/** 확장 설정의 줄이 리모컨·목록에서 불리는 이름 — 어느 확장의 줄인지 앞에 붙인다. */
export function panelRowLabel(panelTitle: string, rowLabel: string): string {
  return `${panelTitle} · ${rowLabel}`;
}

// ─── 기본 ─────────────────────────────────────────────────

function presetItem(): RemoteItem {
  return {
    id: PRESET_REMOTE_ITEM_ID,
    label: "프리셋",
    group: "기본",
    layout: "pills",
    // 프리셋 알약이 바꾸는 것 전부 — 고정하면 이 세션에만 적용된다.
    pinPaths: ["modelProfileId", "naiFormat", "params", "promptSetId", "continueAnchor", "trimIncomplete"],
    render(el, ctx) {
      const section = new PresetSection(el, ctx.plugin, ctx.sessionFile, undefined, false, { bare: true });
      void section.load();
      return {
        update(next) {
          section.setActiveSessionFile(next.sessionFile);
          void section.refresh();
        },
      };
    },
  };
}

function modelItem(): RemoteItem {
  return {
    id: MODEL_REMOTE_ITEM_ID,
    label: "모델",
    group: "기본",
    layout: "pills",
    pinPaths: ["modelProfileId", "naiFormat"],
    render(el, ctx) {
      const { plugin } = ctx;
      const available = plugin.ai.isAvailable();
      renderModelPicker({
        parent: el,
        profiles: available ? plugin.ai.listGenerationProfiles() : [],
        activeId: ctx.settings.modelProfileId,
        emptyText: available
          ? "GGAI Core에 등록된 글 모델이 없습니다."
          : "GGAI Core 가 설치되지 않았습니다.",
        onSelect: (p) => {
          if (p.id === ctx.settings.modelProfileId) return;
          void selectActiveModel(plugin, p as GenerationProfileLite, ctx.sessionFile);
        },
        onOpenSettings: () => openCoreSettings(plugin),
        onLongPressEdit: (p) => editCoreProfile(plugin, p.id),
      });
    },
  };
}

function paramItem(key: string, label: string): RemoteItem {
  return {
    id: paramRemoteItemId(key),
    label,
    group: "파라미터",
    layout: "block",
    pinPaths: [`params.${key}`],
    render(el, ctx) {
      const section = new ParamsSection(el, ctx.plugin, false, {
        bare: true,
        keys: [key],
        onLabel: (labelEl) => ctx.bindLabel(labelEl),
      });
      section.setActive(ctx.settings.params, ctx.sessionFile, ctx.settings.modelProfileId);
      return {
        update: (next) =>
          section.setActive(next.settings.params, next.sessionFile, next.settings.modelProfileId),
        flush: () => section.flush(),
      };
    },
  };
}

// ─── 프롬프트 항목 ─────────────────────────────────────────────

async function promptItems(
  plugin: StellaEnginePlugin,
  promptSetId: string | undefined
): Promise<Map<string, RemoteItem>> {
  const items = new Map<string, RemoteItem>();
  if (!promptSetId) return items;
  const found = await plugin.store.getPromptPresetById(promptSetId).catch(() => null);
  if (!found) return items;
  for (const prompt of found.preset.prompts) {
    const id = promptRemoteItemId(prompt.identifier);
    if (!items.has(id)) items.set(id, promptItem(prompt, promptSetId));
  }
  return items;
}

/** 프롬프트 항목이 화면에서 불리는 이름. */
export function promptItemLabel(prompt: StellaPromptItem): string {
  if (prompt.name?.trim()) return prompt.name;
  return prompt.kind === "marker" ? defaultMarkerName(prompt.identifier) : prompt.identifier;
}

function promptItem(prompt: StellaPromptItem, promptSetId: string): RemoteItem {
  const identifier = prompt.identifier;
  return {
    id: promptRemoteItemId(identifier),
    label: promptItemLabel(prompt),
    group: "프롬프트 항목",
    layout: "row",
    // 값이 세션이 아니라 프롬프트 세트에 들어 있어 핀이 없다.
    render(el, ctx) {
      renderSwitch(el, prompt.enabled, async (enabled) => {
        const found = await ctx.plugin.store.getPromptPresetById(promptSetId);
        if (!found) return;
        const prompts = found.preset.prompts.map((p) =>
          p.identifier === identifier ? { ...p, enabled } : p
        );
        await ctx.plugin.store.savePromptPreset(found.presetFile, { ...found.preset, prompts });
      });
    },
  };
}

// ─── 확장 설정 ─────────────────────────────────────────────

/** 확장 설정의 줄 하나 — 그 확장의 설정 패널이 그린 줄을 그대로 가져온다. */
function panelRowItem(panelId: string, panelTitle: string, key: string, rowLabel: string): RemoteItem {
  const label = panelRowLabel(panelTitle, rowLabel);
  return {
    id: rowRemoteItemId(panelId, key),
    label,
    group: "확장 설정",
    layout: "block",
    render(el, ctx) {
      const row = ctx.rows.find(panelId, key);
      if (!row) return;
      el.appendChild(row.el);
      if (!row.labelEl) return;
      // 리모컨에는 여러 확장의 줄이 섞인다 — 어느 확장의 것인지 이름 앞에 붙인다.
      row.labelEl.setText(label);
      ctx.bindLabel(row.labelEl, row.setting ? [row.setting] : undefined);
    },
  };
}

/** 확장 설정으로 가는 바로가기 — 줄 단위로 올릴 수 없는 설정(목록 편집 등)을 한 번에 연다. */
function panelShortcutItem(panelId: string, title: string): RemoteItem {
  return {
    id: panelRemoteItemId(panelId),
    label: title,
    group: "설정 바로가기",
    layout: "row",
    render(el, ctx) {
      const btn = el.createEl("button", { cls: "ggai-btn ggai-remote-link", text: "설정 열기" });
      btn.addEventListener("click", () => ctx.openSettings(panelId));
    },
  };
}

// ─── 공용 ─────────────────────────────────────────────────

/** 스위치 — 프롬프트 항목 줄과 같은 모양. 저장에 실패하면 원래 상태로 되돌린다. */
function renderSwitch(
  parent: HTMLElement,
  checked: boolean,
  onChange: (checked: boolean) => Promise<void> | void
): void {
  const label = parent.createEl("label", { cls: "ggai-prompt-toggle" });
  const input = label.createEl("input", { attr: { type: "checkbox" } }) as HTMLInputElement;
  input.checked = checked;
  input.addEventListener("change", () => {
    const next = input.checked;
    void Promise.resolve()
      .then(() => onChange(next))
      .catch((err) => {
        console.warn("[GGAI Stella] 리모컨 설정 저장 실패:", err);
        input.checked = !next;
        new Notice("설정을 저장하지 못했습니다.");
      });
  });
  label.createSpan({ cls: "ggai-prompt-toggle-track" });
}

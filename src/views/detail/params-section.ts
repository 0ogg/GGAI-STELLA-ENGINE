import { Notice } from "obsidian";
import type StellaEnginePlugin from "../../main";
import type { AllowedParams } from "../../services/ai-service";
import type { PromptPresetParams } from "../../types/prompt";
import { isSettingPinned } from "../../util/settings-pins";
import { EditGuard } from "../edit-guard";
import { syncPinMark } from "./pin-mark";
import { paramRemoteItemId } from "./remote-config";
import { renderRemoteStar } from "./remote-star";
import { renderCollapsibleShell, renderSliderRow } from "./setting-controls";

const DEBOUNCE_MS = 50;

interface ParamSpec {
  key: keyof PromptPresetParams;
  label: string;
  min: number;
  max: number;
  step: number;
  fallback: number;
  integer?: boolean;
  /**
   * Core 의 게이트 키. 있으면 활성 모델의 `allowedParams[gate] === false` 일 때 슬라이더 미노출.
   * 없으면 항상 노출 (temperature / maxContext / maxOutputTokens 등).
   */
  gate?: keyof AllowedParams;
}

/** 활성 모델이 이 파라미터를 쓰는가. 리모컨이 쓸 수 없는 슬라이더를 거를 때도 쓴다. */
export function isParamAllowed(key: string, allowed: AllowedParams | undefined): boolean {
  const spec = SPECS.find((s) => s.key === key);
  return !!spec && isSpecAllowed(spec, allowed);
}

/** 파라미터 슬라이더 목록 — 리모컨에 올릴 수 있는 항목을 만들 때도 쓴다. */
export const PARAM_SPECS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "temperature", label: "Temperature" },
  { key: "topK", label: "Top K" },
  { key: "topP", label: "Top P" },
  { key: "minP", label: "Min P" },
  { key: "maxContext", label: "Max Context" },
  { key: "maxOutputTokens", label: "Max Output Tokens" },
];

const SPECS: ParamSpec[] = [
  { key: "temperature", label: "Temperature", min: 0, max: 2, step: 0.05, fallback: 1 },
  { key: "topK", label: "Top K", min: 0, max: 200, step: 1, fallback: 0, integer: true, gate: "topK" },
  { key: "topP", label: "Top P", min: 0, max: 1, step: 0.01, fallback: 1, gate: "topP" },
  { key: "minP", label: "Min P", min: 0, max: 1, step: 0.01, fallback: 0, gate: "minP" },
  { key: "maxContext", label: "Max Context", min: 1024, max: 200000, step: 1024, fallback: 8192, integer: true },
  { key: "maxOutputTokens", label: "Max Output Tokens", min: 64, max: 65536, step: 1, fallback: 1024, integer: true },
];

/**
 * ParamsSection — 활성 파라미터 슬라이더 6 종.
 *
 *  - 슬라이더 변경 → debounced (200ms) 로 patchActiveSettings.
 *  - 활성 세션 있으면 그 세션 메타에, 없으면 PluginData.current 에 저장.
 *  - 미설정(undefined) 값은 fallback 위치 + 라벨/슬라이더 흐릿. 만지면 값이 박힘. 숫자 칸을 비우면 다시 미설정.
 *  - 저장은 사용자가 만진 항목만 보낸다. 그리는 것만으로는 저장하지 않는다.
 *
 * 호스트:
 *  - `setActive(params, sessionFile)` — 활성값 갱신.
 */
export class ParamsSection {
  private root: HTMLElement;
  private bodyEl!: HTMLElement;
  private collapsed = false;
  private setCollapsedFn: ((v: boolean) => void) | null = null;

  private params: PromptPresetParams = {};
  private activeSessionFile: string | null = null;
  /** 활성 모델 프로필 id — 게이트 룩업용. */
  private activeModelProfileId: string | undefined;
  /** 같은 프로필의 max input tokens 값이 Core 쪽에서 바뀐 것도 감지하기 위한 이전값. */
  private lastProfileMaxContextTokens: number | undefined;
  /** 같은 프로필의 max output tokens 상한이 Core 쪽에서 바뀐 것도 감지하기 위한 이전값. */
  private lastProfileMaxOutputTokens: number | undefined;

  private pins: readonly string[] = [];
  /** 지금 그려진 슬라이더의 이름(항목 → 이름 요소) — 핀 표시를 맞출 대상. */
  private labelEls = new Map<string, HTMLElement>();

  /** 누적된 슬라이더 변경(undefined = 미설정으로 되돌리기). flush 시 한 번에 patch. */
  private pendingPatch: PromptPresetParams = {};
  private saveHandle: number | null = null;
  private guard = new EditGuard();

  constructor(
    container: HTMLElement,
    private plugin: StellaEnginePlugin,
    collapsed = false,
    /** bare — 머리(접기) 없이, keys 로 고른 슬라이더만. 리모컨이 쓴다. */
    private opts: {
      bare?: boolean;
      keys?: readonly string[];
      /** 슬라이더 줄을 그릴 때마다 그 줄의 이름 요소를 넘긴다(리모컨의 고정 표시용). */
      onLabel?: (labelEl: HTMLElement) => void;
    } = {}
  ) {
    this.root = container.createDiv({
      cls: opts.bare ? "ggai-params-section is-bare" : "ggai-params-section ggai-collapsible",
    });
    this.collapsed = opts.bare ? false : collapsed;
    this.renderShell();
    this.guard.attachRepaint(this.bodyEl);
  }

  isCollapsed(): boolean {
    return this.collapsed;
  }

  setCollapsed(v: boolean): void {
    this.setCollapsedFn?.(v);
  }

  setActive(
    params: PromptPresetParams | undefined,
    sessionFile: string | null,
    modelProfileId?: string | undefined
  ): void {
    const sameSession = this.activeSessionFile === sessionFile;
    // 아직 저장하지 않은 내 조작은 지금 들어온 값보다 새것이다(들어온 값은 그 조작을 저장하기 전에 읽은 것).
    // 같은 세션이면 그 항목은 내 값을 지킨다 — 안 그러면 끄는 중인 슬라이더가 옛 값으로 다시 그려진다.
    const unsaved = sameSession ? { ...this.pendingPatch } : {};
    this.flush();
    // 저장에 실패해 남아 있던 값은 그 값을 만든 세션에만 한 번 더 시도한다(다음 세션으로 넘기지 않는다).
    if (!sameSession) void this.persistNow();
    const next = { ...(params ?? {}), ...unsaved };
    const sameValues = paramsEqual(this.params, next);
    const sameModel = this.activeModelProfileId === modelProfileId;
    this.params = next;
    this.activeSessionFile = sessionFile;
    this.activeModelProfileId = modelProfileId;
    // 모델 id 는 그대로여도 Core 쪽에서 그 프로필의 max input tokens 값이 바뀌었을 수 있다
    // (프로필 편집 → profiles-changed → refreshActiveSettings, modelProfileId 자체는 불변).
    const profileMaxContextTokens = this.activeProfileMaxTokens();
    const sameContextLimit = this.lastProfileMaxContextTokens === profileMaxContextTokens;
    this.lastProfileMaxContextTokens = profileMaxContextTokens;
    const profileMaxOutputTokens = this.activeProfileMaxOutputTokens();
    const sameOutputLimit = this.lastProfileMaxOutputTokens === profileMaxOutputTokens;
    this.lastProfileMaxOutputTokens = profileMaxOutputTokens;
    // 자기 저장으로 돌아온 setActive 는 슬라이더 DOM 을 파괴하지 않는다 (드래그 중 mouseup 손실 방지).
    if (sameValues && sameSession && sameModel && sameContextLimit && sameOutputLimit) return;
    // 같은 세션이면 숫자 칸에 쓰는 동안에는 미룬다. 세션이 바뀌면 옛 세션의 값을 남기지 않는다.
    if (sameSession) this.guard.repaint(() => this.render());
    else this.render();
  }

  /** 이 세션에 고정된 설정 경로 — 고정된 슬라이더의 이름 옆에 핀을 표시한다. */
  setPins(pins: readonly string[]): void {
    this.pins = pins;
    for (const [key, labelEl] of this.labelEls) {
      syncPinMark(labelEl.parentElement ?? labelEl, labelEl, isSettingPinned(pins, `params.${key}`));
    }
  }

  /** 미적용 debounce 가 있으면 즉시 저장. */
  flush(): void {
    if (this.saveHandle == null) return;
    window.clearTimeout(this.saveHandle);
    this.saveHandle = null;
    void this.persistNow();
  }

  // ─── render ──────────────────────────────────────────────────────────

  private renderShell(): void {
    if (this.opts.bare) {
      this.bodyEl = this.root;
      this.render();
      return;
    }
    const { body, setCollapsed } = renderCollapsibleShell({
      container: this.root,
      title: "파라미터",
      icon: "sliders-horizontal",
      bodyCls: "ggai-params-body",
      collapsed: this.collapsed,
      onToggle: (c) => (this.collapsed = c),
    });
    this.bodyEl = body;
    this.setCollapsedFn = setCollapsed;
    this.render();
  }

  private render(): void {
    this.bodyEl.empty();
    this.labelEls.clear();
    const allowed = this.activeAllowedParams();
    const keys = this.opts.keys;
    const visible = SPECS.filter(
      (s) => isSpecAllowed(s, allowed) && (!keys || keys.includes(s.key))
    );
    // 고른 슬라이더가 이 모델에 없으면 빈 채로 둔다(리모컨은 `resolveRemoteItems` 에서 그 줄을 뺀다).
    if (visible.length === 0 && keys) return;
    if (visible.length === 0) {
      this.bodyEl.createDiv({
        cls: "ggai-detail-empty",
        text: "이 모델에 허용된 파라미터가 없습니다.",
      });
      return;
    }
    const profileMaxContext = this.activeProfileMaxTokens();
    const profileMaxOutput = this.activeProfileMaxOutputTokens();
    for (const spec of visible) {
      const override =
        spec.key === "maxContext"
          ? profileMaxContext
          : spec.key === "maxOutputTokens"
            ? profileMaxOutput
            : undefined;
      this.renderRow(spec, override);
    }
    if (!this.opts.bare) this.setPins(this.pins);
  }

  /** 활성 모델 프로필의 allowedParams. 모델 미지정 또는 legacy 면 undefined (=모두 허용). */
  private activeAllowedParams(): AllowedParams | undefined {
    const p = this.plugin.ai.getProfileById(this.activeModelProfileId);
    return p?.allowedParams;
  }

  /** 활성 모델 프로필의 입력 토큰 상한. 초과 시 Core 가 요청을 거부하므로 Max Context 슬라이더 상한으로 쓴다. */
  private activeProfileMaxTokens(): number | undefined {
    const p = this.plugin.ai.getProfileById(this.activeModelProfileId);
    return p?.maxContextTokens;
  }

  /** 활성 모델 프로필에 설정된 출력 토큰 상한. Max Output Tokens 슬라이더 상한으로 쓴다. */
  private activeProfileMaxOutputTokens(): number | undefined {
    const p = this.plugin.ai.getProfileById(this.activeModelProfileId);
    return p?.maxOutputTokensLimit;
  }

  private renderRow(spec: ParamSpec, maxOverride?: number): void {
    // 슬라이더 상한을 프로필 값으로 낮춰 이 모델에서 실제로 쓰일 값을 보여 준다. 저장값은 그대로 둔다 —
    // 전송할 때 자르는 일은 planSessionRequest 가 한다(여기서 저장하면 공통값이 이 모델의 상한으로 깎인다).
    const effSpec: ParamSpec =
      maxOverride != null ? { ...spec, max: Math.min(spec.max, maxOverride) } : spec;
    const stored = this.params[spec.key];
    const isSet = stored != null;
    // fallback(미설정 표시값)도 프로필 상한을 넘으면 안 되므로 항상 effSpec 으로 클램프한다.
    const display = normalizeParamValue(isSet ? (stored as number) : spec.fallback, effSpec);

    const row = renderSliderRow({
      parent: this.bodyEl,
      label: spec.label,
      min: effSpec.min,
      max: effSpec.max,
      step: effSpec.step,
      value: display,
      unset: !isSet,
      unsetValue: normalizeParamValue(spec.fallback, effSpec),
      format: (v) => formatValue(v, effSpec),
      normalize: (raw) => normalizeParamValue(raw, effSpec),
      onChange: (v) => {
        this.scheduleSave(spec.key, v);
        void this.plugin.noteManualSettingChange();
      },
      onUnset: () => {
        this.scheduleSave(spec.key, undefined);
        void this.plugin.noteManualSettingChange();
      },
      onCommit: () => this.flush(),
    });
    this.opts.onLabel?.(row.labelEl);
    this.labelEls.set(spec.key, row.labelEl);
    // 설정하는 자리(기본 탭)에서는 이름 옆에 별 — 누르면 이 슬라이더가 리모컨에 올라간다.
    if (!this.opts.bare && row.labelEl.parentElement) {
      const star = renderRemoteStar(
        row.labelEl.parentElement,
        this.plugin,
        paramRemoteItemId(spec.key),
        spec.label
      );
      row.labelEl.after(star);
    }
  }

  private scheduleSave(key: keyof PromptPresetParams, value: number | undefined): void {
    this.params[key] = value;
    this.pendingPatch[key] = value;
    if (this.saveHandle != null) window.clearTimeout(this.saveHandle);
    this.saveHandle = window.setTimeout(() => {
      this.saveHandle = null;
      void this.persistNow();
    }, DEBOUNCE_MS);
  }

  private async persistNow(): Promise<void> {
    if (Object.keys(this.pendingPatch).length === 0) return;
    const patch = { ...this.pendingPatch };
    this.pendingPatch = {};
    const sessionFile = this.activeSessionFile;
    console.log("[GGAI Stella] params persist", {
      target: sessionFile ?? "PluginData.current",
      patch,
    });
    try {
      // 이번에 만진 항목만 보낸다 — 같은 파라미터를 그리는 다른 화면(리모컨 줄·설정 창)의 변경을 덮지 않는다.
      await this.plugin.patchActiveSettings({ params: patch }, sessionFile, {
        mergeGroups: true,
      });
    } catch (err) {
      console.error("[GGAI Stella] 파라미터 저장 실패:", err);
      new Notice(
        `파라미터 저장 실패: ${err instanceof Error ? err.message : String(err)}`
      );
      // 저장 실패한 patch 는 다음 차례에 재시도하도록 복원. 그 사이에 새로 만진 항목은 새 값이 이긴다.
      // 그 사이 세션이 바뀌었으면 버린다 — 복원하면 바뀐 세션에 저장된다.
      if (sessionFile === this.activeSessionFile) {
        this.pendingPatch = { ...patch, ...this.pendingPatch };
      }
    }
  }
}

function formatValue(v: number, spec: ParamSpec): string {
  if (spec.integer) return String(Math.round(v));
  return v.toFixed(2);
}

function normalizeParamValue(raw: number, spec: ParamSpec): number {
  const fallback = spec.integer ? Math.round(spec.fallback) : spec.fallback;
  const finite = Number.isFinite(raw) ? raw : fallback;
  const clamped = Math.min(spec.max, Math.max(spec.min, finite));
  return spec.integer ? Math.round(clamped) : clamped;
}

/** 게이트 키가 없는 spec 은 항상 통과. allowed === undefined → legacy → 모두 허용. */
function isSpecAllowed(
  spec: ParamSpec,
  allowed: AllowedParams | undefined
): boolean {
  if (!spec.gate) return true;
  if (!allowed) return true;
  return !!allowed[spec.gate];
}

function paramsEqual(
  a: PromptPresetParams,
  b: PromptPresetParams
): boolean {
  const keys: (keyof PromptPresetParams)[] = [
    "temperature",
    "topP",
    "topK",
    "minP",
    "maxContext",
    "maxOutputTokens",
  ];
  for (const k of keys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

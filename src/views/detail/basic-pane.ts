import type StellaEnginePlugin from "../../main";
import type { ActiveSettings } from "../../types/preset";
import { AuxPromptsSection } from "./aux-prompts-section";
import { ModelSection } from "./model-section";
import { ParamsSection } from "./params-section";
import { PresetSection } from "./preset-section";
import { PromptsSection, type PromptsSectionUiState } from "./prompts-section";

/** 기본 탭 구획들의 접힘 상태(`PluginData.detailUi.basic`). 우측 패널과 설정 창이 같이 쓴다. */
export interface BasicPaneUiState {
  presetCollapsed?: boolean;
  modelCollapsed?: boolean;
  paramsCollapsed?: boolean;
  /** 보조 프롬프트 — 처음에는 접혀 있다. */
  auxCollapsed?: boolean;
  prompts?: Partial<PromptsSectionUiState>;
}

/**
 * BasicPane — "기본" 묶음: 프리셋 · 모델 · 파라미터 · 프롬프트 · 보조 프롬프트.
 *
 * 우측 패널의 기본 탭과 설정 창의 기본 탭이 이 묶음 하나를 그대로 띄운다 — 구획을 만들고,
 * 활성 설정을 읽어 각 구획에 넣고, 미저장 편집을 내보내는 일을 여기 한 곳에서 한다.
 * 어떤 이벤트에 다시 읽을지는 띄우는 쪽이 정한다(`refresh*` 를 부른다). 띄우는 쪽은 프리셋·프롬프트·
 * 활성 설정·Core 프로필 이벤트와 `BASIC_OPTIONS_CHANGED` 를 이어 줘야 두 화면이 서로 따라온다.
 *
 * 세션이 있으면 그 세션의 활성 설정을, 없으면 공통값을 고친다. 세션에 고정된 항목에는 핀을 표시한다.
 */
export class BasicPane {
  private root: HTMLElement;
  private preset: PresetSection;
  private model: ModelSection;
  private params: ParamsSection;
  private prompts: PromptsSection;
  private aux: AuxPromptsSection;
  private seq = 0;

  constructor(
    container: HTMLElement,
    private plugin: StellaEnginePlugin,
    private sessionFile: string | null,
    uiState: BasicPaneUiState = {},
    /** 프리셋 적용·모델 변경 뒤에 부른다. 생략하면 이 묶음이 제 활성 설정만 다시 읽는다. */
    private onActiveChanged?: () => void
  ) {
    this.root = container.createDiv({ cls: "ggai-basic-pane" });
    const changed = () => {
      if (this.onActiveChanged) this.onActiveChanged();
      else void this.refreshActiveSettings();
    };
    this.preset = new PresetSection(
      this.root,
      plugin,
      sessionFile,
      changed,
      uiState.presetCollapsed
    );
    this.model = new ModelSection(this.root, plugin, changed, uiState.modelCollapsed);
    this.params = new ParamsSection(this.root, plugin, uiState.paramsCollapsed);
    this.prompts = new PromptsSection(this.root, plugin, sessionFile, uiState.prompts);
    this.aux = new AuxPromptsSection(this.root, plugin, uiState.auxCollapsed ?? true);
  }

  async load(): Promise<void> {
    await Promise.all([this.preset.load(), this.prompts.load(), this.refreshActiveSettings()]);
  }

  /** 다른 세션(또는 세션 없음)으로 바꾼다. 값은 `refresh()` 가 다시 읽는다. */
  setSessionFile(file: string | null): void {
    if (file === this.sessionFile) return;
    this.sessionFile = file;
    this.seq++;
    this.preset.setActiveSessionFile(file);
    this.prompts.setActiveSessionFile(file);
  }

  /** 프리셋·프롬프트 목록과 활성 설정을 모두 다시 읽는다. */
  async refresh(): Promise<void> {
    await Promise.all([this.refreshLists(), this.refreshActiveSettings()]);
  }

  /** 프리셋 목록과 프롬프트 세트만 다시 읽는다. */
  async refreshLists(): Promise<void> {
    await Promise.all([this.preset.refresh(), this.prompts.refresh()]);
  }

  refreshPresets(): Promise<void> {
    return this.preset.refresh();
  }

  refreshPrompts(): Promise<void> {
    return this.prompts.refresh();
  }

  /** 랜덤 순환·보조 프롬프트처럼 플러그인 데이터에 바로 저장하는 옵션이 바뀌었다(`BASIC_OPTIONS_CHANGED`). */
  refreshOptions(): void {
    void this.preset.refresh();
    this.aux.refresh();
  }

  /** Core 프로필 목록이 바뀌었다 — 모델 알약과, 허용 파라미터가 달라졌을 수 있는 슬라이더. */
  refreshModels(): void {
    this.model.refresh();
    void this.refreshActiveSettings();
  }

  /** 활성 설정을 다시 읽어 모델·파라미터·프롬프트 구획에 넣는다(DOM 은 값만 맞춘다). */
  async refreshActiveSettings(): Promise<void> {
    const seq = this.seq;
    const file = this.sessionFile;
    const settings: ActiveSettings = await this.plugin.resolveActiveSettings(file);
    if (seq !== this.seq) return;
    this.model.setActive(settings.modelProfileId, file);
    // 파라미터 구획은 활성 모델의 allowedParams 게이트를 적용해야 하므로 모델 id 도 넣는다.
    this.params.setActive(settings.params, file, settings.modelProfileId);
    void this.prompts.syncActiveSettings(
      settings.promptSetId,
      settings.naiFormat,
      settings.continueAnchor,
      settings.trimIncomplete
    );
    void this.syncSessionMarks(file, seq);
  }

  /**
   * 세션에서 읽는 표시 — 이 세션에 고정된 항목의 핀, 그리고 챗 세션이면 루트 클래스
   * (소설 전용 항목인 이음새 보정을 CSS 가 숨긴다).
   */
  private async syncSessionMarks(file: string | null, seq: number): Promise<void> {
    const session = file ? await this.plugin.store.getSession(file).catch(() => null) : null;
    if (seq !== this.seq) return;
    this.root.toggleClass("ggai-detail-chat-session", session?.meta.mode === "chat");
    const pins = session?.meta.pinnedSettings ?? [];
    for (const section of [this.preset, this.model, this.params, this.prompts]) section.setPins(pins);
  }

  /** 아직 저장하지 않은 조작(끄는 중인 슬라이더, 프롬프트 편집)을 내보낸다. */
  async flush(): Promise<void> {
    this.params.flush();
    await this.prompts.flush();
  }

  getUiState(): BasicPaneUiState {
    return {
      presetCollapsed: this.preset.isCollapsed(),
      modelCollapsed: this.model.isCollapsed(),
      paramsCollapsed: this.params.isCollapsed(),
      auxCollapsed: this.aux.isCollapsed(),
      prompts: this.prompts.getUiState(),
    };
  }

  setAllCollapsed(v: boolean): void {
    this.preset.setCollapsed(v);
    this.model.setCollapsed(v);
    this.params.setCollapsed(v);
    this.prompts.setCollapsed(v);
    this.aux.setCollapsed(v);
  }

  areAllCollapsed(): boolean {
    return (
      this.preset.isCollapsed() &&
      this.model.isCollapsed() &&
      this.params.isCollapsed() &&
      this.prompts.getUiState().collapsed &&
      this.aux.isCollapsed()
    );
  }
}

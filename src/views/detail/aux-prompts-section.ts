import { notifyBasicOptionsChanged, saveBasicOption } from "./basic-options";
import { Notice } from "obsidian";
import type StellaEnginePlugin from "../../main";
import { renderMediaPromptPicker } from "./media-prompt-panel";
import { renderCollapsibleShell } from "./setting-controls";

/**
 * AuxPromptsSection — 보조 AI 기능의 지시문 고르기(챗 사진 반응 · 세션 제목 · 대신 말하기).
 *
 * 자주 바꾸지 않는 것이라 기본 탭 맨 아래에 접힌 채로 둔다(옛 자리는 모델 구획 안).
 * 값은 세션이 아니라 플러그인 데이터에 있다 — 세션이 바뀌어도 다시 읽을 것이 없다.
 * 지시문은 숨기지 않는다: 고르고, 고치고, 기본값으로 되돌릴 수 있다(`renderMediaPromptPicker`).
 */
export class AuxPromptsSection {
  private root: HTMLElement;
  private bodyEl: HTMLElement;
  private collapsed: boolean;
  private setCollapsedFn: (v: boolean) => void;

  constructor(
    container: HTMLElement,
    private plugin: StellaEnginePlugin,
    collapsed = true
  ) {
    this.root = container.createDiv({ cls: "ggai-aux-prompts-section ggai-collapsible" });
    this.collapsed = collapsed;
    const { body, setCollapsed } = renderCollapsibleShell({
      container: this.root,
      title: "보조 프롬프트",
      icon: "more-horizontal",
      bodyCls: "ggai-media-body",
      collapsed: this.collapsed,
      onToggle: (c) => (this.collapsed = c),
    });
    this.bodyEl = body;
    this.setCollapsedFn = setCollapsed;
    this.render();
  }

  isCollapsed(): boolean {
    return this.collapsed;
  }

  setCollapsed(v: boolean): void {
    this.setCollapsedFn(v);
  }

  /** 고른 프롬프트·프롬프트 목록을 다시 그린다(`BASIC_OPTIONS_CHANGED` 를 받은 쪽이 부른다). */
  refresh(): void {
    this.render();
  }

  private render(): void {
    this.bodyEl.empty();
    renderMediaPromptPicker({
      plugin: this.plugin,
      parent: this.bodyEl,
      label: "사진 반응",
      desc: "세션에 올린 사진을 보고 답하는 방법",
      bucket: "chatImageReaction",
      activeId: this.plugin.data.chatImageReactionPromptId,
      onSelect: (chatImageReactionPromptId) => void this.save({ chatImageReactionPromptId }),
      onChanged: () => notifyBasicOptionsChanged(this.plugin),
      onDeleted: (promptId) => this.handleDeleted("chatImageReactionPromptId", promptId),
    });
    renderMediaPromptPicker({
      plugin: this.plugin,
      parent: this.bodyEl,
      label: "세션 제목",
      desc: "세션 제목을 지을 때 쓰는 지시",
      bucket: "sessionTitle",
      activeId: this.plugin.data.sessionTitlePromptId,
      onSelect: (sessionTitlePromptId) => void this.save({ sessionTitlePromptId }),
      onChanged: () => notifyBasicOptionsChanged(this.plugin),
      onDeleted: (promptId) => this.handleDeleted("sessionTitlePromptId", promptId),
    });
    renderMediaPromptPicker({
      plugin: this.plugin,
      parent: this.bodyEl,
      label: "대신 말하기",
      desc: "/impersonate — 내 차례의 말을 AI가 대신 써 줍니다",
      bucket: "impersonate",
      activeId: this.plugin.data.impersonatePromptId,
      onSelect: (impersonatePromptId) => void this.save({ impersonatePromptId }),
      onChanged: () => notifyBasicOptionsChanged(this.plugin),
      onDeleted: (promptId) => this.handleDeleted("impersonatePromptId", promptId),
    });
  }

  /** 고른 프롬프트를 지웠을 때만 선택을 비운다. 다른 것을 지웠으면 목록만 다시 그린다. */
  private handleDeleted(
    key: "chatImageReactionPromptId" | "sessionTitlePromptId" | "impersonatePromptId",
    deletedId: string
  ): void {
    if (this.plugin.data[key] === deletedId) void this.save({ [key]: undefined });
    else notifyBasicOptionsChanged(this.plugin);
  }

  private async save(patch: {
    chatImageReactionPromptId?: string;
    sessionTitlePromptId?: string;
    impersonatePromptId?: string;
  }): Promise<void> {
    try {
      await saveBasicOption(this.plugin, patch);
    } catch (err) {
      console.error("[GGAI Stella] 보조 프롬프트 저장 실패:", err);
      new Notice("프롬프트 저장 실패.");
    }
  }
}

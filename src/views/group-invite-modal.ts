import { App, Modal } from "obsidian";
import { renderThumb } from "../util/render-thumb";
import { createModalShell } from "./modal-shell";

/** 캐릭터 고르기 창에 넘기는 한 줄 — 표시에 필요한 것만(창은 store 에 접근하지 않는다). */
export interface GroupInviteRow {
  scenarioId: string;
  name: string;
  thumbnailPath: string | null;
  /** 이미 참여 중인 줄에 붙는 표시(예: "주인공"). 고를 수 있는 줄에는 쓰지 않는다. */
  badge?: string;
}

/** 창의 문구 — 만들기와 초대가 같은 창을 쓰고 문구만 다르다. */
export interface GroupInviteTexts {
  title: string;
  description: string;
  submit: string;
}

/**
 * 세션에 함께할 캐릭터를 고르는 창 — 세션 메뉴 [그룹 채팅 만들기](일반 세션)와
 * [캐릭터 초대](그룹 세션)가 함께 쓴다. 이미 참여 중인 캐릭터는 체크된 채 고정이고,
 * 나머지에서 한 명 이상 고른다. 그룹 생성·멤버 추가는 호출부(onSubmit)가 맡는다.
 */
export class GroupInviteModal extends Modal {
  private checked = new Set<string>();
  private submitBtn!: HTMLButtonElement;
  private busy = false;

  constructor(
    app: App,
    private texts: GroupInviteTexts,
    /** 이미 참여 중인 캐릭터(주인공 먼저) — 체크된 채 바꿀 수 없다. */
    private present: GroupInviteRow[],
    /** 고를 수 있는 캐릭터. */
    private rows: GroupInviteRow[],
    private onSubmit: (scenarioIds: string[]) => void | Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.texts.title);
    const { toolbar, body, footerMain } = createModalShell(this, "l", {
      toolbar: true,
    });
    toolbar!.createEl("p", { text: this.texts.description });

    const list = body.createDiv({ cls: "ggai-group-create-list" });
    for (const row of this.present) this.renderRow(list, row, true);
    for (const row of this.rows) this.renderRow(list, row, false);

    const cancel = footerMain.createEl("button", {
      cls: "ggai-btn",
      text: "취소",
    });
    cancel.addEventListener("click", () => this.close());
    // 주 버튼 — 색은 옵시디언의 mod-cta 로 테마 강조색을 받는다.
    this.submitBtn = footerMain.createEl("button", {
      cls: "mod-cta",
      text: this.texts.submit,
    });
    this.submitBtn.addEventListener("click", () => void this.submit());
    this.refreshSubmit();
  }

  private renderRow(
    list: HTMLElement,
    row: GroupInviteRow,
    isPresent: boolean
  ): void {
    const label = list.createEl("label", { cls: "ggai-group-member-row" });
    const input = label.createEl("input", { type: "checkbox" });
    if (isPresent) {
      // 이미 참여 중 — 내보내기는 [그룹 채팅 관리]에서 한다.
      input.checked = true;
      input.disabled = true;
    } else {
      input.addEventListener("change", () => {
        if (input.checked) this.checked.add(row.scenarioId);
        else this.checked.delete(row.scenarioId);
        this.refreshSubmit();
      });
    }
    const thumb = label.createDiv({ cls: "ggai-group-member-thumb" });
    renderThumb(this.app, thumb, row.thumbnailPath, row.name, "user");
    const nameWrap = label.createDiv({ cls: "ggai-group-member-name" });
    nameWrap.createEl("span", { text: row.name });
    if (isPresent && row.badge) {
      nameWrap.createEl("span", {
        cls: "ggai-group-member-badge",
        text: row.badge,
      });
    }
  }

  private refreshSubmit(): void {
    this.submitBtn.disabled = this.busy || this.checked.size === 0;
  }

  private async submit(): Promise<void> {
    if (this.busy || this.checked.size === 0) return;
    // 목록에 보이는 순서대로 합류시킨다.
    const ids = this.rows
      .filter((r) => this.checked.has(r.scenarioId))
      .map((r) => r.scenarioId);
    this.busy = true;
    this.refreshSubmit();
    try {
      await this.onSubmit(ids);
    } finally {
      this.close();
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

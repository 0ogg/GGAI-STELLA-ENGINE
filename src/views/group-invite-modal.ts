import { App, Modal } from "obsidian";
import { renderThumb } from "../util/render-thumb";
import { createModalShell } from "./modal-shell";

/** 그룹 채팅 만들기 창에 넘기는 한 줄 — 표시에 필요한 것만(창은 store 에 접근하지 않는다). */
export interface GroupInviteRow {
  scenarioId: string;
  name: string;
  thumbnailPath: string | null;
}

/**
 * 열려 있는 세션을 그룹 채팅으로 만드는 창 — 세션 메뉴 [그룹 채팅 만들기]에서 연다.
 * 지금 세션의 캐릭터(주인공)는 고정이고, 함께 등장할 캐릭터를 한 명 이상 고른다.
 * 그룹 생성·세션 연결은 호출부(onSubmit)가 맡는다.
 */
export class GroupInviteModal extends Modal {
  private checked = new Set<string>();
  private submitBtn!: HTMLButtonElement;
  private busy = false;

  constructor(
    app: App,
    private sessionName: string,
    private host: GroupInviteRow,
    private rows: GroupInviteRow[],
    private onSubmit: (scenarioIds: string[]) => void | Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("그룹 채팅 만들기");
    const { toolbar, body, footerMain } = createModalShell(this, "l", {
      toolbar: true,
    });
    toolbar!.createEl("p", {
      text: `"${this.sessionName}" 세션에 함께 등장할 캐릭터를 고르세요. 지금까지의 내용은 그대로 두고, 다음 생성부터 합류합니다.`,
    });

    const list = body.createDiv({ cls: "ggai-group-create-list" });
    this.renderRow(list, this.host, true);
    for (const row of this.rows) this.renderRow(list, row, false);

    const cancel = footerMain.createEl("button", {
      cls: "ggai-btn",
      text: "취소",
    });
    cancel.addEventListener("click", () => this.close());
    // 주 버튼 — 색은 옵시디언의 mod-cta 로 테마 강조색을 받는다.
    this.submitBtn = footerMain.createEl("button", {
      cls: "mod-cta",
      text: "만들기",
    });
    this.submitBtn.addEventListener("click", () => void this.submit());
    this.refreshSubmit();
  }

  private renderRow(
    list: HTMLElement,
    row: GroupInviteRow,
    isHost: boolean
  ): void {
    const label = list.createEl("label", { cls: "ggai-group-member-row" });
    const input = label.createEl("input", { type: "checkbox" });
    if (isHost) {
      // 주인공은 세션이 그 시나리오 폴더에 살므로 항상 참여한다.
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
    if (isHost) {
      nameWrap.createEl("span", {
        cls: "ggai-group-member-badge",
        text: "주인공",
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

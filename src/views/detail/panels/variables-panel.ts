/**
 * 변수 설정 패널 — 게임형 카드가 쓰는 값을 사람이 직접 보고 고치는 자리.
 *
 * 실리태번 쪽 카드들이 토글 팝업을 그리려고 JS 스크립트를 통째로 끼워 넣는 이유가
 * 이것뿐이라, 이 패널 하나가 그 스크립트들을 대체한다(`게임형 카드 지원 스펙.md` U1).
 *
 * 재렌더 규칙 — 입력칸은 blur(change) 시점에만 커밋한다. 이름이 바뀌거나 줄이 늘고 줄 때만
 * 다시 그리고, 다른 칸에 쓰는 중이면 호스트가 끝난 뒤로 미룬다. 미뤄진 동안에도 줄의 조작이
 * 맞게 저장되도록 줄은 제 지금 이름을 들고 있다(회귀금지: 입력 중 재렌더).
 */

import { Notice, setIcon } from "obsidian";
import type {
  SettingsPanel,
  SettingsPanelContext,
} from "../../../services/settings-panel-registry";
import { listItemRowKey } from "../../../util/remote-item-ids";
import { confirmDelete } from "../../modals";
import { notifyPanelDataChanged } from "../panel-rows";
import { rowRemoteItemId, setRemoteItemStarred } from "../remote-config";
import { panelRowLabel } from "../remote-items";
import { renameRemoteItem } from "../remote-star";
import { withSaveNotice } from "../save-notice";
import { markSettingRow } from "../setting-controls";

export const VARIABLES_PANEL_ID = "stella:variables";
const PANEL_TITLE = "변수";

/** 한 구역이 다루는 값의 출처. */
type Scope = "session" | "global";

export function createVariablesSettingsPanel(): SettingsPanel {
  return {
    id: VARIABLES_PANEL_ID,
    title: PANEL_TITLE,
    order: 6, // 정규식(3) 뒤.
    render(body, ctx) {
      body.createDiv({
        cls: "ggai-regex-section-hint",
        text:
          "카드가 기억하는 값입니다. 애정도·소지금처럼 진행에 따라 변하는 값과, " +
          "카드가 켜고 끄는 설정이 여기 쌓입니다. 직접 고치면 다음 생성부터 반영됩니다.",
      });

      // ── 이 세션 ──
      const sessionSection = body.createDiv({ cls: "ggai-regex-section" });
      sessionSection.createDiv({
        cls: "ggai-regex-section-title",
        text: "이 세션",
      });
      let pending: Promise<void> | undefined;
      if (!ctx.activeSessionFile) {
        sessionSection.createDiv({
          cls: "ggai-regex-section-hint",
          text: "세션을 열면 그 세션의 값이 보입니다.",
        });
      } else {
        const slot = sessionSection.createDiv();
        slot.createDiv({ cls: "ggai-regex-section-hint", text: "불러오는 중…" });
        pending = ctx.plugin.variables
          .resolveActive(ctx.activeSessionFile)
          .then((vars) => {
            if (!body.contains(slot)) return; // 읽는 사이 본문을 다시 그렸다 — 버린다
            slot.empty();
            renderScope(slot, ctx, "session", vars);
          })
          .catch(() => {
            if (!body.contains(slot)) return;
            slot.empty();
            slot.createDiv({
              cls: "ggai-regex-section-hint",
              text: "값을 불러오지 못했습니다.",
            });
          });
      }

      // ── 모든 세션 공통 ──
      const globalSection = body.createDiv({ cls: "ggai-regex-section" });
      globalSection.createDiv({
        cls: "ggai-regex-section-title",
        text: "모든 세션 공통",
      });
      renderScope(globalSection, ctx, "global", ctx.plugin.variables.getGlobals());
      return pending;
    },
  };
}

/** 한 구역(세션/전역)의 값 목록 + 추가 버튼. */
function renderScope(
  parent: HTMLElement,
  ctx: SettingsPanelContext,
  scope: Scope,
  current: Record<string, string>
): void {
  const vars = { ...current };
  const save = async (patch: Record<string, string | null>): Promise<void> => {
    await withSaveNotice(
      scope === "global"
        ? ctx.plugin.variables.setGlobals(patch)
        : ctx.plugin.variables.setSessionVars(ctx.activeSessionFile!, patch)
    );
    notifyPanelDataChanged(ctx, VARIABLES_PANEL_ID);
  };
  // 변수에는 이름 말고 다른 식별자가 없다 — 이름이 열쇠이고, 이름을 바꾸면 별도 새 이름으로 옮긴다.
  const itemId = (name: string): string =>
    rowRemoteItemId(VARIABLES_PANEL_ID, listItemRowKey(scope, name));

  const names = Object.keys(vars).sort((a, b) => a.localeCompare(b));
  if (names.length === 0) {
    parent.createDiv({
      cls: "ggai-regex-section-hint",
      text: "아직 값이 없습니다.",
    });
  }

  for (const initial of names) {
    let name = initial;
    const row = parent.createDiv({ cls: "ggai-var-row" });

    const nameInput = row.createEl("input", {
      cls: "ggai-var-name",
      type: "text",
      attr: { "aria-label": "이름" },
    });
    nameInput.value = name;

    // 값 칸 — 리모컨에는 이 부분만 올라간다. 이름표는 설정 화면에서는 비어 있고(이름 칸이 옆에 있다)
    // 별이 붙는 자리, 리모컨에서는 이름이 적히는 자리다.
    const main = row.createDiv({ cls: "ggai-var-main" });
    markSettingRow(main, main.createSpan(), name, undefined, listItemRowKey(scope, name));
    const valueInput = main.createEl("input", {
      cls: "ggai-var-value",
      type: "text",
      attr: { "aria-label": "값" },
    });
    valueInput.value = vars[name];

    // 이름 변경 = 옛 이름 삭제 + 새 이름에 같은 값. 줄 수가 그대로라 재렌더하지 않는다.
    nameInput.addEventListener("change", () => {
      const next = nameInput.value.trim();
      if (next === name) return;
      if (!next) {
        nameInput.value = name;
        new Notice("이름은 비울 수 없습니다.");
        return;
      }
      if (next in vars) {
        nameInput.value = name;
        new Notice(`"${next}" 는 이미 있습니다.`);
        return;
      }
      const before = name;
      name = next;
      delete vars[before];
      vars[next] = valueInput.value;
      void save({ [before]: null, [next]: valueInput.value })
        .then(() =>
          renameRemoteItem(ctx.plugin, itemId(before), itemId(next), panelRowLabel(PANEL_TITLE, next))
        )
        .then(() => ctx.rerender());
    });

    valueInput.addEventListener("change", () => {
      void save({ [name]: valueInput.value });
    });

    const del = row.createEl("button", {
      cls: "ggai-var-del",
      attr: { type: "button", "aria-label": "삭제" },
    });
    setIcon(del, "trash-2");
    del.addEventListener("click", () => {
      void confirmDelete(ctx.plugin.app, "변수 삭제", `"${name}" 변수를 삭제할까요?`).then(
        (confirmed) => {
          if (!confirmed) return;
          void save({ [name]: null })
            .then(() => setRemoteItemStarred(ctx.plugin, itemId(name), false))
            .then(() => ctx.rerender());
        }
      );
    });
  }

  const add = parent.createEl("button", {
    cls: "ggai-var-add",
    text: "+ 값 추가",
    attr: { type: "button" },
  });
  add.addEventListener("click", () => {
    let name = "새 값";
    for (let i = 2; name in vars; i++) name = `새 값 ${i}`;
    void save({ [name]: "" }).then(() => ctx.rerender());
  });
}

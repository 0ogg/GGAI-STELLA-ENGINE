import { Notice, setIcon } from "obsidian";
import type StellaEnginePlugin from "../../main";
import {
  panelRemoteItemId,
  readRemoteItemIds,
  saveRemoteItemIds,
  setRemoteItemStarred,
} from "./remote-config";

/**
 * 별 — 설정하는 그 자리에서 누르면 그 설정이 리모컨에 올라간다. 다시 누르면 내려간다 (설정 스펙.md).
 *
 * 별은 상태를 들고 있지 않다. 어느 항목의 별인지만 적어 두고(`data-remote-id`·`data-remote-name`),
 * 리모컨 구성이 바뀔 때마다 `syncRemoteStars` 가 화면의 모든 별을 맞춘다.
 */

const STAR_SELECTOR = ".ggai-star-btn[data-remote-id]";

function applyStar(btn: HTMLElement, starred: boolean): void {
  btn.toggleClass("is-active", starred);
  btn.setAttr("aria-label", starred ? "리모컨에서 빼기" : "리모컨에 올리기");
  btn.setAttr("aria-pressed", String(starred));
  // 확장 이름 줄의 별은 설정 하나가 아니라 그 확장의 설정을 여는 바로가기를 올린다.
  if (btn.dataset.remoteId?.startsWith(panelRemoteItemId(""))) {
    btn.setAttr("title", `이 설정을 여는 바로가기를 리모컨${starred ? "에서 빼기" : "에 올리기"}`);
  }
}

/**
 * 별 버튼을 parent 끝에 그린다. name 은 알림에 쓸 그 설정의 이름.
 * 접히는 머리·눌러서 켜는 줄 안에 놓여도 그쪽 동작을 건드리지 않게, 누름은 여기서 멈춘다.
 */
export function renderRemoteStar(
  parent: HTMLElement,
  plugin: StellaEnginePlugin,
  id: string,
  name: string
): HTMLElement {
  const btn = parent.createEl("button", {
    cls: "clickable-icon ggai-star-btn",
    attr: { type: "button" },
  });
  btn.dataset.remoteId = id;
  btn.dataset.remoteName = name;
  setIcon(btn, "star");
  applyStar(btn, readRemoteItemIds(plugin).includes(id));
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    // 그린 뒤에 항목의 이름이 바뀌었을 수 있다(`renameRemoteItem`) — 적어 둔 것을 그때 읽는다.
    const { remoteId: id = "", remoteName: name = "" } = btn.dataset;
    const starred = !readRemoteItemIds(plugin).includes(id);
    void setRemoteItemStarred(plugin, id, starred, name).then((saved) => {
      if (!saved) return;
      new Notice(starred ? `${name}: 리모컨에 올렸습니다.` : `${name}: 리모컨에서 뺐습니다.`);
    });
  });
  // 접히는 머리는 Enter·Space 로도 접힌다 — 별에 초점이 있을 때는 별만 눌리게 한다.
  btn.addEventListener("keydown", (e) => e.stopPropagation());
  return btn;
}

/** 화면에 보이는 모든 별을 지금 리모컨 구성에 맞춘다. */
export function syncRemoteStars(plugin: StellaEnginePlugin): void {
  const starred = new Set(readRemoteItemIds(plugin));
  forEachStar(plugin, (btn) => applyStar(btn, starred.has(btn.dataset.remoteId ?? "")));
}

/**
 * 이름이 곧 열쇠인 항목(변수)의 이름이 바뀌었다 — 화면의 별과 올려 둔 항목을 새 id 로 잇는다. 순서는 그대로다.
 */
export async function renameRemoteItem(
  plugin: StellaEnginePlugin,
  from: string,
  to: string,
  name: string
): Promise<void> {
  forEachStar(plugin, (btn) => {
    if (btn.dataset.remoteId !== from) return;
    btn.dataset.remoteId = to;
    btn.dataset.remoteName = name;
  });
  const ids = readRemoteItemIds(plugin);
  if (!ids.includes(from)) return;
  await saveRemoteItemIds(plugin, ids.map((id) => (id === from ? to : id)), [{ id: to, label: name }]);
}

function forEachStar(plugin: StellaEnginePlugin, fn: (btn: HTMLElement) => void): void {
  const docs = new Set<Document>([document]);
  plugin.app.workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.ownerDocument));
  for (const doc of docs) {
    doc.querySelectorAll<HTMLElement>(STAR_SELECTOR).forEach(fn);
  }
}

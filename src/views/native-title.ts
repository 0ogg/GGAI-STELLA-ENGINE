/**
 * 세션창의 탭·헤더 제목 갱신 — 소설·챗 공통.
 *
 * 옵시디언은 뷰의 `getDisplayText()` 가 바뀌어도 제목을 스스로 다시 읽지 않는다.
 * 세션을 불러오거나 이름·경로가 바뀐 뒤에 이 함수를 불러 제목을 맞춘다.
 */

import type { ItemView, WorkspaceLeaf } from "obsidian";

export function refreshNativeTitle(view: ItemView): void {
  const title = view.getDisplayText();
  const leaf = view.leaf as WorkspaceLeaf & { updateHeader?: () => void };
  leaf.updateHeader?.();

  window.requestAnimationFrame(() => {
    const leafEl = view.containerEl.closest(".workspace-leaf");
    if (leafEl instanceof HTMLElement) setTitleTextIn(leafEl, title);
    if (view.app.workspace.activeLeaf === view.leaf) {
      setTitleTextIn(document.body, title, true);
    }
  });
}

function setTitleTextIn(root: HTMLElement, title: string, activeOnly = false): void {
  const selectors = activeOnly
    ? [
        ".workspace-leaf.mod-active .view-header-title",
        ".workspace-tab-header.is-active .workspace-tab-header-inner-title",
        ".workspace-tab-header.mod-active .workspace-tab-header-inner-title",
      ]
    : [".view-header-title", ".workspace-tab-header-inner-title"];
  for (const selector of selectors) {
    for (const el of Array.from(root.querySelectorAll(selector))) {
      if (el instanceof HTMLElement) {
        el.setText(title);
        el.setAttr("title", title);
      }
    }
  }
}

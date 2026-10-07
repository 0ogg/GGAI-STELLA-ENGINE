import { openImageLightbox } from "./image-lightbox";

export interface SessionImageItem { src: string; caption: string }

/** A widget already in this zero-width slot must stay connected (even beside another widget). */
export function placeSessionImageWidget(host: HTMLElement, widget: HTMLElement, ref: Node | null,
  isWidget: (node: Node) => boolean): void {
  let next = widget.nextSibling;
  while (next && isWidget(next)) next = next.nextSibling;
  if (widget.parentNode !== host || next !== ref) host.insertBefore(widget, ref);
}

/** Zero-text widget: never contaminate the editor's textContent/diff offsets. */
export function createSessionImageWidget(items: readonly SessionImageItem[]): HTMLElement {
  const grid = document.createElement("span");
  grid.className = "ggai-session-images ggai-chat-message-images";
  grid.setAttribute("contenteditable", "false");
  items.forEach((item, index) => {
    const img = document.createElement("img");
    img.src = item.src; img.alt = item.caption || "이미지";
    img.loading = "lazy"; img.decoding = "async";
    img.addEventListener("click", () => openImageLightbox([...items], index));
    grid.appendChild(img);
  });
  return grid;
}

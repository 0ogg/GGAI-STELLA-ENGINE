/** iframe을 포함하는 변경 없는 행은 문서에서 떼지 않는다. detach/append도 iframe을 재시작한다. */
export function reconcileHelperRows(host: HTMLElement, draft: HTMLElement | readonly (Element | string)[], signatures: WeakMap<Element, string>, sources: WeakMap<Element, string>, preserveFrames = true): void {
  const keyOf = (el: Element) => el.getAttribute("data-render-key") ?? el.getAttribute("data-node-id");
  const previous = new Map(Array.from(host.children).filter(el => keyOf(el) != null)
    .map(el => [keyOf(el), el]));
  const candidates = "children" in draft ? Array.from(draft.children) : draft;
  const next = candidates.map(element => {
    if (typeof element === "string") {
      const old = previous.get(element);
      if (!old) throw new Error("Missing retained presentation row: " + element);
      return old;
    }
    const key = keyOf(element);
    const signature = element.outerHTML;
    const old = previous.get(key);
    const before = old?.querySelector(".ggai-chat-bubble");
    const after = element.querySelector(".ggai-chat-bubble");
    if (old && !element.classList.contains("is-generating") && signatures.get(old) === signature
      && (!before || (after && sources.get(before) === sources.get(after)))
      && (preserveFrames || !before?.querySelector("iframe"))) return old;
    if (preserveFrames && old && before?.querySelector("iframe") && after && sources.has(after)
      && sources.get(before) === sources.get(after) && before.getAttribute("data-index") === after.getAttribute("data-index")) {
      patchAroundFrame(old, element, before, after);
      signatures.set(old, signature); return old;
    }
    signatures.set(element, signature);
    return element;
  });
  const retained = new Set(next);
  Array.from(host.children).forEach(element => { if (!retained.has(element)) element.remove(); });
  let cursor = host.firstElementChild;
  for (const element of next) {
    if (element === cursor) cursor = cursor.nextElementSibling;
    else host.insertBefore(element, cursor);
  }
}

/** 보호할 말풍선의 조상만 유지하고 나머지는 새 DOM/이벤트로 갱신한다. */
function patchAroundFrame(old: Element, fresh: Element, bubble: Element, replacement: Element): void {
  if (old === bubble) return;
  for (const attr of Array.from(old.attributes)) if (!fresh.hasAttribute(attr.name)) old.removeAttribute(attr.name);
  for (const attr of Array.from(fresh.attributes)) old.setAttribute(attr.name, attr.value);
  const oldBranch = Array.from(old.children).find(child => child === bubble || child.contains(bubble))!;
  const newBranch = Array.from(fresh.children).find(child => child === replacement || child.contains(replacement))!;
  patchAroundFrame(oldBranch, newBranch, bubble, replacement);
  const next = Array.from(fresh.childNodes).map(child => child === newBranch ? oldBranch : child);
  Array.from(old.childNodes).forEach(child => { if (child !== oldBranch) old.removeChild(child); });
  let cursor: ChildNode | null = oldBranch;
  for (const child of next) {
    if (child === cursor) cursor = cursor.nextSibling;
    else old.insertBefore(child, cursor);
  }
}

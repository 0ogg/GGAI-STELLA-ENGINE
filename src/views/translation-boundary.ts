/** Adopt plain text inserted beside, rather than inside, an inline edit owner.
 * Never cross separators/widgets, replace text nodes, or move live IME nodes.
 * Plan all moves first: an ambiguous boundary must not partially change the DOM.
 */
export function adoptTranslationBoundaryText(host: HTMLElement, owners: readonly HTMLElement[], composing: boolean): void {
  const owned = new Set<Node>(owners.filter(el => el.parentNode === host && el.getAttribute("contenteditable") !== "false"));
  const moves: { nodes: Text[]; owner: Node; before: Node | null }[] = [];
  const children = Array.from(host.childNodes);
  for (let i = 0; i < children.length;) {
    if (children[i].nodeType !== 3) { i++; continue; }
    const start = i;
    while (i < children.length && children[i].nodeType === 3) i++;
    const nodes = children.slice(start, i) as Text[];
    if (!nodes.some(node => node.length)) continue;
    const left = children[start - 1], right = children[i];
    const owner = owned.has(left) ? left : owned.has(right) ? right : null;
    if (!owner) throw new Error("번역 입력의 문단 위치를 확인할 수 없어 저장을 중단했습니다. 입력을 복사해 보관한 뒤 문단 안에 붙여넣어 주세요.");
    moves.push({ nodes, owner, before: owner === right ? owner.firstChild : null });
  }
  if (!moves.length) return;
  if (composing) throw new Error("한글 조합이 끝난 뒤 번역 입력을 저장해 주세요.");
  const selection = host.ownerDocument.getSelection();
  const anchor = selection?.anchorNode, focus = selection?.focusNode;
  const anchorOffset = selection?.anchorOffset ?? 0, focusOffset = selection?.focusOffset ?? 0;
  const moved = new Set(moves.flatMap(move => move.nodes));
  const endpoint = (node: Node, offset: number): [Node, number] => {
    if (node !== host) return [node, offset];
    const next = children[offset], previous = children[offset - 1];
    if (moved.has(next as Text)) return [next, 0];
    if (moved.has(previous as Text)) return [previous, (previous as Text).length];
    return [host, next ? Array.from(host.childNodes).indexOf(next as ChildNode) : host.childNodes.length];
  };
  for (const move of moves) for (const node of move.nodes) move.owner.insertBefore(node, move.before);
  // Moving a text node resets browser Range endpoints even though its identity survives.
  if (selection && anchor && focus && (moved.has(anchor as Text) || moved.has(focus as Text)))
    selection.setBaseAndExtent(...endpoint(anchor, anchorOffset), ...endpoint(focus, focusOffset));
}

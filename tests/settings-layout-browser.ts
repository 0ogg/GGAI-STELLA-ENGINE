/** 실제 설정 탐색 코드와 CSS. Obsidian DOM 보조 메서드는 앞선 챗 검사에서 설치한다. */
export async function testSettingsLayout() {
  const assert = (ok: unknown, message: string) => { if (!ok) throw new Error("Settings: " + message); };
  const host = document.createElement("div");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const createDiv = (opts: { cls: string }) => Object.assign(document.createElement("div"), { className: opts.cls });
  const { settings, novel, chat, css } = (window as any).createSettingsProbe({
    createDiv, setIcon() {}, renderRemoteStar() {}, panelRemoteItemId: (id: string) => id,
    withSaveNotice: (save: Promise<void>) => save,
    ToggleComponent: class {
      toggleEl: HTMLButtonElement;
      constructor(parent: HTMLElement) { this.toggleEl = parent.createEl("button"); }
      setValue(on: boolean) { this.toggleEl.value = String(on); return this; }
      setDisabled(disabled: boolean) { this.toggleEl.disabled = disabled; }
      onChange(change: (on: boolean) => void) { this.toggleEl.onclick = () => change(this.toggleEl.value !== "true"); }
    },
  });
  try {
    let opens = 0;
    const disabled = new Set(["b", "d"]);
    const panels = [
      { id: "a", title: "번역" }, { id: "b", title: "삽화" },
      { id: "c", title: "자동 요약" }, { id: "d", title: "변수" },
    ];
    const plugin = {
      builtinExtensions: panels.map(({ id, title }) => ({ id, name: title })),
      settingsPanels: { list: () => panels.filter(p => !disabled.has(p.id)) },
      isExtensionEnabled: (id: string) => !disabled.has(id),
      setExtensionEnabled: async (id: string, on: boolean) => {
        if (on) disabled.delete(id); else disabled.add(id);
        settings.syncExtensionRows();
      },
      openStellaSettings() { opens++; },
    };
    for (const view of [novel, chat]) {
      view.plugin = plugin;
      const specs = view.topBarSpecs();
      const expected = view === novel
        ? "lobby,settings,gallery,tr-undo,tr-batch,view-toggle"
        : "lobby,settings,gallery,view-toggle";
      assert(specs.map((s: { id: string }) => s.id).join(",") === expected, "settings follows exit and translation stays last");
      specs[1].onClick();
    }
    assert(opens === 2, "both views open Stella settings");

    const root = createDiv({ cls: "ggai-settings" });
    root.style.cssText = "width:640px;height:360px";
    const shell = root.createDiv({ cls: "ggai-settings-shell has-extensions" });
    const body = shell.createDiv({ cls: "ggai-settings-tab-body" });
    shadow.append(Object.assign(document.createElement("style"), { textContent: css }), root);
    Object.assign(settings, {
      plugin, panelHosts: new Map(), selectedExtension: null, showExtensionDetail: false,
      mountPanel(box: HTMLElement) {
        box.createEl("input");
        box.createDiv().style.height = "800px";
      },
    });
    settings.renderExtensionsTab(body);
    const { index, back, root: split, drawn } = settings.extensionList;
    const checkOrder = (...ids: string[]) => {
      const elements = ids.map(id => id === "|" ? settings.extensionList.otherHeading : drawn.get(id).el);
      assert(index.children.length === elements.length && elements.every((el, i) => index.children[i] === el),
        "extension order " + ids.join(" "));
    };
    checkOrder("a", "c", "b", "d", "|");
    const visible = (el: HTMLElement) => el.offsetWidth > 0 && getComputedStyle(el).visibility === "visible";
    const a = drawn.get("a");
    assert(visible(a.detail) && visible(index) && !visible(back), "wide list and detail");
    const field = a.detail.querySelector("input");
    field.value = "편집 중";
    field.focus();
    panels.push({ id: "other", title: "외부 패널" });
    settings.syncExtensionRows();
    checkOrder("a", "c", "b", "d", "|", "other");
    assert(shadow.activeElement === field, "new registration preserves editing focus");
    root.style.width = "320px";
    assert(visible(index) && !visible(a.detail), "narrow list");
    a.button.click();
    assert(!visible(index) && visible(back) && visible(a.detail), "narrow detail");
    a.detail.scrollTop = 80;
    split.removeClass = (cls: string) => split.classList.remove(cls);
    back.click();
    assert(visible(index) && shadow.activeElement === a.button, "back restores list focus");
    const toggleB = async () => {
      drawn.get("b").el.querySelector("button:last-child").click();
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    await toggleB();
    checkOrder("a", "b", "c", "d", "|", "other");
    assert(visible(drawn.get("b").detail) && !visible(a.detail), "enable opens detail");
    back.click();
    await toggleB();
    checkOrder("a", "c", "b", "d", "|", "other");
    assert(!drawn.get("b").detail && drawn.get("b").button.disabled, "disable drops detail");
    a.button.click();
    assert(a.detail.scrollTop === 80 && field.isConnected && field.value === "편집 중", "restore scroll and input");
  } finally {
    host.remove();
  }
}

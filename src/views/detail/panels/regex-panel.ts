import { Notice, setIcon } from "obsidian";
import type { SettingsPanel, SettingsPanelContext } from "../../../services/settings-panel-registry";
import type { StellaScenario } from "../../../types/scenario";
import type { RegexExtensionTarget, RegexScript } from "../../../types/regex";
import { createBlankRegexScript, REGEX_PLACEMENT, timingOf } from "../../../types/regex";
import {
  appendRegexScript,
  readScenarioRegexScripts,
  writeScenarioRegexScripts,
} from "../../../util/regex-scripts";
import { listItemRowKey } from "../../../util/remote-item-ids";
import { scenarioFileOfSessionFile } from "../../../util/build-session-context";
import { uuidv4 } from "../../../util/uuid";
import { exportRegexScript } from "../../entity-actions";
import { confirmDelete } from "../../modals";
import { RegexEditModal } from "../../regex-edit-modal";
import { notifyPanelDataChanged, savePanelPluginData } from "../panel-rows";
import { rowRemoteItemId, setRemoteItemStarred } from "../remote-config";
import { withSaveNotice } from "../save-notice";
import { markSettingRow } from "../setting-controls";

/** 목록 종류 — full = 본문(대상/시점 있음), post = 확장 후가공(받자마자 무조건 적용). */
type ListMode = "full" | "post";

const PANEL_ID = "stella:regex";

/**
 * 목록 저장 — 그릴 때의 사본이 아니라 저장하는 순간의 목록을 받아 고친다.
 * 같은 목록이 설정 창과 리모컨에 함께 떠 있어, 사본을 통째로 저장하면 다른 쪽에서 바꾼 것이 되돌아간다.
 */
type SaveScripts = (change: (current: RegexScript[]) => RegexScript[]) => Promise<void>;

/** 화면에 그리는 목록 하나. scope 는 리모컨 항목 열쇠에 들어가는 목록 이름. */
interface ScriptList {
  scope: string;
  mode: ListMode;
  scripts: RegexScript[];
  save: SaveScripts;
}

/** 그릴 때 index 번째였던 스크립트의 지금 자리. 자리가 밀렸으면 id 로 찾는다. 없으면 -1. */
function scriptIndex(current: RegexScript[], script: RegexScript, index: number): number {
  return current[index]?.id === script.id ? index : current.findIndex((s) => s.id === script.id);
}

function replaceScript(
  script: RegexScript,
  index: number,
  edit: (current: RegexScript) => RegexScript
): (current: RegexScript[]) => RegexScript[] {
  return (current) => {
    const at = scriptIndex(current, script, index);
    return current.map((s, i) => (i === at ? edit(s) : s));
  };
}

/** 확장 후가공 섹션 정의 — 새 확장 대상이 생기면 여기에 한 줄 추가. */
const EXTENSION_SECTIONS: { target: RegexExtensionTarget; title: string; hint: string }[] = [
  {
    target: "translation",
    title: "번역문 다듬기",
    hint: "받은 번역문을 저장하기 전에 규칙으로 바꿉니다.",
  },
  {
    target: "illustration",
    title: "삽화 지시문 다듬기",
    hint: "AI가 쓴 그림 지시문을 그리기 전에 규칙으로 바꿉니다.",
  },
];

/**
 * 정규식 치환 설정 — 확장 탭 내장 패널. 전역(모든 세션 공통) 목록 + 확장별
 * "받은 결과 후가공" 목록 + 현재 시나리오 전용 목록(카드 `extensions.regex_scripts`,
 * ST 라운드트립)을 관리한다. 시나리오 전용 스크립트는 사용자가 "실행 허용"을 켠
 * 시나리오에서만 돈다(임포트한 카드에 심긴 치환 무단 실행 방지 — ST 동일).
 */
export function createRegexSettingsPanel(): SettingsPanel {
  return {
    id: PANEL_ID,
    title: "정규식 치환",
    order: 3, // 번역(0)/삽화(1)/요약(2) 다음.
    render(body, ctx) {
      const { plugin } = ctx;

      // ── 전역 스크립트 (모든 세션 공통) ──
      const globalSection = body.createDiv({ cls: "ggai-regex-section" });
      globalSection.createDiv({
        cls: "ggai-regex-section-title",
        text: "모든 세션 공통",
      });
      renderScriptList(globalSection, ctx, {
        scope: "global",
        mode: "full",
        scripts: plugin.data.regexScripts ?? [],
        save: async (change) => {
          await savePanelPluginData(ctx, PANEL_ID, {
            regexScripts: change(plugin.data.regexScripts ?? []),
          });
          ctx.rerender();
        },
      });

      // ── 확장별 후가공 (받은 결과를 받자마자 가공) ──
      for (const def of EXTENSION_SECTIONS) {
        const section = body.createDiv({ cls: "ggai-regex-section" });
        section.createDiv({ cls: "ggai-regex-section-title", text: def.title });
        section.createDiv({ cls: "ggai-regex-section-hint", text: def.hint });
        renderScriptList(section, ctx, {
          scope: def.target,
          mode: "post",
          scripts: plugin.data.extensionRegex?.[def.target] ?? [],
          save: async (change) => {
            await savePanelPluginData(ctx, PANEL_ID, {
              extensionRegex: {
                ...plugin.data.extensionRegex,
                [def.target]: change(plugin.data.extensionRegex?.[def.target] ?? []),
              },
            });
            ctx.rerender();
          },
        });
      }

      // ── 시나리오 전용 스크립트 (비동기 로드) ──
      const scopedSection = body.createDiv({ cls: "ggai-regex-section" });
      return (async () => {
        const scenarioFile = ctx.activeSessionFile
          ? scenarioFileOfSessionFile(ctx.activeSessionFile)
          : null;
        if (!scenarioFile) return;
        const scenarios = await plugin.store.getScenarios();
        // 읽는 사이 본문을 다시 그렸으면 이 구역은 버려졌다. 리모컨은 화면 밖에서 그리므로 본문 안인지만 본다.
        if (!body.contains(scopedSection)) return;
        const item = scenarios.find((i) => i.scenarioFile === scenarioFile);
        if (!item) return;
        renderScopedSection(scopedSection, ctx, scenarioFile, item.scenario);
      })();
    },
  };
}

/** 시나리오 전용 영역 — 실행 허용 토글 + 목록. */
function renderScopedSection(
  section: HTMLElement,
  ctx: SettingsPanelContext,
  scenarioFile: string,
  scenario: StellaScenario
): void {
  const { plugin } = ctx;
  const stellaId = scenario.data?.extensions?.stella?.id;
  const scenarioName = scenario.data?.name?.trim() || "이 시나리오";
  section.createDiv({
    cls: "ggai-regex-section-title",
    text: `${scenarioName} 전용`,
  });

  // 실행 허용 토글 — 꺼져 있으면 아래 스크립트가 있어도 돌지 않는다.
  if (stellaId) {
    const allowed = (plugin.data.regexScriptsAllowedScenarios ?? []).includes(stellaId);
    const row = section.createEl("label", { cls: "ggai-regex-check ggai-regex-allow" });
    const cb = row.createEl("input", { type: "checkbox" });
    cb.checked = allowed;
    cb.addEventListener("change", () => {
      const rest = (plugin.data.regexScriptsAllowedScenarios ?? []).filter(
        (id) => id !== stellaId
      );
      void withSaveNotice(
        plugin.savePluginData({
          regexScriptsAllowedScenarios: cb.checked ? [...rest, stellaId] : rest,
        })
      ).then(() => ctx.rerender());
    });
    row.createEl("span", { text: "이 시나리오의 정규식 실행 허용" });
  }

  const saveScoped: SaveScripts = async (change) => {
    // 저장 직전에 최신 시나리오를 다시 읽어 다른 필드 변경을 덮어쓰지 않는다.
    const scenarios = await plugin.store.getScenarios();
    const fresh = scenarios.find((i) => i.scenarioFile === scenarioFile);
    if (!fresh) return;
    writeScenarioRegexScripts(fresh.scenario, change(readScenarioRegexScripts(fresh.scenario)));
    await withSaveNotice(plugin.store.saveScenario(scenarioFile, fresh.scenario));
    notifyPanelDataChanged(ctx, PANEL_ID);
    ctx.rerender();
  };
  renderScriptList(section, ctx, {
    // 카드의 스크립트 id 는 다른 시나리오와 겹칠 수 있다(id 없는 카드는 순번) — 어느 시나리오의 것인지 함께 적는다.
    scope: `scenario:${stellaId ?? scenarioFile}`,
    mode: "full",
    scripts: readScenarioRegexScripts(scenario),
    save: saveScoped,
  });
}

/** 스크립트 목록 + [정규식 추가] — 전역/후가공/시나리오 공용. */
function renderScriptList(
  parent: HTMLElement,
  ctx: SettingsPanelContext,
  source: ScriptList
): void {
  const { scope, mode, scripts, save } = source;
  const list = parent.createDiv({ cls: "ggai-regex-list" });
  if (scripts.length === 0) {
    list.createDiv({ cls: "ggai-regex-empty", text: "등록된 정규식이 없습니다." });
  }
  scripts.forEach((script, index) => {
    const row = list.createDiv({ cls: "ggai-regex-row" });

    // 스위치와 이름 — 리모컨에는 이 부분만 올라간다. 설정 화면에서는 자리를 차지하지 않는 묶음이다(CSS).
    const main = row.createDiv({ cls: "ggai-regex-row-main" });
    const toggle = main.createEl("input", {
      cls: "ggai-form-checkbox",
      type: "checkbox",
      attr: { "aria-label": "켜기/끄기" },
    });
    toggle.checked = !script.disabled;
    toggle.addEventListener("change", () => {
      const disabled = !toggle.checked;
      void save(replaceScript(script, index, (s) => ({ ...s, disabled })));
    });
    const name = script.scriptName || "(이름 없음)";
    const nameEl = main.createDiv({ cls: "ggai-regex-row-name" });
    nameEl.createSpan({ cls: "ggai-regex-row-name-text", text: name });
    const rowKey = listItemRowKey(scope, script.id);
    markSettingRow(main, nameEl, name, undefined, rowKey);

    const metaEl = row.createDiv({ cls: "ggai-regex-row-meta", text: describeScript(script, mode) });
    // 이름·요약을 누르면 편집. 리모컨으로 옮겨진 이름에는 따라가지 않도록 줄에 건다.
    row.addEventListener("click", (e) => {
      const target = e.target as Node;
      if (nameEl.contains(target) || metaEl.contains(target)) openEditor(ctx, source, index);
    });

    const editBtn = row.createEl("button", {
      cls: "ggai-btn ggai-regex-row-btn",
      attr: { "aria-label": "편집" },
    });
    setIcon(editBtn, "pencil");
    editBtn.addEventListener("click", () => openEditor(ctx, source, index));

    const exportBtn = row.createEl("button", {
      cls: "ggai-btn ggai-regex-row-btn",
      attr: { "aria-label": "내보내기" },
    });
    setIcon(exportBtn, "download");
    exportBtn.addEventListener("click", () => exportRegexScript(script));

    const delBtn = row.createEl("button", {
      cls: "ggai-btn ggai-regex-row-btn",
      attr: { "aria-label": "삭제" },
    });
    setIcon(delBtn, "trash-2");
    delBtn.addEventListener("click", () => {
      void confirmDelete(
        ctx.plugin.app,
        "정규식 삭제",
        `"${script.scriptName || "이름 없음"}" 정규식을 삭제할까요?`
      ).then(async (confirmed) => {
        if (!confirmed) return;
        let left: RegexScript[] = [];
        await save((current) => {
          const at = scriptIndex(current, script, index);
          return (left = current.filter((_, i) => i !== at));
        });
        if (left.some((s) => s.id === script.id)) return;
        await setRemoteItemStarred(ctx.plugin, rowRemoteItemId(PANEL_ID, rowKey), false);
      });
    });
  });

  const actions = parent.createDiv({ cls: "ggai-regex-actions" });
  const addBtn = actions.createEl("button", { cls: "ggai-btn ggai-regex-add" });
  setIcon(addBtn.createSpan(), "plus");
  addBtn.createSpan({ text: "정규식 추가" });
  addBtn.addEventListener("click", () => openEditor(ctx, source, -1));

  const importBtn = actions.createEl("button", { cls: "ggai-btn ggai-regex-add" });
  setIcon(importBtn.createSpan(), "upload");
  importBtn.createSpan({ text: "가져오기" });
  importBtn.addEventListener("click", () => runRegexImport(ctx, save));
}

/**
 * 실리태번 정규식 파일(.json)을 **이 목록**으로 가져온다.
 * 판별은 중앙 디스패처(`store.importFile`) 경유 — 포맷 시그니처를 여기서 다시 쓰지 않는다.
 * (대시보드/사이드바의 [가져오기]로 집어넣으면 전역 목록으로 간다.)
 */
function runRegexImport(
  ctx: SettingsPanelContext,
  save: SaveScripts
): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json";
  input.style.display = "none";
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await ctx.plugin.store.importFile(bytes, file.name);
      if (result.kind !== "regex") {
        new Notice(
          result.kind === "error"
            ? `가져오기 실패: ${result.error}`
            : `이 곳에서는 정규식 파일만 가져옵니다 (감지: ${result.kind}).`
        );
        return;
      }
      await save((current) => appendRegexScript(current, result.script));
      new Notice(`정규식 가져오기: ${result.script.scriptName}`);
    } catch (err) {
      new Notice(`가져오기 실패: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  document.body.appendChild(input);
  input.click();
}

/** index >= 0 이면 그 스크립트 편집, -1 이면 새로 추가. */
function openEditor(
  ctx: SettingsPanelContext,
  { scripts, save, mode }: ScriptList,
  index: number
): void {
  const target = index >= 0 ? scripts[index] : createBlankRegexScript(uuidv4());
  new RegexEditModal(
    ctx.plugin.app,
    target,
    (edited) =>
      save(index >= 0 ? replaceScript(target, index, () => edited) : (current) => [...current, edited]),
    mode
  ).open();
}

/** 목록 한 줄 요약 — 본문은 대상 · 적용 시점, 후가공은 찾을 정규식 미리보기. */
function describeScript(script: RegexScript, mode: ListMode): string {
  if (mode === "post") return script.findRegex || "(찾을 정규식 없음)";
  const targets: string[] = [];
  if (script.placement.includes(REGEX_PLACEMENT.AI_OUTPUT)) targets.push("AI 응답");
  if (script.placement.includes(REGEX_PLACEMENT.USER_INPUT)) targets.push("내 입력");
  if (targets.length === 0) targets.push("기타");
  const timing = { prompt: "전송본", raw: "저장 원문", display: "표시" }[timingOf(script)];
  return `${targets.join("+")} · ${timing}`;
}

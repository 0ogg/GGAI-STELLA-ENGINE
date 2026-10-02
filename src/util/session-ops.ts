import { TFile, TFolder, Vault, normalizePath } from "obsidian";
import type { ActiveSettings } from "../types/preset";
import type { SessionMode, SessionNode, StellaSession } from "../types/session";
import {
  createBlankSession,
  type SessionCreationMeta,
  type SessionSeed,
} from "./new-session";

/**
 * 씨드로는 만들 수 없는 내용(임포트한 대화 트리 등)을 **생성 시점의 첫 쓰기에** 함께
 * 담기 위한 값. 만들어 놓고 두 번째 저장으로 채우면, 그 사이에 무엇이든 실패했을 때
 * 빈 세션만 남는다(실리태번 채팅 임포트가 텅 빈 세션을 남기던 경로).
 */
export interface SessionPrefill {
  nodes: Record<string, SessionNode>;
  rootId: string;
  activeLeafId: string;
  personaFile?: string;
  /** 함께한 페르소나 이력(추가만) — 폰 연락처 후보 판정이 본다. */
  personaIds?: string[];
}

/**
 * 시나리오 폴더 안에 새 세션을 만든다.
 * 폴더 레이아웃: `<scenarioFolder>/SESSIONS/<safeName>/session.json`
 *
 * 이름 충돌 시 `-2`, `-3` 접미사.
 * SESSIONS 폴더는 시나리오 생성 시점에 이미 만들어져 있지만 없으면 생성한다.
 */
export async function createNewSession(
  vault: Vault,
  scenarioFolder: string,
  scenarioId: string,
  name: string,
  seedText: SessionSeed = "",
  initial?: ActiveSettings,
  mode: SessionMode = "novel",
  prefill?: SessionPrefill,
  creationMeta?: SessionCreationMeta
): Promise<{ folder: string; sessionFile: string; session: StellaSession }> {
  const safe = sanitizeName(name) || "세션";
  const sessionsRoot = normalizePath(`${scenarioFolder}/SESSIONS`);
  await ensureFolder(vault, sessionsRoot);

  const folder = await uniquePath(vault, `${sessionsRoot}/${safe}`);
  await vault.createFolder(folder);

  const session = createBlankSession(
    name,
    scenarioId,
    seedText,
    initial,
    mode,
    creationMeta
  );
  if (prefill) {
    session.nodes = prefill.nodes;
    session.meta.rootId = prefill.rootId;
    session.meta.activeLeafId = prefill.activeLeafId;
    if (prefill.personaFile) session.meta.personaFile = prefill.personaFile;
    if (prefill.personaIds?.length) session.meta.personaIds = [...prefill.personaIds];
  }
  const sessionFile = `${folder}/session.json`;
  await vault.create(sessionFile, JSON.stringify(session, null, 2));
  return { folder, sessionFile, session };
}

/** session.json 을 직렬화해 덮어쓴다. modifiedAt 자동 갱신. */
export async function saveSession(
  vault: Vault,
  sessionFile: string,
  session: StellaSession
): Promise<void> {
  session.meta.modifiedAt = Math.max(Date.now(), session.meta.modifiedAt);
  const text = JSON.stringify(session, null, 2);
  const file = vault.getAbstractFileByPath(sessionFile);
  if (file instanceof TFile) {
    await vault.modify(file, text);
  } else {
    throw new Error("세션이 삭제되거나 이동되어 저장할 수 없습니다.");
  }
}

/** 세션 폴더 통째로 휴지통으로. */
export async function trashSession(
  vault: Vault,
  folderPath: string
): Promise<void> {
  const f = vault.getAbstractFileByPath(folderPath);
  if (!f) return;
  await vault.trash(f, true);
}

// --- helpers ---

function sanitizeName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|\n\r]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

async function uniquePath(vault: Vault, basePath: string): Promise<string> {
  // 실제 파일시스템(adapter)과 vault 인덱스를 둘 다 확인한다 — 외부 동기화 등으로
  // 둘이 어긋나 있으면 createFolder 가 "Folder already exists" 로 실패할 수 있다.
  const taken = async (p: string) =>
    (await vault.adapter.exists(p)) || vault.getAbstractFileByPath(p) != null;
  if (!(await taken(basePath))) return basePath;
  for (let i = 2; i < 1000; i++) {
    const p = `${basePath}-${i}`;
    if (!(await taken(p))) return p;
  }
  throw new Error("폴더 경로 충돌 해결 실패");
}

async function ensureFolder(vault: Vault, path: string): Promise<void> {
  const existing = vault.getAbstractFileByPath(path);
  if (existing instanceof TFolder) return;
  if (existing) return; // 같은 경로에 파일이 있는 비정상 상태는 그대로 둔다
  await vault.createFolder(path);
}

import type StellaEnginePlugin from "../main";
import { resolveIllustrationTargetNode } from "../util/illustration-anchors";

const running = new WeakMap<StellaEnginePlugin, Set<string>>();

/** QR 1회용 지침을 기존 삽화 파이프에 전달한다. 설정·본문을 변경하지 않는다. */
export async function runQrIllustration(
  plugin: StellaEnginePlugin,
  sessionFile: string | null,
  input: { instruction?: string; prompt?: string; signal?: AbortSignal }
): Promise<string> {
  if (!sessionFile) throw new Error("삽화를 생성할 세션을 열어 주세요.");
  if (!plugin.ai.isAvailable()) throw new Error("GGAI Core 가 설치/활성화되어 있지 않습니다.");
  if (!plugin.isExtensionEnabled("stella:illustration")) throw new Error("설정 > 확장 기능에서 삽화를 켜세요.");
  if (input.instruction !== undefined && !input.instruction.trim()) {
    throw new Error("삽화 생성 지침이 비어 있습니다.");
  }
  if (input.instruction !== undefined && input.prompt?.trim()) {
    throw new Error("생성 지침과 완성 이미지 프롬프트는 함께 지정할 수 없습니다.");
  }
  let sessions = running.get(plugin);
  if (!sessions) running.set(plugin, sessions = new Set());
  if (sessions.has(sessionFile)) throw new Error("이 세션의 QR 삽화를 생성 중입니다.");
  sessions.add(sessionFile);
  try {
    await plugin.flushSessionEdits(sessionFile, { convert: false });
    if (input.signal?.aborted) throw new Error("삽화 생성이 취소되었습니다.");
    const session = await plugin.store.getSession(sessionFile);
    if (!session) throw new Error("세션을 불러올 수 없습니다.");
    // AI 호출 전 귀속을 확정한다. 생성 중 분기를 이동해도 이 노드에 저장한다.
    const nodeId = resolveIllustrationTargetNode(session);
    const result = input.prompt?.trim()
      ? await plugin.illustration.regenWithPrompt(sessionFile, nodeId, { prompt: input.prompt }, { signal: input.signal })
      : await plugin.illustration.generateForNode(sessionFile, nodeId, {
          // QR의 인용 인자 안에서 보호한 따옴표·역슬래시만 복원한다.
          instruction: input.instruction?.replace(/\\(["\\])/g, "$1"),
          signal: input.signal,
        });
    if (!result.ok) throw new Error(result.errors.join("\n") || "삽화 생성 실패");
    return result.assetPath ?? "";
  } finally {
    sessions.delete(sessionFile);
  }
}

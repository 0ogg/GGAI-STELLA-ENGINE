import { Notice } from "obsidian";
import type { SpliceOp } from "../services/bidirectional-service";

// 묶음 단위로 실패하므로 특정 문단을 원인으로 지목하지 않는다.
export function showReflectionFailure(ops: SpliceOp[], error: string | undefined, action: string): void {
  const samples = ops.slice(0, 3).map(({ ko }) => {
    const text = Array.from(ko.trim().replace(/\s+/g, " "));
    return "“" + text.slice(0, 28).join("") + (text.length > 28 ? "…”" : "”");
  });
  new Notice([
    "양방향 반영 실패 · " + (error || "변환 중단"),
    `반영 대기 ${ops.length}건 · ${samples.join(" / ")}`,
    `수정은 남아 있습니다. ${action} 버튼으로 다시 시도하세요.`,
  ].join("\n"), 9000);
}

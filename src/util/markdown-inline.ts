/**
 * 본문 인라인 마크다운(굵게·기울임·코드) 표시 규칙의 단일 출처.
 * 확정된 본문 렌더(세션창 tokenizeMarkdownRun)와 스트리밍 중 칠하기(NovelEditor)가 함께 쓴다 —
 * 규칙이 두 곳에 있으면 생성 중과 생성 뒤의 표시가 달라진다.
 */
export interface InlineMarkdownMatch {
  /** 여는 표식 시작 (text 기준). */
  from: number;
  /** 닫는 표식 끝 (exclusive). */
  to: number;
  /** 여닫는 표식 길이 (** __ 는 2, * _ ` 는 1). */
  markerLength: number;
  kind: "bold" | "italic" | "code";
}

const INLINE_MARKDOWN = /\*\*((?:[^*]|\*(?!\*))+?)\*\*|__((?:[^_]|_(?!_))+?)__|\*([^*\n]+?)\*|_([^_\n]+?)_|`([^`\n]+?)`/g;

export function inlineMarkdownMatches(text: string): InlineMarkdownMatch[] {
  const out: InlineMarkdownMatch[] = [];
  INLINE_MARKDOWN.lastIndex = 0;
  for (const m of text.matchAll(INLINE_MARKDOWN)) {
    const full = m[0];
    const bold = full.startsWith("**") || full.startsWith("__");
    out.push({
      from: m.index!,
      to: m.index! + full.length,
      markerLength: bold ? 2 : 1,
      kind: bold ? "bold" : full.startsWith("`") ? "code" : "italic",
    });
  }
  return out;
}

/** 표식 종류 → CSS 클래스. */
export function inlineMarkdownClass(kind: InlineMarkdownMatch["kind"]): string {
  return kind === "bold" ? "ggai-md-bold" : kind === "code" ? "ggai-md-code" : "ggai-md-italic";
}

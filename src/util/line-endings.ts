/**
 * 줄바꿈을 `\n` 하나로 통일한다 (`\r\n`·`\r` → `\n`).
 *
 * Windows 에서 만든 캐릭터 카드·ST 로그는 `\r\n` 을 쓴다. 이 글자가 AI 전송본에
 * 섞이면 Xialong(GLM) 같은 모델이 문단을 덜 나누고, 같은 글자를 응답에 따라 써서
 * 본문에 다시 저장되며, 글 끝 줄바꿈과 겹치면 빈 응답을 낸다(940회 실측,
 * docs/regressions/컨텍스트-생성.md). 들어오는 곳(가져오기)과 나가는 곳(전송본)이
 * 같은 규칙을 쓰도록 여기 하나만 둔다.
 */
export function normalizeLineEndings(text: string): string {
  return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
}

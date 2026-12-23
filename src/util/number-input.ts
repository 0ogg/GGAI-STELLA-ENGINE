/** 설정 화면의 숫자 칸 — 적힌 글자를 저장할 값으로. */

/** 적힌 숫자. 빈 칸이나 숫자가 아닌 글자는 null (`Number("")` 는 0 이라 사용자가 넣은 0 과 구분되지 않는다). */
export function parseNumberInput(text: string): number | null {
  if (text.trim() === "") return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 저장할 값 — 빈 칸이면 기본값, 아니면 범위·정수에 맞춘 값. 직접 넣은 0 은 0 이다("0 = 매번" 같은 뜻이 있다). */
export function resolveNumberInput(
  text: string,
  opts: { fallback: number; min?: number; max?: number; integer?: boolean }
): number {
  const raw = parseNumberInput(text) ?? opts.fallback;
  const v = Math.min(opts.max ?? Infinity, Math.max(opts.min ?? -Infinity, raw));
  return opts.integer ? Math.round(v) : v;
}

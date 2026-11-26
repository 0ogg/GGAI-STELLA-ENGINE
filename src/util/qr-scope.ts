/** 실행 중에만 존재하는 STScript 값. 세션 변수/디스크에 클로저를 저장하지 않는다. */
export interface QrClosureValue { kind: "closure"; source: string }
export type QrValue = string | QrClosureValue;

export function qrText(value: QrValue): string {
  if (typeof value !== "string") throw new Error("클로저를 문자열로 사용할 수 없습니다. /run으로 실행해 주세요.");
  return value;
}

/** /let은 현재 범위, /var는 가장 가까운 선언을 읽고 수정한다. */
export class QrScope {
  private readonly locals = new Map<string, QrValue>();
  constructor(readonly parent?: QrScope) {}

  has(name: string): boolean { return this.locals.has(name) || !!this.parent?.has(name); }
  hasOwn(name: string): boolean { return this.locals.has(name); }

  declare(name: string, value: QrValue = ""): void {
    if (this.locals.has(name)) throw new Error(`이미 선언된 클로저 변수입니다: ${name}`);
    this.locals.set(name, value);
  }

  get(name: string, index?: string): QrValue {
    if (!this.locals.has(name)) {
      if (this.parent) return this.parent.get(name, index);
      throw new Error(`클로저 변수가 없습니다: ${name}`);
    }
    const value = this.locals.get(name)!;
    if (index === undefined) {
      if (typeof value !== "string" || !value.trim() || Number.isNaN(Number(value))) return value;
      return String(Number(value));
    }
    let parsed: any = qrText(value);
    try { parsed = JSON.parse(parsed); } catch { /* 문자열의 인덱스도 허용 */ }
    const result = parsed[Number.isNaN(Number(index)) ? index : Number(index)];
    return typeof result === "object" ? JSON.stringify(result) : String(result ?? "");
  }

  set(name: string, value: QrValue, index?: string, as?: string): void {
    if (!this.locals.has(name)) {
      if (this.parent) return this.parent.set(name, value, index, as);
      throw new Error(`클로저 변수가 없습니다: ${name}`);
    }
    if (index === undefined) { this.locals.set(name, value); return; }
    const current = qrText(this.locals.get(name)!);
    let container: any;
    try { container = JSON.parse(current); } catch { throw new Error("인덱스로 수정할 변수는 JSON이어야 합니다."); }
    if (container === null || typeof container !== "object") throw new Error("인덱스로 수정할 변수는 JSON 배열 또는 객체여야 합니다.");
    const converted = convertQrValue(value, as);
    Object.defineProperty(container, Number.isNaN(Number(index)) ? index : Number(index), {
      value: converted, writable: true, configurable: true, enumerable: true,
    });
    this.locals.set(name, JSON.stringify(container));
  }
}

export function convertQrValue(value: QrValue, as?: string): unknown {
  if (typeof value !== "string" || as === undefined) return value;
  switch (as.trim().toLowerCase()) {
    case "string": case "str": return value;
    case "null": return null;
    case "undefined": case "none": return undefined;
    case "number": return Number(value);
    case "int": return parseInt(value, 10);
    case "float": return parseFloat(value);
    case "boolean": case "bool": return ["on", "true", "1"].includes(value.trim().toLowerCase());
    case "list": case "array": {
      try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
    }
    case "object": case "dict": case "dictionary": {
      try { const parsed = JSON.parse(value); return typeof parsed === "object" ? parsed : {}; } catch { return {}; }
    }
    default: return value;
  }
}

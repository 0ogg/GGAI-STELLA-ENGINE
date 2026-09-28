export interface QrExpressionEnvironment {
  read(name: string): unknown;
  write(name: string, value: string, increment?: boolean): void;
  macro(source: string): string;
}
type Expr = { run(): any; name?: string };
type Token = { kind: "value" | "name" | "macro" | "operator" | "end"; value: any };

// LALib의 순서는 JS와 다르다: %, +, -, //, /, *, ** 순으로 강해진다.
const precedence: Record<string, number> = {
  "=": 1, "+=": 1, "-=": 1, "*=": 1, "/=": 1, "//=": 1, "%=": 1, "**=": 1,
  or: 2, xor: 3, and: 4, "==": 5, "===": 5, "!=": 5, "!==": 5,
  "<": 5, "<=": 5, ">": 5, ">=": 5, "<=>": 5, in: 5, "not in": 5,
  "starts with": 5, "ends with": 5, is: 5,
  "%": 6, "+": 7, "-": 8, "//": 9, "/": 10, "*": 11, "**": 12,
};
const decode = (value: any): any => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { /* 일반 문자열 */ }
  const regex = /^\/(.+)\/([a-z]*)$/.exec(value);
  return regex ? new RegExp(regex[1], regex[2]) : value;
};

/** eval/Function 없이 표현식을 파싱한다. 읽기·쓰기·매크로는 호출자의 범위에 한정한다. */
export function compileQrExpression(source: string, env: QrExpressionEnvironment): () => unknown {
  let position = 0;
  let operand = true;
  const lex = (): Token => {
    while (/\s/.test(source[position] ?? "") && position < source.length) position++;
    if (position === source.length) return { kind: "end", value: "" };
    const rest = source.slice(position);
    if (rest.startsWith("{{")) {
      const end = source.indexOf("}}", position + 2);
      if (end < 0) throw new Error("닫히지 않은 표현식 매크로입니다.");
      const text = source.slice(position, end + 2);
      position = end + 2; operand = false;
      return { kind: "macro", value: text };
    }
    if (rest.startsWith("{")) {
      const end = source.indexOf("}", position + 1);
      if (end < 0) throw new Error("닫히지 않은 표현식 매크로입니다.");
      const text = `{${source.slice(position, end + 1)}}`;
      position = end + 1; operand = false;
      return { kind: "macro", value: text };
    }
    if (rest[0] === "'" || rest[0] === '"') {
      const quote = rest[0]; position++;
      let text = "";
      while (position < source.length && source[position] !== quote) {
        if (source[position] === "\\" && position + 1 < source.length) position++;
        text += source[position++];
      }
      if (source[position++] !== quote) throw new Error("닫히지 않은 표현식 문자열입니다.");
      operand = false; return { kind: "value", value: text };
    }
    if (rest[0] === "[") {
      let depth = 0, quote = false, end = position;
      for (; end < source.length; end++) {
        const char = source[end];
        if (char === "\\") { end++; continue; }
        if (char === '"') quote = !quote;
        if (!quote) { if (char === "[") depth++; if (char === "]" && --depth === 0) break; }
      }
      const value = JSON.parse(source.slice(position, end + 1));
      position = end + 1; operand = false; return { kind: "value", value };
    }
    if (operand && rest[0] === "/" && rest[1] !== "/") {
      let end = position + 1, bracket = false;
      for (; end < source.length; end++) {
        if (source[end] === "\\") { end++; continue; }
        if (source[end] === "[") bracket = true;
        if (source[end] === "]") bracket = false;
        if (source[end] === "/" && !bracket) break;
      }
      if (end === source.length) throw new Error("닫히지 않은 정규식입니다.");
      const pattern = source.slice(position + 1, end);
      const flags = /^[a-z]*/.exec(source.slice(end + 1))![0];
      position = end + 1 + flags.length; operand = false;
      return { kind: "value", value: new RegExp(pattern, flags) };
    }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(rest);
    if (number) { position += number[0].length; operand = false; return { kind: "value", value: Number(number[0]) }; }
    const wordOp = /^(not in|starts with|ends with|and|xor|or|is|in)\b/.exec(rest);
    if (wordOp) { position += wordOp[0].length; operand = true; return { kind: "operator", value: wordOp[0] }; }
    const name = /^[a-z_][a-z_0-9]*(?:\*?\.(?:-?\d+|[a-z_][a-z_0-9]*))*/i.exec(rest);
    if (name) {
      position += name[0].length; operand = false;
      return name[0] === "true" || name[0] === "false" ? { kind: "value", value: name[0] === "true" } : { kind: "name", value: name[0] };
    }
    const op = /^(?:\*\*=|\/\/=|===|!==|<=>|\+\+|--|\*\*|\/\/|==|!=|<=|>=|\+=|-=|\*=|\/=|%=|[()+\-*/%!=<>])/.exec(rest);
    if (!op) throw new Error(`알 수 없는 표현식입니다: ${rest.slice(0, 24)}`);
    position += op[0].length;
    operand = ![")", "++", "--"].includes(op[0]);
    return { kind: "operator", value: op[0] };
  };
  let token = lex();
  const take = () => { const current = token; token = lex(); return current; };
  const readPath = (name: string): any => {
    const parts = name.split(/(\*?\.)/);
    let value = decode(env.read(parts.shift()!) ?? "");
    while (parts.length) {
      const op = parts.shift(), key = parts.shift()!;
      const at = (item: any) => Array.isArray(item) && /^-?\d+$/.test(key)
        ? item[Number(key) < 0 ? item.length + Number(key) : Number(key)] : item?.[key];
      value = op === "*." && Array.isArray(value) ? value.map(item => at(item) ?? "") : at(value);
    }
    return value ?? "";
  };
  let partCount = 0;
  const parse = (minimum = 1): Expr => {
    const current = take();
    const canAssign = current.kind === "name" && partCount === 0;
    if (current.value !== "(") partCount++;
    let left: Expr;
    if (current.kind === "value") left = { run: () => current.value instanceof RegExp ? new RegExp(current.value.source, current.value.flags) : current.value };
    else if (current.kind === "name") left = { name: current.value, run: () => readPath(current.value) };
    else if (current.kind === "macro") left = { run: () => decode(env.macro(current.value)) };
    else if (current.value === "(") {
      left = parse();
      if (token.value !== ")") throw new Error("표현식의 닫는 괄호가 없습니다.");
      take();
    } else if (["!", "-", "+", "++", "--"].includes(current.value)) {
      const value = parse(13);
      if (current.value === "++" || current.value === "--") {
        if (!value.name) throw new Error("증감 연산에는 변수 이름이 필요합니다.");
        left = { name: value.name, run: () => { const result = String(value.run() + (current.value === "++" ? 1 : -1)); env.write(value.name!, result, true); return result; } };
      } else left = { run: () => current.value === "!" ? !value.run() : current.value === "-" ? -value.run() : +value.run() };
    } else throw new Error("표현식 값이 필요합니다.");
    while (token.kind !== "end") {
      if (token.value === "++" || token.value === "--") {
        const op = take().value, previous = left;
        if (!previous.name) throw new Error("증감 연산에는 변수 이름이 필요합니다.");
        left = { name: previous.name, run: () => { const before = previous.run(); env.write(previous.name!, String(before + (op === "++" ? 1 : -1)), true); return before; } };
        continue;
      }
      const level = precedence[token.value];
      if (level === undefined || level < minimum) break;
      const op = take().value, previous = left;
      if (op === "is") {
        const type = take().value;
        left = { run: () => {
          const value = previous.run();
          if (type === "list") return Array.isArray(value);
          if (type === "dictionary") return value !== null && typeof value === "object" && !Array.isArray(value);
          if (type === "closure") return value?.kind === "closure";
          if (!["string", "number", "boolean"].includes(type)) throw new Error(`지원하지 않는 타입 검사입니다: ${type}`);
          return typeof value === type;
        } }; continue;
      }
      const right = parse(level === 1 ? level : level + 1);
      if (level === 1) {
        if (!previous.name || !canAssign) throw new Error("대입은 표현식 첫 변수에만 사용할 수 있습니다.");
        left = { run: () => {
          const b = right.run(), a = previous.run();
          const result = op === "=" ? b : op === "+=" && Array.isArray(a) ? [...a, b] : binary(op.slice(0, -1), a, b);
          const text = result.toString(); env.write(previous.name!, text); return text;
        } };
      } else left = { run: () => {
        const a = previous.run();
        if (op === "and") return a && right.run();
        if (op === "or") return a || right.run();
        if (op === "xor") return (!a && right.run()) || (a && !right.run());
        return binary(op, a, right.run());
      } };
    }
    return left;
  };
  const expression = parse();
  if (token.kind !== "end") throw new Error(`표현식 뒤에 해석하지 못한 값이 있습니다: ${token.value}`);
  return expression.run;
}

function binary(op: string, a: any, b: any): any {
  if (a instanceof RegExp || b instanceof RegExp) {
    const regex = a instanceof RegExp ? a : b;
    if (["==", "===", "!=", "!=="].includes(op)) {
      const result = regex.test(a instanceof RegExp ? b : a);
      return op.startsWith("!") ? !result : result;
    }
    if (a instanceof RegExp && op === "in") return b.find((item: any) => a.test(item)) != null;
    if (a instanceof RegExp && op === "not in") return !b.find((item: any) => a.test(item));
  }
  switch (op) {
    case "+": return a + b; case "-": return a - b; case "*": return a * b;
    case "/": return a / b; case "//": return ~~(a / b); case "%": return a % b; case "**": return a ** b;
    case "==": return a == b; case "===": return a === b; case "!=": return a != b; case "!==": return a !== b;
    case "<": return a < b; case "<=": return a <= b; case ">": return a > b; case ">=": return a >= b;
    case "in": return b.includes(a); case "not in": return !b.includes(a);
    case "starts with": return a.startsWith(b); case "ends with": return a.endsWith(b);
    case "<=>": {
      const convert = (value: any) => typeof value === "string" && value.length && !Number.isNaN(Number(value)) ? Number(value) : value;
      a = convert(a); b = convert(b);
      return typeof a === "string" && typeof b === "string" ? a.toLowerCase().localeCompare(b.toLowerCase()) : a > b ? 1 : a < b ? -1 : 0;
    }
    default: throw new Error(`지원하지 않는 연산자입니다: ${op}`);
  }
}

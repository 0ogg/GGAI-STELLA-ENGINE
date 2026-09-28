import { splitQrFirstArgument } from "./qr-script";

export const LALIB_VALUE_COMMANDS = new Set([
  "and", "or", "not", "pop", "push", "shift", "unshift", "flatten", "slice", "splice",
  "shuffle", "pick", "reverse", "dict", "keys", "split", "join", "trim", "pad-start", "pad-end",
  "pad-both", "json-pretty", "encodeuricomponent", "decodeuricomponent", "wordcount", "sentencecount",
  "segment", "setat", "ifempty", "ifnullish", "timestamp", "re-escape",
]);

export interface LalibVariables {
  read(name: string): string | undefined;
  write(name: string, value: string): void;
  local(name: string): string | undefined;
  global(name: string): string | undefined;
  setLocal(name: string, value: string): void;
  setGlobal(name: string, value: string): void;
}
const trueValue = (value?: string) => ["true", "on", "1"].includes(value?.trim().toLowerCase() ?? "");
const encode = (value: unknown): string => typeof value === "string" ? value : JSON.stringify(value) ?? "";
const parse = (value: string | undefined): any => { try { return JSON.parse(value ?? ""); } catch { return value; } };
const object = (value: string | undefined): any => {
  const parsed = parse(value); return parsed !== null && typeof parsed === "object" ? parsed : undefined;
};
function argumentsOf(value: string): string[] {
  const values: string[] = [];
  while (value.trim()) { const part = splitQrFirstArgument(value); values.push(part.first); value = part.rest; }
  return values;
}

/** LALib의 값 연산. 파일·DOM·생성에 접근하지 않고 변수 부작용만 명시적 포트로 전달한다. */
export function runLalibValueCommand(name: string, args: Record<string, string>, input: string, vars: LalibVariables, random = Math.random): string {
  const value = () => (args.var ? vars.local(args.var) : undefined)
    ?? (args.globalvar ? vars.global(args.globalvar) : undefined) ?? input;
  const list = () => object(args.var ? vars.local(args.var) : undefined)
    ?? object(args.globalvar ? vars.global(args.globalvar) : undefined) ?? object(input);
  switch (name) {
    case "and": case "or": {
      const operands = args.left !== undefined && args.right !== undefined ? [args.left, args.right] : argumentsOf(input);
      return JSON.stringify(name === "and" ? operands.every(trueValue) : operands.some(trueValue));
    }
    case "not": return JSON.stringify(!trueValue(input));
    case "pop": case "shift": case "push": case "unshift": {
      const parts = argumentsOf(input);
      const target = name === "pop" || name === "shift" ? input : parts.shift() ?? "";
      const stored = vars.read(target);
      const collection = JSON.parse(stored ?? target);
      if (!Array.isArray(collection)) throw new Error(`/${name}: JSON 배열이 필요합니다.`);
      let result: unknown;
      if (name === "pop") result = collection.pop();
      else if (name === "shift") result = collection.shift();
      else { if (name === "push") collection.push(...parts); else collection.unshift(...parts); result = collection; }
      if (stored !== undefined) vars.write(target, JSON.stringify(collection));
      return encode(result);
    }
    case "flatten": {
      const depth = parseInt(args.depth ?? "1", 10);
      return JSON.stringify(JSON.parse(input).flat(depth === 0 ? Infinity : depth));
    }
    case "slice": {
      const source = list() ?? value();
      const start = Number(args.start);
      return encode(source.slice(start, args.end !== undefined ? Number(args.end) : args.length ? start + Number(args.length) : undefined));
    }
    case "splice": {
      const legacy = args.var !== undefined || args.globalvar !== undefined || args.value !== undefined;
      const original = legacy ? (args.var ? vars.local(args.var) : undefined) ?? (args.globalvar ? vars.global(args.globalvar) : undefined) ?? args.value ?? "" : input;
      const collection = object(original);
      const source = collection ?? [...original];
      const insert = legacy ? object(input) ?? input.split(" ").filter(Boolean) : object(args.insert) ?? (args.insert ? [args.insert] : []);
      source.splice(Number(args.start), args.delete === "" ? Number.MAX_SAFE_INTEGER : Number(args.delete), ...insert);
      return collection ? JSON.stringify(source) : source.join("");
    }
    case "shuffle": case "pick": {
      const source = JSON.parse(input);
      if (!Array.isArray(source)) throw new Error(`/${name}: JSON 배열이 필요합니다.`);
      for (let index = source.length - 1; index > 0; index--) {
        const other = Math.floor(random() * (index + 1));
        [source[index], source[other]] = [source[other], source[index]];
      }
      if (name === "shuffle") return JSON.stringify(source);
      const count = Number(args.items ?? "1");
      const picked = source.slice(0, count);
      return count > 1 || trueValue((args.list ?? "false") || "true") ? JSON.stringify(picked) : encode(picked[0]);
    }
    case "reverse": return JSON.stringify(list().reverse());
    case "dict": return JSON.stringify(Object.fromEntries(list()));
    case "keys": return JSON.stringify(Object.keys(list() ?? value()));
    case "split": {
      const separator = args.find ?? ",";
      const re = /^\/(.+)\/([a-z]*)$/.exec(separator);
      return JSON.stringify(value().split(re ? new RegExp(re[1], re[2]) : separator)
        .map(part => trueValue(args.trim ?? "true") ? part.trim() : part));
    }
    case "join": return Array.isArray(list()) ? list().join((args.glue ?? ", ").replace(/\{\{space\}\}/g, " ")) : "";
    case "trim": return input.trim();
    case "pad-start": case "pad-end": case "pad-both": {
      const [length, target] = argumentsOf(input);
      if (name === "pad-start") return target.padStart(parseInt(length, 10), args.fill);
      if (name === "pad-end") return target.padEnd(parseInt(length, 10), args.fill);
      const add = (parseInt(length, 10) - target.length) / 2;
      const fill = args.fill ?? " ";
      return fill.repeat(Math.floor(add)).slice(0, Math.floor(add)) + target + fill.repeat(Math.ceil(add)).slice(0, Math.ceil(add));
    }
    case "json-pretty": return JSON.stringify(JSON.parse(input), null, 4);
    case "encodeuricomponent": return encodeURIComponent(input);
    case "decodeuricomponent": return decodeURIComponent(input);
    case "wordcount": case "sentencecount": case "segment": {
      const granularity = name === "sentencecount" ? "sentence" : name === "wordcount" ? "word" : args.granularity ?? "word";
      const Segmenter = (Intl as any).Segmenter;
      if (!Segmenter) throw new Error("이 환경에서는 Intl.Segmenter를 지원하지 않습니다.");
      const parts = Array.from(new Segmenter(args.language ?? "en", { granularity }).segment(input)) as any[];
      const segments = parts.filter(part => granularity !== "word" || part.isWordLike).map(part => part.segment);
      return name === "segment" ? JSON.stringify(segments) : String(segments.length);
    }
    case "setat": {
      const parsed = object(args.index);
      const path = Array.isArray(parsed) ? parsed : [parsed ?? args.index];
      const initial = object(args.var ? vars.local(args.var) : undefined) ?? object(args.globalvar ? vars.global(args.globalvar) : undefined) ?? object(args.value);
      const root = initial ?? (Number.isNaN(Number(path[0])) ? {} : []);
      let current = root;
      for (let index = 0; index < path.length; index++) {
        const key = path[index];
        let next = index === path.length - 1 ? parse(input) : Object.prototype.hasOwnProperty.call(current, key) ? parse(current[key]) : undefined;
        if (next === undefined && index < path.length - 1) next = Number.isNaN(Number(path[index + 1])) ? {} : [];
        Object.defineProperty(current, key, { value: next, writable: true, enumerable: true, configurable: true });
        current = next;
      }
      const result = encode(root);
      if (args.var) vars.setLocal(args.var, result);
      if (args.globalvar) vars.setGlobal(args.globalvar, result);
      return result;
    }
    case "ifempty": {
      const candidate = object(args.value);
      const empty = candidate ? Object.keys(candidate).length === 0 : !args.value?.length;
      return empty ? input : args.value;
    }
    case "ifnullish": return args.value?.length ? args.value : input;
    case "timestamp": return String(Date.now());
    case "re-escape": return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    default: throw new Error(`등록되지 않은 LALib 연산입니다: ${name}`);
  }
}

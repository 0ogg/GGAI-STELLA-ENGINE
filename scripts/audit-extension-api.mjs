import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

// 고정 커밋으로 내려받은 원본에서 공개 표면을 추출한다. 사용자 카드에는 의존하지 않는다.
const root = process.argv[2];
if (!root) throw new Error("Usage: node scripts/audit-extension-api.mjs <upstream-directory>");
const parse = (file) => ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
const visit = (node, callback) => { callback(node); node.forEachChild(child => visit(child, callback)); };
const field = (node, name) => node.properties.find(p => p.name?.getText().replace(/^['"]|['"]$/g, "") === name)?.initializer;
const literal = node => node && ts.isStringLiteralLike(node) ? node.text : null;
const refs = fs.readFileSync(path.join(root, "refs.jsonl"), "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
const lalibFile = parse(path.join(root, "lalib/index.js"));
const lalib = [];
// 이름 등록 여부만 읽는다. 완전 호환 판정은 별도 차등/통합 검증이 필요하다.
const implemented = new Set();
visit(parse("src/services/qr-runner.ts"), node => {
  if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression)) implemented.add(node.expression.text);
});
for (const file of ["src/util/qr-lalib.ts", "src/services/qr-data.ts"]) {
  visit(parse(file), node => {
    if (!ts.isVariableDeclaration(node) || !["LALIB_VALUE_COMMANDS", "QR_DATA_COMMANDS"].includes(node.name.getText())) return;
    const values = node.initializer?.arguments?.[0];
    if (!values || !ts.isArrayLiteralExpression(values)) throw new Error(`Unexpected command set in ${file}`);
    values.elements.forEach(value => implemented.add(literal(value)));
  });
}
visit(lalibFile, node => {
  if (!ts.isCallExpression(node) || node.expression.getText() !== "SlashCommand.fromProps") return;
  const props = node.arguments[0];
  if (!props || !ts.isObjectLiteralExpression(props)) return;
  const name = literal(field(props, "name"));
  if (!name) throw new Error("Dynamic LALib command requires manual inventory review");
  const aliases = field(props, "aliases");
  lalib.push({ name, aliases: aliases && ts.isArrayLiteralExpression(aliases) ? aliases.elements.map(literal) : [],
    source: "index.js", line: lalibFile.getLineAndCharacterOfPosition(node.getStart()).line + 1,
    status: implemented.has(name.toLowerCase()) ? "partial" : "not-implemented" });
});
const helper = [];
const helperPartial = new Set(["triggerSlash", "getCurrentMessageId", "getIframeName", "getLastMessageId", "getChatMessages", "reloadIframe"]);
const helperCommands = [];
const tree = JSON.parse(fs.readFileSync(path.join(root, "helper-tree.json"), "utf8"));
for (const entry of tree.tree) {
  if (/^src\/slash_command\/.*\.ts$/.test(entry.path)) {
    const source = parse(path.join(root, "helper", entry.path));
    visit(source, node => {
      if (!ts.isCallExpression(node) || node.expression.getText() !== "SlashCommand.fromProps") return;
      const props = node.arguments[0];
      if (!props || !ts.isObjectLiteralExpression(props)) throw new Error("Dynamic Helper command requires review");
      const name = literal(field(props, "name"));
      if (!name) throw new Error("Dynamic Helper command name requires review");
      const aliases = field(props, "aliases");
      helperCommands.push({ name, aliases: aliases && ts.isArrayLiteralExpression(aliases) ? aliases.elements.map(literal) : [],
        source: entry.path, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, status: "not-implemented" });
    });
  }
  if (!/^@types\/(function|iframe)\/.*\.ts$/.test(entry.path)) continue;
  const source = parse(path.join(root, "helper", entry.path));
  const declarations = new Map();
  // 최상위 공개 함수/값만. 타입 속성과 중첩 callback을 API 함수로 세지 않는다.
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node) && node.name) declarations.set(node.name.text, node);
    if (ts.isVariableStatement(node)) for (const d of node.declarationList.declarations) {
      if (ts.isIdentifier(d.name)) declarations.set(d.name.text, node);
    }
  }
  for (const [name, node] of declarations) helper.push({ name, source: entry.path,
    line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
    declarationKind: ts.isFunctionDeclaration(node) ? "function" : "value-or-namespace",
    status: /exported\.(ejstemplate|mvu|sillytavern)/.test(entry.path) ? "dependency-not-connected" : helperPartial.has(name) ? "partial" : "not-implemented" });
}
const result = { scope: "LALib command registrations and Tavern Helper public declaration surface; not a compatibility percentage",
  refs, lalib, helper, helperCommands };
fs.writeFileSync("docs/extension-api-inventory.json", JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify({ lalibCommands: lalib.length, lalibAliases: lalib.reduce((n, x) => n + x.aliases.length, 0), helperDeclarations: helper.length, helperCommands: helperCommands.length }));

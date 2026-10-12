import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// Execute the actual native view callback, not a duplicate notice policy.
const source = fs.readFileSync('src/views/session-view.ts', 'utf8');
const ast = ts.createSourceFile('session-view.ts', source, ts.ScriptTarget.Latest, true);
const callbacks: ts.ArrowFunction[] = [];
const visit = (node: ts.Node) => {
  if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'onError' && ts.isArrowFunction(node.initializer)) callbacks.push(node.initializer);
  ts.forEachChild(node, visit);
};
visit(ast);
assert.equal(callbacks.length, 1);
const messages: string[] = [];
const handler = vm.runInNewContext(ts.transpileModule('(' + callbacks[0].getText(ast) + ')', {
  compilerOptions: { target: ts.ScriptTarget.ES2020 },
}).outputText, { Notice: class { constructor(text: string) { messages.push(text); } } });
for (const rawText of ['', '아직 이음새 보정 전인 부분 응답']) {
  handler(new Error('cancelled'), true, { accumulatedText: '', rawText });
  assert.equal(messages.pop(), '생성을 중단했습니다. 받은 내용이 있으면 정리 후 저장합니다.');
}
handler(new Error('provider failure'), false, { accumulatedText: '' });
assert.match(messages.pop()!, /provider failure/);
console.log('session-generation-notice: cancellation does not claim empty output or persistence before finalization');

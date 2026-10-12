// Copies approved corpus first; never opens source data for writing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { createBackup, restoreBackup, verifyBackup } from './session-backup.mjs';
const [source, legacyRoot, output] = process.argv.slice(2);
if (!source || !legacyRoot || !output) throw Error('usage: SOURCE LEGACY_CHECKOUT REPORT');
const relativeOutput = path.relative(path.resolve(source), path.resolve(output));
if (!relativeOutput || (!relativeOutput.startsWith('..' + path.sep) && !path.isAbsolute(relativeOutput))) throw Error('report must be outside source');
if (fs.existsSync(output)) throw Error('report destination already exists');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'stella-real-corpus-'));
const backup = path.join(temporary, 'backup'), restored = path.join(temporary, 'restored');
const created = await createBackup(source, backup);
await restoreBackup(backup, restored);
const require = createRequire(import.meta.url);
const evaluate = code => {
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require, console, process, Buffer,
    setTimeout, clearTimeout, queueMicrotask, TextEncoder, TextDecoder, AbortController });
  return module.exports;
};
const legacy = evaluate((await build({ entryPoints: [path.join(legacyRoot, 'src/util/session-text.ts')], bundle: true,
  platform: 'node', format: 'cjs', write: false })).outputFiles[0].text);
const fixture = fs.readFileSync('tests/session-dataset.test.ts', 'utf8');
if (!fixture.includes('function makeDataset(root: string)')) throw Error('test helper marker changed');
const sourceTest = fixture.split('function makeDataset(root: string)')[0] + `
export async function audit(root: string, legacy: any) {
  const files: string[] = [];
  const walk = (dir: string) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(path.join(dir, entry.name));
    else if (entry.name === 'session.json') files.push(path.relative(root, path.join(dir, entry.name)).replace(/\\\\/g, '/'));
  } }; walk(root);
  let nodes = 0, branches = 0, addonFiles = 0;
  for (const file of files) {
    const original = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    const store = new StellaStore(new DiskVault(root));
    const session = await store.getSession(file);
    assert.deepEqual(plain(session), original, 'load must preserve every stored field');
    const parents = new Set(Object.values(session.nodes).map((n: any) => n.parent));
    const leaves = new Set([session.meta.activeLeafId, ...Object.keys(session.nodes).filter(id => !parents.has(id))]);
    for (const leaf of leaves) {
      assert.equal(store.getSessionText(session, leaf), legacy.spansToText(legacy.buildSpans(original, leaf)), 'legacy branch parity');
      branches++;
    }
    nodes += Object.keys(session.nodes).length;
    await store.saveSession(file, session);
    const saved = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    saved.meta.modifiedAt = original.meta.modifiedAt;
    assert.deepEqual(saved, original, 'all nodes/unknown data survive serialization');
    for (const [name, get, save] of loaders) {
      const target = path.join(root, path.dirname(file), name);
      if (!fs.existsSync(target)) continue;
      const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
      const doc = await store[get](file);
      await store[save](file, doc);
      const next = JSON.parse(fs.readFileSync(target, 'utf8'));
      const retained = (old: any, value: any, key: string) => {
        if (old === null || typeof old !== 'object') { assert.deepEqual(value, old, name + ':' + key); return; }
        assert.ok(value && typeof value === 'object', name + ':' + key);
        for (const k of Object.keys(old)) retained(old[k], value[k], key + '/' + k);
      };
      retained(raw, next, ''); addonFiles++;
    }
  }
  return { sessions: files.length, nodes, branches, addonFiles };
}`;
const compiled = await build({ stdin: { contents: sourceTest, resolveDir: path.resolve('tests'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', write: false, external: ['typescript'] });
const stats = await evaluate(compiled.outputFiles[0].text).audit(restored, legacy);
await verifyBackup(backup);
// Re-run backup inventory to prove the live source remained unchanged during the audit.
await createBackup(source, path.join(temporary, 'source-after'));
const beforeManifest = JSON.parse(fs.readFileSync(path.join(backup, 'stella-backup.json'), 'utf8'));
const afterManifest = JSON.parse(fs.readFileSync(path.join(temporary, 'source-after/stella-backup.json'), 'utf8'));
if (JSON.stringify(beforeManifest.entries) !== JSON.stringify(afterManifest.entries)) throw Error('source changed during audit');
const report = { status: 'passed', ...stats, backupFiles: created.files, sourceUnchanged: true,
  legacy: 'original checkout source text reconstruction, not an old Obsidian binary',
  scope: 'all session.json and existing known addon files in approved t/GGAI copy; original vault never written', temporary };
fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify(report));

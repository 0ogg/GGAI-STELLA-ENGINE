// Read-only audit. No source checkout writes, merge, reset, or file removal.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const [source, output] = process.argv.slice(2);
if (!source || !output) throw Error('usage: node scripts/audit-runtime-integration.mjs SOURCE OUTPUT');
const relativeOutput = path.relative(path.resolve(source), path.resolve(output));
if (!relativeOutput || (!relativeOutput.startsWith('..' + path.sep) && !path.isAbsolute(relativeOutput))) throw Error('report must be outside source');
if (fs.existsSync(output)) throw Error('report destination already exists');
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const split = text => text.split('\0').filter(Boolean);
const current = process.cwd();
const baseline = '2cb2577';
const targetFiles = new Set(split(git(current, ['ls-files', '-z'])));
const baseFiles = new Set(split(git(current, ['ls-tree', '-r', '--name-only', '-z', baseline])));
const list = split(git(source, ['ls-files', '--others', '--exclude-standard', '-z']));
const changed = split(git(source, ['diff', 'HEAD', '--name-only', '-z']));
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const inspect = (file, tracked) => {
  const absolute = path.join(source, file);
  const bytes = digest(absolute);
  const normalized = git(source, ['hash-object', '--path=' + file, absolute]).trim();
  const base = baseFiles.has(file) ? git(current, ['rev-parse', baseline + ':' + file]).trim() : null;
  return { path: file, tracked, sha256: bytes, matchesBaseline: base === normalized,
    targetTracked: targetFiles.has(file), targetIdentical: targetFiles.has(file) && fs.existsSync(path.join(current, file))
      ? digest(path.join(current, file)) === bytes : null };
};
const entries = [...changed.map(f => inspect(f, true)), ...list.map(f => inspect(f, false))];
const conflicts = entries.filter(e => e.targetTracked && !e.matchesBaseline && !e.targetIdentical);
const report = { baseline, sourceHead: git(source, ['rev-parse', 'HEAD']).trim(), targetHead: git(current, ['rev-parse', 'HEAD']).trim(),
  trackedChanges: changed.length, untrackedFiles: list.length, potentialOverwriteConflicts: conflicts.map(e => e.path),
  policy: 'Keep source checkout and all untracked files intact; integrate only after mobile gate. No merge performed.', entries };
fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ trackedChanges: changed.length, untrackedFiles: list.length, potentialOverwriteConflicts: conflicts.length,
  baselineMatches: entries.filter(e => e.matchesBaseline).length, untrackedOutsideTarget: entries.filter(e => !e.tracked && !e.targetTracked).length }));

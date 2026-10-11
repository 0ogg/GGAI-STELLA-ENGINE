// Offline release-safety tool. Never normalizes JSON, modifies the source, or overwrites a destination.
import { lstat, realpath, readdir, readFile, mkdir, writeFile, copyFile } from "node:fs/promises";
import { createReadStream, constants } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const manifestName = "stella-backup.json";
const compare = (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return !rel || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
};
function safeRelative(value) {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes(":") ||
      value.split("/").some(part => !part || part === "." || part === ".." ||
        /[\x00-\x1f<>"|?*]/.test(part) || /[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
    throw new Error("안전하지 않은 백업 상대 경로: " + value);
  return value;
}
async function directory(value) {
  const absolute = path.resolve(value);
  const stat = await lstat(absolute);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("실제 폴더만 사용할 수 있습니다.");
  return realpath(absolute);
}
async function hashFile(file) {
  const before = await lstat(file);
  if (!before.isFile() || before.isSymbolicLink()) throw new Error("일반 파일만 백업할 수 있습니다.");
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file)) { hash.update(chunk); size += chunk.length; }
  const after = await lstat(file);
  if (!after.isFile() || after.isSymbolicLink() || before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || size !== after.size)
    throw new Error("읽는 동안 파일이 바뀌었습니다.");
  return { size, sha256: hash.digest("hex") };
}
async function inventory(root) {
  const entries = [], seen = new Set();
  async function visit(relative) {
    for (const name of await readdir(path.join(root, relative))) {
      const rel = safeRelative(relative ? relative + "/" + name : name);
      const key = rel.toLowerCase();
      if (seen.has(key)) throw new Error("대소문자 경로 충돌: " + rel);
      seen.add(key);
      if (seen.size > 100000) throw new Error("백업 항목 수 한도를 초과했습니다.");
      const full = path.join(root, rel), stat = await lstat(full);
      if (stat.isSymbolicLink()) throw new Error("심볼릭 링크/정션은 백업하지 않습니다: " + rel);
      if (stat.isDirectory()) { entries.push({ path: rel, kind: "directory" }); await visit(rel); }
      else if (stat.isFile()) entries.push({ path: rel, kind: "file", ...await hashFile(full) });
      else throw new Error("지원하지 않는 파일 종류: " + rel);
    }
  }
  await visit("");
  return entries.sort(compare);
}
function validateManifest(raw) {
  if (!raw || raw.format !== "stella-folder-backup" || raw.version !== 1 ||
      !Array.isArray(raw.entries) || raw.entries.length > 100000)
    throw new Error("지원하지 않거나 손상된 백업 목록입니다.");
  const seen = new Map();
  const entries = raw.entries.map(entry => {
    const rel = safeRelative(entry?.path), key = rel.toLowerCase();
    if (seen.has(key)) throw new Error("백업 목록 경로 중복입니다.");
    if (entry.kind !== "directory" && entry.kind !== "file") throw new Error("잘못된 백업 항목입니다.");
    seen.set(key, entry.kind);
    if (entry.kind === "directory") return { path: rel, kind: "directory" };
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || !/^[a-f0-9]{64}$/.test(entry.sha256))
      throw new Error("잘못된 파일 검증값입니다.");
    return { path: rel, kind: "file", size: entry.size, sha256: entry.sha256 };
  });
  for (const entry of entries) {
    const parts = entry.path.split("/");
    while (parts.length > 1) {
      parts.pop();
      if (seen.get(parts.join("/").toLowerCase()) !== "directory") throw new Error("백업 부모 폴더 누락/충돌입니다.");
    }
  }
  return entries.sort(compare);
}
async function destination(source, requested) {
  const full = path.resolve(requested), parent = await directory(path.dirname(full));
  const target = path.join(parent, path.basename(full));
  if (inside(source, target) || inside(target, source)) throw new Error("원본과 대상 경로가 겹칩니다.");
  // mkdir without recursive is the exclusive reservation; even an existing empty folder is refused.
  await mkdir(target);
  return target;
}
async function copyEntries(source, target, entries) {
  for (const entry of entries) {
    const from = path.join(source, entry.path), to = path.join(target, entry.path);
    if (entry.kind === "directory") {
      const stat = await lstat(from);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("복사 중 폴더가 바뀌었습니다.");
      await mkdir(to);
    } else {
      const stat = await lstat(from);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("복사 중 파일이 바뀌었습니다.");
      await copyFile(from, to, constants.COPYFILE_EXCL);
      const actual = await hashFile(to);
      if (actual.size !== entry.size || actual.sha256 !== entry.sha256) throw new Error("복사 검증 실패: " + entry.path);
    }
  }
}
export async function createBackup(sourcePath, destinationPath) {
  const source = await directory(sourcePath), entries = await inventory(source);
  const target = await destination(source, destinationPath);
  try {
    const data = path.join(target, "data"); await mkdir(data);
    await copyEntries(source, data, entries);
    if (JSON.stringify(await inventory(source)) !== JSON.stringify(entries)) throw new Error("백업 중 원본이 변경되었습니다.");
    const manifest = { format: "stella-folder-backup", version: 1, entries };
    // Written last: a partial backup without this file cannot be restored.
    await writeFile(path.join(target, manifestName), JSON.stringify(manifest, null, 2), { flag: "wx" });
    await verifyBackup(target);
    return { folder: target, files: entries.filter(e => e.kind === "file").length };
  } catch (error) { throw new Error("백업 실패. 불완전한 대상은 자동 삭제하지 않았습니다: " + target + "\n" + error); }
}
export async function verifyBackup(backupPath) {
  const root = await directory(backupPath), manifestFile = path.join(root, manifestName);
  const stat = await lstat(manifestFile);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) throw new Error("잘못된 백업 목록 파일입니다.");
  const entries = validateManifest(JSON.parse(await readFile(manifestFile, "utf8")));
  const data = await directory(path.join(root, "data"));
  const actual = await inventory(data);
  if (JSON.stringify(actual) !== JSON.stringify(entries)) throw new Error("백업 파일 누락·추가·손상 또는 해시 불일치입니다.");
  return { root, data, entries };
}
export async function restoreBackup(backupPath, destinationPath) {
  const backup = await verifyBackup(backupPath);
  const target = await destination(backup.root, destinationPath);
  try {
    await copyEntries(backup.data, target, backup.entries);
    if (JSON.stringify(await inventory(target)) !== JSON.stringify(backup.entries)) throw new Error("복원 검증 실패입니다.");
    await verifyBackup(backup.root);
    return { folder: target, files: backup.entries.filter(e => e.kind === "file").length };
  } catch (error) { throw new Error("복원 실패. 불완전한 대상은 자동 삭제하지 않았습니다: " + target + "\n" + error); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, source, target, ...extra] = process.argv.slice(2);
  try {
    if (!source || extra.length || (command === "verify" ? !!target : !target))
      throw new Error("사용법: node scripts/session-backup.mjs create|restore <원본> <새 대상> 또는 verify <백업>");
    const result = command === "create" ? await createBackup(source, target)
      : command === "restore" ? await restoreBackup(source, target)
      : command === "verify" ? await verifyBackup(source) : (() => { throw new Error("알 수 없는 명령"); })();
    console.log(JSON.stringify({ ok: true, folder: result.folder ?? result.root, files: result.files ?? result.entries.length }));
  } catch (error) { console.error(String(error)); process.exitCode = 1; }
}

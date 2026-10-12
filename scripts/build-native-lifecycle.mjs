import { build } from "esbuild";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Preparation only: no vault writes, installation, or activation.
export const dir = await mkdtemp(path.join(os.tmpdir(), "stella-lifecycle-package-"));
await build({ entryPoints: ["tests/native-sdk-lifecycle-plugin.ts"], outfile: path.join(dir, "main.js"),
  bundle: true, platform: "node", format: "cjs", target: "es2022", external: ["obsidian"],
  footer: { js: "module.exports = module.exports.default;" } });
await writeFile(path.join(dir, "manifest.json"), JSON.stringify({
  id: "stella-stage20-lifecycle-probe", name: "Stella 20단계 수명 검증 전용", version: "0.0.1",
  minAppVersion: "1.5.7", description: "t 합성 세션 읽기 전용 확장 수명 검사", author: "Stella", isDesktopOnly: true,
}, null, 2));
console.log(JSON.stringify({ package: dir, installed: false }));

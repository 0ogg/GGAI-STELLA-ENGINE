import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.cwd();
const outDir = await mkdtemp(path.join(tmpdir(), "stella-harness-"));
const tscBin = path.join(root, "node_modules", "typescript", "bin", "tsc");
const architectureEntry = path.join(root, "tests", "architecture-rules.mjs");
const testNames = [
  "session-edit-command",
  "session-message-command",
  "bidirectional-convert-command",
  "translation-glossary-gate",
  "session-seed-command",
  "session-tree-command",
  "session-control-command",
  "session-metadata-command",
  "session-runtime",
  "session-runtime-lifecycle",
  "session-document-cache",
  "session-range-anchor",
  "session-paragraph-index",
  "session-addons",
  "session-addon-validity",
  "session-summary-contribution",
  "session-media-contributions",
  "session-media-planner",
  "session-presentation",
  "session-view-sdk",
  "session-dataset",
  "session-render-plan",
  "session-navigation",
  "session-generation",
  "session-generation-postprocess",
  "session-generation-transport",
  "session-work-coordinator",
  "session-generation-preparation",
  "session-generation-response",
  "session-generation-completion",
  "session-generation-execution",
  "session-generation-notice",
  "session-view-logic",
  "session-bar-layout",
  "novel-editor-model",
  "translate-key-scope",
  "translation-document",
  "translation-draft-command",
  "translation-command",
  "pending-reflections",
  "variables",
  "lorebook-template",
  "safe-html",
  "message-format",
  "repetition",
  "branch-map",
  "illustration-anchors",
  "image-char-prompts",
  "qr-illustration",
  "dashboard-content-safety",
  "card-instructions",
  "line-endings",
  "st-lorebook-compat",
  "extension-switches",
  "settings-pins",
  "legacy-names",
  "settings-target",
  "settings-panels-save",
  "settings-repaint",
  "remote-item-ids",
  "remote-list-items",
  "character-assets",
  "qr-jjangdol",
  "qr-compatibility",
  "qr-runtime",
  "qr-data",
  "trim-incomplete",
  "write-queue",
];
const testEntries = testNames.map((n) => path.join(root, "tests", `${n}.test.ts`));

try {
  execFileSync(process.execPath, [architectureEntry], { cwd: root, stdio: "inherit" });
  execFileSync(process.execPath, [path.join(root, "tests", "migration-controls.mjs")], { cwd: root, stdio: "inherit" });

  execFileSync(
    process.execPath,
    [
      tscBin,
      "--module",
      "CommonJS",
      "--target",
      "ES2020",
      "--moduleResolution",
      "node",
      "--skipLibCheck",
      "--strictNullChecks",
      "--esModuleInterop",
      "--rootDir",
      root,
      "--outDir",
      outDir,
      ...testEntries,
    ],
    { cwd: root, stdio: "inherit" }
  );

  // 컴파일 결과는 임시 폴더에 있어 프로젝트 node_modules 가 안 보인다 —
  // NODE_PATH 로 알려준다(marked 같은 실제 의존성을 쓰는 테스트용).
  const env = {
    ...process.env,
    NODE_PATH: path.join(root, "node_modules"),
  };
  for (const name of testNames) {
    execFileSync(process.execPath, [path.join(outDir, "tests", `${name}.test.js`)], {
      stdio: "inherit",
      env,
    });
  }
} finally {
  await rm(outDir, { recursive: true, force: true });
}

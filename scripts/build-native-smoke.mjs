import { build } from "esbuild";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Compile only: never installs a plugin, modifies a vault, or runs a native check.
const dir = await mkdtemp(path.join(os.tmpdir(), "stella-native-smoke-"));
const outfile = path.join(dir, "smoke.cjs");
await build({ entryPoints: ["tests/native-session-smoke.ts"], outfile, bundle: true,
  platform: "node", format: "cjs", target: "es2022", external: ["obsidian"] });
console.log(JSON.stringify({ bundle: outfile, report: path.join(dir, "report.json") }));

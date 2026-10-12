import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import path from "node:path";
import { dir } from "../scripts/build-native-lifecycle.mjs";

const window = new EventTarget();
class Plugin {
  cleanups = [];
  registerDomEvent(target, name, fn) { target.addEventListener(name, fn); this.cleanups.push(() => target.removeEventListener(name, fn)); }
  unload() { this.onunload(); this.cleanups.forEach(fn => fn()); }
}
const module = { exports: {} };
vm.runInNewContext(await readFile(path.join(dir, "main.js"), "utf8"), {
  module, exports: module.exports, window, console,
  require: name => { assert.equal(name, "obsidian"); return { Plugin }; },
});
const Probe = module.exports;
assert.equal(typeof Probe, "function", "Obsidian CommonJS entry point");
let routes = 0, connections = 0, closed = 0;
const engine = {
  sessionViewApiVersion: 1,
  async connectSessionView() {
    connections++; let disposed = false;
    return {
      snapshot: () => ({ session: { meta: { id: "b9491e68-fc96-4e26-bb9a-b0f53574dc7d" } } }),
      document: () => { if (disposed) throw Error("closed"); return {}; },
      dispose: () => { if (!disposed) closed++; disposed = true; },
    };
  },
  registerSessionPresentation() { routes++; let removed = false; return () => { if (!removed) routes--; removed = true; }; },
};
const app = { vault: { getName: () => "t" }, plugins: { plugins: { "ggai-stella-engine": engine } } };
const probe = new Probe(); probe.app = app;
await probe.onload(); assert.equal(routes, 1);
window.dispatchEvent(new Event("ggai-stella-engine-ready"));
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(connections, 2); assert.equal(closed, 1); assert.equal(routes, 1);
probe.unload(); assert.equal(closed, 2); assert.equal(routes, 0);
window.dispatchEvent(new Event("ggai-stella-engine-ready"));
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(connections, 2, "unload removes ready listener");
assert.equal(probe.report.errors.length, 0);
const blocked = new Probe(); blocked.app = { vault: { getName: () => "not-t" } };
await assert.rejects(blocked.onload(), /t 검증/);
console.log("Lifecycle package: export, vault guard, ready reconnect, disposal, route cleanup and listener teardown passed (mock host; not native installation)");

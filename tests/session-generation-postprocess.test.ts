import assert from "node:assert/strict";
import { postprocessGeneration, type GenerationPostprocessInput } from "../src/session/generation-postprocess";

const hasContent = (text: string) => text.trim().length > 0;
function fixture(overrides: Partial<GenerationPostprocessInput> = {}) {
  const commits: string[] = [];
  const regexInputs: string[] = [];
  const input: GenerationPostprocessInput = {
    text: "그는 문을 열었다. 복도에는 아무도", trimIncomplete: true, hasContent,
    isCurrent: () => true,
    applyRegex: async text => { regexInputs.push(text); return text.replace("문", "창"); },
    commit: text => { commits.push(text); },
    ...overrides,
  };
  return { input, commits, regexInputs };
}
async function main() {
  const normal = fixture();
  assert.deepEqual(await postprocessGeneration(normal.input), { ok: true, text: "그는 창을 열었다." });
  assert.deepEqual(normal.regexInputs, ["그는 문을 열었다."], "trim before raw regex");
  assert.deepEqual(normal.commits, ["그는 문을 열었다.", "그는 창을 열었다."]);

  const disabled = fixture({ trimIncomplete: false });
  await postprocessGeneration(disabled.input);
  assert.deepEqual(disabled.regexInputs, [disabled.input.text]);
  const unchanged = fixture({ text: "끝났다.\n\n", applyRegex: async text => text });
  assert.deepEqual(await postprocessGeneration(unchanged.input), { ok: true, text: "끝났다.\n\n" });
  assert.deepEqual(unchanged.commits, [], "unchanged text does not create a mutation");
  const blank = fixture({ text: " \n " });
  assert.deepEqual(await postprocessGeneration(blank.input), { ok: true, text: " \n " });
  assert.deepEqual(blank.regexInputs, []);
  assert.deepEqual(blank.commits, []);
  const emptyRegex = fixture({ applyRegex: async () => "" });
  assert.deepEqual(await postprocessGeneration(emptyRegex.input), { ok: true, text: "" });
  assert.equal(emptyRegex.commits[1], "", "regex may intentionally remove all output");

  const invisible = fixture({ text: "\u200b", hasContent: () => false });
  await postprocessGeneration(invisible.input);
  assert.deepEqual(invisible.regexInputs, [], "caller content policy remains authoritative");
  const stale = fixture({ isCurrent: () => false });
  assert.deepEqual(await postprocessGeneration(stale.input), { ok: false, reason: "stale-generation" });
  assert.deepEqual(stale.commits, []);
  assert.deepEqual(stale.regexInputs, []);

  // A session/job switch while regex work is pending rejects changed AND unchanged results.
  for (const regexResult of ["교체된 결과", "완결된 응답."]) {
    let current = true;
    let resolve!: (value: string) => void;
    const pending = new Promise<string>(r => { resolve = r; });
    const switched = fixture({ text: "완결된 응답.", isCurrent: () => current, applyRegex: () => pending });
    const running = postprocessGeneration(switched.input);
    current = false;
    resolve(regexResult);
    assert.deepEqual(await running, { ok: false, reason: "stale-generation" });
    assert.deepEqual(switched.commits, []);
  }

  const failure = new Error("regex failed");
  const failed = fixture({ applyRegex: async () => { throw failure; } });
  await assert.rejects(postprocessGeneration(failed.input), err => err === failure);
  assert.deepEqual(failed.commits, ["그는 문을 열었다."], "already accepted trim survives later failure");
  const rejected = fixture({ commit: () => { throw new Error("lost ownership"); } });
  await assert.rejects(postprocessGeneration(rejected.input), /lost ownership/);
  assert.deepEqual(rejected.regexInputs, [], "failed store mutation stops downstream work");

  // Independent calls have no shared state, including partial output after cancellation.
  const a = fixture({ text: "첫 결과." }), b = fixture({ text: "중단 전 결과." });
  const results = await Promise.all([postprocessGeneration(a.input), postprocessGeneration(b.input)]);
  assert.deepEqual(results, [{ ok: true, text: "첫 결과." }, { ok: true, text: "중단 전 결과." }]);
  console.log("session-generation-postprocess: order, policies, stale async output and failures passed");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

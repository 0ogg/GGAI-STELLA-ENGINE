import assert from "node:assert/strict";
import { accumulateGenerationResponse, type GenerationResponseBuffer } from "../src/session/generation-response";
import { anchorSkipStreaming } from "../src/util/continuation-anchor";

const usage = { inputTokens: 12, outputTokens: 7 };
const raw = { provider: "untouched" };
const done = (text: string) => ({ type: "done" as const, response: { text, usage, raw, stopReason: "stop" } });
const delta = (text: string) => ({ type: "text-delta" as const, delta: text });

const plain: GenerationResponseBuffer = { accumulatedText: "" };
accumulateGenerationResponse(plain, delta("안녕 "));
accumulateGenerationResponse(plain, delta("world🌙"));
assert.equal(plain.accumulatedText, "안녕 world🌙");
const final = accumulateGenerationResponse(plain, done("different full response"));
assert.equal(final.apply, false);
assert.equal(final.usage, usage);
assert.equal(plain.lastRaw, raw);
assert.equal(plain.accumulatedText, "안녕 world🌙");

for (const text of ["", " ", "한글\nEnglish", "🌙"]) {
  const buffer = { accumulatedText: "" };
  assert.equal(accumulateGenerationResponse(buffer, done(text)).apply, text.length > 0);
  assert.equal(buffer.accumulatedText, text);
  assert.equal(accumulateGenerationResponse(buffer, done("")).apply, false);
}
const pending: GenerationResponseBuffer = { accumulatedText: "" };
accumulateGenerationResponse(pending, delta(" "), {});
assert.equal(accumulateGenerationResponse(pending, done("replacement")).apply, false);

const transformed = { accumulatedText: "" };
const response = { ...done("Name: text"), type: "text-response" as const };
assert.equal(accumulateGenerationResponse(transformed, response, {
  transformTextResponse: text => text.slice(6),
}).usage, usage);
assert.equal(transformed.accumulatedText, "text");
accumulateGenerationResponse(transformed, response, { transformTextResponse: () => "" });
assert.equal(transformed.accumulatedText, "", "an intentional empty transform must remain empty");

// Every split matches the pre-refactor streaming policy, including a split surrogate pair.
for (const [anchor, text] of [
  ["He opened the door.", "He opened the door. Then he smiled.🌙"],
  ["천천히 문을", "천천히 문을 열었다."],
  ["彼は", "彼は静かに歩いた。"],
]) {
  for (let split = 0; split <= text.length; split++) {
    const buffer: GenerationResponseBuffer = { accumulatedText: "" };
    let expectedRaw = "";
    for (const chunk of [text.slice(0, split), text.slice(split)]) {
      expectedRaw += chunk;
      const skip = anchorSkipStreaming(expectedRaw, anchor, anchor);
      accumulateGenerationResponse(buffer, delta(chunk), { anchor, parentText: anchor });
      assert.equal(buffer.rawText, expectedRaw);
      assert.equal(buffer.accumulatedText, skip === null ? "" : expectedRaw.slice(skip));
    }
    assert.equal(accumulateGenerationResponse(buffer, done(text), { anchor }).apply, false);
  }
}
const anchorOnly: GenerationResponseBuffer = { accumulatedText: "" };
assert.equal(accumulateGenerationResponse(anchorOnly, done("Anchor continued"), { anchor: "Anchor" }).apply, true);
assert.equal(anchorOnly.rawText, "Anchor continued");
assert.equal(anchorOnly.accumulatedText, "", "final seam pass retains ownership of done-only anchor output");
assert.equal(accumulateGenerationResponse(anchorOnly, done("late duplicate"), { anchor: "Anchor" }).apply, false);

const independent = { accumulatedText: "" };
accumulateGenerationResponse(independent, delta("other"));
assert.equal(plain.accumulatedText, "안녕 world🌙");
console.log("session-generation-response: passed");

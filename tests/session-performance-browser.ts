import { NovelEditor } from "../src/views/novel-editor";

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const percentile = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)];
/** Measurements, not a claim of native Obsidian/mobile IME or end-to-end save latency. */
export async function measureSessionPerformance() {
  const host = document.createElement("div");
  host.style.cssText = "height:500px;width:min(640px,90vw);overflow:auto;position:relative;font:16px/1.75 sans-serif";
  document.body.append(host);
  const text = Array.from({ length: 30000 }, (_, i) => i + ": 한글 장편 본문. Long manuscript paragraph. 😀").join("\n");
  const start = performance.now();
  const editor = new NovelEditor(host, text, () => {});
  await frame(); await frame();
  const initialPaintMs = performance.now() - start;
  const inputs: number[] = [], scrolls: number[] = [];
  let maxMountedLines = host.querySelectorAll(".cm-line").length;
  for (let i = 0; i < 60; i++) {
    const at = 8 + i;
    const before = performance.now();
    editor.view.dispatch({ changes: { from: at, insert: "가" } });
    inputs.push(performance.now() - before);
    editor.accept();
  }
  for (const fraction of [0.1, 0.5, 0.9, 1, 0.25, 0]) {
    const before = performance.now();
    editor.scroll(Math.min(editor.length, Math.floor(editor.length * fraction)));
    await frame(); await frame();
    scrolls.push(performance.now() - before);
    maxMountedLines = Math.max(maxMountedLines, host.querySelectorAll(".cm-line").length);
  }
  if (maxMountedLines > 300 || editor.length !== text.length + 60)
    throw new Error("장편 성능 검증: 가상화 또는 문서 보존 실패");
  (window as any).sessionPerformance = {
    environment: { userAgent: navigator.userAgent, viewport: [innerWidth, innerHeight], devicePixelRatio },
    paragraphs: 30000, sourceUtf16: text.length, inputSamples: inputs.length,
    initialPaintMs, inputDispatchP50Ms: percentile(inputs, 0.5), inputDispatchP95Ms: percentile(inputs, 0.95),
    scrollTwoFramesP95Ms: percentile(scrolls, 0.95), maxMountedLines,
    jsHeap: (performance as any).memory ? {
      usedBytes: (performance as any).memory.usedJSHeapSize, totalBytes: (performance as any).memory.totalJSHeapSize,
      scope: "whole test page, not editor-only or process RSS",
    } : null,
  };
  editor.destroy(); host.remove();
}

// Offline synthetic image for manual asset tests; never reads or writes a vault.
import { deflateSync } from 'node:zlib';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const crc32 = bytes => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const payload = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(payload));
  return Buffer.concat([length, payload, crc]);
};
const width = 320, height = 160;
const header = Buffer.alloc(13);
header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
const pixels = Buffer.alloc((width * 3 + 1) * height);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const at = y * (width * 3 + 1) + 1 + x * 3;
  const color = x < width / 2 ? [114, 72, 220] : [28, 180, 150];
  const border = x < 8 || y < 8 || x >= width - 8 || y >= height - 8;
  for (let c = 0; c < 3; c++) pixels[at + c] = border ? 255 : color[c];
}
const dir = await mkdtemp(path.join(tmpdir(), 'stella-stage20-image-'));
const file = path.join(dir, 'stage20-test.png');
await writeFile(file, Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]), { flag: 'wx' });
console.log(file);

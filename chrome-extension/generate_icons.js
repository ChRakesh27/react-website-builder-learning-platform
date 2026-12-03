// Simple pure Node.js PNG generator using built-in zlib
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function crc32(buf) {
  let table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createPNG(width, height, pixelFn) {
  // RGBA buffer with filter byte per row
  const rowBytes = 1 + width * 4;
  const rawData = Buffer.alloc(height * rowBytes);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * rowBytes;
    rawData[rowOffset] = 0; // Filter: None
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y, width, height);
      const pixelOffset = rowOffset + 1 + x * 4;
      rawData[pixelOffset] = r;
      rawData[pixelOffset + 1] = g;
      rawData[pixelOffset + 2] = b;
      rawData[pixelOffset + 3] = a;
    }
  }

  const compressed = zlib.deflateSync(rawData);

  // PNG Signature
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type 6: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const makeChunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type);
    const body = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crcBuf]);
  };

  const ihdrChunk = makeChunk('IHDR', ihdr);
  const idatChunk = makeChunk('IDAT', compressed);
  const iendChunk = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

// Draw a modern tech icon: rounded indigo-to-violet gradient background with an AI bot & pulse clock symbol
function drawAppIcon(x, y, w, h) {
  const nx = (x / w) * 2 - 1;
  const ny = (y / h) * 2 - 1;
  const r = Math.sqrt(nx * nx + ny * ny);

  // Rounded rectangle mask (radius = 0.8)
  const cornerR = 0.35;
  const dx = Math.max(0, Math.abs(nx) - (1 - cornerR));
  const dy = Math.max(0, Math.abs(ny) - (1 - cornerR));
  const distOutside = Math.sqrt(dx * dx + dy * dy);
  if (distOutside > cornerR) {
    return [0, 0, 0, 0]; // transparent outside
  }

  // Smooth anti-aliased edge
  let alpha = 255;
  if (distOutside > cornerR - 0.05) {
    alpha = Math.round(255 * (cornerR - distOutside) / 0.05);
  }

  // Base background gradient: Indigo #4f46e5 to Violet #7c3aed to Cyan #06b6d4
  const t = (nx + ny + 2) / 4;
  let bgR = Math.round(79 * (1 - t) + 124 * t);
  let bgG = Math.round(70 * (1 - t) + 58 * t);
  let bgB = Math.round(229 * (1 - t) + 237 * t);

  // Center circle for clock/pulse symbol
  const centerDist = Math.sqrt(nx * nx + ny * ny);

  // Outer ring (clock body)
  const ringInner = 0.42;
  const ringOuter = 0.58;
  const inRing = (centerDist >= ringInner && centerDist <= ringOuter);

  // Clock hands: 12 o'clock (up) and 3 o'clock (right)
  const inMinuteHand = (nx > -0.07 && nx < 0.07 && ny < 0.05 && ny > -0.38);
  const inHourHand = (ny > -0.07 && ny < 0.07 && nx > -0.05 && nx < 0.28);
  const inCenterDot = centerDist < 0.12;

  // AI sparkles/dots in corners
  const sparkle1 = Math.hypot(nx - 0.45, ny + 0.45) < 0.09;
  const sparkle2 = Math.hypot(nx + 0.45, ny - 0.45) < 0.07;

  if (inRing || inMinuteHand || inHourHand || inCenterDot || sparkle1 || sparkle2) {
    return [255, 255, 255, alpha]; // crisp white symbol
  }

  // Subtle inner highlight
  if (centerDist < ringInner) {
    bgR = Math.min(255, bgR + 25);
    bgG = Math.min(255, bgG + 25);
    bgB = Math.min(255, bgB + 30);
  }

  return [bgR, bgG, bgB, alpha];
}

const sizes = [16, 48, 128];
const iconsDir = path.join(__dirname, 'icons');

sizes.forEach(size => {
  const png = createPNG(size, size, drawAppIcon);
  fs.writeFileSync(path.join(iconsDir, `icon${size}.png`), png);
  console.log(`Generated icon${size}.png (${size}x${size})`);
});


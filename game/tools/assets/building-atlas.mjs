import { deflateSync } from 'node:zlib';

const TILE = 64;
const WIDTH = 4 * TILE;
const HEIGHT = 2 * TILE;
const CELLS = ['wall', 'window', 'door', 'shop', 'roof', 'trim', 'loading', 'ribbon'];

/** glTF points the V axis down, like the PNG rows. Keep samples inside each cell. */
export function atlasUV(name, u, v) {
  const cell = CELLS.indexOf(name);
  const inset = 4;
  const span = TILE - 2 * inset;
  return [
    ((cell % 4) * TILE + inset + u * span) / WIDTH,
    (Math.floor(cell / 4) * TILE + inset + v * span) / HEIGHT,
  ];
}

function color(hex) {
  if (!/^#[\da-f]{6}$/i.test(hex)) throw new Error(`Invalid atlas color ${hex}`);
  return [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
}

const shade = (rgb, amount) => rgb.map((channel) => Math.max(0, Math.min(255, channel + amount)));

export function buildingAtlas(spec, random) {
  const stride = WIDTH * 3 + 1; // PNG filter byte before each RGB row
  const pixels = Buffer.alloc(stride * HEIGHT);
  const wall = color(spec.wall);
  const accent = color(spec.accent);
  const roof = color(spec.roof);
  const glass = [59, 91, 108];
  const frame = shade(accent, -35);
  const sill = shade(wall, 19);

  for (const [index, name] of CELLS.entries()) {
    function rect(x, y, w, h, rgb) {
      const ox = (index % 4) * TILE;
      const oy = Math.floor(index / 4) * TILE;
      for (let row = y; row < y + h; row++) {
        for (let col = x; col < x + w; col++) {
          pixels.set(rgb, (oy + row) * stride + (ox + col) * 3 + 1);
        }
      }
    }

    const base = name === 'roof' ? roof : name === 'trim' ? accent : wall;
    rect(0, 0, TILE, TILE, base);
    for (let n = 0; n < 260; n++) {
      rect(Math.floor(random() * TILE), Math.floor(random() * TILE), 1, 1, shade(base, n % 2 ? 7 : -7));
    }
    if (name === 'roof' || spec.finish === 'brick' || spec.finish === 'stone') {
      const rowHeight = spec.finish === 'brick' ? 8 : 16;
      const mortar = shade(base, -17);
      for (let y = 0; y < TILE; y += rowHeight) {
        rect(0, y, TILE, 1, mortar);
        for (let x = (y / rowHeight) % 2 ? 8 : 16; x < TILE; x += 16) {
          rect(x, y, 1, rowHeight, mortar);
        }
      }
    } else if (spec.finish === 'metal') {
      for (let x = 4; x < TILE; x += 7) rect(x, 0, 1, TILE, shade(base, -26));
    }

    function window(x, y, w, h, mullions) {
      rect(x - 2, y - 2, w + 4, h + 4, frame);
      rect(x, y, w, h, glass);
      rect(x, y, w, Math.floor(h / 3), shade(glass, 28));
      rect(x, y + h - 4, w, 4, shade(glass, -17));
      for (let n = 1; n < mullions; n++) rect(x + Math.floor((w * n) / mullions), y, 2, h, frame);
    }

    switch (name) {
      case 'window':
        window(15, 15, 34, 29, 2);
        rect(10, 47, 44, 3, sill);
        break;
      case 'ribbon':
        window(7, 12, 50, 38, 2);
        break;
      case 'door':
        rect(17, 15, 30, 49, frame);
        rect(20, 18, 24, 46, accent);
        window(24, 22, 16, 14, 2);
        rect(38, 45, 4, 2, sill);
        break;
      case 'shop':
        rect(5, 9, 54, 8, accent);
        window(8, 22, 48, 34, 3);
        rect(5, 58, 54, 6, frame);
        break;
      case 'loading':
        rect(7, 17, 50, 47, frame);
        rect(10, 20, 44, 44, accent);
        for (let y = 24; y < TILE; y += 4) rect(10, y, 44, 1, shade(accent, -27));
        break;
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // truecolor RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(name, bytes) {
  const type = Buffer.from(name);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  const typeAndBytes = Buffer.concat([type, bytes]);
  let crc = 0xffffffff;
  for (const byte of typeAndBytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(~crc >>> 0);
  return Buffer.concat([length, typeAndBytes, checksum]);
}

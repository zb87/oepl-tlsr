import crypto from 'node:crypto';
import type { Rotation } from '../../shared/types.js';

export const OEPL_G5_MAGIC_0 = 0x47; // 'G'
export const OEPL_G5_MAGIC_1 = 0x35; // '5'
export const OEPL_G5_FLAG_2BPP = 0x01;
export const OEPL_G5_FLAG_SELECTIVE_BWR = 0x02;
export const OEPL_G5_FLAG_SELECTIVE_FAST = 0x04;
export const OEPL_G5_MAX_WIDTH = 1024;
export const OEPL_DATATYPE_SELECTIVE_G5 = 0x32;
export const OEPL_CAP_SUPPORTS_SELECTIVE = 0x20;

function getPx(buf: Uint8Array, off: number, x: number): number {
  if (x < 0) return 0;
  return (buf[off + (x >> 3)] >> (7 - (x & 7))) & 1;
}

function nextChange(buf: Uint8Array, width: number, off: number, a0: number, curColor: number): number {
  let x = a0 + 1;
  const expect = curColor ? 0xff : 0x00;
  while (x < width) {
    if ((x & 7) === 0 && x + 8 <= width) {
      while (x + 8 <= width && buf[off + (x >> 3)] === expect) x += 8;
      if (x >= width) return width;
    }
    if (((buf[off + (x >> 3)] >> (7 - (x & 7))) & 1) !== curColor) return x;
    x++;
  }
  return width;
}

function nextRefChange(ref: Uint8Array, width: number, a0: number, curColor: number): number {
  let x = a0;
  if (getPx(ref, 0, a0) !== curColor) {
    x = nextChange(ref, width, 0, a0, curColor ^ 1);
    if (x >= width) return width;
  }
  return nextChange(ref, width, 0, x, curColor);
}

function setRunOnes(line: Uint8Array, start: number, end: number): void {
  if (start >= end) return;
  const b0 = start >> 3;
  const b1 = (end - 1) >> 3;
  const m0 = 0xff >> (start & 7);
  const m1 = (0xff << (7 - ((end - 1) & 7))) & 0xff;
  if (b0 === b1) {
    line[b0] |= m0 & m1;
  } else {
    line[b0] |= m0;
    for (let b = b0 + 1; b < b1; b++) line[b] = 0xff;
    line[b1] |= m1;
  }
}

/**
 * Encodes a single 1-bit MSB-first framebuffer plane using OEPL's 2D G5 compression.
 * Matches `oepl_g5.c` and `web_ui.html:encodeG5Plane`.
 */
export function encodeG5Plane(plane: Uint8Array, width: number, height: number): Uint8Array {
  if (width <= 0 || height <= 0 || width > OEPL_G5_MAX_WIDTH || (width & 7) !== 0) {
    throw new Error(`Invalid G5 dimensions: ${width}x${height}`);
  }
  const rowBytes = width >> 3;
  if (plane.length < rowBytes * height) {
    throw new Error(`Plane buffer too small: ${plane.length} < ${rowBytes * height}`);
  }

  const out: number[] = [];
  let bitBuf = 0;
  let bitCnt = 0;

  const putBits = (val: number, nbits: number) => {
    const mask = nbits >= 32 ? 0xffffffff : (1 << nbits) - 1;
    bitBuf = ((bitBuf << nbits) | (val & mask)) >>> 0;
    bitCnt += nbits;
    while (bitCnt >= 8) {
      bitCnt -= 8;
      out.push((bitBuf >>> bitCnt) & 0xff);
    }
  };

  const putRun = (run: number) => {
    if (run <= 15) putBits(run & 0x0f, 5);
    else if (run <= 271) putBits(0x200 | ((run - 16) & 0xff), 10);
    else putBits(0x3000 | ((run - 272) & 0xfff), 14);
  };

  const ref = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    let same = true;
    for (let b = 0; b < rowBytes; b++) {
      if (plane[rowOff + b] !== ref[b]) {
        same = false;
        break;
      }
    }
    if (same) {
      putBits(1, 1);
      continue;
    }

    putBits(0, 1);
    let a0 = -1;
    let c = 0;
    while (a0 < width) {
      const a1 = nextChange(plane, width, rowOff, a0, c);
      const b1 = nextRefChange(ref, width, a0, c);
      const b2 = b1 < width ? nextChange(ref, width, 0, b1, c ^ 1) : width;

      if (b2 < a1) {
        putBits(0x01, 4); // Pass: 0001
        a0 = b2;
        continue;
      }

      const d = a1 - b1;
      if (d >= -3 && d <= 3) {
        if (d === 0) putBits(0x01, 1);
        else if (d === 1) putBits(0x03, 3);
        else if (d === -1) putBits(0x02, 3);
        else if (d === 2) putBits(0x03, 6);
        else if (d === -2) putBits(0x02, 6);
        else if (d === 3) putBits(0x03, 7);
        else putBits(0x02, 7);
        a0 = a1;
        c ^= 1;
        continue;
      }

      putBits(0x01, 3); // Horizontal: 001 + run1 + run2
      const start = a0 < 0 ? 0 : a0;
      const run1 = a1 - start;
      const a2 = a1 < width ? nextChange(plane, width, rowOff, a1, c ^ 1) : width;
      const run2 = a2 - a1;
      putRun(run1);
      putRun(run2);
      a0 = a2;
    }
    ref.set(plane.subarray(rowOff, rowOff + rowBytes));
  }

  if (bitCnt > 0) putBits(0, 8 - bitCnt);
  return new Uint8Array(out);
}

/**
 * Decodes a compressed G5 plane back to 1-bit MSB-first framebuffer bytes.
 * Matches `oepl_g5.c` decoder for verification and diagnostics.
 */
export function decodeG5Plane(compressed: Uint8Array, width: number, height: number): Uint8Array {
  const rowBytes = width >> 3;
  const out = new Uint8Array(rowBytes * height);
  let pos = 0;
  let bitBuf = 0;
  let bitCnt = 0;

  const refill = (): void => {
    if (pos >= compressed.length) throw new Error('Unexpected end of G5 stream');
    bitBuf = (bitBuf << 8) | compressed[pos++];
    bitCnt += 8;
  };

  const readBit = (): number => {
    if (bitCnt === 0) refill();
    bitCnt--;
    return (bitBuf >>> bitCnt) & 1;
  };

  const readBits = (n: number): number => {
    while (bitCnt < n) refill();
    bitCnt -= n;
    const mask = (1 << n) - 1;
    return (bitBuf >>> bitCnt) & mask;
  };

  const readRun = (): number => {
    if (readBit() === 0) return readBits(4);
    if (readBit() === 0) return 16 + readBits(8);
    return 272 + readBits(12);
  };

  let ref = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    const cur = new Uint8Array(rowBytes);
    const sameFlag = readBit();
    if (sameFlag === 1) {
      cur.set(ref);
      out.set(cur, y * rowBytes);
      ref = cur;
      continue;
    }

    let a0 = -1;
    let c = 0;
    while (a0 < width) {
      const start = a0 < 0 ? 0 : a0;
      if (readBit() === 1) {
        const b1 = nextRefChange(ref, width, a0, c);
        if (c === 1) setRunOnes(cur, start, b1);
        a0 = b1;
        c ^= 1;
        continue;
      }
      if (readBit() === 1) {
        const sign = readBit();
        const b1 = nextRefChange(ref, width, a0, c);
        const a1 = b1 + (sign ? 1 : -1);
        if (c === 1) setRunOnes(cur, start, a1);
        a0 = a1;
        c ^= 1;
        continue;
      }
      if (readBit() === 1) {
        const run1 = readRun();
        const run2 = readRun();
        const a1 = start + run1;
        const a2 = a1 + run2;
        if (c === 1) setRunOnes(cur, start, a1);
        else setRunOnes(cur, a1, a2);
        a0 = a2;
        continue;
      }
      if (readBit() === 1) {
        const b1 = nextRefChange(ref, width, a0, c);
        const b2 = b1 < width ? nextChange(ref, width, 0, b1, c ^ 1) : width;
        if (c === 1) setRunOnes(cur, start, b2);
        a0 = b2;
        continue;
      }
      let delta: number;
      if (readBit() === 1) {
        delta = readBit() ? 2 : -2;
      } else {
        if (readBit() !== 1) throw new Error('Invalid G5 code');
        delta = readBit() ? 3 : -3;
      }
      const b1 = nextRefChange(ref, width, a0, c);
      const a1 = b1 + delta;
      if (c === 1) setRunOnes(cur, start, a1);
      a0 = a1;
      c ^= 1;
    }
    out.set(cur, y * rowBytes);
    ref = cur;
  }

  return out;
}

export interface G5ContainerResult {
  payload: Uint8Array;
  datatype: number; // 0x31 = G5, 0x21 = RAW 2bpp, 0x20 = RAW 1bpp
  formatLabel: string;
  rawBytes: number;
}

export function packPlanesWithOptionalG5(
  p0: Uint8Array,
  p1: Uint8Array | null,
  bufw: number,
  bufh: number,
  allowG5: boolean
): G5ContainerResult {
  const planeBytes = (bufw * bufh + 7) >> 3;
  const writeTwoPlanes = p1 !== null;
  const rawBytes = writeTwoPlanes ? planeBytes * 2 : planeBytes;

  if (allowG5 && bufw > 0 && bufh > 0 && bufw <= OEPL_G5_MAX_WIDTH && (bufw & 7) === 0 && (bufw >> 3) * bufh === planeBytes) {
    const c0 = encodeG5Plane(p0, bufw, bufh);
    const c1 = writeTwoPlanes && p1 ? encodeG5Plane(p1, bufw, bufh) : new Uint8Array(0);
    const g5Total = 16 + c0.length + c1.length;
    if (g5Total < rawBytes) {
      const g5 = new Uint8Array(g5Total);
      const dv = new DataView(g5.buffer);
      g5[0] = OEPL_G5_MAGIC_0;
      g5[1] = OEPL_G5_MAGIC_1;
      g5[2] = writeTwoPlanes ? OEPL_G5_FLAG_2BPP : 0;
      g5[3] = 0;
      dv.setUint16(4, bufw, true);
      dv.setUint16(6, bufh, true);
      dv.setUint32(8, c0.length, true);
      dv.setUint32(12, writeTwoPlanes ? c1.length : 0, true);
      g5.set(c0, 16);
      if (writeTwoPlanes) g5.set(c1, 16 + c0.length);
      return {
        payload: g5,
        datatype: 0x31,
        formatLabel: 'G5',
        rawBytes,
      };
    }
  }

  const raw = new Uint8Array(rawBytes);
  raw.set(p0, 0);
  if (writeTwoPlanes && p1) raw.set(p1, planeBytes);
  return {
    payload: raw,
    datatype: writeTwoPlanes ? 0x21 : 0x20,
    formatLabel: writeTwoPlanes ? 'RAW 2bpp' : 'RAW 1bpp',
    rawBytes,
  };
}

export interface SelectiveTileRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SelectiveG5Result {
  payload: Uint8Array;
  payloadHash: string;
  datatype: number; // 0x32
  flags: number;
  mode: 'bwr' | 'bw' | 'bw-fast';
  formatLabel: 'SelG5-BWR' | 'SelG5-BW' | 'SelG5-BW-Fast';
  payloadBytes: number;
  rawBytes: number;
  dirtyPixels: number;
  dirtyRatio: number;
  hasNewRed: boolean;
  hasOldRed: boolean;
}

function classifyEpdRgb(r: number, g: number, b: number): 0 | 1 | 2 {
  if (r - g > 50 && r - b > 50) return 2; // Red
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  return l < 128 ? 1 : 0; // Black : White
}

/**
 * Computes a full-frame 2-bit masked selective G5 payload comparing `prevRgba` vs `nextRgba`.
 * Wire encoding matches `shared/oepl_g5.h`:
 *   (0,0) = HOLD (0 V), (1,0) = WHITE, (0,1) = BLACK, (1,1) = RED.
 */
export function encodeSelectiveG5(params: {
  prevRgba: Uint8Array;
  nextRgba: Uint8Array;
  width: number;
  height: number;
  bufRot: number;
  rotate: Rotation;
  invert?: boolean;
  tileRects?: SelectiveTileRect[];
  dilateRadius?: number;
}): SelectiveG5Result {
  const { prevRgba, nextRgba, width, height, bufRot, rotate, invert = false, tileRects } = params;
  const radius = Math.max(0, Math.min(8, params.dilateRadius ?? 2));
  const totalPx = width * height;
  if (prevRgba.length < totalPx * 4 || nextRgba.length < totalPx * 4) {
    throw new Error(`Selective G5 RGBA buffer size mismatch for ${width}x${height}`);
  }

  const prevCode = new Uint8Array(totalPx);
  const nextCode = new Uint8Array(totalPx);
  const rawDirty = new Uint8Array(totalPx);
  let rawDirtyCount = 0;

  for (let i = 0; i < totalPx; i++) {
    const o = i * 4;
    const pc = classifyEpdRgb(prevRgba[o], prevRgba[o + 1], prevRgba[o + 2]);
    const nc = classifyEpdRgb(nextRgba[o], nextRgba[o + 1], nextRgba[o + 2]);
    prevCode[i] = pc;
    nextCode[i] = nc;
    if (pc !== nc) {
      rawDirty[i] = 1;
      rawDirtyCount++;
    }
  }

  const dirty = new Uint8Array(totalPx);
  if (rawDirtyCount > 0) {
    if (radius === 0) {
      dirty.set(rawDirty);
    } else {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (!rawDirty[y * width + x]) continue;
          let minX = 0;
          let minY = 0;
          let maxX = width - 1;
          let maxY = height - 1;
          if (tileRects && tileRects.length > 0) {
            for (const r of tileRects) {
              if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
                minX = Math.max(0, r.x);
                minY = Math.max(0, r.y);
                maxX = Math.min(width - 1, r.x + r.width - 1);
                maxY = Math.min(height - 1, r.y + r.height - 1);
                break;
              }
            }
          }
          const x0 = Math.max(minX, x - radius);
          const x1 = Math.min(maxX, x + radius);
          const y0 = Math.max(minY, y - radius);
          const y1 = Math.min(maxY, y + radius);
          for (let dy = y0; dy <= y1; dy++) {
            const rowOff = dy * width;
            for (let dx = x0; dx <= x1; dx++) {
              dirty[rowOff + dx] = 1;
            }
          }
        }
      }
    }
  }

  const rot = (((rotate % 4) + 4) % 4) as Rotation;
  const rb = Number(bufRot || 0);
  const effRot = rb % 2 ? (rot + 3 + (rb - 1)) % 4 : (rot + rb) % 4;
  const bufw = effRot % 2 ? height : width;
  const bufh = effRot % 2 ? width : height;
  const planeBytes = (bufw * bufh + 7) >> 3;
  const p0 = new Uint8Array(planeBytes);
  const p1 = new Uint8Array(planeBytes);

  let dirtyPixels = 0;
  let hasNewRed = false;
  let hasOldRed = false;

  for (let sy = 0; sy < height; sy++) {
    for (let sx = 0; sx < width; sx++) {
      const idx = sy * width + sx;
      if (!dirty[idx]) continue;
      dirtyPixels++;
      const pc = prevCode[idx];
      let nc = nextCode[idx];
      if (pc === 2) hasOldRed = true;
      if (nc === 2) hasNewRed = true;
      if (invert && nc < 2) nc = (1 - nc) as 0 | 1;

      let dx = sx;
      let dy = sy;
      if (effRot === 1) {
        dx = bufw - 1 - sy;
        dy = sx;
      } else if (effRot === 2) {
        dx = bufw - 1 - sx;
        dy = bufh - 1 - sy;
      } else if (effRot === 3) {
        dx = sy;
        dy = bufh - 1 - sx;
      }
      const bitPos = dy * bufw + dx;
      const byteIdx = bitPos >> 3;
      const mask = 1 << (7 - (bitPos & 7));
      // (0,0)=HOLD, (1,0)=WHITE, (0,1)=BLACK, (1,1)=RED
      if (nc === 0 || nc === 2) p0[byteIdx] |= mask;
      if (nc === 1 || nc === 2) p1[byteIdx] |= mask;
    }
  }

  let mode: 'bwr' | 'bw' | 'bw-fast';
  let flags = OEPL_G5_FLAG_2BPP;
  let formatLabel: 'SelG5-BWR' | 'SelG5-BW' | 'SelG5-BW-Fast';
  if (hasNewRed) {
    mode = 'bwr';
    flags |= OEPL_G5_FLAG_SELECTIVE_BWR;
    formatLabel = 'SelG5-BWR';
  } else if (hasOldRed) {
    mode = 'bw';
    formatLabel = 'SelG5-BW';
  } else {
    mode = 'bw-fast';
    flags |= OEPL_G5_FLAG_SELECTIVE_FAST;
    formatLabel = 'SelG5-BW-Fast';
  }

  const c0 = encodeG5Plane(p0, bufw, bufh);
  const c1 = encodeG5Plane(p1, bufw, bufh);
  const payload = new Uint8Array(16 + c0.length + c1.length);
  const dv = new DataView(payload.buffer);
  payload[0] = OEPL_G5_MAGIC_0;
  payload[1] = OEPL_G5_MAGIC_1;
  payload[2] = flags;
  payload[3] = 0;
  dv.setUint16(4, bufw, true);
  dv.setUint16(6, bufh, true);
  dv.setUint32(8, c0.length, true);
  dv.setUint32(12, c1.length, true);
  payload.set(c0, 16);
  payload.set(c1, 16 + c0.length);

  const payloadHash = crypto.createHash('md5').update(payload).digest('hex');
  return {
    payload,
    payloadHash,
    datatype: OEPL_DATATYPE_SELECTIVE_G5,
    flags,
    mode,
    formatLabel,
    payloadBytes: payload.length,
    rawBytes: planeBytes * 2,
    dirtyPixels,
    dirtyRatio: dirtyPixels / Math.max(1, totalPx),
    hasNewRed,
    hasOldRed,
  };
}

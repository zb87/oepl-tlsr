export const OEPL_G5_MAGIC_0 = 0x47; // 'G'
export const OEPL_G5_MAGIC_1 = 0x35; // '5'
export const OEPL_G5_FLAG_2BPP = 0x01;
export const OEPL_G5_MAX_WIDTH = 1024;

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

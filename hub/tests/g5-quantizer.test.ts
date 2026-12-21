import { describe, expect, it } from 'vitest';
import { decodeG5Plane, encodeG5Plane, packPlanesWithOptionalG5 } from '../server/oepl/g5.js';
import { quantizeAndEncode } from '../server/oepl/quantizer.js';

describe('OEPL G5 & Quantizer', () => {
  it('round-trips 1-bit planes through encodeG5Plane and decodeG5Plane', () => {
    const width = 400;
    const height = 300;
    const rowBytes = width >> 3;
    const plane = new Uint8Array(rowBytes * height);

    // Draw deterministic stripes, checkerboard, and solid blocks
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bit =
          (y >= 20 && y < 40 && x >= 10 && x < 390) ||
          (y >= 80 && y < 120 && ((x + y) & 1) === 0) ||
          (x % 37 === 0 && y > 130)
            ? 1
            : 0;
        if (bit) {
          const idx = y * rowBytes + (x >> 3);
          plane[idx] |= 1 << (7 - (x & 7));
        }
      }
    }

    const compressed = encodeG5Plane(plane, width, height);
    expect(compressed.length).toBeLessThan(plane.length);
    const decoded = decodeG5Plane(compressed, width, height);
    expect(Buffer.from(decoded).equals(Buffer.from(plane))).toBe(true);
  });

  it('quantizes BWR and BW planes accurately with rotation math for 2.66" (bufRot=1)', () => {
    // 2.66" panel: physical 296x152, bufRot=1 -> bufw=152, bufh=296 when rotate=0
    const w = 296;
    const h = 152;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 255;
      rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = 255;
    }
    // Red pixel at (0, 0) and Black pixel at (10, 5)
    rgba[0] = 255;
    rgba[1] = 0;
    rgba[2] = 0;
    const blkOff = (5 * w + 10) * 4;
    rgba[blkOff] = 0;
    rgba[blkOff + 1] = 0;
    rgba[blkOff + 2] = 0;

    const resBwr = quantizeAndEncode(rgba, {
      width: w,
      height: h,
      bufRot: 1,
      bpp: 2,
      hwColor: 'BWR',
      rotate: 0,
      dither: 0,
      invert: false,
      allowG5: true,
      forceBw: false,
    });
    expect(resBwr.bufWidth).toBe(152);
    expect(resBwr.bufHeight).toBe(296);
    expect(resBwr.hasColor).toBe(true);
    expect(resBwr.datatype).toBe(0x31); // G5
    expect(resBwr.payload[0]).toBe(0x47);
    expect(resBwr.payload[1]).toBe(0x35);
    expect(resBwr.payload[2]).toBe(0x01); // 2 planes

    const dv = new DataView(resBwr.payload.buffer, resBwr.payload.byteOffset, resBwr.payload.byteLength);
    expect(dv.getUint16(4, true)).toBe(152);
    expect(dv.getUint16(6, true)).toBe(296);
    const c0Len = dv.getUint32(8, true);
    const c1Len = dv.getUint32(12, true);
    const dec0 = decodeG5Plane(resBwr.payload.subarray(16, 16 + c0Len), 152, 296);
    const dec1 = decodeG5Plane(resBwr.payload.subarray(16 + c0Len, 16 + c0Len + c1Len), 152, 296);

    // For effRot = (0 + 3) % 4 = 3: dx = sy, dy = bufh - 1 - sx
    // Red pixel (0,0) -> dx=0, dy=295
    const redByte = 295 * (152 >> 3) + (0 >> 3);
    expect((dec1[redByte] >> 7) & 1).toBe(1);
    expect((dec0[redByte] >> 7) & 1).toBe(0);

    // Force BW emits 1bpp G5 (flags=0, no red plane)
    const resBw = quantizeAndEncode(rgba, {
      width: w,
      height: h,
      bufRot: 1,
      bpp: 2,
      hwColor: 'BWR',
      rotate: 0,
      dither: 0,
      invert: false,
      allowG5: true,
      forceBw: true,
    });
    expect(resBw.hasColor).toBe(false);
    expect(resBw.payload[2]).toBe(0x00);
  });

  it('falls back to RAW when allowG5 is false', () => {
    const p0 = new Uint8Array((80 * 40) >> 3);
    const res = packPlanesWithOptionalG5(p0, null, 80, 40, false);
    expect(res.datatype).toBe(0x20);
    expect(res.formatLabel).toBe('RAW 1bpp');
  });
});

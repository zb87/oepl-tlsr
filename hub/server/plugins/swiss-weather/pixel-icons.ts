import type { ColorVariant } from '../../../shared/types.js';

export type PixelIconSize = 16 | 24 | 32;

export type WeatherArchetype =
  | 'sun'
  | 'moon'
  | 'few_clouds_day'
  | 'few_clouds_night'
  | 'partly_cloudy_day'
  | 'partly_cloudy_night'
  | 'mostly_cloudy_day'
  | 'mostly_cloudy_night'
  | 'cloudy'
  | 'fog'
  | 'fog_sun'
  | 'fog_moon'
  | 'rain_light'
  | 'rain_mod'
  | 'rain_heavy'
  | 'rain_sun'
  | 'rain_moon'
  | 'snow_light'
  | 'snow_heavy'
  | 'snow_sun'
  | 'snow_moon'
  | 'sleet'
  | 'sleet_sun'
  | 'sleet_moon'
  | 'storm'
  | 'storm_sun'
  | 'storm_moon';

export function mapMeteoSwissIconToArchetype(iconId: number): WeatherArchetype {
  switch (iconId) {
    case 1: return 'sun';
    case 101: return 'moon';
    case 2: return 'few_clouds_day';
    case 102: return 'few_clouds_night';
    case 3: return 'partly_cloudy_day';
    case 103: return 'partly_cloudy_night';
    case 4: return 'mostly_cloudy_day';
    case 104: return 'mostly_cloudy_night';
    case 5:
    case 35:
    case 105:
    case 135: return 'cloudy';
    case 26:
    case 27: return 'fog_sun';
    case 126:
    case 127: return 'fog_moon';
    case 28:
    case 128: return 'fog';
    case 14:
    case 114: return 'rain_light';
    case 17:
    case 117: return 'rain_mod';
    case 20:
    case 120: return 'rain_heavy';
    case 6:
    case 9:
    case 29:
    case 32:
    case 33: return 'rain_sun';
    case 106:
    case 109:
    case 129:
    case 132:
    case 133: return 'rain_moon';
    case 16:
    case 116: return 'snow_light';
    case 19:
    case 22:
    case 119:
    case 122: return 'snow_heavy';
    case 8:
    case 11:
    case 30:
    case 34: return 'snow_sun';
    case 108:
    case 111:
    case 130:
    case 134: return 'snow_moon';
    case 15:
    case 18:
    case 21:
    case 115:
    case 118:
    case 121: return 'sleet';
    case 7:
    case 10:
    case 31: return 'sleet_sun';
    case 107:
    case 110:
    case 131: return 'sleet_moon';
    case 12:
    case 13: return 'storm_sun';
    case 112:
    case 113: return 'storm_moon';
    case 23:
    case 24:
    case 25:
    case 123:
    case 124:
    case 125: return 'storm';
    default:
      return iconId >= 100 ? 'cloudy' : 'partly_cloudy_day';
  }
}

type Pix = '.' | 'W' | 'K' | 'R';

class PixelGrid {
  public readonly buf: Pix[];

  constructor(public readonly size: number) {
    this.buf = new Array<Pix>(size * size).fill('.');
  }

  set(x: number, y: number, c: Pix): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= this.size || iy >= this.size) return;
    this.buf[iy * this.size + ix] = c;
  }

  get(x: number, y: number): Pix {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return '.';
    return this.buf[y * this.size + x];
  }

  fillCircle(cx: number, cy: number, r: number, c: Pix): void {
    const r2 = r * r + 0.35;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) {
          this.set(x, y, c);
        }
      }
    }
  }

  fillRect(x: number, y: number, w: number, h: number, c: Pix): void {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        this.set(x + dx, y + dy, c);
      }
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, c: Pix, thick = 1): void {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1) * 2;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = Math.round(x0 + (x1 - x0) * t);
      const y = Math.round(y0 + (y1 - y0) * t);
      if (thick <= 1) {
        this.set(x, y, c);
      } else {
        this.set(x, y, c);
        this.set(x + 1, y, c);
        this.set(x, y + 1, c);
      }
    }
  }

  /**
   * Draws an outlined crisp cloud: paints union of discs in 'K' first,
   * then carves interior discs in 'W' (1px smaller on 16px, 2px smaller on 24/32px).
   */
  drawCloud(
    circles: Array<{ cx: number; cy: number; r: number }>,
    baseRect: { x: number; y: number; w: number; h: number },
    outlinePx: number
  ): void {
    for (const d of circles) this.fillCircle(d.cx, d.cy, d.r, 'K');
    this.fillRect(baseRect.x, baseRect.y, baseRect.w, baseRect.h, 'K');

    for (const d of circles) this.fillCircle(d.cx, d.cy, Math.max(1, d.r - outlinePx), 'W');
    this.fillRect(
      baseRect.x + outlinePx,
      baseRect.y + outlinePx - 1,
      Math.max(1, baseRect.w - outlinePx * 2),
      Math.max(1, baseRect.h - outlinePx * 2 + 1),
      'W'
    );
  }
}

function drawSun(g: PixelGrid, cx: number, cy: number, r: number, rayStart: number, rayEnd: number): void {
  g.fillCircle(cx, cy, r, 'R');
  const cardStart = Math.round(rayStart);
  const cardEnd = Math.round(rayEnd);
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    for (let k = cardStart; k <= cardEnd; k++) {
      g.set(cx + dx * k, cy + dy * k, 'R');
    }
  }

  // Integer diagonal steps keep all 8 rays strictly 1px wide and 4-way mirror symmetric.
  const diagStart = Math.max(Math.ceil(r * 0.7071) + 1, Math.round(rayStart * 0.7071));
  const diagEnd = Math.max(diagStart, Math.round(rayEnd * 0.7071));
  for (const [dx, dy] of [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ]) {
    for (let k = diagStart; k <= diagEnd; k++) {
      g.set(cx + dx * k, cy + dy * k, 'R');
    }
  }
}

function drawCrescentMoon(g: PixelGrid, cx: number, cy: number, r: number): void {
  const r2 = r * r + 0.3;
  const cutCx = cx + Math.max(2, Math.round(r * 0.55));
  const cutCy = cy - Math.max(1, Math.round(r * 0.25));
  const cutR2 = (r * 0.86) * (r * 0.86);
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      const inOuter = (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2;
      const inCut = (x - cutCx) * (x - cutCx) + (y - cutCy) * (y - cutCy) <= cutR2;
      if (inOuter && !inCut) {
        g.set(x, y, 'K');
      }
    }
  }
}

function drawDrop(g: PixelGrid, x: number, y: number, scale: 1 | 2): void {
  if (scale === 1) {
    g.set(x, y, 'K');
    g.set(x, y + 1, 'K');
    g.set(x - 1, y + 1, 'K');
    g.set(x - 1, y + 2, 'K');
    g.set(x, y + 2, 'K');
  } else {
    g.set(x, y, 'K');
    g.fillRect(x - 1, y + 1, 2, 2, 'K');
    g.fillRect(x - 1, y + 3, 2, 1, 'K');
  }
}

function drawSnowflake(g: PixelGrid, cx: number, cy: number, radius: 2 | 3): void {
  if (radius === 2) {
    // Crisp 5x5 star
    g.set(cx, cy - 2, 'K');
    g.set(cx, cy - 1, 'K');
    g.set(cx, cy, 'K');
    g.set(cx, cy + 1, 'K');
    g.set(cx, cy + 2, 'K');
    g.set(cx - 2, cy, 'K');
    g.set(cx - 1, cy, 'K');
    g.set(cx + 1, cy, 'K');
    g.set(cx + 2, cy, 'K');
    g.set(cx - 1, cy - 1, 'K');
    g.set(cx + 1, cy - 1, 'K');
    g.set(cx - 1, cy + 1, 'K');
    g.set(cx + 1, cy + 1, 'K');
  } else {
    // Crisp 7x7 star
    for (let d = -3; d <= 3; d++) {
      g.set(cx + d, cy, 'K');
      g.set(cx, cy + d, 'K');
    }
    for (const d of [-2, -1, 1, 2]) {
      g.set(cx + d, cy + d, 'K');
      g.set(cx + d, cy - d, 'K');
    }
  }
}

function drawBolt(g: PixelGrid, topX: number, topY: number, sz: PixelIconSize): void {
  if (sz === 16) {
    const pts: Array<[number, number]> = [
      [topX, topY],
      [topX - 1, topY + 1],
      [topX - 2, topY + 2],
      [topX - 1, topY + 2],
      [topX, topY + 2],
      [topX - 1, topY + 3],
      [topX - 2, topY + 4],
    ];
    for (const [px, py] of pts) {
      g.set(px - 1, py, 'W');
      g.set(px + 1, py, 'W');
    }
    for (const [px, py] of pts) g.set(px, py, 'R');
  } else if (sz === 24) {
    const rows: Array<[number, number, number]> = [
      [0, 0, 2],
      [1, -1, 2],
      [2, -2, 2],
      [3, -2, 3],
      [4, 0, 2],
      [5, -1, 2],
      [6, -2, 1],
    ];
    for (const [dy, dx, w] of rows) g.fillRect(topX + dx - 1, topY + dy, w + 2, 1, 'W');
    for (const [dy, dx, w] of rows) g.fillRect(topX + dx, topY + dy, w, 1, 'R');
  } else {
    const rows: Array<[number, number, number]> = [
      [0, 0, 3],
      [1, -1, 3],
      [2, -2, 3],
      [3, -3, 3],
      [4, -3, 5],
      [5, 0, 3],
      [6, -1, 3],
      [7, -2, 2],
      [8, -3, 2],
    ];
    for (const [dy, dx, w] of rows) g.fillRect(topX + dx - 1, topY + dy, w + 2, 1, 'W');
    for (const [dy, dx, w] of rows) g.fillRect(topX + dx, topY + dy, w, 1, 'R');
  }
}

function drawStandardCloud(g: PixelGrid, sz: PixelIconSize, shiftedDown: boolean): void {
  if (sz === 16) {
    const dy = shiftedDown ? 1 : 0;
    g.drawCloud(
      [
        { cx: 5, cy: 7 + dy, r: 3 },
        { cx: 9, cy: 6 + dy, r: 3.5 },
        { cx: 12, cy: 8 + dy, r: 2.5 },
      ],
      { x: 4, y: 7 + dy, w: 9, h: 4 },
      1
    );
  } else if (sz === 24) {
    const dy = shiftedDown ? 1 : 0;
    g.drawCloud(
      [
        { cx: 7, cy: 11 + dy, r: 4.5 },
        { cx: 13, cy: 9 + dy, r: 5.5 },
        { cx: 18, cy: 12 + dy, r: 4 },
      ],
      { x: 6, y: 11 + dy, w: 13, h: 5 },
      2
    );
  } else {
    const dy = shiftedDown ? 2 : 0;
    g.drawCloud(
      [
        { cx: 9, cy: 14 + dy, r: 6 },
        { cx: 17, cy: 12 + dy, r: 7.5 },
        { cx: 24, cy: 15 + dy, r: 5.5 },
      ],
      { x: 8, y: 15 + dy, w: 17, h: 6 },
      2
    );
  }
}

function drawFogLines(g: PixelGrid, sz: PixelIconSize, startY: number, count: number): void {
  if (sz === 16) {
    for (let i = 0; i < count; i++) {
      const y = startY + i * 2;
      const inset = i % 2;
      g.fillRect(2 + inset, y, 12 - inset * 2, 1, 'K');
    }
  } else if (sz === 24) {
    for (let i = 0; i < count; i++) {
      const y = startY + i * 3;
      const inset = i % 2 ? 2 : 0;
      g.fillRect(3 + inset, y, 18 - inset * 2, 2, 'K');
    }
  } else {
    for (let i = 0; i < count; i++) {
      const y = startY + i * 4;
      const inset = i % 2 ? 3 : 0;
      g.fillRect(4 + inset, y, 24 - inset * 2, 2, 'K');
    }
  }
}

function buildPixelGrid(archetype: WeatherArchetype, sz: PixelIconSize): PixelGrid {
  const g = new PixelGrid(sz);

  const drawTopSun = (small = false) => {
    if (sz === 16) drawSun(g, 5, 5, 2.3, 4, 5);
    else if (sz === 24) drawSun(g, small ? 7 : 8, small ? 7 : 8, small ? 3.2 : 3.8, small ? 5 : 6, small ? 7 : 8);
    else drawSun(g, small ? 9 : 10, small ? 9 : 10, small ? 4.3 : 5.2, small ? 7 : 8, small ? 9 : 11);
  };

  const drawTopMoon = () => {
    if (sz === 16) drawCrescentMoon(g, 6, 5, 4);
    else if (sz === 24) drawCrescentMoon(g, 8, 7, 5.5);
    else drawCrescentMoon(g, 11, 10, 7.5);
  };

  const drawPrecipRain = (drops: 1 | 2 | 3) => {
    if (sz === 16) {
      const xs = drops === 1 ? [8] : drops === 2 ? [6, 10] : [5, 8, 11];
      for (const x of xs) drawDrop(g, x, 13, 1);
    } else if (sz === 24) {
      const xs = drops === 1 ? [12] : drops === 2 ? [9, 15] : [7, 12, 17];
      for (const x of xs) drawDrop(g, x, 19, 2);
    } else {
      const xs = drops === 1 ? [16] : drops === 2 ? [12, 20] : [10, 16, 22];
      for (const x of xs) drawDrop(g, x, 25, 2);
    }
  };

  const drawPrecipSnow = (count: 1 | 2) => {
    if (sz === 16) {
      const xs = count === 1 ? [8] : [5, 11];
      for (const x of xs) drawSnowflake(g, x, 13, 2);
    } else if (sz === 24) {
      const xs = count === 1 ? [12] : [8, 16];
      for (const x of xs) drawSnowflake(g, x, 20, 2);
    } else {
      const xs = count === 1 ? [16] : [11, 21];
      for (const x of xs) drawSnowflake(g, x, 26, 3);
    }
  };

  const drawPrecipSleet = () => {
    if (sz === 16) {
      drawDrop(g, 5, 12, 1);
      drawSnowflake(g, 11, 13, 2);
    } else if (sz === 24) {
      drawDrop(g, 8, 18, 2);
      drawSnowflake(g, 16, 20, 2);
    } else {
      drawDrop(g, 11, 24, 2);
      drawSnowflake(g, 21, 26, 3);
    }
  };

  switch (archetype) {
    case 'sun':
      if (sz === 16) drawSun(g, 8, 8, 3.6, 5, 7);
      else if (sz === 24) drawSun(g, 12, 12, 5.2, 7, 11);
      else drawSun(g, 16, 16, 7.2, 10, 14);
      break;

    case 'moon':
      if (sz === 16) drawCrescentMoon(g, 8, 8, 5.5);
      else if (sz === 24) drawCrescentMoon(g, 12, 12, 8.2);
      else drawCrescentMoon(g, 16, 16, 11.2);
      break;

    case 'few_clouds_day':
      if (sz === 16) {
        drawSun(g, 7, 7, 3, 5, 6);
        g.drawCloud(
          [
            { cx: 9, cy: 11, r: 2.3 },
            { cx: 12, cy: 11, r: 2 },
          ],
          { x: 8, y: 11, w: 5, h: 3 },
          1
        );
      } else if (sz === 24) {
        drawSun(g, 10, 10, 4.5, 7, 9);
        g.drawCloud(
          [
            { cx: 13, cy: 16, r: 3.2 },
            { cx: 17, cy: 15, r: 3.5 },
            { cx: 20, cy: 17, r: 2.5 },
          ],
          { x: 12, y: 16, w: 9, h: 4 },
          1
        );
      } else {
        drawSun(g, 13, 13, 6.2, 9, 12);
        g.drawCloud(
          [
            { cx: 17, cy: 21, r: 4.5 },
            { cx: 22, cy: 20, r: 5 },
            { cx: 26, cy: 22, r: 3.8 },
          ],
          { x: 16, y: 21, w: 11, h: 5 },
          2
        );
      }
      break;

    case 'few_clouds_night':
      if (sz === 16) {
        drawCrescentMoon(g, 7, 7, 4.5);
        g.drawCloud(
          [
            { cx: 9, cy: 11, r: 2.3 },
            { cx: 12, cy: 11, r: 2 },
          ],
          { x: 8, y: 11, w: 5, h: 3 },
          1
        );
      } else if (sz === 24) {
        drawCrescentMoon(g, 10, 10, 6.5);
        g.drawCloud(
          [
            { cx: 13, cy: 16, r: 3.2 },
            { cx: 17, cy: 15, r: 3.5 },
            { cx: 20, cy: 17, r: 2.5 },
          ],
          { x: 12, y: 16, w: 9, h: 4 },
          1
        );
      } else {
        drawCrescentMoon(g, 13, 13, 9);
        g.drawCloud(
          [
            { cx: 17, cy: 21, r: 4.5 },
            { cx: 22, cy: 20, r: 5 },
            { cx: 26, cy: 22, r: 3.8 },
          ],
          { x: 16, y: 21, w: 11, h: 5 },
          2
        );
      }
      break;

    case 'partly_cloudy_day':
    case 'mostly_cloudy_day':
      drawTopSun(archetype === 'mostly_cloudy_day');
      drawStandardCloud(g, sz, true);
      break;

    case 'partly_cloudy_night':
    case 'mostly_cloudy_night':
      drawTopMoon();
      drawStandardCloud(g, sz, true);
      break;

    case 'cloudy':
      // Back subtle cloud peek + foreground cloud
      if (sz === 24) {
        g.drawCloud(
          [
            { cx: 11, cy: 8, r: 3.2 },
            { cx: 16, cy: 7, r: 4 },
          ],
          { x: 10, y: 8, w: 7, h: 4 },
          2
        );
      } else if (sz === 32) {
        g.drawCloud(
          [
            { cx: 14, cy: 10, r: 4.5 },
            { cx: 21, cy: 9, r: 5.5 },
          ],
          { x: 13, y: 10, w: 9, h: 5 },
          2
        );
      }
      drawStandardCloud(g, sz, true);
      break;

    case 'fog':
      if (sz === 16) drawFogLines(g, 16, 4, 5);
      else if (sz === 24) drawFogLines(g, 24, 5, 5);
      else drawFogLines(g, 32, 7, 5);
      break;

    case 'fog_sun':
      drawTopSun(true);
      if (sz === 16) drawFogLines(g, 16, 8, 3);
      else if (sz === 24) drawFogLines(g, 24, 12, 3);
      else drawFogLines(g, 32, 16, 4);
      break;

    case 'fog_moon':
      drawTopMoon();
      if (sz === 16) drawFogLines(g, 16, 8, 3);
      else if (sz === 24) drawFogLines(g, 24, 12, 3);
      else drawFogLines(g, 32, 16, 4);
      break;

    case 'rain_light':
      drawStandardCloud(g, sz, false);
      drawPrecipRain(1);
      break;
    case 'rain_mod':
      drawStandardCloud(g, sz, false);
      drawPrecipRain(2);
      break;
    case 'rain_heavy':
      drawStandardCloud(g, sz, false);
      drawPrecipRain(3);
      break;
    case 'rain_sun':
      drawTopSun(true);
      drawStandardCloud(g, sz, false);
      drawPrecipRain(2);
      break;
    case 'rain_moon':
      drawTopMoon();
      drawStandardCloud(g, sz, false);
      drawPrecipRain(2);
      break;

    case 'snow_light':
      drawStandardCloud(g, sz, false);
      drawPrecipSnow(1);
      break;
    case 'snow_heavy':
      drawStandardCloud(g, sz, false);
      drawPrecipSnow(2);
      break;
    case 'snow_sun':
      drawTopSun(true);
      drawStandardCloud(g, sz, false);
      drawPrecipSnow(1);
      break;
    case 'snow_moon':
      drawTopMoon();
      drawStandardCloud(g, sz, false);
      drawPrecipSnow(1);
      break;

    case 'sleet':
      drawStandardCloud(g, sz, false);
      drawPrecipSleet();
      break;
    case 'sleet_sun':
      drawTopSun(true);
      drawStandardCloud(g, sz, false);
      drawPrecipSleet();
      break;
    case 'sleet_moon':
      drawTopMoon();
      drawStandardCloud(g, sz, false);
      drawPrecipSleet();
      break;

    case 'storm':
      drawStandardCloud(g, sz, false);
      drawBolt(g, Math.round(sz * 0.5), sz === 16 ? 10 : sz === 24 ? 14 : 19, sz);
      if (sz >= 24) {
        drawDrop(g, Math.round(sz * 0.28), sz === 24 ? 17 : 23, 2);
        drawDrop(g, Math.round(sz * 0.72), sz === 24 ? 17 : 23, 2);
      }
      break;

    case 'storm_sun':
      drawTopSun(true);
      drawStandardCloud(g, sz, false);
      drawBolt(g, Math.round(sz * 0.5), sz === 16 ? 10 : sz === 24 ? 14 : 19, sz);
      break;

    case 'storm_moon':
      drawTopMoon();
      drawStandardCloud(g, sz, false);
      drawBolt(g, Math.round(sz * 0.5), sz === 16 ? 10 : sz === 24 ? 14 : 19, sz);
      break;
  }

  return g;
}

const gridCache = new Map<string, PixelGrid>();

function getCachedGrid(archetype: WeatherArchetype, size: PixelIconSize): PixelGrid {
  const key = `${archetype}:${size}`;
  let g = gridCache.get(key);
  if (!g) {
    g = buildPixelGrid(archetype, size);
    gridCache.set(key, g);
  }
  return g;
}

/**
 * Renders a crisp pixel-grid SVG icon using integer `<rect>` runs at exact fixed size (16, 24, or 32).
 */
export function renderPixelWeatherIcon(
  iconId: number,
  x: number,
  y: number,
  size: PixelIconSize,
  colorMode: ColorVariant
): string {
  const archetype = mapMeteoSwissIconToArchetype(iconId);
  const g = getCachedGrid(archetype, size);
  const rx = Math.round(x);
  const ry = Math.round(y);
  const redFill = colorMode === 'bwr' ? '#FF0000' : '#000000';

  const rects: string[] = [];
  for (let py = 0; py < size; py++) {
    let px = 0;
    while (px < size) {
      const ch = g.get(px, py);
      if (ch === '.') {
        px++;
        continue;
      }
      let run = 1;
      while (px + run < size && g.get(px + run, py) === ch) run++;
      const fill = ch === 'R' ? redFill : ch === 'W' ? '#FFFFFF' : '#000000';
      rects.push(`<rect x="${px}" y="${py}" width="${run}" height="1" fill="${fill}"/>`);
      px += run;
    }
  }

  return `<g transform="translate(${rx},${ry})" shape-rendering="crispEdges">${rects.join('')}</g>`;
}

export const ALL_WEATHER_ARCHETYPES: Array<{ archetype: WeatherArchetype; sampleIconId: number }> = [
  { archetype: 'sun', sampleIconId: 1 },
  { archetype: 'moon', sampleIconId: 101 },
  { archetype: 'few_clouds_day', sampleIconId: 2 },
  { archetype: 'few_clouds_night', sampleIconId: 102 },
  { archetype: 'partly_cloudy_day', sampleIconId: 3 },
  { archetype: 'partly_cloudy_night', sampleIconId: 103 },
  { archetype: 'mostly_cloudy_day', sampleIconId: 4 },
  { archetype: 'mostly_cloudy_night', sampleIconId: 104 },
  { archetype: 'cloudy', sampleIconId: 5 },
  { archetype: 'fog', sampleIconId: 28 },
  { archetype: 'fog_sun', sampleIconId: 27 },
  { archetype: 'fog_moon', sampleIconId: 127 },
  { archetype: 'rain_light', sampleIconId: 14 },
  { archetype: 'rain_mod', sampleIconId: 17 },
  { archetype: 'rain_heavy', sampleIconId: 20 },
  { archetype: 'rain_sun', sampleIconId: 6 },
  { archetype: 'rain_moon', sampleIconId: 106 },
  { archetype: 'snow_light', sampleIconId: 16 },
  { archetype: 'snow_heavy', sampleIconId: 19 },
  { archetype: 'snow_sun', sampleIconId: 8 },
  { archetype: 'snow_moon', sampleIconId: 108 },
  { archetype: 'sleet', sampleIconId: 15 },
  { archetype: 'sleet_sun', sampleIconId: 7 },
  { archetype: 'sleet_moon', sampleIconId: 107 },
  { archetype: 'storm', sampleIconId: 23 },
  { archetype: 'storm_sun', sampleIconId: 12 },
  { archetype: 'storm_moon', sampleIconId: 112 },
];

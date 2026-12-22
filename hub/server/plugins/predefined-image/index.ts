import crypto from 'node:crypto';
import type { DitherMode, ImageBgColor, ImageFitMode } from '../../../shared/types.js';
import { DATA_DIR } from '../../config.js';
import { readUploadedImageFromDataDir } from '../../storage/uploadStore.js';
import {
  HERO_FONT_STACK,
  PIXEL_FONT_12,
  escapeXml,
  pixelText,
  resolveAccentHex,
  resolveBackgroundHex,
  resolveInkHex,
  truncatePixelText,
  type EpaperPlugin,
} from '../sdk.js';

export const PREDEFINED_IMAGE_PLUGIN_ID = 'predefined-image';

export interface PredefinedImageConfig extends Record<string, unknown> {
  imageId?: string;
  imageMimeType?: string;
  imageFileName?: string;
  fitMode: ImageFitMode;
  background: ImageBgColor;
  dither: string;
}

export type PredefinedImageData =
  | { mode: 'dynamic' }
  | { mode: 'sample' };

function normalizeFitMode(val: unknown): ImageFitMode {
  return val === 'cover' || val === 'stretch' ? val : 'contain';
}

function normalizeBgColor(val: unknown): ImageBgColor {
  return val === 'black' ? 'black' : 'white';
}

function resolveRecommendedDither(cfg: Partial<PredefinedImageConfig>): DitherMode {
  if (cfg.dither === '0') return 0;
  if (cfg.dither === '2') return 2;
  return 1;
}

function renderSampleDndSvg(width: number, height: number, colorMode: 'bw' | 'bwr', bg: 'white' | 'black' | 'red'): string {
  const accent = resolveAccentHex(bg, colorMode);
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const pad = Math.min(20, Math.max(4, Math.round(Math.min(width, height) * 0.05)));
  const innerW = Math.max(8, width - pad * 2);
  const headerH = Math.max(18, Math.min(72, Math.round(height * 0.25)));
  const titleSize = Math.max(12, Math.min(44, Math.round(Math.min(width * 0.1, height * 0.16))));
  const subSize: 10 | 12 | 16 = width >= 480 ? 16 : width >= 220 ? 12 : 10;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${PIXEL_FONT_12}">
    <rect width="${width}" height="${height}" fill="${bgHex}"/>
    <rect x="${pad}" y="${pad}" width="${innerW}" height="${Math.max(8, height - pad * 2)}" fill="none" stroke="${ink}" stroke-width="2" shape-rendering="crispEdges"/>
    <rect x="${pad}" y="${pad}" width="${innerW}" height="${headerH}" fill="${accent}" shape-rendering="crispEdges"/>
    <text x="${Math.round(width / 2)}" y="${Math.round(pad + headerH * 0.68)}" text-anchor="middle" font-family="${HERO_FONT_STACK}" font-size="${Math.max(10, Math.round(headerH * 0.48))}" font-weight="700" fill="#FFFFFF">INTERRUPTION</text>
    <text x="${Math.round(width / 2)}" y="${Math.round(height * 0.60)}" text-anchor="middle" font-family="${HERO_FONT_STACK}" font-size="${titleSize}" font-weight="700" fill="${ink}">DO NOT DISTURB</text>
    ${height >= 100 ? pixelText({
      x: Math.round(width / 2),
      y: Math.round(height * 0.80),
      size: subSize,
      text: escapeXml(truncatePixelText('Pre-defined Image Sample', innerW - 12, subSize)),
      fill: accent,
      anchor: 'middle',
    }) : ''}
  </svg>`;
}

function renderPlaceholderSvg(width: number, height: number, colorMode: 'bw' | 'bwr', bg: 'white' | 'black' | 'red'): string {
  const accent = resolveAccentHex(bg, colorMode);
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const pad = Math.min(14, Math.max(4, Math.round(Math.min(width, height) * 0.05)));
  const titleSize = Math.max(11, Math.min(26, Math.round(width * 0.07)));
  const subSize: 10 | 12 = width >= 220 ? 12 : 10;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${PIXEL_FONT_12}">
    <rect width="${width}" height="${height}" fill="${bgHex}"/>
    <rect x="${pad}" y="${pad}" width="${Math.max(4, width - pad * 2)}" height="${Math.max(4, height - pad * 2)}" fill="none" stroke="${accent}" stroke-width="2" stroke-dasharray="6 4" shape-rendering="crispEdges"/>
    <text x="${Math.round(width / 2)}" y="${Math.round(height * 0.48)}" text-anchor="middle" font-family="${HERO_FONT_STACK}" font-size="${titleSize}" font-weight="700" fill="${ink}">No Image</text>
    ${height >= 70 ? pixelText({
      x: Math.round(width / 2),
      y: Math.round(height * 0.68),
      size: subSize,
      text: escapeXml(truncatePixelText('Upload PNG/JPEG/SVG', Math.max(20, width - pad * 2 - 8), subSize)),
      fill: accent,
      anchor: 'middle',
    }) : ''}
  </svg>`;
}

const predefinedImagePlugin: EpaperPlugin<Record<string, unknown>, PredefinedImageData> = {
  id: PREDEFINED_IMAGE_PLUGIN_ID,
  name: 'Pre-defined Image',
  version: '2.0.0',
  description: 'Displays an uploaded static image (PNG, JPEG, GIF, SVG) with configurable fit and dithering.',
  globalConfigSchema: [],
  dataConfigSchema: [],
  allowCustomMocks: false,
  mockScenarios: [
    {
      id: 'dnd-sample',
      label: 'Do Not Disturb (Sample)',
      getData() {
        return {
          data: { mode: 'sample' },
          contentHash: 'dnd-sample-v1',
          summary: 'Do Not Disturb (Sample)',
        };
      },
    },
  ],

  async fetchData() {
    return {
      data: { mode: 'dynamic' },
      contentHash: 'static-image-source',
      summary: 'Image tile',
    };
  },

  tiles: [
    {
      id: 'image',
      name: 'Image',
      description: 'Renders an uploaded image fitted into the tile bounds.',
      recommendedDither: 1,
      defaultMinWidth: 48,
      defaultMinHeight: 48,
      configSchema: [
        {
          key: 'imageId',
          label: 'Uploaded Image',
          type: 'image',
          default: '',
          help: 'Upload PNG, JPEG, GIF, or SVG image to display in this tile.',
        },
        {
          key: 'fitMode',
          label: 'Image Fit Mode',
          type: 'select',
          default: 'contain',
          options: [
            { value: 'contain', label: 'Contain (Fit Inside)' },
            { value: 'cover', label: 'Cover (Fill & Crop)' },
            { value: 'stretch', label: 'Stretch (Exact Dimensions)' },
          ],
        },
        {
          key: 'background',
          label: 'Letterbox Background',
          type: 'select',
          default: 'white',
          options: [
            { value: 'white', label: 'White Paper' },
            { value: 'black', label: 'Black Ink' },
          ],
        },
        {
          key: 'dither',
          label: 'Dithering Algorithm',
          type: 'select',
          default: '1',
          options: [
            { value: '1', label: 'Floyd-Steinberg Error Diffusion (Photos)' },
            { value: '0', label: 'Nearest Color (Pixel Art / Logos)' },
            { value: '2', label: 'Ordered Pattern Dither' },
            { value: 'inherit', label: "Inherit Display's Setting" },
          ],
        },
      ],
      computeContentHash(data, config) {
        if (data?.mode === 'sample') return 'dnd-sample-v1';
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              imageId: String(config.imageId ?? '').trim().toLowerCase(),
              fitMode: normalizeFitMode(config.fitMode),
              background: normalizeBgColor(config.background),
              dither: String(config.dither ?? '1'),
            })
          )
          .digest('hex')
          .slice(0, 20);
      },
      render(data, rect, config, ctx) {
        const { width: W, height: H, colorMode } = rect;
        const recommendedDither =
          config.dither === 'inherit' ? undefined : resolveRecommendedDither(config);

        if (data?.mode === 'sample') {
          return {
            kind: 'svg',
            svg: renderSampleDndSvg(W, H, colorMode, rect.background),
            recommendedDither: 0,
          };
        }

        const imageId = typeof config.imageId === 'string' ? config.imageId.trim().toLowerCase() : '';
        if (!imageId) {
          return {
            kind: 'svg',
            svg: renderPlaceholderSvg(W, H, colorMode, rect.background),
            recommendedDither: 0,
          };
        }

        const stored = readUploadedImageFromDataDir(ctx.dataDir ?? DATA_DIR, imageId);
        if (!stored) {
          throw new Error(`Uploaded source image not found: ${imageId}`);
        }

        const fitMode = normalizeFitMode(config.fitMode);
        const par = fitMode === 'cover' ? 'xMidYMid slice' : fitMode === 'stretch' ? 'none' : 'xMidYMid meet';
        const bgHex = normalizeBgColor(config.background) === 'black' ? '#000000' : '#FFFFFF';
        const b64 = Buffer.from(stored.buffer).toString('base64');
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${bgHex}"/><image href="data:${stored.mimeType};base64,${b64}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="${par}"/></svg>`;

        return {
          kind: 'svg',
          svg,
          recommendedDither,
        };
      },
    },
  ],
};

export default predefinedImagePlugin;

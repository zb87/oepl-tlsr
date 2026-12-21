import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ColorVariant } from '../../../shared/types.js';
import { PROJECT_ROOT } from '../../config.js';
import { renderPixelWeatherIcon, type PixelIconSize } from './pixel-icons.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveRawIconsDir(): string {
  const local = path.join(__dirname, 'raw-icons');
  if (fs.existsSync(local)) return local;
  return path.join(PROJECT_ROOT, 'server', 'plugins', 'swiss-weather', 'raw-icons');
}

const RAW_ICONS_DIR = resolveRawIconsDir();

interface ParsedIcon {
  viewBox: string;
  body: string;
}

const iconCache = new Map<number, ParsedIcon>();

function classifyStopColor(stopColor: string): 'dark_cloud' | 'light_cloud' {
  const hex = stopColor.trim().toUpperCase();
  if (hex === '#888' || hex === '#888888' || hex === '#BEBEBE') {
    return 'dark_cloud';
  }
  return 'light_cloud';
}

function parseRawSvg(svgText: string): ParsedIcon {
  const vbMatch = svgText.match(/viewBox=["']([^"']+)["']/i);
  const viewBox = vbMatch ? vbMatch[1] : '0 0 40 40';

  // Extract gradient id -> cloud darkness mapping before stripping gradients
  const gradMap = new Map<string, 'dark_cloud' | 'light_cloud'>();
  for (const gm of svgText.matchAll(/<linearGradient\b[^>]*\bid=["']([^"']+)["'][^>]*>([\s\S]*?)<\/linearGradient>/gi)) {
    const id = gm[1];
    const inner = gm[2];
    const stopMatch = inner.match(/stop-color=["']([^"']+)["']/i);
    gradMap.set(id, stopMatch ? classifyStopColor(stopMatch[1]) : 'light_cloud');
  }

  // Extract inner elements between <svg ...> and </svg>
  const innerMatch = svgText.match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/i);
  let body = innerMatch ? innerMatch[1] : svgText;

  // Strip gradients and embedded PNG shadow images
  body = body.replace(/<linearGradient\b[\s\S]*?<\/linearGradient>/gi, '');
  body = body.replace(/<image\b[^>]*\/?>/gi, '');

  // Strip translucent overlay paths (e.g. opacity=".2" / opacity=".4" duplicate sun paths)
  body = body.replace(/<path\b[^>]*\bopacity=["'][^"']+["'][^>]*\/?>/gi, '');

  // Normalize each <path .../> with clean semantic data-role tags for fast BW/BWR styling
  body = body.replace(/<path\b([^>]*?)\/?>/gi, (_full, attrs: string) => {
    const fillMatch = attrs.match(/\bfill=["']([^"']+)["']/i);
    const fill = fillMatch ? fillMatch[1] : '#000000';
    const isFog = /\bfill-rule=["']evenodd["']/i.test(attrs) || /^#EBEBEB$/i.test(fill);

    let role = 'other';
    if (fill.startsWith('url(#')) {
      const gradId = fill.slice(5, -1);
      if (isFog || /^M1 (?:7|25)c-/.test((attrs.match(/\bd=["']([^"']+)["']/)?.[1] ?? '')) || /16\.924/.test(attrs)) {
        role = 'fog';
      } else {
        role = gradMap.get(gradId) ?? 'light_cloud';
      }
    } else if (/^#(FFC600|FFE958|FFF57A)$/i.test(fill)) {
      role = fill.toUpperCase() === '#FFE958' && /M19\.064/.test(attrs) ? 'moon' : 'sun_or_bolt';
    } else if (/^#(9CDEFF|7AC4E9|68B9D8)$/i.test(fill)) {
      role = 'rain';
    } else if (/^#(D3E6EB|B5CDD2|93B9BA)$/i.test(fill)) {
      role = 'snow';
    } else if (isFog) {
      role = 'fog';
    }

    // Keep only geometry attribute `d="..."` (and optional fill-rule)
    const dMatch = attrs.match(/\bd=["']([^"']+)["']/i);
    if (!dMatch) return '';
    const frMatch = attrs.match(/\bfill-rule=["']([^"']+)["']/i);
    const fr = frMatch ? ` fill-rule="${frMatch[1]}"` : '';
    return `<path data-role="${role}"${fr} d="${dMatch[1]}"/>`;
  });

  return { viewBox, body };
}

function loadIcon(iconId: number): ParsedIcon {
  const cached = iconCache.get(iconId);
  if (cached) return cached;

  const file = path.join(RAW_ICONS_DIR, `${iconId}.svg`);
  const fallback = path.join(RAW_ICONS_DIR, '1.svg');
  const target = fs.existsSync(file) ? file : fallback;

  if (!fs.existsSync(target)) {
    const empty = { viewBox: '0 0 40 40', body: '' };
    iconCache.set(iconId, empty);
    return empty;
  }

  const parsed = parseRawSvg(fs.readFileSync(target, 'utf8'));
  iconCache.set(iconId, parsed);
  return parsed;
}

/**
 * Renders a MeteoSwiss icon at pixel-crisp bitmaps for optimized sizes (16, 24, 32)
 * or bold remapped MeteoSwiss vector SVGs for all other sizes (including 48, 64, and custom px sizes).
 */
export function renderWeatherIcon(
  iconId: number,
  x: number,
  y: number,
  size: number,
  colorMode: ColorVariant,
  strokeScale = 1
): string {
  const rounded = Math.round(size);
  if (rounded === 16 || rounded === 24 || rounded === 32) {
    return renderPixelWeatherIcon(iconId, Math.round(x), Math.round(y), rounded, colorMode);
  }

  const parsed = loadIcon(iconId);
  const effScale = Math.max(strokeScale, size <= 50 ? 1.1 : 1);
  const cloudStroke = Math.max(1.8, 1.75 * effScale).toFixed(2);
  const darkCloudStroke = Math.max(1.95, 1.95 * effScale).toFixed(2);
  const snowStroke = (0.65 * effScale).toFixed(2);
  const accent = colorMode === 'bwr' ? '#FF0000' : '#000000';

  const styledBody = parsed.body.replace(/<path data-role="([^"]+)"([^>]*)\/>/g, (_m, role: string, rest: string) => {
    switch (role) {
      case 'sun_or_bolt':
        return `<path fill="${accent}" stroke="#000000" stroke-width="${(0.35 * effScale).toFixed(2)}"${rest}/>`;
      case 'moon':
        return `<path fill="#000000"${rest}/>`;
      case 'dark_cloud':
        return `<path fill="#FFFFFF" stroke="#000000" stroke-width="${darkCloudStroke}" stroke-linejoin="round"${rest}/>`;
      case 'light_cloud':
        return `<path fill="#FFFFFF" stroke="#000000" stroke-width="${cloudStroke}" stroke-linejoin="round"${rest}/>`;
      case 'rain':
        return `<path fill="#000000"${rest}/>`;
      case 'snow':
        return `<path fill="#000000" stroke="#000000" stroke-width="${snowStroke}" stroke-linejoin="round"${rest}/>`;
      case 'fog':
        return `<path fill="#000000" stroke="#FFFFFF" stroke-width="${size <= 48 ? '0.4' : '0.2'}"${rest}/>`;
      default:
        return `<path fill="#000000"${rest}/>`;
    }
  });

  // Pad viewBox slightly (-2 units) so cloud strokes never clip against the icon bounding box
  const parts = parsed.viewBox.split(/\s+/).map(Number);
  const vb =
    parts.length === 4 && parts.every(Number.isFinite)
      ? `${parts[0] - 2} ${parts[1] - 2} ${parts[2] + 4} ${parts[3] + 4}`
      : parsed.viewBox;

  return `<svg x="${Math.round(x)}" y="${Math.round(y)}" width="${Math.round(size)}" height="${Math.round(size)}" viewBox="${vb}">${styledBody}</svg>`;
}

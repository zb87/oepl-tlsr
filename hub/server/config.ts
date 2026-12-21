import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Resolve project root consistently in both `tsx server/index.ts` and `node dist/server/index.js`
export const PROJECT_ROOT = path.resolve(
  __dirname,
  path.basename(path.resolve(__dirname, '..')) === 'dist' ? '../..' : '..'
);

export const PORT = Number(process.env.PORT || 18640);
export const HOST = process.env.HOST || '0.0.0.0';
export const DEFAULT_TIMEZONE = process.env.TZ || 'Europe/Zurich';
export const DATA_DIR = path.resolve(PROJECT_ROOT, process.env.DATA_DIR || './data');
export const DEFAULT_OEPL_AP_URL = (process.env.OEPL_AP_URL || 'http://oepl-ap.local').replace(/\/+$/, '');
export const DEFAULT_AP_UI_URL = (process.env.AP_UI_URL || '').replace(/\/+$/, '');
export const DEFAULT_OEPL_APS_JSON = process.env.OEPL_APS || '';
export const DEFAULT_OJP_API_URL = (
  process.env.OJP_API_URL || 'https://api.opentransportdata.swiss/ojp20'
).replace(/\/+$/, '');
export const DEFAULT_OPEN_TRANSPORT_API_KEY = (process.env.OPEN_TRANSPORT_API_KEY || '').trim();
export const DEFAULT_HA_URL = (process.env.HA_URL || '').trim().replace(/\/+$/, '');
export const DEFAULT_HA_TOKEN = (process.env.HA_TOKEN || '').trim();
export const EXTERNAL_PLUGINS_DIR = process.env.PLUGINS_DIR ? path.resolve(process.env.PLUGINS_DIR) : null;
export const FONTS_DIR = path.join(PROJECT_ROOT, 'assets', 'fonts');
export const CLIENT_DIST_DIR = path.join(PROJECT_ROOT, 'dist', 'client');

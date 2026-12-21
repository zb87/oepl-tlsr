const fs = require('node:fs');
const path = require('node:path');

function loadDotEnv(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!key) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

const fileEnv = loadDotEnv(path.join(__dirname, '.env'));
const env = { ...fileEnv, ...process.env };

module.exports = {
  apps: [
    {
      name: 'epaper-hub',
      cwd: __dirname,
      script: 'dist/server/index.js',
      env: {
        ...fileEnv,
        NODE_ENV: 'production',
        PORT: env.PORT || '18640',
        HOST: env.HOST || '0.0.0.0',
        TZ: env.TZ || 'Europe/Zurich',
        DATA_DIR: env.DATA_DIR || path.join(__dirname, 'data'),
        OEPL_AP_URL: env.OEPL_AP_URL || 'http://oepl-ap.local',
        AP_UI_URL: env.AP_UI_URL || '',
        OPEN_TRANSPORT_API_KEY: env.OPEN_TRANSPORT_API_KEY || '',
        OJP_API_URL: env.OJP_API_URL || 'https://api.opentransportdata.swiss/ojp20',
      },
    },
  ],
};

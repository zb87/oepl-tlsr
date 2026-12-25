# `epaper-hub`

Extensible, plugin-driven e-paper display hub and WYSIWYG Preview Studio for the **OpenEPaperLink (`oepl-tlsr`)** stack.

`epaper-hub` decouples **data fetching & screen rendering (plugins)** from **scheduling, hardware quantization, G5 compression, two-stage change detection, image archiving, and OEPL AP delivery**. Each plugin outputs either an SVG or raw RGBA buffer tailored to the target display geometry and color capability (`bw` / `bwr`), and the hub handles pixel-crisp rasterization, lossless OEPL framebuffer encoding, deduplicated storage, and pushing updates to bound ESL tags.

---

## Table of Contents

- [Architecture](#architecture)
  - [Rendering & Delivery Pipeline](#rendering--delivery-pipeline)
  - [Directory Layout](#directory-layout)
  - [Two-Stage Diffing & Deduplicated Image Archive](#two-stage-diffing--deduplicated-image-archive)
  - [Typography & Icon Pipeline for 1-Bit E-Paper](#typography--icon-pipeline-for-1-bit-e-paper)
- [How to Use](#how-to-use)
  - [Prerequisites & Local Development](#prerequisites--local-development)
  - [Initial Setup & Configuration Checklist](#initial-setup--configuration-checklist)
  - [Environment Variables](#environment-variables)
  - [Web UI Walkthrough](#web-ui-walkthrough)
  - [Deploying to a Remote Server](#deploying-to-a-remote-server)
  - [REST API Reference](#rest-api-reference)
  - [Tips & Troubleshooting](#tips--troubleshooting)
- [Built-In Plugins](#built-in-plugins)
  - [`swiss-weather`](#built-in-plugin-swiss-weather)
  - [`swiss-stationboard`](#built-in-plugin-swiss-stationboard)
  - [`predefined-image`](#built-in-plugin-predefined-image)
  - [`basic-widgets`](#built-in-plugin-basic-widgets)
  - [`home-assistant`](#built-in-plugin-home-assistant)
  - [`tasks`](#built-in-plugin-tasks)
  - [`countdown`](#built-in-plugin-countdown)
- [How to Write a Plugin](#how-to-write-a-plugin)
  - [Plugin Discovery](#plugin-discovery)
  - [`EpaperPlugin` Interface & SDK Exports](#epaperplugin-interface--sdk-exports)
  - [Screen Specifications & Layout Guidelines](#screen-specifications--layout-guidelines)
  - [Minimal Working Example (`hello-banner`)](#minimal-working-example-hello-banner)
  - [Testing a Plugin](#testing-a-plugin)

---

## Architecture

### Rendering & Delivery Pipeline

```text
  InstanceScheduler (croner)          Web UI / REST API
  daily_times | interval | cron       Preview / Manual Run / Force Push
               │                                   │
               └───────────────┬───────────────────┘
                               ▼
                           HubRunner
                               │
          ┌────────────────────┴────────────────────┐
          ▼                                         ▼
  Plugin.fetchData(cfg, ctx)               Stage-1 Diff Check
  returns { data, contentHash, summary }   (contentHash + settingsHash)
          │                                         │
          └────────────────────┬────────────────────┘
                               ▼
                    Plugin.render(data, screen, cfg, ctx)
                    returns { kind: 'svg', svg } | { kind: 'rgba', ... }
                               │
                               ▼
              rasterizeSvgToRgba (@resvg/resvg-js, bundled fonts)
                               │
                               ▼
        quantizeAndEncode (StreamingQuantizer + bufRot + G5 / RAW)
        produces wire payload, upright preview PNG, 32-hex MD5 payloadHash
                               │
                               ▼
                     Stage-2 Diff Check
                (skip upload if payloadHash unchanged
                 unless forced; per-display skip!)
                               │
          ┌────────────────────┴────────────────────┐
          ▼                                         ▼
     ImageStore                              OeplApClient
  data/images/<hh>/<hash>.bin             POST <OEPL_AP_URL>/rawupload
  data/images/<hh>/<hash>.png             uploads G5 (0x31), Selective G5 (0x32), or RAW (0x20/0x21)
  + image_blobs / display_image_history
```

### Directory Layout

```text
hub/
├── assets/
│   └── fonts/                  # Bundled TTF/OTF/TTC fonts (rendered via FreeType WASM hinting)
│       ├── DejaVuSans.ttf
│       ├── DejaVuSans-Bold.ttf
│       ├── NotoSansCJKsc-Regular.otf
│       ├── NotoSansCJKsc-Bold.otf
│       └── wqy-zenhei.ttc
├── client/                     # React 19 + Vite 6 single-page Web UI
│   ├── index.html
│   └── src/
│       ├── App.tsx
│       ├── api.ts
│       ├── styles/app.css
│       ├── utils/
│       │   └── pushFormat.ts          # Payload size formatter & format badge classes
│       └── components/
│           ├── DisplaysView.tsx       # Bound screen previews, tag binding, per-tag settings
│           ├── PushSplitButton.tsx    # Split button: full Push Now + Test Selective Refresh
│           ├── LayoutsView.tsx        # Multi-tile layout library & version history
│           ├── LayoutEditor.tsx       # Drag-and-split visual layout tree editor
│           ├── LayoutTreeCanvas.tsx   # Interactive split-tree canvas preview
│           ├── AccessPointsView.tsx   # Multi-AP CRUD, health checks & sync triggers
│           ├── InterruptionsView.tsx  # Priority interruption rules & webhooks
│           ├── PreviewStudio.tsx      # All-sizes × BW/BWR comparison matrix & 1:1 inspector
│           ├── PluginSettingsDialog.tsx # Global plugin settings (incl. masked API keys)
│           ├── FontPickerDialog.tsx   # Pixel/hero font selector
│           ├── IconSizePickerDialog.tsx # Weather icon size selector
│           ├── ScheduleEditor.tsx     # daily_times / interval / cron editor + next runs
│           ├── SchemaForm.tsx         # Auto-generated form from plugin configSchema
│           └── HistoryView.tsx        # Run logs & pushed image history drawer
├── server/
│   ├── index.ts                # HTTP server entry + SIGTERM/SIGINT graceful shutdown
│   ├── app.ts                  # Express app wiring, routers, tag-sync polling timer
│   ├── config.ts               # Env vars & resolved paths (works in tsx and dist/)
│   ├── db.ts                   # SQLite WAL database (`data/epaper-hub.db`) & migrations
│   ├── defaultLayouts.ts       # Seeded multi-tile starter layouts
│   ├── engine/
│   │   ├── fetchCache.ts       # Short-TTL plugin fetch deduplication cache
│   │   ├── pipeline.ts         # Shared SVG/RGBA -> rasterize -> quantize -> PNG pipeline
│   │   ├── rasterizer.ts       # @resvg/resvg-js wrapper (bundled fonts only)
│   │   ├── runner.ts           # AP tag sync, Stage-1/2 diffing, upload & archive orchestration
│   │   └── scheduler.ts        # croner job manager (hourly lookahead for quiet-hours intervals)
│   ├── oepl/
│   │   ├── client.ts           # HTTP client for OEPL AP (`/get_db`, `/ap_stats`, `/rawupload`)
│   │   ├── manager.ts          # Multi-AP registry sync, clock-safe freshest-AP routing & pin resolution
│   │   ├── quantizer.ts        # TS port of OEPL StreamingQuantizer & panel buffer rotation
│   │   ├── g5.ts               # 2D G5 compressor (0x31), Selective G5 (0x32) delta encoder + RAW fallback
│   │   └── png.ts              # Zero-dependency upright RGB/RGBA PNG encoder & decoder (for selective diffing)
│   ├── plugins/
│   │   ├── sdk.ts              # Plugin interfaces, font stacks, integer-snapped pixelText()
│   │   ├── registry.ts         # Auto-discovery from server/plugins/* and PLUGINS_DIR/*
│   │   ├── basic-widgets/      # Built-in clock, date & custom text widgets
│   │   ├── countdown/          # Built-in countdown days tile plugin
│   │   ├── home-assistant/     # Built-in Home Assistant sensors, lists & binary status tiles
│   │   ├── predefined-image/   # Built-in static uploaded image plugin
│   │   ├── swiss-stationboard/ # Built-in Open Transport Data Switzerland OJP 2.0 plugin
│   │   ├── swiss-weather/      # Built-in MeteoSwiss plugin
│   │   └── tasks/              # Built-in CalDAV / HA To-do task-list plugin
│   ├── routes/                 # Express REST endpoints (/api/plugins, layouts, aps, tags, ...)
│   └── storage/
│       ├── imageStore.ts       # Content-addressed .bin + .png archive & deduplication
│       └── uploadStore.ts      # Source image upload store for predefined-image
├── shared/                     # Shared DTOs, font config & layout tree contracts
├── tests/                      # Vitest integration & unit test suites
├── ecosystem.config.cjs        # PM2 production process config (loads optional .env)
└── push_to_server.sh           # Build locally & rsync runtime + reload PM2 on a remote host
```

### Two-Stage Diffing & Deduplicated Image Archive

1. **Stage-1 Semantic Diff (`contentHash` + `settingsHash`)**:
   - After `fetchData()`, each plugin returns a deterministic `contentHash` representing meaningful displayed state (excluding fetch timestamps).
   - Combined with a SHA-256 hash of the display's effective pipeline settings (`pluginId`, `instanceConfig`, `colorMode`, `rotate`, `lut`, `dither`, `invert`, hardware geometry), `HubRunner` skips even rasterizing displays whose semantic inputs did not change.
2. **Stage-2 Pixel Bitmap Diff (`payloadHash`)**:
   - If Stage-1 differs (e.g., an alert clears or another panel's forecast window shifts), `quantizeAndEncode` computes the MD5 digest (`payloadHash`) of the quantized OEPL wire payload (`G5` or `RAW`).
   - If a compact tag (which only renders 3 days instead of 5) produces the **exact same compressed framebuffer bytes** as its last push, the AP upload is skipped for that tag while still updating displays whose pixels actually changed.
   - `Force Push` bypasses both checks.
3. **Deduplicated History (`image_blobs` + `display_image_history`)**:
   - Every unique rendered framebuffer is stored once under `data/images/<first-2-hex>/<payloadHash>.bin` (exact bytes sent to `/rawupload`) alongside `.png` (upright WYSIWYG e-paper preview rendered with realistic ink tones).
   - `display_image_history` records every push event (`triggered_by`: `'schedule' | 'manual' | 'force' | 'tag_push'`) referencing `image_blobs(payload_hash)` without duplicating files on disk.

### Multi-Region Selective G5 Refresh (`0x32`)

When pushing to a tag that advertises `CAP_SUPPORTS_SELECTIVE` (`0x20`), `HubRunner` can send a **full-screen 2-bit masked delta** (`DATATYPE_IMG_SELECTIVE_G5 = 0x32`) instead of a full `0x31` G5 frame, updating arbitrarily many disjoint regions (e.g., clock stamp + sensor readouts) in a single tiny transfer:

- **Preconditions for automatic selective push (`binding.selectiveMode === 'auto'`):**
  - Tag reports `CAP_SUPPORTS_SELECTIVE` (`0x20`), `pending === 0`, and `ap_hash === prevBitmapHash`.
  - Same layout, settings hash, and target AP as the last pushed preview, and consecutive selective pushes are below `binding.selectiveFullInterval` (default `10`; `0` = unlimited).
- **Tile-clamped dilation & fallback:** `encodeSelectiveG5()` diffs the newly rendered upright preview against the tag's last synced preview PNG, applies a **2 px tile-clamped dirty-mask dilation** (preventing edge seams without bleeding across tile boundaries), and falls back to full `0x31` G5 whenever the dirty ratio exceeds **`65%`** or any precondition is not met.
- **Automatic waveform tier & UI badges** (supported across all 6 tag targets: `m3na`, `xm3na`, `xl3na`, `endor0420`, `endor0750`, `endor0750-nfc`; note `m3na` pads its `250×122` active area to `128×250` on the wire because `encodeG5Plane()` requires widths divisible by 8):
  - **`SelG5-BW-Fast`** (`0x32`, flag `0x04`): Pure B&W delta (`~2.12–3.54 s` depending on panel).
  - **`SelG5-BW`** (`0x32`, no optional flag): Safe B&W delta clearing prior Red pixels inside the dirty mask (`~2.95–5.05 s`).
  - **`SelG5-BWR`** (`0x32`, flag `0x02`): 4-state `Hold/W/B/R` delta when dirty pixels include new Red (`~9.2–16.38 s`; single-pass on `SSD1680`/`SSD1683`/`IL0371`, two-pass on `UC8253`/`UC8276`/`UC8179`).
  - **`G5`** (`0x31`): Standard full-screen refresh.

### Typography & Icon Pipeline for 1-Bit E-Paper

`epaper-hub` renders all SVG `<text>` nodes through **`@zkl2333/freetype-wasm` (FreeType 2.14.3)** using `FT_LOAD_RENDER | FT_LOAD_TARGET_MONO | FT_LOAD_MONOCHROME` to produce crisp 1-bit monochrome text with zero anti-aliased gray pixels, using one unified composite typography rule (users configure **size** and **bold** only; legacy `family` keys in saved layouts are ignored):

- **Non-CJK (ASCII / Latin / digits / symbols)**: Always **`DejaVu Sans`** (`DejaVuSans.ttf` regular, `DejaVuSans-Bold.ttf` bold) with native TrueType bytecode hinting at all sizes.
- **CJK `<= 16px`**: **`WenQuanYi Zen Hei Sharp`** (`wqy-zenhei.ttc` face 2, featuring native 1bpp `EBLC` embedded bitmaps at `12px–16px`).
  - **Under `16px` (`<= 15px`)**: Never bolded, even when `bold: true` (non-CJK on the same line still uses `DejaVu Sans Bold`).
  - **At `16px`**: Applies `+1px` horizontal synthetic bold to CJK glyphs when `bold: true`.
- **CJK `> 16px` (`>= 17px`)**: **`Noto Sans CJK SC Regular`** (`NotoSansCJKsc-Regular.otf`) or **`Noto Sans CJK SC Bold`** (`NotoSansCJKsc-Bold.otf`) with native CFF stem hinting.
- **Nearest Quantization (`dither = 0`)**: Sharp edges and bitmap/hinted glyphs stay razor-sharp without dithering noise.

---

## How to Use

### Prerequisites & Local Development

- **Node.js 24+** (uses Node's built-in `node:sqlite` `DatabaseSync` with zero native SQLite bindings to compile).

```bash
cd hub
npm install

# Run unit & Supertest integration tests (19 test files, 93 tests)
npm test

# Start dev mode (Express API on :18640 + Vite HMR client on :5175 proxying /api)
npm run dev

# Build client & server into dist/
npm run build

# Run production build directly
npm start
```

Open `http://127.0.0.1:5175` in dev mode (or `http://127.0.0.1:18640` in production).

### Initial Setup & Configuration Checklist

1. **Copy env template:** `cp .env.example .env` and set `OEPL_AP_URL` to your AP address (e.g. `http://oepl-ap.local`).
2. **Start the hub:** Run `npm run dev` (or `npm run build && npm start`).
3. **Add your AP(s):** Open **Access Points**, add your ESPHome `oepl_ap` URL, click **Test Connection**, and save. Click **Sync Tags** (or wait for the auto-sync timer).
4. **Configure Plugin Settings:** Open **Plugin Settings** to set global defaults:
   - **Swiss Weather:** Set your 4–6 digit Swiss postal code (default `800100`, Zürich — queries MeteoSwiss directly with no API key).
   - **Swiss Stationboard:** Paste your free **OJP 2.0 API Key** from [opentransportdata.swiss](https://opentransportdata.swiss) and set your default station ID (default `8503000`, Zürich HB).
5. **Create or customize a layout:** Open **Layouts** to edit the seeded multi-tile layouts in the drag-and-split editor, or test combinations in **Preview Studio**.
6. **Bind a tag:** In **Displays**, click a discovered tag, bind it to a layout, choose color mode / rotation / LUT / schedule, and push!

### Environment Variables

See `.env.example`:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `18640` | HTTP port for Express API & built SPA |
| `HOST` | `0.0.0.0` | Listen address |
| `TZ` | `Europe/Zurich` | Default timezone for `croner` schedules & formatted timestamps |
| `DATA_DIR` | `./data` | Directory holding `epaper-hub.db` and `images/<hh>/<hash>.{bin,png}` |
| `OEPL_AP_URL` | `http://oepl-ap.local` | Initial default Access Point URL (auto-migrated into SQLite `access_points`) |
| `AP_UI_URL` | *(empty)* | Optional browser-facing AP Console URL for the initial default AP |
| `OEPL_APS` | *(empty)* | Optional JSON array `[{"name":"Studio","baseUrl":"http://...","uiUrl":"https://..."}]` to seed multiple APs on first run |
| `OPEN_TRANSPORT_API_KEY` | *(empty)* | Optional Open Transport Data Switzerland OJP 2.0 API key for `swiss-stationboard` (can also be configured in the Plugin Settings UI) |
| `OJP_API_URL` | `https://api.opentransportdata.swiss/ojp20` | Official Open Transport Data Switzerland OJP 2.0 endpoint URL |
| `PLUGINS_DIR` | *(empty)* | Optional external directory scanned for additional `<id>/index.{js,ts}` plugins |

### Web UI Walkthrough

1. **Displays (`/` home view)**:
   - Displays a **Bound Displays — Active Screen Previews** gallery rendering the actual WYSIWYG `.png` pushed to every bound ESL tag, followed by the full table of tags synced across all enabled OEPL APs.
   - Click any tag to bind/unbind a plugin instance and tune **Access Point Routing** (`Auto` freshest AP or pin to a specific AP), **Color Mode** (`auto` / `bwr` / `bw`), **Rotation** (`0°` / `90°` / `180°` / `270°`), **LUT** (`0`–`4`, where `4` is Fast BWR), **Dither** (`0` Nearest / `1` Floyd-Steinberg / `2` Pattern), **Invert**, and **Selective Refresh** (`Auto` vs `Full Only`, plus **Full Refresh Interval** default `10`).
   - Each display card shows a payload format badge (`SelG5-BW-Fast`, `SelG5-BW`, `SelG5-BWR`, or `G5`) and a **`PushSplitButton`** (`Push Now` for a full `0x31` refresh, plus the `▾` dropdown with **`Test Selective Refresh`** to push a `0x32` delta). The same split button is available in **Display Image History** and **Layout History** to re-push archived blobs directly.
   - Click **History** on any tag to inspect all previously pushed images alongside their `.bin` wire size, format badge, and `.png` preview.
2. **Access Points**:
   - Add, edit, test, enable/disable, sync, and delete any number of `oepl-tlsr` ESPHome Access Points.
   - Tags seen across multiple APs are automatically routed to whichever enabled AP heard them most recently (compensated for per-AP clock/uptime differences via `epoch - lastseen`, breaking ties within 15s by online status and RSSI/LQI).
   - The topbar AP status pill shows aggregate online AP health and opens a quick-jump popover with per-AP stats and Console links.
2. **Instances**:
   - Create and configure plugin instances using schema-driven forms (`SchemaForm`).
   - Optionally configure per-instance **Display Override (Default / Scheduled)** and separate **Interruption Display Override** (`Color Mode` and `Refresh LUT` `0`–`4`) so interruptions can use fast refresh (`LUT 2`/`3`/`4`) while normal scheduled updates keep full refresh (`LUT 0`/`1`), without mutating the tag's saved AP LUT (`persist=0`).
   - Configure schedules in **`daily_times`** (`00:05, 06:05, 12:05, 18:05`), **`interval`** (with optional quiet-hours `activeFrom`–`activeTo`), or **`cron`**, and inspect computed next-run timestamps before saving.
   - Trigger **`Run Now`** (honors Stage-1/2 diffing) or **`Force Push All`** (bypasses diff checks).
3. **Preview Studio**:
   - Test any plugin + config + live or mock scenario across **all panel sizes** (`7.5" 800×480`, `4.2" 400×300`, `2.66" 296×152`, `2.13" 250×128`) in both **BWR** and **BW**, including compressed `G5` byte counts and `1:1` zoom inspection.
   - Push a preview directly to a chosen tag via **`Test Push to Tag`**.
4. **Activity & Settings**:
   - Inspect execution logs (`run_logs`) and edit AP URL / auto-sync interval.

### Deploying to a Remote Server

`push_to_server.sh` builds locally, rsyncs runtime files (`dist/`, `assets/`, `package*.json`, `ecosystem.config.cjs`, server static assets) to your remote host while preserving remote `data/` and `.env`, installs production npm dependencies only if `package-lock.json` changed, reloads PM2 (`epaper-hub`), and checks `GET /api/health`.

Create a gitignored `hub/.deploy.env` file (or export environment variables directly):

```bash
EH_SYNC_HOST=your-server.example.com
EH_SYNC_USER=deploy          # optional, defaults to $USER
EH_SYNC_DEST=~/epaper-hub/   # optional, defaults to ~/epaper-hub/
```

```bash
cd hub

# Preview changes without modifying the remote host
./push_to_server.sh --dry-run

# Build, deploy, and reload PM2
./push_to_server.sh

# Force PM2 reload even if rsync sees no changes
./push_to_server.sh --force
```

### REST API Reference

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/health` | Service status, loaded plugin count, instance count, tag count, AP online state |
| `GET /api/plugins` | List discovered plugin metadata (`configSchema`, `defaultSchedule`, `mockScenarios`) |
| `GET /api/instances` | List plugin instances with computed `nextRuns` and `boundCount` |
| `POST /api/instances` / `PUT /api/instances/:id` / `DELETE /api/instances/:id` | Create, update, or delete an instance and reload scheduler |
| `POST /api/instances/schedule-preview` | Preview upcoming trigger timestamps for a `ScheduleConfig` |
| `POST /api/instances/:id/run` | Trigger immediate run (`{ "force": true }` to bypass diffing) |
| `GET /api/interruptions` | List all currently active plugin interruptions |
| `POST /api/instances/:id/interruption` | Activate or refresh interruption mode (`{ reason, ttlSeconds, priority, tagMacs, force }`; `{ active: false }` clears) |
| `DELETE /api/instances/:id/interruption` | Clear active interruption and restore affected tags to their normal content |
| `GET /api/aps` / `POST /api/aps` / `PUT /api/aps/:id` / `DELETE /api/aps/:id` | List, create, update, or delete configured OEPL Access Points |
| `POST /api/aps/:id/sync` / `POST /api/aps/test` | Sync a single AP on demand or probe `/ap_stats` before saving |
| `GET /api/tags` | List tags synced across OEPL APs with active bindings & AP routing info (`?apId=` filter supported) |
| `POST /api/tags/sync` | Poll `/get_db` across all enabled APs (or `{ apId }`) and update tag observations/routing |
| `PUT /api/tags/:mac/binding` | Bind/unbind tag to an instance and update AP pin, color, rotation, LUT, dither, `selectiveMode` (`'auto' \| 'full_only'`), or `selectiveFullInterval` (`0..200`) |
| `POST /api/tags/:mac/push` | Push to a single bound tag (`{ mode: 'full' \| 'auto' \| 'selective' }`, or legacy `{ force }`) |
| `POST /api/tags/:mac/push-blob` | Re-push an archived image blob (`{ payloadHash, mode: 'full' \| 'selective' }`) from Display or Layout History |
| `GET /api/tags/:mac/preview` | Serve the latest pushed WYSIWYG PNG (or on-demand render if none pushed yet) |
| `GET /api/tags/:mac/history` | List historical pushes (`image_blobs` metadata + image URLs) for a tag |
| `POST /api/preview` | Render all-sizes × BW/BWR preview matrix (`{ pluginId, config, scenarioId }`) |
| `POST /api/preview/push` | Push a specific Preview Studio configuration directly to a tag MAC |
| `GET /api/runs` | Fetch recent run history logs |
| `GET /api/settings` / `PUT /api/settings` | Read or update `oeplApUrl`, `apUiUrl`, `tagSyncIntervalSec` |
| `GET /api/images/:filename` | Serve deduplicated `.png` or `.bin` blobs from `ImageStore` |
| `POST /api/uploads/image` | Upload a PNG, JPEG, GIF, or SVG source image (`raw` binary or JSON `dataUrl`) |
| `GET /api/uploads/:imageId` | Serve an uploaded source image from `UploadStore` |
| `POST /api/uploads/preconvert` | Pre-convert an uploaded image into a target tag's wire payload and WYSIWYG PNG |

### Tips & Troubleshooting

- **Skipping redundant refreshes:** Stage-1 (`contentHash` + `settingsHash`) and Stage-2 (`payloadHash`) diffing prevent unnecessary e-paper flashes and save tag battery. Use **Force Push** when testing waveform/LUT changes on an unchanged screen.
- **Choosing LUT & dither:** Use `dither = 0` (Nearest) for pixel fonts, text, charts, and icons so edges stay razor-sharp. Reserve `dither = 1` (Floyd-Steinberg) for photos. Use full-refresh LUT (`0`/`1`) for scheduled updates and fast LUT (`2`/`3`/`4`) for short-lived interruptions.
- **Multi-AP roaming:** Leave AP Routing on **Auto** so tags seen by multiple APs automatically receive updates from whichever enabled AP heard them most recently (compensated for clock differences).
- **PM2 `.env` loading:** `ecosystem.config.cjs` automatically parses `hub/.env` on startup/reload (`pm2 startOrReload ecosystem.config.cjs --update-env`). Keep secrets like `OPEN_TRANSPORT_API_KEY` in `hub/.env` or the **Plugin Settings** UI rather than committing them.
- **Font crispness:** Bundled pixel fonts are loaded with `loadSystemFonts: false`, so rendering is identical across macOS, Linux, and Docker hosts.

---

## Built-In Plugins

### Built-In Plugin: `swiss-weather`

Located under `server/plugins/swiss-weather/`:

- **Data Source**: Queries the MeteoSwiss public endpoint directly at `https://app-prod-ws.meteoswiss-app.ch/v1/plzDetail?plz=:zipCode` (default `800100`, Zürich).
- **Configuration**: `postalCode`, optional `locationLabel`, `locale` (`zh-CN`, `en`, `de`), and `showUpdatedStamp`.
- **Responsive Layouts (`layouts.ts`)**:
  - **7.5" (`large`, `800×480` / `480×800`)**: Header + weather warning badge, `88px` hero icon, daily low/high range + enlarged `24px` daily rain `mm`, 5-day cards, and 24-hour temperature spline + precipitation chart with 3h icons.
  - **4.2" (`medium`, `400×300` / `300×400`)**: Compact header + warning badge, `48px` hero icon + daily low/high + right-aligned `20px`/`16px` rain `mm`, 24h spline/rain chart, and 4-day (or 3-day portrait) strip.
  - **2.66" (`compact`, `296×152`) & 2.13" (`compact`, `250×128`)**: Split hero left (`24/32px` pixel icon + low/high range + bottom rain `mm`) and 3-day outlook list right (or stacked layout in portrait).
- **Fine-Grained Tile Auto-Sizing Defaults (`tiles.ts`)**:
  - `current-today`: `minMaxFont` and `warningFont` default to `align: 'right'`. In wide layout, `iconSize` scales up to `112px` (`bodyH ≥ 96 && innerW ≥ 320`), `rainFont`/`warningFont` scale to `28px` (`bodyH ≥ 110 && innerW ≥ 320`), and both `currentTempFont` and `minMaxFont` support auto candidates up to `64px` (fit to available width/height).
  - `upcoming-horizontal`: `autoFont` and `autoRainFont` scale to `16px` at `colW ≥ 72 && H ≥ 110` (`12px` at `colW ≥ 54 && H ≥ 68`/`84`, else `10px`), `rainFont` defaults to `bold: true`, and `autoIconSz` scales up to `48px` at `H >= 120 && colW >= 72` (`32px` / `24px` / `16px` below).
  - `chart-24h`: `autoIconSz` selects `32px` at `H ≥ 220 && W ≥ 360` (`24px` at `H ≥ 150 && W ≥ 340`, else `16px`); axis labels select `12px` at `W ≥ 360 && H ≥ 170` (else `10px`).
- **Hybrid Icon Engine (`pixel-icons.ts` + `icons.ts`)**:
  - Maps all 70 MeteoSwiss icon IDs (`1..35` day, `101..135` night) onto 27 weather archetypes.
  - Sizes `<= 38px` snap strictly to hand-crafted fixed **`16px`**, **`24px`**, and **`32px`** pixel-grid SVGs (`shape-rendering="crispEdges"`).
  - Hero sizes `>= 40px` (`48px`, `88px`) use bold remapped MeteoSwiss vector SVGs for clean contrast in BW & BWR.
- **Mock Scenarios (`mocks.ts`)**: `sunny`, `heavy-rain`, `snowstorm`, and `foggy-winter` for testing edge cases (warnings, heavy rain hatching, sub-zero temperatures) in Preview Studio without affecting live schedules.

---

### Built-In Plugin: `swiss-stationboard`

Located under `server/plugins/swiss-stationboard/`:

- **Data Source**: Queries the official **Open Transport Data Switzerland OJP 2.0** API directly (`POST https://api.opentransportdata.swiss/ojp20`).
- **Getting a Free API Key**:
  1. Register for a free account at [opentransportdata.swiss](https://opentransportdata.swiss).
  2. Open the **API Manager** in your profile and create/subscribe to a key for **OJP 2.0**.
  3. Copy the **Token** value (not the Token Hash).
  4. In `epaper-hub`, open **Plugin Settings → Swiss Stationboard** and paste it into **OJP 2.0 API Key** (stored masked in the settings UI) — or set `OPEN_TRANSPORT_API_KEY` in `hub/.env`.
- **Configuration**: `apiKey` (secret), `apiUrl` (default `https://api.opentransportdata.swiss/ojp20`), `stationId` (default `8503000` Zürich HB), `priorityRules` (default `IC1>Bern|Genève-Aéroport, S2>Zürich Flughafen`), `delayRowRedMinutes` (default `3`), `timeWindowMinutes`, `locale` (`en`, `de`, `zh-CN`), `showPlatform`, and `showUpdatedStamp`.
- **Priority & Delay Color Rules**:
  - Pin next matching priority lines (e.g., `IC1 → Bern / Genève-Aéroport`, `S2 → Zürich Flughafen`) in the top **PRIORITY** section without duplicating them in the **UPCOMING** list below.
  - Delays strictly `> delayRowRedMinutes` (or cancelled trains) highlight the **entire row** in red (`#FF0000`) on BWR panels; smaller delays (`+1`..`+3`) highlight **only the `+x` indicator** in red.

---

### Built-In Plugin: `predefined-image`

Located under `server/plugins/predefined-image/`:

- **Primary Use-Case**: Manually triggered interruptions that display a static uploaded image on **one** destination interruption tag.
- **Upload & Pre-Conversion**: Source images (PNG, JPEG, GIF, SVG; WebP/AVIF/BMP converted client-side) are stored under `data/uploads/` and immediately pre-converted (`server/engine/preconvert.ts`) into the destination tag's quantized OEPL `.bin` + `.png` in `ImageStore`.
- **Zero Re-Conversion on Trigger**: When the interruption activates, `HubRunner` uploads the pre-converted `.bin` directly without calling `plugin.render()`, rasterization, or quantization.
- **Defaults**: Schedule disabled (`enabled: false`), periodic interruption refresh disabled (`refreshIntervalSec: 0`), no auto-expiry (`defaultTtlSec: 0`), and single-tag enforcement (`singleInterruptionTag: true`).

### Built-In Plugin: `basic-widgets`

Located under `server/plugins/basic-widgets/`:

- **Widgets**: Offline-ready clock, localized date (`en`, `de`, `zh-CN`), refresh-time stamp, and custom text label tiles for composing mixed dashboards alongside weather and transit tiles.
- **Auto Font Sizing**: Standard text widgets (`date`, `custom-text`) auto-scale across `36px` (`perLineH ≥ 52 && width ≥ 300`), `32px` (`perLineH ≥ 46 && width ≥ 240`), `28px`, `24px`, `16px`, `12px`, and `10px`, shrinking down until text fits the box width. Compact role widgets (`refresh-time`) auto-scale up to `16px` (`perLineH ≥ 40 && width ≥ 140`), `12px`, or `10px`.
- **Zero External Dependencies**: Uses the hub's bundled pixel/hero fonts and timezone formatting directly.

### Built-In Plugin: `home-assistant`

Located under `server/plugins/home-assistant/`:

- **Tiles**: `sensor-metric`, `sensor-list`, and `binary-status`, with WebSocket state sync and optional decimal/threshold-gated live auto-push.
- **`sensor-list` Auto Font Sizing**: `headerFont`, `labelFont`, and `valueFont` default to `family: 'auto'` with `size: 'auto'` so they scale dynamically by inner tile size. Headers pick `16px` at `H ≥ 115 && W ≥ 150` (else `12px`), and row labels/values pick `16px` at `rowH ≥ 20 && W ≥ 150` (`12px` at `rowH ≥ 15`, else `10px`).

### Built-In Plugin: `tasks`

Located under `server/plugins/tasks/`:

- **Tiles**: `task-list` supporting Home Assistant `todo.*` entities and CalDAV calendars, with optional due-date grouping, priority markers, and completed item display.
- **`task-list` Auto Font Sizing**: All four font roles (`headerFont`, `sectionFont`, `itemFont`, `metaFont`) default to `family: 'auto'` with `size: 'auto'` (and `metaFont.bold: false`). At larger tile sizes they scale automatically: `autoHeaderPx` picks `16px` at `W ≥ 200 && H ≥ 180` (`12px` at `W ≥ 150 && H ≥ 120`, else `10px`); `autoSectionPx` picks `16px` at `W ≥ 200 && H ≥ 200` (`12px` at `W ≥ 160 && H ≥ 140`, else `10px`); `autoItemPx` picks `16px` at `W ≥ 200 && H ≥ 200` (`10px` when `W < 155 || H < 110`, else `12px`); and `autoMetaPx` (due-date badges & overflow footer) picks `12px` at `W ≥ 180 && H ≥ 160` (else `10px`).

### Built-In Plugin: `countdown`

Located under `server/plugins/countdown/`:

- **Tiles**: Live countdown-days tiles with card, inline-unit, no-separator, and simple-text layouts.

---

## Plugin Interruption Mode

Any plugin instance can enter **interruption mode**, temporarily taking control of its configured `interruptionConfig.tagMacs` (either via REST API `POST /api/instances/:id/interruption`, Web UI, or self-triggered from `fetchData()` returning `interruption: { active: true, ... }`).

- Normal scheduled runs continue fetching and updating `last_data_json` in the background, but skip pushing to interrupted tags.
- While active, `HubRunner` refreshes the interrupting instance at `refreshIntervalSec` (default `120s`, diff-checked) and enforces `defaultTtlSec` (default `900s`) auto-expiry.
- When cleared (`DELETE /api/instances/:id/interruption`, UI, TTL expiry, or plugin `active: false`), affected tags hand over to the next-highest-priority interruption or immediately restore their normal expected content.

---

## How to Write a Plugin

### Plugin Discovery

On startup, `PluginRegistry.discover()` (`server/plugins/registry.ts`) scans:
1. Subdirectories directly inside `hub/server/plugins/` (looking for `index.js` in production `dist/`, or `index.ts` in dev/test).
2. Any subdirectories inside `PLUGINS_DIR` (if configured via env var).

Each plugin folder must export an `EpaperPlugin` object as `export default plugin;` (or `export const plugin = ...`). When deployed with `push_to_server.sh`, built-in plugins inside `server/plugins/` are compiled by `tsc -p tsconfig.server.json` into `dist/server/plugins/<id>/index.js` automatically (note: non-`.ts` runtime assets inside a plugin directory, like `raw-icons/*.svg`, are also synced because `rsync` only excludes `*.ts`).

### `EpaperPlugin` Interface & SDK Exports

Import everything from `../sdk.js` (`hub/server/plugins/sdk.ts`):

- **`id`**: Unique kebab-case plugin ID (e.g., `'stock-ticker'`).
- **`name` / `version` / `description`**: Shown in the Web UI.
- **`configSchema`**: Array of `ConfigField` descriptors (`type`: `'string' | 'number' | 'boolean' | 'select'`). Automatically rendered into form inputs by `SchemaForm.tsx`.
- **`defaultSchedule`**: Default `ScheduleConfig` when creating a new instance.
- **`mockScenarios`** *(optional)*: Presets selectable in Preview Studio for offline testing.
- **`fetchData(config, ctx)`**: Fetches external/local state and returns:
  - `data`: Serializable payload passed to `render()`.
  - `contentHash`: Deterministic hash of **what will actually appear on screen**. Omit transient metadata such as `fetchedAt` or random request IDs so Stage-1 diffing suppresses redundant updates.
  - `summary` *(optional)*: Short status text displayed in run logs.
- **`render(data, screen, config, ctx)`**: Receives `ScreenSpec`:
  - `width`, `height`: Logical upright target dimensions (rotation already factored in).
  - `colorMode`: `'bw'` or `'bwr'` (already resolved from hardware capabilities + per-tag override).
  - `orientation`: `'landscape' | 'portrait'`.
  - `sizeClass`: `'compact'` (`longSide < 350`), `'medium'` (`350..599`), or `'large'` (`>= 600`).
  - Returns `{ kind: 'svg', svg, recommendedDither?: 0 | 1 | 2 }` or `{ kind: 'rgba', width, height, pixels, recommendedDither?: 0 | 1 | 2 }`.

SDK typography & SVG helpers exported from `server/plugins/sdk.ts`:
- `SMALL_CJK_FONT_STACK`, `LARGE_CJK_FONT_STACK`, `HERO_FONT_STACK`, `unifiedFontStackForSize(px)`
- `measurePixelTextWidth(textWithOptionalTags, px)`
- `pixelText({ x, y, size, text, fill?, anchor?, extra? })` — automatically converts `anchor: 'middle'` into integer start coordinates so 1px glyphs never blur.
- `escapeXml(str)`, `applyConfigDefaults(schema, rawConfig)`, `deriveScreenSpec(w, h, colorMode)`

### Screen Specifications & Layout Guidelines

1. **Use exact palette colors**: Render text/shapes purely in `#FFFFFF` (white), `#000000` (black), and `#FF0000` (red when `screen.colorMode === 'bwr'`; otherwise use `#000000` or hatched SVG `<pattern>`).
2. **Use `pixelText()` for body/label copy (`10px`, `12px–16px`)**: Keeps English, German, and Simplified Chinese completely crisp after 1-bit quantization. Reserve `HERO_FONT_STACK` (`DejaVu Sans Bold`) for large headline numbers (`>= 20px`).
3. **Add `shape-rendering="crispEdges"`** to 1px–2px rules, chart bars, and card borders.
4. **Return `recommendedDither: 0`** for vector/UI screens (use `1` only for photographic/greyscale artwork).
5. **Handle all 3 `sizeClass` tiers & both orientations**: Preview Studio tests `800×480`, `400×300`, `296×152`, and `250×128` in BW & BWR.

### Minimal Working Example (`hello-banner`)

Create `hub/server/plugins/hello-banner/index.ts`:

```ts
import crypto from 'node:crypto';
import {
  HERO_FONT_STACK,
  PIXEL_FONT_12,
  escapeXml,
  pixelText,
  type EpaperPlugin,
} from '../sdk.js';

interface HelloConfig extends Record<string, unknown> {
  title: string;
  subtitle: string;
}

interface HelloData {
  title: string;
  subtitle: string;
}

const helloBannerPlugin: EpaperPlugin<HelloConfig, HelloData> = {
  id: 'hello-banner',
  name: 'Hello Banner',
  version: '1.0.0',
  description: 'Minimal custom message screen across all OEPL tag sizes.',
  configSchema: [
    { key: 'title', label: 'Headline', type: 'string', default: '工作室在线', required: true },
    { key: 'subtitle', label: 'Subtitle', type: 'string', default: 'OpenEPaperLink Hub' },
  ],
  defaultSchedule: {
    mode: 'daily_times',
    times: ['08:00', '20:00'],
  },
  mockScenarios: [
    {
      id: 'sample',
      label: 'Sample Message',
      getData(cfg) {
        const data = { title: String(cfg.title || 'Hello'), subtitle: String(cfg.subtitle || '') };
        const contentHash = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 24);
        return { data, contentHash, summary: data.title };
      },
    },
  ],

  async fetchData(config) {
    const data: HelloData = {
      title: String(config.title || 'Hello'),
      subtitle: String(config.subtitle || ''),
    };
    const contentHash = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 24);
    return { data, contentHash, summary: data.title };
  },

  render(data, screen) {
    const { width: W, height: H, colorMode, sizeClass } = screen;
    const accent = colorMode === 'bwr' ? '#FF0000' : '#000000';
    const headlineSize = sizeClass === 'large' ? 44 : sizeClass === 'medium' ? 28 : 20;
    const subSize: 12 | 16 = sizeClass === 'large' ? 16 : 12;
    const pad = sizeClass === 'compact' ? 8 : 16;

    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">
        <rect width="${W}" height="${H}" fill="#FFFFFF"/>
        <rect x="0" y="0" width="${W}" height="${pad}" fill="${accent}" shape-rendering="crispEdges"/>
        <text x="${Math.round(W / 2)}" y="${Math.round(H * 0.5)}" text-anchor="middle" font-family="${HERO_FONT_STACK}" font-size="${headlineSize}" font-weight="700" fill="#000000">${escapeXml(data.title)}</text>
        ${pixelText({
          x: Math.round(W / 2),
          y: Math.round(H * 0.72),
          size: subSize,
          text: escapeXml(data.subtitle),
          fill: accent,
          anchor: 'middle',
        })}
      </svg>
    `;
    return { kind: 'svg', svg, recommendedDither: 0 };
  },
};

export default helloBannerPlugin;
```

### Testing a Plugin

1. Add a unit test under `hub/tests/` calling `renderPluginToDisplayPayload()` (`hub/server/engine/pipeline.ts`) across `800×480`, `400×300`, `296×152`, and `250×128` in both `bw` and `bwr`, then run `npm test`.
2. Restart `npm run dev` (or build & run) and open **Preview Studio** in the UI to inspect the rendered PNG matrix pixel-by-pixel before binding physical tags.

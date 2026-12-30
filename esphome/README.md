# ESPHome `oepl_ap` Access Point Firmware

Reusable ESPHome external component and board-agnostic package that turns an ESP32 / ESP32-S3 (paired with a Telink TLSR8258 IEEE 802.15.4 coprocessor over UART) into a standalone **OpenEPaperLink (OEPL) Access Point** with an embedded web UI, Home Assistant entity bindings, and OTA support for both tags and the radio coprocessor.

---

## Directory Structure

```text
esphome/
├── oepl-ap-base.yaml              # Board-agnostic ESPHome package (UART, oepl_ap, HA entities)
├── oepl-ap-subdevice.yaml         # Opt-in overlay: move OEPL entities to a child HA sub-device
├── components/
│   └── oepl_ap/
│       ├── __init__.py            # ESPHome schema, ESP-IDF deps, SPIFFS partition & HTML embed
│       ├── oepl_ap_component.*    # ESPHome Component lifecycle, HAL wiring, persistence task
│       ├── v2_transport.*         # UART v2 COBS+CRC16 master, block prefetch & TLSR8258 OTA
│       ├── tag_db.*               # Thread-safe tag DB, AP config, event log & JSON serializers
│       ├── image_pipeline.*       # Streaming JPEG -> 1bpp/2bpp RAW or G5 bitmap converter
│       ├── psram_buf.h            # PSRAM-backed buffer helper with heap fallback detection
│       ├── tag_types_table.h      # Supported EPD display geometries, color modes & rotations
│       ├── web_server.*           # ESP-IDF HTTP + WebSocket (/ws) server & REST endpoints
│       ├── web_ui.html            # Embedded single-file responsive web UI (.rodata)
│       ├── oepl_proto.h           # Symlink -> ../../shared/oepl_proto.h
│       ├── oepl_radio_v2.h        # Symlink -> ../../shared/oepl_radio_v2.h
│       ├── oepl_g5.h / .c         # Symlink -> ../../shared/oepl_g5.{h,c}
│       └── tlsr_ota.h / .c        # Symlink -> ../../shared/tlsr_ota.{h,c}
├── tools/
│   └── preview_ui_proxy.mjs       # Zero-dependency live preview proxy for web_ui.html
└── tests/
    ├── Makefile                   # Host g++ C++17 unit test build
    ├── test_esp32_ap.cpp          # Unit tests for TagDB, image pipeline, v2 link & OTA
    └── host_tjpgd_and_md5.h       # Host stubs for JPEG decode & MD5
```

---

## Architecture & Runtime Data Flow

### 1. Component Integration (`oepl_ap_component.*` & `__init__.py`)
- [`__init__.py`](components/oepl_ap/__init__.py) enables the ESP-IDF `spiffs`, `json`, `esp_http_server`, and `mbedtls` components, configures `CONFIG_HTTPD_WS_SUPPORT` and `CONFIG_VFS_SUPPORT_DIR`, defines an `832 KB` (`0xD0000`) SPIFFS data partition named `oepl_fs`, and embeds [`web_ui.html`](components/oepl_ap/web_ui.html) directly into `.rodata` via `target_add_binary_data`.
- [`OEPLAccessPointComponent`](components/oepl_ap/oepl_ap_component.h) mounts `/spiffs`, initializes `TagDB`, wires UART/GPIO/clock/WebSocket callbacks into `V2HostHal`, starts `V2Transport`, launches the `oepl_persist` FreeRTOS task for deferred SPIFFS writes, and starts `WebServer` once networking is up.

### 2. Radio Coprocessor Link (`v2_transport.*`)
- [`V2Transport`](components/oepl_ap/v2_transport.h) manages the TLSR8258 radio power/reset sequence, negotiates the COBS+CRC16 UART v2 link, synchronizes AP channel/TX power and the known-tag allow-list, and enforces runtime **Permit Join** windows (the AP always boots locked).
- Handles tag check-ins (`upsert_from_checkin`), adaptive sleep/pull intervals, tag TX power sync, 4 KB block cache prefetching/windowing for image and firmware transfers, and dual-bank UART OTA flashing of the TLSR8258 coprocessor.

### 3. Tag Database, Storage & Event Log (`tag_db.*`, `psram_buf.h`)
- [`TagDB`](components/oepl_ap/tag_db.h) stores `ApConfig`, `TagRecord` entries, pending transfer payloads, and the recent transfer/command event history (`events_`) in RAM.
- Persistent state is saved to `/spiffs/apcfg.json`, `/spiffs/tagDB.json`, and `/spiffs/events.json` via dirty-flag coalescing and the background `oepl_persist` task — see [Storage, Persistence & Flash Lifespan (`/spiffs`)](#storage-persistence--flash-lifespan-spiffs) below.
- When PSRAM is available with sufficient headroom, uploaded images and pending payloads are buffered in PSRAM ([`psram_buf.h`](components/oepl_ap/psram_buf.h)) to avoid SPIFFS flash wear, automatically falling back to SPIFFS when PSRAM is absent or full.

### 4. Image Pipeline (`image_pipeline.*`, `tag_types_table.h`)
- [`StreamingQuantizer`](components/oepl_ap/image_pipeline.h) decodes/quantizes images strip-by-strip for the target display's dimensions, color mode (`BW`, `BWR`, `BWY`, `BWRY`), and framebuffer rotation (`tag_types_table.h`), outputting `RAW 1bpp`, `RAW 2bpp`, or 2D `G5`-compressed payloads.
- The web UI also mirrors this quantizer and G5 encoder in the browser so `/rawupload` can push WYSIWYG pre-encoded bitmaps directly.
- `/rawupload` also accepts **`DATATYPE_IMG_SELECTIVE_G5` (`0x32`)** multi-region masked delta payloads, checking that the target tag advertises **`CAP_SUPPORTS_SELECTIVE` (`0x20`)** and rejecting unsupported tags with HTTP `400`. `TagDB` records these transfers in the event log with the **`"Selective G5"`** label.

### 5. HTTP & WebSocket Server (`web_server.*`, `web_ui.html`)
- [`WebServer`](components/oepl_ap/web_server.h) serves [`web_ui.html`](components/oepl_ap/web_ui.html) at `GET /` and exposes REST endpoints (`/ap_stats`, `/get_db`, `/get_ap_config`, `/tag_types`, `/events`, `/sysinfo`, `/permit_join`, `/save_apcfg`, `/save_cfg`, `/imgupload`, `/rawupload`, `/tag_cmd`, `/led_flash`, `/reboot`, `/tlsr_ota`, `/tag_ota`, `/fw_updates`, `/fw_updates/check`, `/fw_updates/apply_ap`, `/fw_updates/apply_tag`) plus `/ws` for live tag, event, AP-config, log, and `sys` broadcasts.

---

## Storage, Persistence & Flash Lifespan (`/spiffs`)

`oepl_ap` mounts an **`832 KB` (`0xD0000`) SPIFFS partition** labeled `oepl_fs` at `/spiffs` (defined in [`__init__.py`](components/oepl_ap/__init__.py) and mounted in [`oepl_ap_component.cpp`](components/oepl_ap/oepl_ap_component.cpp)).

### What Is Stored in `/spiffs`

| File | Lifecycle & Contents |
| :--- | :--- |
| `/spiffs/tagDB.json` | Compact unformatted JSON array of known tags (MAC, alias, `hwType`, `capabilities`, FW version, channel, rotation/LUT/invert, pull interval, TX power, update counts, last MD5, `modecfgjson`). Loaded once at boot by `TagDB::load()`. |
| `/spiffs/apcfg.json` | AP configuration (`alias`, `channel`, `last_auto_channel`, `txpower`, `tagtxpower`, `lock`, `maxsleep`, `stopsleep`, `preview`, `nightlyreboot`, `led`, `language`). |
| `/spiffs/events.json` | Recent transfer/command event log. **Kept in RAM during normal runtime** — written only right before `/reboot` or an ESP32 OTA reboot. |
| `/spiffs/f_<seq>.raw` *(or `p_<MAC>.raw`)* | Transient pending transfer payloads **only when PSRAM is unavailable** or free PSRAM drops below `kPsramMinHeadroomBytes` (`256 KB`, [`psram_buf.h`](components/oepl_ap/psram_buf.h)). On PSRAM-equipped boards these live entirely in `PsramBuffer` (zero flash writes per upload). Stale `.raw` files are removed at boot by `cleanup_orphan_files()`. |

*(Note: RAM-only RF delivery statistics such as `tag_tx_success_pct`, `dl_parts_delivered`, `dl_parts_requested`, `dl_xfer_ok`, and `dl_xfer_fail` reset on AP reboot and are never written to flash.)*

### How Often `/spiffs/tagDB.json` Is Updated

`TagDB` uses **dirty-flag coalescing** (`db_dirty_`, `config_dirty_`) paired with the low-priority FreeRTOS task `oepl_persist` ([`oepl_ap_component.cpp`](components/oepl_ap/oepl_ap_component.cpp)) to minimize flash writes and avoid blocking 802.15.4 transfers:

1. **Routine tag check-ins: zero flash writes.**
   In `upsert_from_checkin()` ([`tag_db.cpp`](components/oepl_ap/tag_db.cpp)), frequent telemetry updates (`last_seen`, `rssi`, `lqi`, `tag_rssi`, `tag_lqi`, `temperature`, `battery_mv`, `wakeup_reason`, `tag_tx_success_pct`, and `dl_*` counters) mutate **RAM only** and do **not** set `db_dirty_`.
2. **What sets `db_dirty_ = true` (deferred write):**
   - A new tag joins the AP (`is_new`).
   - Persistent tag metadata changes (`hw_type`, `capabilities`, `tag_sw_version`, `current_channel`, or `reported_tx_power_dbm`).
   - A pending transfer is queued or completed (`update_count` / `update_last`).
   - Tag TX power sync state (`pending_tx_power_sync`) changes.
3. **Background flush cadence (`oepl_persist`):**
   - **`tagDB.json`:** Coalesced to **at most once every 5 minutes (`300 s`)**, waiting for radio quiet (`≥ 500 ms` since last transfer activity and no active OTA). If the radio stays continuously busy, it forces the flush at **`330 s`** max.
   - **Urgent items (`apcfg.json` & pending `.raw` deletes):** Flushed after **`1.5 s`** of radio quiet (or **`8 s`** max) **without** triggering an early `tagDB.json` rewrite.
4. **Immediate synchronous writes (rare user/admin actions):**
   - `POST /save_apcfg` — saves `apcfg.json` and `tagDB.json`.
   - `POST /save_cfg` — saves `tagDB.json` (alias, rotation, LUT, pull interval, TX power edits).
   - `POST /tag_cmd` (`del` / `purge`) — saves `tagDB.json`.
   - `POST /reboot` and pre-OTA reboot — flushes deferred persistence, then saves `tagDB.json` and `events.json`.

### Impact on ESP32 Flash Lifespan

Standard ESP32 SPI NOR flash is rated for roughly **100,000 program/erase (P/E) cycles per 4 KB sector**. Because `oepl_fs` spans **832 KB (~208 sectors)** and SPIFFS rotates writes across free sectors (wear-leveling):

- **With PSRAM (recommended, e.g., WT32-ETH01 / ESP32-WROVER / ESP32-S3):**
  - Routine tag check-ins: **0 flash writes**.
  - Image uploads & block streaming: **0 flash writes** (buffered in `PsramBuffer`).
  - Worst-case continuous updates (1 `tagDB.json` flush every `5 min` = `288/day` × ~`8 KB` ≈ `2.3 MB/day` ≈ `2.8` partition turnovers/day): **~95+ years** to reach `100,000` P/E cycles (and far longer under typical hourly or daily display schedules).
- **Without PSRAM (SPIFFS fallback):**
  - Pending images are written as `/spiffs/f_<seq>.raw` (typically `4–48 KB` G5-compressed) and queued for deferred deletion via `pending_deletes_`.
  - Even at **100 uploads/day × 20 KB** (~`2 MB/day`), wear remains **100+ years** of flash endurance. PSRAM is still recommended because it eliminates flash-write CPU/cache stalls during concurrent HTTP and 802.15.4 traffic.

> **Power-loss note:** `write_whole_file()` writes `/spiffs/tagDB.json` directly via `fopen("wb")` (not temp-file + rename). The 5-minute coalescing and radio-quiet delay make mid-write power loss rare, and using `/reboot` (instead of pulling power) cleanly flushes both `tagDB.json` and `events.json` beforehand.

---

## Hardware Wiring (ESP32 ↔ TLSR8258)

Connect an ESP32 / ESP32-S3 (boards with **PSRAM** and ≥ 4 MB flash are recommended) to the TLSR8258 coprocessor running [`ap-radio`](../ap-radio/README.md):

| ESP32 Pin (example) | TLSR8258 Pin (`EWN-8258FAT1BA`) | Notes |
| :--- | :--- | :--- |
| `GPIO17` (`uart_tlsr_tx_pin`) | `PB7` (`UART_RX`) | Recommended `1 kΩ` series protection resistor |
| `GPIO36` (`uart_tlsr_rx_pin`) | `PB1` (`UART_TX`) | Recommended `1 kΩ` series protection resistor |
| `GPIO12` (`tlsr_reset_pin`) | `RESET` | Active-LOW hardware reset for recovery & handshake |
| `3.3V` / `GND` | `3.3V` / `GND` | Clean, well-decoupled 3.3 V supply |

> **Note:** UART negotiates at `115200` baud (matching `oepl-ap-base.yaml`) and automatically steps up to `1000000` baud (`OEPL_V2_BAUD`) for high-throughput image and OTA transfers.

---

## Using in an ESPHome Device Config (Compile & Flash)

Device YAML files must use the **ESP-IDF** framework (`type: esp-idf`) and import both the `oepl_ap` component and [`oepl-ap-base.yaml`](oepl-ap-base.yaml):

```yaml
esphome:
  name: oepl-ap
  friendly_name: "OEPL Access Point"

esp32:
  board: wt32-eth01   # or your ESP32 / ESP32-S3 board
  framework:
    type: esp-idf

substitutions:
  uart_tlsr_tx_pin: GPIO17
  uart_tlsr_rx_pin: GPIO36
  tlsr_reset_pin: GPIO12
  ap_alias: "OEPL-AP"

external_components:
  - source:
      type: git
      url: https://github.com/zb87/oepl-tlsr
      ref: main
    components: [oepl_ap]
    refresh: 0s

packages:
  oepl_base:
    url: https://github.com/zb87/oepl-tlsr
    ref: main
    file: esphome/oepl-ap-base.yaml
    refresh: 0s
```

Compile and flash with ESPHome:

```bash
esphome run oepl-ap.yaml
```

### Initial Setup & Verifying the AP

1. Once booted and connected to Ethernet/Wi-Fi, open the embedded Web UI at **`http://<ap-ip>/`** (or `http://oepl-ap.local/` if mDNS is enabled).
2. In Home Assistant, confirm **`OEPL Radio Online`** is `ON` and **`OEPL Radio Info`** shows the TLSR8258 firmware version and selected channel.
3. Choose an IEEE 802.15.4 channel via **`OEPL 802.15.4 Channel`** (or leave on **`Auto`**; channel **`27`** sits above standard 2.4 GHz Wi-Fi channels).
4. **Pairing Tags:** `oepl_ap` always boots with Permit Join **locked**. Enable **`OEPL Permit Join`** (default 300 s window) from Home Assistant or the AP Web UI whenever adding a new tag.

`oepl-ap-base.yaml` exposes Home Assistant entities for `OEPL Radio Online`, `OEPL Radio Info`, `OEPL Known Tags`, `OEPL Pending Transfers`, `OEPL Radio RX/TX Frames`, `OEPL Storage Free`, `OEPL Permit Join` (switch + remaining-seconds sensor), `OEPL 802.15.4 Channel`, `OEPL TX Power`, and `Power-Cycle TLSR8258 Radio`.

### Multi-Function Boards (Optional Child Sub-Device)

On boards that combine OEPL AP with another primary feature (e.g., ComfoAir V2 or Doorman V2), opt into [`oepl-ap-subdevice.yaml`](oepl-ap-subdevice.yaml) alongside `oepl-ap-base.yaml` to group all 12 OEPL AP entities under a dedicated Home Assistant child device (`relation: child`) and trim redundant `"OEPL "` prefixes from entity names:

```yaml
packages:
  oepl_base:
    url: https://github.com/zb87/oepl-tlsr
    ref: main
    files:
      - esphome/oepl-ap-base.yaml
      - esphome/oepl-ap-subdevice.yaml
    refresh: 0s
```

By default, the sub-device name follows `${ap_alias}`. Set the `oepl_device_name` substitution in your board YAML to override it. Standalone OEPL AP configs that only include `oepl-ap-base.yaml` remain single-device.

---

## Firmware OTA Updates (Radio & Tags)

- **TLSR8258 AP Radio OTA:** Push `ap-radio/bin/oepl_tlsr_ap.bin` directly over HTTP from the repo root:
  ```bash
  make ota AP_HOST=oepl-ap.local
  ```
  (Or upload via the AP Web UI / `POST http://<ap-ip>/tlsr_ota`.)
- **Online Stable Firmware Updates (`Updates` tab):** Click **Check for Updates** in the AP Web UI to fetch the latest stable `manifest.json` from GitHub Releases (`https://github.com/zb87/oepl-tlsr/releases/latest/download/manifest.json`, overridable via `manifest_url` in `oepl_ap:`). Supports one-click download, SHA-256 + Telink CRC-32 verification, and OTA updates for the TLSR8258 AP radio and connected tags (including exact `IMAGE_TYPE` matching via `adr.reserved[2..3]`, legacy `hwType` fallback, and batch updates for outdated tags).
- **Manual Tag Wireless OTA:** Upload a matching `tag/bin/tlsr-oepl-<target>.bin` in the AP Web UI or via `POST http://<ap-ip>/tag_ota`. Dual-bank validation and `IMAGE_TYPE` checks prevent bricking or flashing the wrong display driver.

---

## Previewing Changes to `web_ui.html` Without Flashing

Use [`tools/preview_ui_proxy.mjs`](tools/preview_ui_proxy.mjs) (zero dependencies, Node.js built-ins only) to serve your local `web_ui.html` while forwarding all API and WebSocket (`/ws`) requests to a live OEPL AP:

```bash
node esphome/tools/preview_ui_proxy.mjs --port 8088 --target http://oepl-ap.local
```

### How It Works
- `GET /` and `GET /index.html` re-read [`components/oepl_ap/web_ui.html`](components/oepl_ap/web_ui.html) from disk on every request with `Cache-Control: no-store`. Edit `web_ui.html` and refresh the browser to see changes immediately.
- All other HTTP endpoints and `/ws` WebSocket upgrades are proxied live to `--target` using minimal headers and `Connection: close` on HTTP requests so ESP-IDF `httpd` neither rejects large browser/proxy headers (`431`) nor exhausts its socket pool.

### Options & Environment Variables

| Flag | Env Var | Default | Description |
| :--- | :--- | :--- | :--- |
| `--port` | `PORT` | `8088` | Local HTTP/WS port to listen on |
| `--host` | `HOST` | `0.0.0.0` | Local bind address |
| `--target` | `OEPL_AP_URL` | `http://oepl-ap.local` | Base URL of the live OEPL AP |
| `--html` | `OEPL_HTML_PATH` | `esphome/components/oepl_ap/web_ui.html` | Path to the HTML template to serve |

- **Local access**: open `http://localhost:8088/` (or `http://<host-ip>:8088/`).
- **Permanent deploy**: once satisfied with your UI edits, build and flash the ESPHome firmware normally—`__init__.py` embeds `web_ui.html` directly into the binary.

---

## Running Host Unit Tests

Run the ESP32 AP component C++ unit tests on the host (no ESP32 hardware required):

```bash
make -C esphome/tests test
```

Or run all repository test suites (Tag, AP Radio, and ESP32 AP) from the repo root:

```bash
make test
```

*(Note: `esphome/tests/Makefile` expects ESP-IDF's `cJSON` under `$(HOME)/.platformio/packages/framework-espidf/components/json/cJSON`. Override with `make -C esphome/tests CJSON_DIR=/path/to/cJSON test` if stored elsewhere.)*

---

## Tips & Troubleshooting

- **ESP-IDF only:** `oepl_ap` uses `esp_http_server` WebSockets, SPIFFS, and `app_update` APIs — Arduino framework is not supported.
- **Flash size:** `__init__.py` reserves an `832 KB` (`0xD0000`) SPIFFS partition named `oepl_fs`, so use an ESP32 module with at least **4 MB flash**.
- **PSRAM reduces flash wear:** On PSRAM-equipped boards (e.g., ESP32-WROVER / WT32-ETH01 / ESP32-S3), pending uploads buffer in PSRAM instead of wearing SPIFFS.
- **Symlinks in `components/oepl_ap/`:** The `oepl_*.{h,c}` and `tlsr_ota.{h,c}` files inside `components/oepl_ap/` are symlinks to `shared/`. Keep git symlinks enabled so ESPHome builds compile cleanly.
- **Radio unresponsive?** Press **`Power-Cycle TLSR8258 Radio`** in Home Assistant to pulse `tlsr_reset_pin` and re-run the `115200 → 1 Mbaud` handshake.
- **Avoid 2.4 GHz congestion:** Channel `27` (`2485 MHz`) sits clear of standard Wi-Fi 1/6/11 and most Zigbee channels.

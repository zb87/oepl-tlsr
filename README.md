# OpenEPaperLink TLSR8258 Stack (`oepl-tlsr`)

[![Build TLSR8258 Firmware](https://github.com/zb87/oepl-tlsr/actions/workflows/tlsr-firmware.yml/badge.svg)](https://github.com/zb87/oepl-tlsr/actions/workflows/tlsr-firmware.yml)

## Overview

`oepl-tlsr` is a complete, end-to-end **native IEEE 802.15.4 OpenEPaperLink (OEPL)** stack built around **Telink TLSR8258 / TLSR8359** electronic shelf label (ESL) tags, an **ESP32 / ESPHome** Access Point with a TLSR8258 radio coprocessor, a plugin-driven **Node.js e-paper hub (`epaper-hub`)**, and companion **3D-printable enclosures** and **PCBs**.

```text
  ┌─────────────────┐    HTTP /rawupload     ┌──────────────────┐   UART v2 (1 Mbaud)   ┌─────────────────┐
  │   epaper-hub    │ ─────────────────────► │   ESP32 /        │ ◄───────────────────► │  TLSR8258 AP    │
  │   (hub/)        │ ◄───────────────────── │   ESPHome AP     │    COBS + CRC-16      │  Radio (ap-     │
  │   Layouts, G5   │     /get_db, /ap_stats │   (esphome/)     │                       │  radio/)        │
  └─────────────────┘                        └──────────────────┘                       └────────┬────────┘
                                                                                                 │ IEEE 802.15.4
                                                                                                 │ OEPL (Ch 27)
                                                                                                 ▼
                                                                                        ┌─────────────────┐
                                                                                        │  TLSR8258 ESL   │
                                                                                        │  Tags (tag/)    │
                                                                                        │  2.13" – 7.5"   │
                                                                                        └─────────────────┘
```

### Repository Map

| Folder | Description | Documentation |
| :--- | :--- | :--- |
| **`ap-radio/`** | Bare-metal TLSR8258 IEEE 802.15.4 AP radio coprocessor firmware (`oepl_tlsr_ap.bin`) with 6 × 4 KB block cache & UART v2 link | [`ap-radio/README.md`](ap-radio/README.md) |
| **`esphome/`** | Reusable ESPHome `oepl_ap` external component, board-agnostic package (`oepl-ap-base.yaml`), embedded Web UI, and host C++ tests | [`esphome/README.md`](esphome/README.md) |
| **`tag/`** | Bare-metal ultra-low-power OEPL tag firmware for Hanshow Stellar & BLOZI Endor BWR tags (`m3na`, `xm3na`, `xl3na`, `endor0420`, `endor0750`, `endor0750-nfc`), incl. Selective G5 (`0x32`) multi-region refresh | [`tag/README.md`](tag/README.md) |
| **`hub/`** | Extensible plugin-driven e-paper display hub (`epaper-hub`) with visual Layout Editor, automatic multi-region Selective G5 (`0x32`) diffing, Swiss Weather (MeteoSwiss direct), Swiss Stationboard (OJP 2.0 direct), Preview Studio, and multi-AP routing | [`hub/README.md`](hub/README.md) |
| **`shared/`** | Single source of truth for OEPL radio protocols (`oepl_proto.h`, `oepl_radio_v2.h`), 2D G5 compression (`oepl_g5.{h,c}`), and dual-bank OTA (`tlsr_ota.{h,c}`) | [`shared/README.md`](shared/README.md) |
| **`sdk/`** | Shared minimal Telink TLSR8258 bare-metal SDK and `tl_check_fw.py` firmware patcher | [`sdk/README.md`](sdk/README.md) |
| **`case/`** | Support-free parametric `build123d` snap-fit enclosures and slide-in sleeves with print-ready STLs (`endor0420`, `endor0750`, `xm3na`) | [`case/README.md`](case/README.md) |
| **`pcb/`** | Companion EasyEDA Pro (`.eprj3`) PCB projects for USB-C LiPo charging, UART programming, and XM3N@ dual buttons, with Gerber/BOM/PnP/STEP exports | [`pcb/README.md`](pcb/README.md) |

### Supported Tag Hardware

| Make Target | Board | Display & Controller | OEPL `hwType` | `IMAGE_TYPE` | Output Binary |
| :--- | :--- | :--- | :---: | :---: | :--- |
| `m3na` | Hanshow Stellar-M3N@ (`E31HA`) | 2.13" 250×122 BWR (`UC8253` / `UC8151D`-family) | `0x45` | `0x0231` | `tag/bin/tlsr-oepl-m3na.bin` |
| `xm3na` | Hanshow Stellar-XM3N@ (`E31A`) | 2.66" 296×152 BWR (`SSD1680`) | `0x56` | `0x0226` | `tag/bin/tlsr-oepl-xm3na.bin` |
| `xl3na` | Hanshow Stellar-XL3N@ (`E31PA`) | 4.2" 400×300 BWR (`UC8276` / `UC8176`-family) | `0x63` | `0x0242` | `tag/bin/tlsr-oepl-xl3na.bin` |
| `endor0420` | BLOZI Endor 4.2" (`Endor-0420`) | 4.2" 400×300 BWR (`SSD1683`) | `0x63` | `0x0243` | `tag/bin/tlsr-oepl-endor0420.bin` |
| `endor0750` | BLOZI Endor 7.5" (`Endor-0750`) | 7.5" 800×480 BWR (`IL0371`-family, 1-byte CDI) | `0x36` | `0x0244` | `tag/bin/tlsr-oepl-endor0750.bin` |
| `endor0750-nfc` | BLOZI Endor 7.5" NFC (`Endor-0750-NFC`) | 7.5" 800×480 BWR (`UC8179`, 2-byte CDI) | `0x36` | `0x0245` | `tag/bin/tlsr-oepl-endor0750-nfc.bin` |

---

## Getting Started

Follow these three steps to bring up a complete wireless e-paper system from bare hardware to live dashboards.

### Step 1: Build an AP and Add to the Network

An Access Point consists of two parts: a **TLSR8258 radio coprocessor** wired over UART to an **ESP32 / ESP32-S3 host** running ESPHome (`ESP-IDF` framework).

1. **Compile & SWS-flash the radio coprocessor** (`oepl_tlsr_ap.bin`) onto your TLSR8258 module (e.g., `EWN-8258FAT1BA`). Back up factory flash first so crystal trim and MAC stay intact.
2. **Wire the TLSR8258 to your ESP32** (TX/RX crossover via `1 kΩ` resistors, `RESET`, `3.3V`, `GND`).
3. **Flash your ESPHome AP config** importing `oepl_ap` and `oepl-ap-base.yaml` from this repo (`https://github.com/zb87/oepl-tlsr`).
4. **Verify online status** in Home Assistant (`OEPL Radio Online` = `ON`) and open the embedded AP Web UI at `http://<ap-ip>/`.

Detailed guides:
- Radio coprocessor build, wiring, SWS flash & UART OTA → [`ap-radio/README.md`](ap-radio/README.md)
- ESPHome YAML config, Home Assistant entities, Web UI & troubleshooting → [`esphome/README.md`](esphome/README.md)

### Step 2: Make a Tag and Connect to the AP

Prepare one or more supported Hanshow or BLOZI ESL tags and pair them to your AP:

1. **Back up the tag's 512 KB stock flash** over 1-wire SWS (`PA7`) before writing anything (preserves factory MAC and 24 MHz crystal calibration).
2. **Compile & flash the matching target** (`m3na`, `xm3na`, `xl3na`, `endor0420`, `endor0750`, or `endor0750-nfc`) using `make -C tag flash`.
3. **(Optional) Build power/button mods & print an enclosure** using the companion EasyEDA Pro PCBs and support-free `build123d` / STL cases.
4. **Pair the tag**: Turn on **OEPL Permit Join** on your AP (it boots locked for security), power on the tag (or tap NFC on NFC-equipped boards), and wait for it to discover the AP and appear in the AP Web UI.

Detailed guides:
- Tag build, SWS flash, partition map, OTA & pairing → [`tag/README.md`](tag/README.md)
- Per-board PCB photos, pinouts & datasheets → [`tag/reference/README.md`](tag/reference/README.md)
- Parametric 3D enclosures & print-ready STLs → [`case/README.md`](case/README.md)
- Companion USB-C charger / UART / button PCBs → [`pcb/README.md`](pcb/README.md)

### Step 3: Install Hub and Configure Hub

`epaper-hub` is a Node.js 24+ service with a React Web UI that renders crisp, quantized e-paper layouts and pushes updates to all bound tags across one or more APs:

1. **Install & start**: `cd hub && cp .env.example .env && npm install && npm run dev` (or `npm run build && npm start` / PM2).
2. **Register your AP(s)** under **Access Points** and run **Test Connection** + **Sync Tags**.
3. **Configure Plugin Settings**:
   - **Swiss Weather** queries MeteoSwiss directly (just set your postal code, default `800100`).
   - **Swiss Stationboard** queries the official Open Transport Data Switzerland OJP 2.0 API (apply for a free API key at [opentransportdata.swiss](https://opentransportdata.swiss) and paste it into the masked **OJP 2.0 API Key** field).
4. **Bind tags to layouts** in **Displays**, tune color mode / rotation / LUT / schedule, and preview pixel-exact output in **Preview Studio**.

Detailed guide:
- Installation, env vars, plugin settings, REST API, plugin SDK & deployment → [`hub/README.md`](hub/README.md)

---

## Build, Test & Flash

### Pre-built Firmware

Pre-compiled TLSR8258 `.bin` binaries (all 6 tag targets + `oepl_tlsr_ap.bin`), `manifest.json`, and `SHA256SUMS.txt` are built automatically by GitHub Actions and published to [GitHub Releases](https://github.com/zb87/oepl-tlsr/releases):

- **Automatic versioned releases (`fw-tag<X.YY>-ap<A.B.C>`):** Whenever the decimal version in [`tag/src/version_cfg.h`](tag/src/version_cfg.h) or [`ap-radio/src/version_cfg.h`](ap-radio/src/version_cfg.h) is bumped on `main`, a formal bundled release containing all 7 binaries is created automatically (marked `Latest`).
- **Rolling pre-release (`latest`):** Updated on every firmware change pushed to `main`.
- **OTA manifest CDN URL (for future ESP32 auto-update checks):** `https://github.com/zb87/oepl-tlsr/releases/latest/download/manifest.json` (stable) or `https://github.com/zb87/oepl-tlsr/releases/download/latest/manifest.json` (rolling `main`).

ESP32 host firmware is not pre-built because it depends on your specific ESP32 board configuration under [`esphome/`](esphome/README.md).

### Prerequisites

- **Firmware builds (`tag/`, `ap-radio/`):** Telink `tc32-elf-gcc` (default `/opt/tc32/bin/tc32-elf-gcc`) and Python 3. See [`sdk/README.md`](sdk/README.md).
- **Host unit tests:** Native `gcc`, `g++`, `make`, and ESP-IDF's `cJSON` (for `esphome/tests`).
- **Flashing:** Telink SWS programmer (`TlsrPgm.py` / `tlsr-flasher`) for initial flashes; HTTP/Wi-Fi/Ethernet for subsequent OTA updates.
- **Hub (`hub/`):** Node.js 24+ (uses built-in `node:sqlite`).

### Common Commands

```bash
# Run all 3 host unit test suites (Tag RF loopback, AP radio v2/OTA, ESP32 AP C++)
make test

# Build all 6 tag binaries + AP radio coprocessor binary
make all

# Build a single tag target (optional DEBUG=1: PB1 UART on Hanshow, SWS Printf on Endor; DEBUG_PROTO=1: custom wireless debug commands & return logs, see tag/docs/debug-protocol.md)
make tag TARGET=m3na

# Build only the AP radio coprocessor
make ap-radio

# Initial SWS flash of a tag (ALWAYS back up stock flash first — see tag/README.md)
make -C tag flash TARGET=m3na SERIAL_PORT=/dev/ttyUSB0 TLSRPGM=TlsrPgm.py

# Build and push AP radio firmware over HTTP UART OTA via ESP32
make ota AP_HOST=oepl-ap.local

# Test & build epaper-hub
cd hub && npm test && npm run build
```

---

## Credit and License

### Credits & Acknowledgments

- **[OpenEPaperLink](https://github.com/OpenEPaperLink/OpenEPaperLink)** — Native IEEE 802.15.4 ESL protocol design, `oepl-radio-v2` wire protocol, G5 compression concepts, and `StreamingQuantizer` inspiration.
- **Telink Semiconductor** — TLSR8258 bare-metal SDK drivers (`sdk/`).
- **pvvx / atc1441 & TLSR community** — `tl_check_fw.py`, `TlsrMemInfo.py`, and Telink SWS flashing/reverse-engineering tooling (`tlsr-flasher` / `TlsrPgm.py`).
- **Larry Bank / BitBank Software** — [`OneBitDisplay`](tag/src/epd/OneBitDisplay.cpp) (Apache-2.0) used for splash rendering on tags.
- **Bundled Fonts (`hub/assets/fonts/`)** — DejaVu Sans (Regular & Bold), WenQuanYi Zen Hei Sharp (`wqy-zenhei.ttc`, GPLv2 with font embedding exception, native 12–16px 1bpp bitmaps), and Noto Sans CJK SC (Regular & Bold).
- **CAD & Data Providers** — [`build123d`](https://github.com/gumyr/build123d) / OpenCASCADE for parametric enclosures, **MeteoSwiss** for public weather data, and **Open Transport Data Switzerland** (`opentransportdata.swiss`) for OJP 2.0 public transit departures.

### License

This repository is licensed under the **Apache License, Version 2.0** — see [`LICENSE`](LICENSE) (and [`sdk/LICENSE.txt`](sdk/LICENSE.txt) for the Telink SDK). Individual third-party assets (such as bundled fonts and vendor display datasheets under `tag/reference/`) remain subject to their respective upstream licenses.

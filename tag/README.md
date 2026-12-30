# `tag` — Bare-Metal TLSR8258 E-Paper Tag Firmware

Ultra-low-power, bare-metal native IEEE 802.15.4 **OpenEPaperLink (OEPL)** firmware for Telink TLSR8258 / TLSR8359 electronic shelf labels (ESLs) from Hanshow and BLOZI.

---

## What It Does

- **Native IEEE 802.15.4 OEPL Client** (`oepl_tag.c`, `radio_802154.c`): Periodic deep-sleep check-in loop (`40 s` default, adaptive backoff up to `30 min`), automatic AP discovery/channel scan, dynamic TX power reporting, and TX success tracking.
- **Lossless G5, Selective G5 & RAW Rendering** (`shared/oepl_g5.c`, `src/epd/`): Streams compressed 2D G5 (`0x31`), multi-region masked **Selective G5 (`0x32`)** across **all 6 tag targets** (`m3na`, `xm3na`, `xl3na`, `endor0420`, `endor0750`, `endor0750-nfc`), or raw bitmaps directly to the e-paper panel with zero full-frame SRAM requirement on constrained displays.
- **Append-Only Rotating Image Cache** (`epd_cache.c`, `ext_flash.c`): Reduces internal SPI flash wear with 4 × 32 KB rotating staging slots (or 16 × 128 KB slots on the Endor 7.5" external `GD25Q16EQ` 2 MB flash).
- **Dual-Bank Wireless OTA** (`ota_flash.c`): Safely receives and validates new firmware in the inactive bank (`0x00000` / `0x40000`) with strict `IMAGE_TYPE` checking.
- **NFC Tap-to-Wake** (`nfc_wake.c`): Runtime auto-detection of `FM11NC08` I2C NFC chips across supported boards to trigger an immediate check-in on tap.
- **First-Boot Splash & Status LEDs** (`epd_splash.c`, `led_pattern.c`): Displays board identity, MAC, and pairing status on boot using `OneBitDisplay`, with configurable RGB status blink patterns.

---

## Supported Hardware

| Make Target | Board | Display & Controller | OEPL `hwType` | `IMAGE_TYPE` | Output Binary | Hardware Reference |
| :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| `m3na` | Hanshow Stellar-M3N@ (`E31HA`) | 2.13" 250×122 BWR (`UC8253` / `UC8151D`-family) | `0x45` | `0x0231` | `bin/tlsr-oepl-m3na.bin` | [`reference/m3na/README.md`](reference/m3na/README.md) |
| `xm3na` | Hanshow Stellar-XM3N@ (`E31A`) | 2.66" 296×152 BWR (`SSD1680`) | `0x56` | `0x0226` | `bin/tlsr-oepl-xm3na.bin` | [`reference/xm3na/README.md`](reference/xm3na/README.md) |
| `xl3na` | Hanshow Stellar-XL3N@ (`E31PA`) | 4.2" 400×300 BWR (`UC8276` / `UC8176`-family) | `0x63` | `0x0242` | `bin/tlsr-oepl-xl3na.bin` | [`reference/xl3na/README.md`](reference/xl3na/README.md) |
| `endor0420` | BLOZI Endor 4.2" (`Endor-0420`) | 4.2" 400×300 BWR (`SSD1683`) | `0x63` | `0x0243` | `bin/tlsr-oepl-endor0420.bin` | [`reference/endor0420/README.md`](reference/endor0420/README.md) |
| `endor0750` | BLOZI Endor 7.5" (`Endor-0750`) | 7.5" 800×480 BWR (`IL0371`-family, 1-byte CDI) | `0x36` | `0x0244` | `bin/tlsr-oepl-endor0750.bin` | [`reference/endor0750/README.md`](reference/endor0750/README.md) |
| `endor0750-nfc` | BLOZI Endor 7.5" NFC (`Endor-0750-NFC`) | 7.5" 800×480 BWR (`UC8179`, 2-byte CDI) | `0x36` | `0x0245` | `bin/tlsr-oepl-endor0750-nfc.bin` | [`reference/endor0750/README.md`](reference/endor0750/README.md) |

### Display Physical Dimensions & Pixel Density

| Size | Make Target(s) | Controller | Resolution (Pixels) | Active Area (mm) | Area (Ratio) | Pixel Pitch (mm) | Pixel Density (Nom. / Active Area) |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :---: |
| **2.13"** | `m3na` | `UC8253` / `UC8151D`-family (`IL0373`) | 250×122 (30,500) | 48.55 × 23.70 | 11.5 cm² (1.0×) | 0.194 × 0.194 | **130.6 / 130.8 PPI** |
| **2.66"** | `xm3na` | `SSD1680` | 296×152 (44,992) | 60.09 × 30.70 | 18.4 cm² (1.6×) | 0.203 × 0.202 | **125.1 / 125.3 PPI** |
| **4.2"** | `xl3na`, `endor0420` | `UC8276` (`UC8176`) / `SSD1683` | 400×300 (120,000) | 84.80 × 63.60 | 53.9 cm² (4.7×) | 0.212 × 0.212 | **119.0 / 119.8 PPI** |
| **5.83"\*** | `endor0583` *(reference datasheet only)* | `JD79686AB` | 648×480 (311,040) | 119.23 × 88.32 | 105.3 cm² (9.2×) | 0.184 × 0.184 | **138.3 / 138.0 PPI** |
| **7.5"** | `endor0750`, `endor0750-nfc` | `IL0371`-family / `UC8179` (`GD7965`) | 800×480 (384,000) | 163.20 × 97.92 | 159.8 cm² (13.9×) | 0.204 × 0.204† | **124.4 / 124.5 PPI** |

- **Density ranking:** `5.83"` (~138 PPI, highest) > `2.13"` (~131 PPI) > `2.66"` (~125 PPI) ≈ `7.5"` (~124.5 PPI) > `4.2"` (~120 PPI, lowest). `xl3na` and `endor0420` share identical 4.2" 4:3 physical dimensions.
- `*` `endor0583` (`JD79686AB`) is listed in [`reference/README.md`](reference/README.md) as a reference datasheet/controller entry and is not yet a buildable Make target.
- `†` 7.5" active area and pitch are from [`reference/endor0750/GDEY075Z08.pdf`](reference/endor0750/GDEY075Z08.pdf) (0.204×0.204 mm, 124 DPI) and [`reference/endor0750/GDEW075Z08.pdf`](reference/endor0750/GDEW075Z08.pdf) (0.205×0.204 mm, 125 DPI); other sizes use typical BWR panel active-area specs (within <1 PPI of nominal-diagonal calculations).

---

## Compiling

> Pre-built `.bin` binaries for all 6 standard tag targets (plus `manifest.json` at `https://github.com/zb87/oepl-tlsr/releases/latest/download/manifest.json`) are published automatically on [GitHub Releases](https://github.com/zb87/oepl-tlsr/releases) whenever `APP_RELEASE`/`APP_BUILD` in [`src/version_cfg.h`](src/version_cfg.h) is bumped on `main` (alongside the rolling `latest` pre-release).

Requires `tc32-elf-gcc` (default `/opt/tc32/bin/tc32-elf-gcc`; override with `TC32PATH=/path/to/tc32/bin`) and Python 3. See [`sdk/README.md`](../sdk/README.md) for toolchain details.

```bash
# Build all 6 tag targets at once
make -C tag all

# Build a single target
make -C tag m3na
make -C tag xm3na
make -C tag xl3na
make -C tag endor0420
make -C tag endor0750
make -C tag endor0750-nfc

# Build with debug logging enabled
#   - Hanshow boards (m3na/xm3na/xl3na): UART TX on PB1
#   - Endor boards (endor0420/endor0750*): SWS Printf (PB1 is used for EPD_CLK)
make -C tag m3na DEBUG=1
make -C tag endor0420 DEBUG=1

# Clean build outputs
make -C tag clean
```

Every build automatically runs `tl_check_fw.py` (patches Telink header & CRC-32) and `make/TlsrMemInfo.py` (prints SRAM/flash usage breakdown).

---

## Initial Flashing (1-Wire SWS)

Connect a Telink SWS programmer (e.g., `TlsrPgm.py` / `tlsr-flasher`) to `3.3V`, `GND`, `RESET`, and `SWS` (`PA7`). See your board's guide under [`reference/README.md`](reference/README.md) for exact test-pad photos and pinouts.

```bash
# 1. ALWAYS back up the 512 KB stock flash first (preserves factory MAC & XTAL trim)
python3 TlsrPgm.py -p /dev/ttyUSB0 rf 0 0x80000 stock_backup.bin

# 2. Remove flash write-protection (if set) and flash firmware at 0x00000 with verify
make -C tag flash TARGET=m3na SERIAL_PORT=/dev/ttyUSB0 TLSRPGM=TlsrPgm.py
```

To restore stock firmware later, run:

```bash
python3 TlsrPgm.py -p /dev/ttyUSB0 unprotect
python3 TlsrPgm.py -p /dev/ttyUSB0 -v wf 0 stock_backup.bin
```

---

## Connecting to an AP & Initial Setup

1. **Power on the tag** (after removing the SWS programmer or power-cycling it). On first boot, the screen refreshes with the OEPL splash showing the board name and device MAC address.
2. **Enable Permit Join on the AP**: For security, `oepl_ap` always boots locked. Turn on **OEPL Permit Join** in Home Assistant or via the AP Web UI (`http://<ap-ip>/`, default 300 s window).
3. **Automatic Discovery**: On boot (or after tapping NFC on NFC-equipped boards), the tag scans IEEE 802.15.4 channels at `+10 dBm`, locks onto your AP, saves the channel + AP MAC into wear-leveled settings (`0x74000`), and switches back to normal TX power (`+3 dBm`).
4. **Verify Check-In**: The tag appears in the AP Web UI's tag table with its `hwType`, RSSI, battery voltage, and firmware version. You can then bind it to a layout in [`epaper-hub`](../hub/README.md).

---

## Wireless OTA Updates

After the initial SWS flash, update tags over the air via the AP Web UI or `POST http://<ap-ip>/tag_ota`:

- Upload the matching `tag/bin/tlsr-oepl-<target>.bin` file.
- The tag validates `IMAGE_TYPE` (prevents flashing the wrong display driver), manufacturer code `0x1141`, and CRC-32 before swapping dual-bank boot flags.
- See [`docs/oepl-protocol.md`](docs/oepl-protocol.md) for the OTA wire protocol details.

---

## 512 KB Internal Flash Partition Map

Unified across all supported boards (`src/board_config.h`):

| Address Range | Size | Purpose |
| :--- | :---: | :--- |
| `0x00000` – `0x1FFFF` | 128 KB | Firmware Bank 0 |
| `0x20000` – `0x3FFFF` | 128 KB | Image Staging (4 × 32 KB rotating slots; 1 × 128 KB fallback on Endor 7.5") |
| `0x40000` – `0x5FFFF` | 128 KB | Firmware Bank 1 (OTA target bank) |
| `0x74000` – `0x75FFF` | 8 KB | Wear-leveled runtime settings (AP channel, AP MAC, intervals) |
| `0x76000` – `0x76FFF` | 4 KB | Factory MAC address *(read-only)* |
| `0x77000` – `0x77FFF` | 4 KB | Factory 24 MHz crystal trim *(read-only)* |
| `0x7F000` – `0x7FFFF` | 4 KB | BLOZI provisioned ESL ID *(read-only)* |

On `endor0750` / `endor0750-nfc`, the external **GD25Q16EQ** (2 MB SPI NOR) provides **16 × 128 KB** rotating image cache slots.

---

## Running Host Unit Tests

```bash
make -C tag test
```

Runs `tests/test_oepl_tag.c` natively on the host with `gcc`, verifying pixel mapping, sleep/backoff timing, RF loopback with the AP MAC, OTA validation, G5 compression (`96 KB → ~4.7 KB` test pattern), Selective G5 multi-region loopback across all 6 boards (`endor0750`, `endor0750-nfc`, `endor0420`, `xl3na`, `xm3na`, `m3na`), rotating cache slots, TX power commands, TX success rate tracking, missed check-in recovery, and LED patterns.

---

## Deep-Dive Documentation

- [`reference/README.md`](reference/README.md) — Per-board teardowns, PCB photos, pinouts, and official controller/panel datasheets (`UC8253`, `SSD1680`, `UC8276`, `SSD1683`, `JD79686AB`, `IL0371`, `UC8179`, `GDEW075Z08`, `GDEY075Z08`)
- [`docs/oepl-protocol.md`](docs/oepl-protocol.md) — Complete OEPL over-the-air protocol specification
- [`docs/checkin-recovery.md`](docs/checkin-recovery.md) — Check-in retry and multi-channel AP scan recovery protocol
- [`docs/flash-wear-and-compression.md`](docs/flash-wear-and-compression.md) — Rotating cache slots, flash wear-leveling, and G5 compression
- [`docs/epd-lut-tuning.md`](docs/epd-lut-tuning.md) — E-paper waveform and LUT tuning guide
- [`docs/power-consumption.md`](docs/power-consumption.md) — Nordic PPK2 deep-sleep, check-in, refresh, and battery-life analysis across all 6 tag targets
- [`docs/debug-protocol.md`](docs/debug-protocol.md) — Bidirectional custom debug protocol (`DEBUG_PROTO=1`), async Retention-RAM logs, and [`tools/tag_debug.py`](../tools/tag_debug.py) agent-loop CLI

---

## Tips & Troubleshooting

- **`m3na` (`UC8253` / `UC8151D`-family, `rev=0008FE`):** Uses 7-byte-group `56 B` LUTs (not 6-byte `IL0373`), `0x50=0x57` white border (fixing legacy `0x97` red border), `0x10=OLD`/`0x13=NEW` in `KW` mode, and keeps reset-default `BTST` on `REG=1`; `G5`/`SelG5` payloads use a `128×250` canvas width with the 6 padding bits masked to `HOLD`. See [`reference/m3na/README.md`](reference/m3na/README.md) and [`docs/epd-lut-tuning.md`](docs/epd-lut-tuning.md).
- **`endor0750` vs `endor0750-nfc`:** Both target the 7.5" 800×480 display (`hwType 0x36`), but differ in `EPD_UC8179_LEGACY_1B_CDI` (non-NFC `IL0371`-family 1-byte CDI vs NFC `UC8179` 2-byte CDI). If colors appear inverted or washed out, try the other variant.
- **`xm3na` display variants (`DEPG0266RWS800F1HPH0` vs `YS4266JS064`):** Both 2.66" panels use `SSD1680`, but `YS4266JS064` leaves `0x01` (MUX) and `0x44` (RAM X window) unprogrammed in OTP and renders random noise if they are omitted. `src/epd/epd_ssd1680.c` explicitly writes both registers so a single `xm3na` build drives both variants; see [`reference/xm3na/README.md`](reference/xm3na/README.md).
- **Blue LED shares `PA7` (SWS) on Hanshow boards:** Leave `PA7` in `AS_SWIRE` default mode when not flashing; avoid holding the programmer connected during normal low-power measurements.
- **`DEBUG=1` on Endor boards:** `PB1` drives `EPD_CLK` on `endor0420` and `endor0750*`, so `DEBUG=1` automatically routes logs over **1-wire SWS Printf** instead of UART TX.
- **Keep factory calibration sectors:** Never run a full-chip erase without backing up `0x76000`–`0x77FFF`. Missing XTAL trim can shift the 2.4 GHz carrier off-channel and prevent AP check-ins.
- **Battery considerations:** Hanshow `m3na`/`xm3na`/`xl3na` ship with coin cells (e.g., CR2450), while Endor boards are commonly modded with a 523450 LiPo + 3.3 V LDO (see [`pcb/`](../pcb/README.md) and [`case/`](../case/README.md)). High-frequency refresh rates and `+10 dBm` scans drain coin cells quickly.

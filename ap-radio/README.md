# `ap-radio` — TLSR8258 IEEE 802.15.4 AP Radio Coprocessor

Bare-metal firmware for the Telink **TLSR8258** (`TLSR8258F1KAT32` / Earda `EWN-8258FAT1BA`) acting as the IEEE 802.15.4 radio coprocessor for an **OpenEPaperLink (`oepl-tlsr`)** Access Point. It pairs over UART with an ESP32/ESPHome host running [`esphome/components/oepl_ap`](../esphome/README.md).

---

## What It Does

- **Native IEEE 802.15.4 OEPL MAC** (`oepl_mac.c`, `radio_802154.c`): Handles tag beacons/check-ins, data requests, block transfers, and ACK/pending signaling (`OEPL_AP_HW_TYPE = 0xF8`, `IMAGE_TYPE = 0x02F8`).
- **6 × 4 KB Static Block Cache** (`block_cache.c`): Prefetches and serves 4 KB data blocks directly from 24,948 bytes of static TLSR8258 SRAM for fast, jitter-free radio bursts (`OEPL_CACHE_NUM_BLOCKS = 6`).
- **UART v2 Link** (`v2_link.c`, [`shared/oepl_radio_v2.h`](../shared/oepl_radio_v2.h)): COBS + CRC-16/CCITT-FALSE framed link with ACK/retry. Negotiates at `115200` baud and switches automatically to `1000000` baud (default `1 Mbaud`; compile with `BAUD=2000000` for stock upstream `ESP32_AP-Flasher` interop).
- **Security & Allow-List**: Enforces host-synced Permit Join and an allow-list of up to `128` known tag MACs (`OEPL_MAX_ALLOW_LIST`) plus `64` concurrent pending transfers (`OEPL_MAX_PENDING_MACS`).
- **Auto-Channel Scan**: Supports manual channels (`11`, `15`, `20`, `25`, `26`, `27`) or automatic quiet-channel selection (default Ch `27` = `2485 MHz`, `+10 dBm`).
- **Dual-Bank UART OTA**: Supports safe in-field firmware updates over UART (`0x00000` / `0x40000`) using [`shared/tlsr_ota.c`](../shared/tlsr_ota.c).

---

## Directory Layout

| Path | Description |
| :--- | :--- |
| `Makefile` | Build, host test, SWS flash, and HTTP UART-OTA rules |
| `src/board_ewn8258.h` | Pinout, clock, flash map, and capacity definitions for `EWN-8258FAT1BA` |
| `src/main.c` | Radio coprocessor main loop, handshake, and OTA dispatch |
| `src/oepl_mac.{c,h}` | IEEE 802.15.4 OEPL MAC frame construction and parsing |
| `src/radio_802154.{c,h}` | Low-level TLSR8258 802.15.4 RF driver wrapper |
| `src/v2_link.{c,h}` | COBS + CRC-16 UART v2 framing, windowing, and retries |
| `src/block_cache.{c,h}` | 6 × 4 KB SRAM block cache for tag image & OTA transfers |
| `src/uart_hal.{c,h}` | TLSR8258 DMA UART driver |
| `src/libc_mini.c` | Minimal freestanding libc helpers |
| `src/version_cfg.h` | Telink header metadata (`IMAGE_TYPE = 0x02F8`, `FILE_VERSION`) |
| `tests/test_tlsr_proto.c` | Host unit test suite (COBS/CRC, v2 handshake, OTA, channel scan) |

---

## Hardware Wiring & Pinout

Defined in [`src/board_ewn8258.h`](src/board_ewn8258.h) for a 48 MHz TLSR8258F1KAT32 module with 1 MB SPI NOR flash:

| TLSR8258 Pin | Signal | Notes |
| :--- | :--- | :--- |
| `PB1` | `UART_TX` | Connect to ESP32 UART `RX` (via `1 kΩ` series protection resistor) |
| `PB7` | `UART_RX` | Connect to ESP32 UART `TX` (via `1 kΩ` series protection resistor) |
| `RESET` | `RST` | Active-LOW; connect to ESP32 `tlsr_reset_pin` for recovery/handshake |
| `PA7` | `SWS` | 1-wire Telink debug/flashing pin (used only for initial SWS flash) |
| `3.3V` / `GND` | Power | Clean 3.3 V supply (decoupled close to module) |

See the [1 MB Internal Flash Partition Map](#1-mb-internal-flash-partition-map) below for factory calibration and dual-bank OTA addresses (**do not erase** `0xFE000`–`0xFFFFF`).

---

## ESP32 ↔ AP Radio Communication (UART v2 Protocol)

The ESP32 host ([`esphome/components/oepl_ap/v2_transport.cpp`](../esphome/components/oepl_ap/v2_transport.cpp)) and the TLSR8258 radio coprocessor (`src/v2_link.c`, `src/oepl_mac.c`) communicate over the wire protocol defined in [`shared/oepl_radio_v2.h`](../shared/oepl_radio_v2.h).

### Boot & Handshake Sequence

```text
   ESP32 Host (V2Transport)                    TLSR8258 Radio (oepl_mac / v2_link)
   ────────────────────────                    ───────────────────────────────────
                                  (boot @ 115200)  ◄── prints "RES>RDY>"
   ── "RDY?" (@ 115200) ─────────────────────────► ◄── "ACK>"
   ── "NFO?" (@ 115200) ─────────────────────────► ◄── "ACK>...NOP>..CAP><hex16>"
   ── "FRM1" (@ 115200) ─────────────────────────► ◄── "ACK>", wait 20 ms, switch to 1 Mbaud
   (switch to OEPL_V2_BAUD, default 1000000)
   ── V2_HELLO (proto 2.1, wantedCaps) ──────────► ◄── V2_HELLO_REPLY (fw, 0xF8, MAC, caps,
                                                        maxPayload=256, cacheKb=24,
                                                        pendingSlots=64)
   ── V2_OTA_INFO ───────────────────────────────► ◄── V2_OTA_INFO_REPLY
   ── V2_SET_CONFIG (ch, power, lock/auto) ──────► ◄── V2_ACK
   ── V2_ALLOW_CLEAR + V2_ALLOW_ADD (batches) ───► ◄── V2_ACK
   ── V2_SET_PENDING (per pending tag/policy) ───► ◄── V2_ACK
                        [ Link ONLINE — Heartbeat every 1 s ]
```

### COBS + CRC-16 Framing & Reliability

- **Frame layout:** `[type (1B) | seq (1B) | flags (1B) | payload (0..256B) | CRC-16/CCITT-FALSE (2B)]`, COBS-encoded and terminated with a single `0x00` delimiter byte.
- **Stop-and-wait reliability:** Every Host → Radio command is sequence-numbered and answered with `V2_ACK`, `V2_NAK` (error code), or a typed reply (`V2_HELLO_REPLY`, `V2_STATUS`, `V2_OTA_*_REPLY`). Duplicate retransmits are detected and answered without re-executing side effects.
- **Timeouts & retries:** `V2_ACK_TIMEOUT_MS = 30 ms` (`1000 ms` during flash-erasing OTA commands), up to `V2_RETRIES = 3`.
- **Async event queue (`v2_link.c`):** Radio → Host events are queued asynchronously; urgent events (`V2_DATA_NEEDED`) jump ahead of routine events (`V2_CHECKIN`, `V2_BLOCK_SERVED`, `V2_XFER_COMPLETE`, `V2_XFER_TIMEOUT`, `V2_TAG_RETURN_DATA`, `V2_LOG`).

### Heartbeat & Link-Loss Recovery

- The ESP32 sends `V2_HEARTBEAT` every `1 s` (`V2_HEARTBEAT_MS`); the radio replies with `V2_STATUS` (uptime, active channel, TX power, pending/idle counts, cache usage KB, RF/UART error counters).
- If no valid frame arrives within `5 s` (`V2_LINK_LOST_MS`, extended to `15 s` during OTA), the radio automatically:
  1. Aborts any in-progress OTA transfer.
  2. Stops v2 framing and clears its volatile allow-list and lock mode.
  3. Drops back to `115200` baud ASCII mode ready for a clean re-handshake (and the ESP32 can also hard-reset it via `tlsr_reset_pin`).

### Message Reference

| Direction | Message | Purpose |
| :--- | :--- | :--- |
| Host → Radio | `V2_HELLO` | Start binary v2 session & negotiate capability bits |
| Host → Radio | `V2_HEARTBEAT` | 1 s keepalive; returns `V2_STATUS` telemetry |
| Host → Radio | `V2_SET_CONFIG` | Set channel (or `Auto` scan + force rescan), TX power (`-8..+10 dBm`), lock/Permit Join mode |
| Host → Radio | `V2_ALLOW_CLEAR` / `V2_ALLOW_ADD` / `V2_ALLOW_REMOVE` | Sync known tag MAC allow-list (up to 128 MACs) |
| Host → Radio | `V2_SET_PENDING` / `V2_CANCEL_PENDING` | Queue/cancel pending image, OTA, or `DATATYPE_NOUPDATE` sleep-policy entries |
| Host → Radio | `V2_DATA_CHUNK` / `V2_DATA_DROP` | Upload ≤ `240 B` chunks into the 4 KB SRAM block cache, or evict a `dataVer` |
| Host → Radio | `V2_OTA_INFO` / `BEGIN` / `DATA` / `COMMIT` / `ABORT` | Dual-bank TLSR8258 firmware OTA over UART |
| Radio → Host | `V2_CHECKIN` | Tag checked in (includes MAC, RSSI/LQI, battery, `hwType`, answered `dataVer`) |
| Radio → Host | `V2_DATA_NEEDED` | **Urgent:** cache miss on a tag block request — stream block immediately |
| Radio → Host | `V2_BLOCK_SERVED` | Completed an RF block burst from SRAM cache — trigger prefetch ahead |
| Radio → Host | `V2_XFER_COMPLETE` / `V2_XFER_TIMEOUT` | Tag finished transfer (`PKT_XFER_COMPLETE`) or pending TTL expired |
| Radio → Host | `V2_TAG_RETURN_DATA` / `V2_LOG` | Forwarded tag telemetry / radio diagnostic log |

---

## How `ap-radio` Caches ESP32 Config & Transfer Data (SRAM Architecture)

`ap-radio` treats the **ESP32 as the persistent source of truth** and keeps **all runtime state in volatile TLSR8258 SRAM** — it never writes config, tag lists, or image blocks to TLSR8258 flash (zero flash wear, instant boot).

### State Mirroring on Every Reconnect

The ESP32 persists configuration and tags in SPIFFS (`/spiffs/apcfg.json`, `/spiffs/tagDB.json`) and re-hydrates the radio every time the UART link enters `ONLINE` in this order:

1. **`V2_OTA_INFO`** — Checks the active flash bank (`0x00000` vs `0x40000`) and OTA readiness.
2. **`V2_SET_CONFIG`** — Pushes active IEEE 802.15.4 channel (or `Auto` scan mode), TX power, and lock state (`V2_LOCK_LOCKED` vs Permit Join).
3. **`V2_ALLOW_CLEAR` + batched `V2_ALLOW_ADD`** — Loads up to `128` allowed tag MAC addresses (kept in sync incrementally via `V2_ALLOW_ADD` / `V2_ALLOW_REMOVE` when tags join or are deleted).
4. **`V2_SET_PENDING`** — Mirrors up to `64` pending transfer slots (`availDataInfo`, `dataVer`, `dataSize`, `dataType`, `nextCheckin`, TTL `attemptsLeft`), including `DATATYPE_NOUPDATE` sleep-interval policy updates.

Because config and pending metadata live in SRAM:
- When a tag sends `PKT_AVAIL_DATA_REQ`, the radio checks the allow-list and pending table **locally and replies immediately** over 802.15.4 without waiting for a UART round-trip, then reports `V2_CHECKIN` to the ESP32 asynchronously.
- Concurrent tag transfers are serialized: if another tag is actively pulling blocks, competing check-ins receive a short deferred `nextCheckIn` so RF bursts never collide.
- A periodic housekeeping loop decrements pending slot TTLs (`attemptsLeft`), emitting `V2_XFER_TIMEOUT` and releasing unused cache slots on expiration.

### 6 × 4 KB SRAM Block Cache & Predictive Prefetching

`src/block_cache.c` implements a static, zero-malloc **6-slot LRU cache** (`6 × 4,158 B = 24,948 B` SRAM) storing 4 KB OEPL transfer blocks keyed by `(dataVer, blockId)`:

- **Warm preload on check-in:** When `V2_CHECKIN` reports an active pending transfer (`dataType != DATATYPE_NOUPDATE` / `COMMAND_DATA`), the ESP32 immediately preloads the first **2 blocks** (`kPreloadLargeBlocks = 2`) in ≤ `240 B` `V2_DATA_CHUNK` frames (`kChunkWindow = 3` in flight on the host; `V2_CHUNK_WINDOW = 4` protocol max) while the tag prepares its flash.
- **Cache hit (fast path):** On RF `PKT_BLOCK_REQUEST` / `PKT_BLOCK_PARTIAL_REQUEST`, the radio **pins** the matching slot (`cache_pin`) so LRU eviction cannot overwrite it mid-burst, transmits all requested parts directly from SRAM, unpins, and emits `V2_BLOCK_SERVED`. The ESP32 updates its shadow cache (`radio_cache_shadow_`) and prefetches up to **2 blocks ahead** (`kPrefetchAheadBlocks = 2`).
- **Cache miss (on-demand recovery):** If the requested block is not yet complete in SRAM, the radio sends the tag a `pleaseWaitMs` ACK and queues an **urgent `V2_DATA_NEEDED`** event. The ESP32 streams that block immediately and prefetches ahead.
- **Automatic cleanup:** When a block finishes, a transfer completes (`V2_XFER_COMPLETE`), a pending entry is canceled (`V2_CANCEL_PENDING`), or a TTL expires, `drop_unused_data()` frees any cache slots whose `dataVer` is no longer referenced by any pending slot (and the ESP32 can also send `V2_DATA_DROP` explicitly).

---

## Prerequisites & Compiling

> A pre-built `oepl_tlsr_ap.bin` (1 Mbaud, plus `manifest.json` at `https://github.com/zb87/oepl-tlsr/releases/latest/download/manifest.json`) is published automatically on [GitHub Releases](https://github.com/zb87/oepl-tlsr/releases) whenever `AP_VER_MAJOR`/`AP_VER_MINOR`/`AP_VER_PATCH` in [`src/version_cfg.h`](src/version_cfg.h) is bumped on `main` (alongside the rolling `latest` pre-release).

Install the **Telink TC32 cross-compiler** (`tc32-elf-gcc`) and Python 3 (for [`sdk/tools/tl_check_fw.py`](../sdk/tools/tl_check_fw.py)). By default the Makefile looks for `/opt/tc32/bin/tc32-elf-gcc`; override with `COMPILE_PREFIX` if installed elsewhere. See [`sdk/README.md`](../sdk/README.md) for toolchain notes.

```bash
# Build default firmware (1 Mbaud UART v2) -> ap-radio/bin/oepl_tlsr_ap.bin
make -C ap-radio

# Build for stock upstream ESP32_AP-Flasher (2 Mbaud)
make -C ap-radio BAUD=2000000

# Override compiler prefix if needed
make -C ap-radio COMPILE_PREFIX=/path/to/tc32/bin/tc32

# Clean build artifacts
make -C ap-radio clean
```

The build runs `tl_check_fw.py` automatically to insert the Telink boot magic (`0x5D 0x02`), padded length, and CRC-32 checksum.

---

## Initial Flashing (1-Wire SWS)

Initial flashing requires a Telink SWS programmer (such as `TlsrPgm.py` / `tlsr-flasher`) wired to `3.3V`, `GND`, `RESET`, and `SWS` (`PA7`).

```bash
# 1. Recommended: back up the full 1 MB factory flash first
python3 TlsrPgm.py -p /dev/ttyUSB0 rf 0 0x100000 ap_factory_backup.bin

# 2. Build and flash at address 0x00000
make -C ap-radio flash SERIAL_PORT=/dev/ttyUSB0 TLSRPGM=TlsrPgm.py
```

If `TlsrPgm.py` is not on your `PATH`, pass `TLSRPGM=/path/to/TlsrPgm.py`.

---

## Updating via UART OTA (No SWS Programmer Needed)

Once wired to an ESP32 running [`esphome/components/oepl_ap`](../esphome/README.md), update the radio coprocessor directly over HTTP:

```bash
# Build and push to your AP (wait for reboot/verification)
make -C ap-radio ota AP_HOST=oepl-ap.local

# Force re-flash even if the same version is already running
make -C ap-radio ota AP_HOST=oepl-ap.local FORCE=1
```

You can also upload `ap-radio/bin/oepl_tlsr_ap.bin` through the AP's embedded Web UI (`POST /tlsr_ota`).

---

## 1 MB Internal Flash Partition Map

Verified against [`src/board_ewn8258.h`](src/board_ewn8258.h) and [`../shared/tlsr_ota.h`](../shared/tlsr_ota.h) (`OEPL_FLASH_SIZE_BYTES = 1 MB`):

| Address Range | Size | Purpose |
| :--- | :---: | :--- |
| `0x00000` – `0x1FFFF` | 128 KB | Firmware Bank 0 (`TLSR_OTA_BANK0_ADDR`) |
| `0x20000` – `0x3FFFF` | 128 KB | Unused / ROM boot probe slot (`TLSR_OTA_MID_PROBE_ADDR`, must not hold a `0x4B` boot flag at `0x20008`) |
| `0x40000` – `0x5FFFF` | 128 KB | Firmware Bank 1 (`TLSR_OTA_BANK1_ADDR`, dual-bank UART OTA bank) |
| `0x60000` – `0xFDFFF` | 632 KB | Unused *(tag DB and AP settings persist on the ESP32 host; the 6 × 4 KB block cache is SRAM-only)* |
| `0xFE000` – `0xFEFFF` | 4 KB | Factory 24 MHz crystal frequency offset trim (`OEPL_FLASH_FREQ_OFFSET_1M`, *read-only*) |
| `0xFF000` – `0xFFFFF` | 4 KB | Factory MAC address (`OEPL_FLASH_MAC_ADDR_1M`, *read-only*) |

---

## Running Host Unit Tests

No hardware or TC32 toolchain required — compiles and runs natively with `gcc`:

```bash
make -C ap-radio test
```

Tests cover COBS/CRC framing, ASCII→v2 handshake and config sync, 802.15.4 block bursts, dual-bank UART OTA, concurrent transfer deferral, and auto-channel scanning.

---

## Tips & Troubleshooting

- **Why `1 Mbaud` default?** On a 48 MHz TLSR8258 and 80 MHz ESP32, `1000000` baud yields `0.00%` clock error and cleanly crosses `1 kΩ` series protection resistors. Only switch to `BAUD=2000000` if interoperating with stock upstream `ESP32_AP-Flasher`.
- **Keep factory sectors intact:** Only write firmware to Bank 0 (`0x00000`) or use OTA; never chip-erase without restoring `0x0FE000` (XTAL trim) and `0x0FF000` (MAC).
- **Safe dual-bank OTA:** The new image is written to the inactive bank (`0x40000` or `0x00000`), validated for Telink magic `0x5D 0x02`, manufacturer code `0x1141`, and CRC-32, and only promoted once the `0x4B` boot flag flips.
- **Channel choice:** Default channel `27` (`2485 MHz`) sits above standard 2.4 GHz Wi-Fi channels 1/6/11 and avoids most Zigbee deployments (11/15/20/25/26). All tags must be able to scan the chosen channel.
- **Reset recovery:** If the UART link stalls after an abrupt host reset, trigger **Power-Cycle TLSR8258 Radio** in Home Assistant or pulse `tlsr_reset_pin`.

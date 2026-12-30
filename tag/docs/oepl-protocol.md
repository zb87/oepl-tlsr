# OpenEPaperLink (OEPL) Protocol Deep Dive

This document explains how the **OpenEPaperLink (OEPL)** wireless protocol works end-to-end—from Home Assistant / HTTP upload to the ESP32 + TLSR8258 Access Point (`oepl-ap`) and down to a battery-powered Telink TLSR8258 tag (`tlsr-oepl`).

---

## 1. Architecture & Design Philosophy

Electronic shelf labels (ESLs) run on tiny coin cells (`CR2450` / `CR2430`, ~240–600 mAh) for years. Because continuous radio listening draws tens of milliamps and quickly drains a coin cell, **OEPL is strictly tag-initiated (pull-based)**:

- **Tags spend >99.9% of their life in deep sleep** (~1–2 µA with `32 KB` SRAM retention or NFC wakeup).
- **The Access Point (AP) is always listening** on its active IEEE 802.15.4 channel and stages all pending payloads (images, commands, OTA firmware) in flash/RAM until each tag wakes up and asks for them.
- **No connection state or pairing keys are required in basic operation**: tags address the AP via IEEE 802.15.4 broadcast or short association (`PKT_PING` / `PKT_PONG` and `PKT_AVAIL_DATA_REQ`), making AP replacement or multi-tag deployments simple.

```mermaid
flowchart LR
    HA["Home Assistant / HTTP Client"] -->|"HTTP /imgupload, /rawupload, /tag_cmd"| ESP["ESP32 AP Host (SPIFFS + Image Pipeline)"]
    ESP <-->|"UART v2 (1,000,000 baud, COBS + CRC-16)"| APRADIO["TLSR8258 AP Radio (4 KB Block Cache + MAC Burst)"]
    APRADIO <-->|"IEEE 802.15.4 250 kbps (PAN 0x4447)"| TAG["TLSR8258 Tag (128 KB Flash Staging + EPD)"]
```

### Three-Tier Responsibilities

1. **Host / Application Tier (`oepl-ap` ESP32)**:
   - Exposes HTTP & WebSocket endpoints (`/imgupload`, `/rawupload`, `/tag_cmd`, `/led_flash`, `/get_db`, `/ws`).
   - Converts uploaded JPEGs into panel-native bitmaps (`image_pipeline.cpp`) using each tag's `hwType` metadata (`tag_types_table.h`).
   - Stores pending payloads and tag metadata in SPIFFS (`tag_db`) and streams 4 KB blocks on demand to the AP radio over UART v2 (`v2_transport.cpp`).
2. **AP Radio Coprocessor (`oepl-ap` TLSR8258)**:
   - Maintains the active IEEE 802.15.4 channel, answers `PKT_PING` and `PKT_AVAIL_DATA_REQ`, and manages one-tag-at-a-time bulk block bursts (`oepl_mac.c`).
   - Holds a **single-slot `4 KB` block cache** (`block_cache.c`) so retransmitting missing parts of the current block takes zero UART round-trips.
3. **End Device (`tlsr-oepl` TLSR8258 Tag)**:
   - Sleeps for configurable intervals (default `40 s`, server-controlled up to `86400 s`) or wakes immediately on passive NFC tap (`WAKEUP_REASON_NFC`).
   - Polls the AP (`PKT_AVAIL_DATA_REQ`), pulls `4 KB` blocks into its unified `128 KB` flash staging area (`0x20000`–`0x3FFFF`), verifies checksums, and streams pixels directly to the e-paper controller or triggers dual-bank OTA.

---

## 2. Physical & MAC Layer

### Radio Parameters

| Parameter | Value | Reference |
| :--- | :--- | :--- |
| PHY | IEEE 802.15.4 O-QPSK @ 2.4 GHz (`250 kbps`) | `oepl_proto.h` / `oepl_mac.c` |
| PAN ID | `0x4447` (`OEPL_PROTO_PAN_ID`) | `oepl_proto.h` |
| Candidate Channels | `{11, 15, 20, 25, 26, 27}` (tag starts on `27`) | `oepl_mac.c` / `oepl_tag.c` |
| Max MAC Payload | `125 B` excluding 2-byte HW FCS (`OEPL_RADIO_MAX_PKT_LEN`) | `oepl_proto.h` |
| Tag TX Power | `+3 dBm` linked check-in, `+10 dBm` retry or channel scan | `oepl_tag.c` |

### IEEE 802.15.4 Frame Formats (`oepl_proto.h`)

All multi-byte fields in OEPL headers are **little-endian**. `struct oepl_mac_fcs` uses `0xCC41` for normal unicast frames and `0xC841` for broadcast frames:

- **`struct oepl_mac_frame_normal`** (unicast between Tag and AP):
  - `fcs` (`2 B`), `seq` (`1 B`), `dstPan` (`2 B`), `dst[8]` (`8 B` IEEE MAC), `srcPan` (`2 B`), `src[8]` (`8 B` IEEE MAC), `pktType` (`1 B`) — **24 bytes total MAC+type header**.
- **`struct oepl_mac_frame_bcast`** (broadcast from Tag to any AP):
  - `fcs` (`2 B`), `seq` (`1 B`), `dstPan` (`2 B`), `dst` (`uint16_t 0xFFFF`), `srcPan` (`2 B`), `src[8]` (`8 B`), `pktType` (`1 B`) — **18 bytes total MAC+type header**.

> **Byte-level budget note:** With a `125 B` max frame body and a `24 B` unicast header, `101 B` remain for payload. A `PKT_BLOCK_PART` uses a `2 B` header (`blockId`, `blockPart`) plus `99 B` of data (`24 + 2 + 99 = 125 B`).

### Packet Types (`oepl_proto.h`)

| Code | Name | Direction | Frame Type | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `0xED` | `PKT_PING` | Tag -> AP | Broadcast | Channel discovery probe (`1` byte payload: `0x00`) |
| `0xEE` | `PKT_PONG` | AP -> Tag | Unicast | AP discovery reply containing current channel number |
| `0xE5` | `PKT_AVAIL_DATA_REQ` | Tag -> AP | Broadcast | Tag check-in with battery, temp, `hwType`, `wakeupReason` |
| `0xE6` | `PKT_AVAIL_DATA_INFO` | AP -> Tag | Unicast | Pending `dataVer`, `dataSize`, `dataType`, `nextCheckIn`, etc. |
| `0xE4` | `PKT_BLOCK_REQUEST` | Tag -> AP | Unicast | Requests a `4 KB` block with a 6-byte `requestedParts` bitmap |
| `0xE9` | `PKT_BLOCK_REQUEST_ACK` | AP -> Tag | Unicast | Tells the tag `pleaseWaitMs` before the burst begins |
| `0xE8` | `PKT_BLOCK_PART` | AP -> Tag | Unicast | Delivers up to `99 B` of a block (`blockId`, `blockPart`, `data[]`) |
| `0xEA` | `PKT_XFER_COMPLETE` | Tag -> AP | Unicast | Tag acknowledges full transfer receipt and validation |
| `0xEB` | `PKT_XFER_COMPLETE_ACK` | AP -> Tag | Unicast | AP marks transfer done and clears pending record |
| `0xEC` | `PKT_CANCEL_XFER` | AP -> Tag | Unicast | Aborts transfer (e.g., AP busy with another tag or missing data) |

### Data Types (`availdatainfo.dataType`)

| Code | Name | Meaning |
| :--- | :--- | :--- |
| `0x00` | `DATATYPE_NOUPDATE` | Nothing queued for this tag |
| `0x02` | `DATATYPE_IMG_BMP` | Windows BMP image (unused by `oepl-ap` `image_pipeline`) |
| `0x03` | `DATATYPE_FW_UPDATE` | OTA firmware binary |
| `0x20` | `DATATYPE_IMG_RAW_1BPP` | Raw 1-bit-per-pixel B/W plane (LSB/MSB depends on pipeline; MSB first in `oepl-ap`) |
| `0x21` | `DATATYPE_IMG_RAW_2BPP` | Raw 2-bit-per-pixel dual-plane (Black/White plane followed by Red/Color plane) |
| `0x24` | `DATATYPE_IMG_ZLIB` | Compressed image format (reserved in protocol; not used by `tlsr-oepl`) |
| `0x31` | `DATATYPE_IMG_G5` | Streaming 2D scanline compressed image format (see [Flash Wear & Compression](flash-wear-and-compression.md)) |
| `0x32` | `DATATYPE_IMG_SELECTIVE_G5` | Full-screen 2-bit masked multi-region selective update compressed with G5 (`(0,0)=HOLD`, `(1,0)=W`, `(0,1)=B`, `(1,1)=R`); requires `CAP_SUPPORTS_SELECTIVE` (`0x20`, enabled on `m3na`, `xm3na`, `endor0750`, `endor0750-nfc`, `endor0420`, and `xl3na`) |
| `0xAF` | `DATATYPE_COMMAND_DATA` | Direct tag control command (`CMD_DO_*` in `dataTypeArgument`) |
| `0xB0` | `DATATYPE_CUSTOM_LUT_OTA` | Custom waveform LUT download (for LUT-capable panels) |

---

## 3. Discovery, Check-In & Sleep Lifecycle

### AP Discovery (`PKT_PING` / `PKT_PONG`)

When a tag has no linked AP (`ap_linked == false`, e.g., on cold boot or after repeated missed check-ins):

1. It sweeps the candidate channel list `{27, 11, 15, 20, 25, 26}` (starting at index `0` -> channel `27`, `+10 dBm` TX power).
2. On each channel, it transmits a broadcast `PKT_PING` (`0xED`) and listens for **`45 ms`**.
3. If an AP hears the ping, `oepl_mac.c` replies with a unicast `PKT_PONG` (`0xEE`) whose payload byte is the AP's channel number (`s_radio_channel`).
4. The tag records `ap_mac`, `ap_channel`, sets `ap_linked = true`, resets backoff counters, and proceeds directly to check-in.

### Periodic Check-In & Passive NFC Wakeup

Once linked, each wakeup triggers `oepl_tag_poll()`:

1. **Tag builds `struct oepl_avail_data_req`** (tag-to-AP check-in packet):
   - `lastPacketLQI` / `lastPacketRSSI`: RF link telemetry from the last received AP frame.
   - `temperature`: On-chip ADC temperature measurement (°C).
   - `batteryMv`: Supply voltage measured under load (mV).
   - `hwType`: Board display profile ID (`0x45`, `0x56`, `0x63`, or `0x36` in `tlsr-oepl`).
   - `wakeupReason`: Why the tag woke up:
     - `WAKEUP_REASON_TIMED` (`0x00`): Normal deep-sleep timer expiry.
     - `WAKEUP_REASON_GPIO` (`0x02`) / `WAKEUP_REASON_NFC` (`0x03`): External pin / passive NFC field tap.
     - `WAKEUP_REASON_BUTTON1` (`0x04`) / `BUTTON2` (`0x05`): Physical button press.
     - `WAKEUP_REASON_FIRSTBOOT` (`0xFC`) / `NETWORK_SCAN` (`0xFD`).
   - `capabilities`: Bitmask (`CAP_HAS_NFC`, `CAP_NFC_WAKE`, `CAP_SUPPORTS_COMPRESSION`, `CAP_SUPPORTS_SELECTIVE`, etc.).
   - `currentSoftwareVersion`: 16-bit firmware version (`APP_RELEASE << 8 | APP_BUILD`).
   - `reserved[0]`: Tag baseline TX power (`OEPL_ADR_TX_POWER_OFFSET + dbm`).
   - `reserved[1]`: Tag sliding-window TX success rate (`OEPL_ADR_TX_SUCCESS_OFFSET + pct`, `0` = unreported).
   - `reserved[2..3]`: Optional Telink `IMAGE_TYPE` (`uint16_t` little-endian, e.g., `0x0243` for `endor0420`; `0x0000` on legacy firmware) used by the AP to unambiguously match OTA binaries when boards share the same `hwType` (`0x63` / `0x36`).
2. **Tag performs pre-TX CCA Mode 3 + randomized backoff** before every transmission:
   - `radio_hw_cca_clear()` checks Carrier Sense (`is_rf_receiving_pkt()` / `s_rx_irq_count`) OR Energy Detection (`rf_rssi_get_154() > -75 dBm`) across `4 × 128 µs = 512 µs` (bridging inter-frame + preamble gaps in AP `PKT_BLOCK_PART` bursts even on weak links).
   - **Async frames** (`PKT_AVAIL_DATA_REQ`, `PKT_TAG_RETURN_DATA`): up to `4` randomized backoffs in `50–150 ms` (`SUSPEND_MODE`).
   - **Scan frames** (`PKT_PING`): up to `2` randomized backoffs in `40–120 ms` (`SUSPEND_MODE`).
   - **Sync transfer frames** (`PKT_BLOCK_REQUEST`, `PKT_XFER_COMPLETE`): up to `2` randomized backoffs in `2–4 ms` (stays awake, far under AP `CONCURRENT_REQ_DELAY_MS = 1500 ms`).
   - Randomization uses a per-tag `xorshift32` PRNG seeded from all 8 bytes of `self_mac` (FNV-1a + 4 avalanche rounds), mixed with `millis()` and `seq`. After exhausting `max_backoffs`, the tag transmits anyway to avoid starvation; CCA backoffs do not count as TX failures or escalate TX power.
3. **Tag transmits `PKT_AVAIL_DATA_REQ`** and opens an RX window for **`60 ms`**:
   - Attempt 0 uses **`+3 dBm`** to save battery if already linked.
   - If no `PKT_AVAIL_DATA_INFO` arrives within `60 ms`, Attempt 1 retries immediately at **`+10 dBm`**.
4. **AP responds with `PKT_AVAIL_DATA_INFO`**:
   - Inside `oepl_mac.c`, the AP forwards check-in telemetry to the ESP32 host via `V2_CHECKIN` over UART v2 and immediately looks up its local slot table for that tag MAC.
   - If nothing is queued (or if `nextCheckIn` is updated), the AP fills `struct oepl_avail_data_info`: `checksum`, `dataVer` (`uint64_t`), `dataSize` (`uint32_t`), `dataType`, `dataTypeArgument`, and `nextCheckIn` (`uint16_t`).

```mermaid
sequenceDiagram
    participant Tag as "TLSR8258 Tag"
    participant APR as "AP Radio (TLSR8258)"
    participant Host as "ESP32 Host (v2_transport)"

    alt "Not yet linked (cold boot / lost AP)"
        Tag->>APR: "PKT_PING (0xED) bcast (+10 dBm, scan 45 ms/ch)"
        APR-->>Tag: "PKT_PONG (0xEE) unicast [channel]"
    end

    Tag->>APR: "PKT_AVAIL_DATA_REQ (0xE5) bcast (+3 dBm, 60 ms RX)"
    APR->>Host: "UART V2_CHECKIN (MAC, RSSI, LQI, batt, temp, hwType)"
    APR-->>Tag: "PKT_AVAIL_DATA_INFO (0xE6) [dataVer, dataSize, dataType, nextCheckIn]"

    alt "dataType == DATATYPE_NOUPDATE or dataVer == last_completed_data_ver"
        Note over Tag: "Decode nextCheckIn and enter retention deep sleep"
    end
```

### Sleep Scheduling & Telink Timer Chunking

`availdatainfo.nextCheckIn` uses a compact 16-bit encoding (`oepl_decode_next_checkin_sec`):

- `nextCheckIn == 0`: default **`40 s`** (typical fast interval while testing).
- `(nextCheckIn & 0x8000) != 0`: value is in **seconds** (`nextCheckIn & 0x7FFF`).
- `(nextCheckIn & 0x8000) == 0`: value is in **minutes** (`nextCheckIn * 60`).
- Clamped by `tlsr-oepl` to **`[5, 86400]` seconds** (`oepl_decode_next_checkin_sec`).

When a check-in is missed, `tlsr-oepl` retries using `clamp(last_checkin_sec, 5s, 40s)` for `300 s` before unlinking and entering AP Scanning Mode with exponential backoff—see [Tag Check-In Retry & AP Scanning Recovery](checkin-recovery.md) for the full state machine.

Because the Telink TLSR8258 32-bit `16 MHz` hardware system timer (`clock_time()`) wraps every ~`268.4 s`, `tlsr-oepl` chunks long sleeps into slices of at most **`3600 s`** (`MAX_SLEEP_CHUNK_S` via `pm_long_sleep_wakeup` for `> 60 s`, or `cpu_sleep_wakeup` for `<= 60 s`), waking briefly with `DEEPSLEEP_MODE_RET_SRAM_LOW16K` to decrement `s_sleep_remaining_s` without radio startup unless a wake pin (such as the `FM11NC08` passive NFC IRQ pin) fires early.

### NFC Wakeup (`FM11NC08`)

On boards populated with the passive `FM11NC08` NFC tag IC (`PC0`/`PC1` I2C/status and board-specific IRQ: `PC4` on `m3na`/`xl3na`, `PA0` on `endor0420`, `PD4` on `endor0750`), an RF tap from a phone triggers the wakeup pin, cancels the remaining sleep countdown, and sets `wakeupReason = WAKEUP_REASON_NFC` (`0x03`) so the tag checks in within milliseconds rather than waiting for the timer.

---

## 4. End-to-End Image Delivery Pipeline

When a user or Home Assistant pushes an image to `oepl-ap`, the payload crosses four stages before appearing on screen:

### Stage 1: HTTP Ingestion & Staging (`oepl-ap` ESP32)

1. Client `POST`s a JPEG (or BMP) to `/imgupload` (with `mac`, `dither`, `lut`, etc.) or raw bytes to `/rawupload`.
2. `image_pipeline.cpp` decodes and quantizes the image directly into a flat raw file on ESP32 SPIFFS (`tag_db`), computing a `64-bit` `dataVer` and `dataType` (`0x20` or `0x21`).
3. `v2_transport.cpp` checks the AP radio's free preload memory (`free_kb` reported in `V2_HELLO_REPLY`):
   - **Preload path**: If `pending_size <= free_kb * 1024`, the ESP32 pushes the full payload proactively via `V2_SET_PENDING` + `V2_DATA_CHUNK` (`<= 240 B` per UART chunk). `pleaseWaitMs` will be `15 ms` if block 0 is already cached.
   - **On-demand streaming path** (standard for large `30 KB`–`96 KB` images): ESP32 sends `V2_SET_PENDING` metadata only (size, `dataVer`, `dataType`, `arg`, `nextCheckIn`). Whenever the tag requests block `N`, the AP radio asks the ESP32 for block `N` using `V2_DATA_NEEDED`.

### Stage 2: UART v2 Transport (`1,000,000` baud COBS + CRC-16)

Between the ESP32 host and the TLSR8258 AP radio:

- Boot handshake starts at `115200` baud (`V2_HELLO` / `V2_HELLO_REPLY`), then both sides switch to **`1,000,000` baud** (`OEPL_V2_BAUD`).
- Every frame is COBS-encoded (`0x00` delimiter) with `[type:u8][seq:u8][len:u8][payload...][crc16_ccitt:u16]`.
- Reliable delivery uses `V2_ACK` / `V2_NAK` with a **`30 ms`** ACK timeout (`V2_ACK_TIMEOUT_MS`) and up to **`3` retries** (`V2_RETRIES`). Heartbeats (`V2_HEARTBEAT`) run every `1000 ms`, and missing heartbeats for `5000 ms` trigger automatic hardware reset + resync.

### Stage 3: 4 KB Block Transfer & Burst Pacing

Any payload larger than 0 bytes is split into **`4096 B` (`4 KB`) blocks** (`OEPL_BLOCK_DATA_SIZE`). Each block begins with a `4 B` `struct oepl_block_data` header:

```text
+--------------------+--------------------+------------------------------------------+
| size (uint16_t LE) | checksum (u16 LE)  | block payload (up to 4096 bytes)         |
+--------------------+--------------------+------------------------------------------+
  checksum = sum of all block payload bytes modulo 65536 (16-bit additive)
```

That `4 + 4096 = 4100 B` block is sliced into **`42` parts** (`OEPL_BLOCK_MAX_PARTS`) of **`99 B`** (`OEPL_BLOCK_PART_DATA_SIZE`), padded with `0xFF` in the tail (`42 * 99 = 4158 B`, so parts `0..41` cover every byte plus 58 trailing `0xFF` bytes).

```mermaid
sequenceDiagram
    participant Tag as "TLSR8258 Tag"
    participant APR as "AP Radio (block_cache)"
    participant Host as "ESP32 Host (SPIFFS)"

    Tag->>APR: "PKT_BLOCK_REQUEST (0xE4) [blockId=0, requestedParts=6B bitmap]"

    alt "Block 0 not in 4 KB cache"
        APR->>Host: "UART V2_DATA_NEEDED (tagMac, blockId=0)"
        APR-->>Tag: "PKT_BLOCK_REQUEST_ACK (0xE9) [pleaseWaitMs=140]"
        Note over Tag: "Tag sleeps (140 - 10) = 130 ms to save power"
        Host->>APR: "18 x UART V2_DATA_CHUNK (240 B each = ~4100 B)"
    else "Block 0 already cached"
        APR-->>Tag: "PKT_BLOCK_REQUEST_ACK (0xE9) [pleaseWaitMs=15]"
    end

    Note over APR: "Wait pleaseWaitMs + BURST_MARGIN_MS (5 ms), then blast burst"
    loop "Up to min(42, requested * 2) frames"
        APR-->>Tag: "PKT_BLOCK_PART (0xE8) [blockId=0, part=k, 99 B]"
    end

    Note over Tag: "Verify 16-bit sum checksum; if missing parts, re-request bitmap"
    Note over Tag: "Write verified 4 KB block to flash staging (0x20100 + blockId * 4096)"

    Tag->>APR: "PKT_XFER_COMPLETE (0xEA) (after last block)"
    APR->>Host: "UART V2_XFER_COMPLETE"
    APR-->>Tag: "PKT_XFER_COMPLETE_ACK (0xEB)"
```

#### Why `pleaseWaitMs` & `requested * 2` Exist

- **`pleaseWaitMs`**: `oepl_mac.c` tells the tag `15 ms` when the block is already cached in `block_cache.c`, `30 ms` when a UART fetch is already almost complete, or **`140 ms`** when it must fetch the `4 KB` block over UART from SPIFFS (which takes ~`45–60 ms` across 18 `V2_DATA_CHUNK` frames). If `pleaseWaitMs > 25 ms`, the tag puts its MCU/radio to sleep for `pleaseWaitMs - 10 ms`, saving tens of mAh per image update.
- **Doubled burst (`min(42, requested * 2)`)**: When retransmitting missing parts (e.g., 3 dropped packets out of 42), `oepl_mac.c` sends each requested part **twice** (`pass = 0` and `pass = 1`) within the `min(42, requested * 2)` frame cap, drastically reducing the chance that a noisy channel needs a third round-trip.

### Stage 4: Tag Flash Staging & Zero-Full-Frame-RAM Execution

Because the TLSR8258 only has `64 KB` SRAM total (`32 KB` retained), a `96 KB` image for the `7.5"` display cannot fit in RAM:

- **Flash Staging & Append-Only Rotating Cache Partitions**: Rather than overwriting `0x20000` on every refresh, `tlsr-oepl` packs compressed/raw images into append-only rotating partitions (`4 × 32 KB` internal on `m3na`/`xm3na`/`4.2"` with `1` active + up to `3` locked; `16 × 128 KB` on `endor0750`'s external `2 MB` `GD25Q16EQ` flash or `1 × 128 KB` internal fallback) and checks cached `dataVer` headers across all partitions before downloading over RF (see [flash-wear-and-compression.md](flash-wear-and-compression.md)).
- **Why `+0x08` (`boot_guard`) stays `0x00000000`**: Telink's hardware ROM bootloader checks offset `+0x08` of internal flash sectors (`0x20008`, `0x40008`, `0x80008`) for the magic tag `0x544C4E4B` (`"KNLT"`) and treats any sector holding that magic tag as a bootable firmware image! Keeping `0x20008` `0x00000000` (`boot_guard` in `epd_part_hdr_t`) prevents an arbitrary image payload from ever hijacking boot (`ota_flash.c`).
- **RAM Buffer**: Only a `4158 B` (`OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE`) block reassembly buffer lives in `.custom_bss`, plus `256 B` stack buffers (or `~348 B` G5 line decoders in `shared_scratch_ram`) when streaming pixels from flash to SPI (`epd.c`).

---

## 5. Failure Handling & Recovery

OEPL is designed around flaky `2.4 GHz` ISM environments (Wi-Fi/BLE interference) and battery brownouts:

| Failure Mode | Detection Mechanism | Recovery Behavior |
| :--- | :--- | :--- |
| **Dropped `PKT_BLOCK_PART` frames** | 6-byte `parts_rx` bitmap on tag; burst ends after `180 ms` first-part timeout, `40 ms` inter-part gap, or `380 ms` cap. | Tag clears received bits in `requestedParts` and re-sends `PKT_BLOCK_REQUEST` (up to **5 attempts per block** at `+10 dBm`). AP resends only missing parts (sent 2× if `requested <= 21`). |
| **Corrupted block bytes (bit error)** | `oepl_block_data.checksum` (`uint16_t` byte sum) fails even when all 42 parts arrived. | Tag refuses to commit the block to flash, resets `requestedParts` to all 1s (`42` parts), and re-requests the entire block cleanly. |
| **Truncated / corrupted whole transfer** | Tag checks full-image `availdatainfo.checksum` (16-bit byte sum of entire `dataSize` read back from flash) against `info.checksum`. | If mismatch, tag **does not update** the EPD or `last_completed_data_ver`, leaving the previous valid screen intact and retrying on a later check-in. |
| **Two tags wake simultaneously** | AP enforces a single-tag active lock (`CONCURRENT_REQ_DELAY_MS = 1200 ms`) because `block_cache` holds only one `4 KB` block at a time. | AP sends **`PKT_CANCEL_XFER` (`0xEC`)** to the second tag; the tag stops requesting immediately and retries cleanly on its next wakeup instead of colliding with the ongoing burst. |
| **Missed AP during check-in** | `PKT_AVAIL_DATA_REQ` gets no `PKT_AVAIL_DATA_INFO` after 2 attempts (`baseline_tx_dbm` then `+10 dBm`). | Linked tag retries at `clamp(last_checkin_sec, 5s, 40s)` (`oepl_compute_retry_sec`) until cumulative timed retry time exceeds **`300 s`**, then unlinks (`ap_linked = false`) and enters AP Scanning Mode across `{27, 11, 15, 20, 25, 26}` with 3x-per-tier backoff (`40s × 3 -> 80s × 3 -> 160s × 3 -> 320s × 3 -> 640s × 3 -> 1280s × 3 -> 1800s max`; see [checkin-recovery.md](checkin-recovery.md)). |
| **Tag disappears mid-transfer** | AP `oepl_mac.c` housekeeping timer (`60 s`) decrements `attemptsLeft`; when `0`, notifies ESP32 with `V2_XFER_TIMEOUT`. | AP frees its active transfer lock after `1200 ms`, keeps pending item queued in ESP32 SPIFFS for the tag's next check-in. |
| **ESP32 <-> AP Radio UART hang** | Missing `V2_ACK` after 3×`30 ms` retries or missing `V2_HEARTBEAT` for `5000 ms`. | `v2_transport.cpp` power-cycles the TLSR8258 AP radio GPIO, re-runs the `115200 -> 1,000,000` baud handshake, and re-syncs pending slot metadata (`V2_SET_PENDING`). |
| **Corrupted OTA image (`0x03`)** | Telink CRC-32 (`crc32_telink`) over `(image_len - 4)` + `IMAGE_TYPE` (`0x0231`..`0x0244`) check in `ota_flash.c`. | Bad OTA images are rejected in staging; the active bank at `0x00000` (or `0x40000`) is untouched. Only after passing CRC-32 does `ota_flash.c` copy to the inactive bank and invalidate the old bank's `0x4B4E4C54` header atomically. |
| **Duplicate / stale re-delivery** | Tag stores `last_completed_data_ver` (`uint64_t`) in retention RAM. | If AP re-advertises the same `dataVer` (e.g., `PKT_XFER_COMPLETE` was lost in transit before `PKT_XFER_COMPLETE_ACK`), tag sends `PKT_XFER_COMPLETE` without re-downloading or re-flashing the screen! |

---

## 6. How BWR (Black / White / Red) Images Are Handled

### End-to-End Pixel Format Conversion

An uploaded JPEG undergoes two transformations before hitting the physical e-paper panel:

#### 1. AP Host Pipeline (`image_pipeline.cpp`)

`oepl-ap` decodes the JPEG via streaming `tjpgd` MCUs (`16×16` blocks) without buffering an entire RGB frame in ESP32 PSRAM/RAM:

1. **Rotation (`eff_rot`)**: Combines image dimensions/user rotation with the panel's physical orientation (`rotate_buffer` in `tag_types_table.h`) so lines come out aligned with the controller's natural scan order.
2. **Color Quantization & Grey Guard**:
   - Computes perceptual Euclidean distance in RGB space against the panel's active palette: White `(255,255,255)`, Black `(0,0,0)`, Red `(255,0,0)` (and Yellow `(255,255,0)` if 4-color).
   - **Grey-pixel guard (`is_grey`)**: Neutral pixels (low chroma `max - min`) are forbidden from matching Red even when red gain/thresholding would otherwise trigger—preventing noisy pink speckles on anti-aliased black text.
3. **Dithering**:
   - `dither == 1`: Floyd-Steinberg 2-row error diffusion (default for photos).
   - `dither == 2`: 5-level ordered sparse checkerboard dithering (best for clean UI cards/charts without error bleed).
4. **Plane Encoding (MSB-first)**:
   - **Plane 0 (`p0` — B/W plane)**: `1` = Black pixel, `0` = White or Red pixel.
   - **Plane 1 (`p1` — Color plane)**: `1` = Red pixel, `0` = Black or White pixel.
   - If no red pixels appeared anywhere in the image (`!has_color_`), `oepl-ap` drops Plane 1 and sends **`DATATYPE_IMG_RAW_1BPP` (`0x20`)**—cutting radio transfer time in half! Otherwise it concatenates `[Plane 0][Plane 1]` as **`DATATYPE_IMG_RAW_2BPP` (`0x21`)**.

#### 2. Supported Tag Sizes & Polarity Mapping (`epd_pixel_map.c`)

Because different e-paper silicon (UC8151, SSD1680, UC8176, SSD1683, UC8179) defines `DTM1`/`DTM2` voltage polarity and gate/source scan directions differently, `tlsr-oepl` translates `(p0, p1)` on the fly while streaming from flash:

| Board (`hwType`) | Logical OEPL Size | 1bpp / 2bpp Payload | Controller | Wire Mapping (`1` vs `0` in DTM1 / DTM2) |
| :--- | :--- | :--- | :--- | :--- |
| `m3na` (`0x45`) | `250 × 128` (`rot=3`) | `4,000 B` / `8,000 B` | `UC8151` | Byte order reversed (`3999 - idx`) + bit-reversed (`epd_bitrev8`); `DTM1 = (~p0) \| p1` (pad `\|= 0x3F` on byte `idx & 15 == 15` for 122px width), `DTM2 = p1` (`&= 0xC0` on pad byte) |
| `xm3na` (`0x56`) | `152 × 296` (`rot=1`) | `5,624 B` / `11,248 B` | `SSD1680` | Sequential; `DTM1 (0x24) = (~p0) \| p1` (`0` = Black, `1` = White/Red), `DTM2 (0x26) = p1` (`1` = Red, `0` = Non-Red) |
| `xl3na` (`0x63`) | `400 × 300` (`rot=0`) | `15,000 B` / `30,000 B` | `UC8176` | Sequential; `DTM1 = (~p0) \| p1` (`0` = Black, `1` = White/Red), `DTM2 = ~p1` (`0` = Red, `1` = Non-Red) |
| `endor0420` (`0x63`) | `400 × 300` (`rot=0`) | `15,000 B` / `30,000 B` | `SSD1683` | Sequential; `DTM1 (0x24) = (~p0) \| p1` (`0` = Black, `1` = White/Red), `DTM2 (0x26) = p1` (`1` = Red, `0` = Non-Red) |
| `endor0750` (`0x36`) | `800 × 480` (`rot=0`) | `48,000 B` / `96,000 B` | `UC8179` | Sequential; `DTM1 = p0 & ~p1` (`1` = Black, `0` = White/Red), `DTM2 = ~p1` (`0` = Red, `1` = Non-Red), `CDI = (0x20, 0x07)` |
| `endor0750-nfc` (`0x36`) | `800 × 480` (`rot=0`) | `48,000 B` / `96,000 B` | `UC8179` | Sequential; `DTM1 = p0 & ~p1` (`1` = Black, `0` = White/Red), `DTM2 = p1` (`1` = Red, `0` = Non-Red), `CDI = (0x20, 0x07)` |

> **1bpp Fallback (`DATATYPE_IMG_RAW_1BPP`)**: When `oepl-ap` sends only Plane 0, `epd_pixel_map.c` simply substitutes `p1 = 0x00` for every byte, eliminating red pigment completely while still driving the controller's clean two-channel format.

---

## 7. Full Refresh vs. Partial Refresh & LUT Modes

### How OEPL Signals Refresh Mode

In `PKT_AVAIL_DATA_INFO`, `dataTypeArgument` carries the requested waveform mode (`oepl_proto.h`):

| Constant | Value | Intended Waveform Behavior |
| :--- | :--- | :--- |
| `EPD_LUT_DEFAULT` | `0x00` | Standard full OTP waveform (~15–18 s for BWR, ~2–3 s for B/W) |
| `EPD_LUT_NO_REPEATS` | `0x01` | Reduced clearing cycles for faster update |
| `EPD_LUT_FAST_NO_REDS` | `0x02` | Fast B/W-only LUT (`endor0420`: `~3.8 s` OTP-voltage zero-flash clear with pulsed white polish; `~1.5–2.5 s` on other boards) skipping red voltage pulses |
| `EPD_LUT_FAST` | `0x03` | Ultra-fast / partial differential update (`endor0420`: `~1.8 s` with AC unstick & same-polarity equalization; `~0.4–1.5 s` on other boards) |
| `EPD_LUT_FAST_BWR` | `0x04` | Fast 3-color BWR register LUT (`xm3na` `SSD1680`: `~11.54 s`, readable B&W + R-as-B in `~3 s`, zero black flash; `endor0420` `SSD1683`: `~16.4 s`, readable B&W + R-as-B in `2.0 s`, zero black flash; `endor0750` 1-byte CDI: `~14.64 s`, Stage 1 `~2.8 s`, zero mid-refresh Black fade; `endor0750-nfc`: `~13.31 s`; `xl3na`: `~14.08 s`; 1bpp falls back to Fast B&W; unsupported boards fall back to Full BWR OTP) |

For controllers that support register-loaded waveforms without OTP limitations, OEPL also defines `DATATYPE_CUSTOM_LUT_OTA` (`0xB0`) to push custom LUT tables over the air.

### How `oepl-tlsr` Executes Refresh Modes

All five boards currently supported by `oepl-tlsr` (`UC8151`, `SSD1680`, `UC8176`, `SSD1683`, `UC8179`) use **3-pigment Spectra BWR microcapsules**, where factory 3-color OTP waveforms take ~15–20 s due to multi-phase pigment separation and slow red-settling ramps.

To support fast updates without giving up 3-color capability:

1. **AP-Side B&W Quantization (`image_pipeline.cpp` & `web_ui.html`)**:
   - When `EPD_LUT_DEFAULT (0)`, `EPD_LUT_NO_REPEATS (1)`, or `EPD_LUT_FAST_BWR (4)` is selected, the AP quantizes against the full BWR palette (keeping the 2bpp Red plane when red pixels are present).
   - When `EPD_LUT_FAST_NO_REDS (2)` or `EPD_LUT_FAST (3)` is selected, the AP forces a 1bpp B&W palette (dropping red), sending `DATATYPE_IMG_RAW_1BPP` (`0x20`) or 1-plane `DATATYPE_IMG_G5` (`0x31`) and cutting radio transfer time in half.
2. **Tag-Side Custom Waveform Dispatch (`epd.c`, `epd_drivers.h`, `epd_<ctrl>.c/.h`)**:
   - `EPD_LUT_FAST_NO_REDS (2)` loads per-controller B&W-only register LUTs (`EPD_REFRESH_FAST_BW`: `endor0420` `SSD1683` runs a `~3.8 s` OTP-voltage zero-flash waveform with white-biased AC unstick and pulsed `VSL` white polish that clears prior BWR ghosting; other boards run `~1.5–2.5 s` global clear without red pulses, writing `0xFF` white to Old RAM and the new B&W frame to New RAM).
   - `EPD_LUT_FAST (3)` uses differential partial B&W LUTs (`EPD_REFRESH_PARTIAL_BW`: `endor0420` `SSD1683` runs a `~1.8 s` OTP-voltage waveform with changing-pixel AC unstick and same-polarity `WW`/`BB` equalization to eliminate `B→B` outlines inside inverted black backgrounds; other boards run `~0.4–1.5 s` keeping unchanged `WW`/`BB` at `0 V`) whenever the previous B&W frame is available in `epd_cache`. `Old` RAM (`0x26` / `0x10`) is streamed directly from flash and `New` RAM (`0x24` / `0x13`) receives the incoming frame; if no previous B&W frame is available, it promotes to `EPD_REFRESH_FAST_BW`.
   - `EPD_LUT_FAST_BWR (4)` runs `EPD_REFRESH_FAST_BWR` on supported boards:
     - `endor0420` (`SSD1683`, native 3-color mode `0xC7`, `50 Hz`, OTP voltages): Stage 1 (`2.0 s`) clears prior content with white-biased AC unstick (no black flash) and renders both Black and Red as dark Black; Stage 2 (`14.2 s`, `~16.4 s` total) slowly pulls vivid Red while pulsing `VSL` polish on White and snapping Black back at the end.
     - `endor0750` (`UC8179` 1-byte CDI, `50 Hz`): `~14.64 s` total (Stage 1 `~2.8 s`, zero mid-refresh Black fade); `endor0750-nfc` (`UC8179` 2-byte CDI, `50 Hz`): `11.32 s` total with crisp B&W + dark R-as-B readable by `5.08 s` (see [epd-lut-tuning.md](epd-lut-tuning.md)).
     - On 1bpp images without a color plane, it automatically falls back to `EPD_REFRESH_FAST_BW` (which on `endor0420` clears prior BWR ghosting in `~3.8 s`); on boards without a Fast BWR LUT, 2bpp images fall back to `EPD_REFRESH_FULL_BWR`.
   - Any 2bpp image requested with LUT `0`–`3` falls back to `EPD_REFRESH_FULL_BWR`.
   - On `UC8151` (`m3na`), register LUTs run full-screen (`PSR = 0xBF` without `PTIN 0x91`/`PTL 0x90`) to avoid the `BUSY` lockup documented in `tlsr-epaper-dual-stack/docs/epaper.md`.
3. **Periodic Full-OTP Clearing & Fast Sleep**:
   - `g_settings.fast_refresh_streak` tracks consecutive fast/partial refreshes in wear-leveled settings. After **10 consecutive fast refreshes** (`EPD_FAST_REFRESH_FULL_INTERVAL`), the next update automatically runs `EPD_REFRESH_FULL_BWR` to purge DC bias and residual red-pigment haze, resetting the streak to `0`.
   - `epd_state_handler()` lowers the minimum `BUSY` check delay from `10 s` to `200 ms` during fast/partial refreshes so the tag returns to deep sleep immediately once the controller releases `BUSY`.

### Multi-Region Selective G5 Refresh (`DATATYPE_IMG_SELECTIVE_G5 = 0x32`)

Instead of passing a single `(x, y, w, h)` rectangle command over the air, `DATATYPE_IMG_SELECTIVE_G5` (`0x32`) encodes a **full-screen 2-bit mask** compressed with G5, enabling arbitrarily many disjoint rectangles or pixel-level dirty updates in one tiny transfer:

- **Capability gating:** Tags advertise support via `CAP_SUPPORTS_SELECTIVE` (`1 << 5 = 0x20`, enabled on `xm3na`, `xl3na`, `endor0750`, `endor0750-nfc`, and `endor0420` via `EPD_SUPPORTS_SELECTIVE_G5`). The AP rejects `0x32` uploads to unsupported tags with HTTP `400`.
- **Header & waveform flags:** Reuses the 16-byte `oepl_g5_hdr_t` container (`magic="G5"`). `flags` always sets `OEPL_G5_FLAG_2BPP` (`0x01`):
  - `OEPL_G5_FLAG_SELECTIVE_BWR` (`0x02`): 4-state `Hold/W/B/R` update (`~14.65 s` on `endor0750`, `~16.38 s` on `endor0420`).
  - `OEPL_G5_FLAG_SELECTIVE_FAST` (`0x04`): 3-state compact `Hold/W/B` update (`~3.54 s` on `endor0750`, `~2.57 s` on `endor0420`, ideal for pure B&W deltas).
  - Neither flag set: 3-state safe B&W update (`~4.93 s` on `endor0750`, `~3.82 s` on `endor0420`, clears prior Red inside dirty regions).
- **2-bit per-pixel wire encoding `(p0, p1)`:** `(0,0)=HOLD (0 V)`, `(1,0)=WHITE`, `(0,1)=BLACK`, `(1,1)=RED`. Because unchanged regions are all zeros, G5 compresses sparse multi-region deltas to a few hundred bytes. In `stream_g5_selective_staged()`, the tag inverts both planes on the fly (`~p0` → `0x10`/`0x26`, `~p1` → `0x13`/`0x24`), keeping untouched White, Black, and Red pixels strictly at `0 V`:
  - `endor0750` (`UC8179` `KW` `DDX=11`): `(1,1)`=`0x21 LUTWW (HOLD)`, `(0,1)`=`0x22 LUTBW (W)`, `(1,0)`=`0x23 LUTWB (B)`, `(0,0)`=`0x24 LUTBB (R / 0 V)`.
  - `endor0420` (`SSD1683` `0xCF` Mode 2): `(1,1)`=`LUT1 (HOLD)`, `(1,0)`=`LUT2 (B)`, `(0,1)`=`LUT3 (W)`, `(0,0)`=`LUT4 (R / 0 V)`.
- **Tag streaming & cache behavior:** In `epd.c` (`stream_g5_selective_staged()`), `0x32` bypasses `epd_cache_find()` lookup and does not commit a cache record because selective masks are ephemeral deltas against the current screen rather than standalone full frames, leaving the full-frame flash cache intact.

---

## 8. Commands & Dual-Bank OTA

### Remote Commands (`DATATYPE_COMMAND_DATA = 0xAF`)

Small control actions do not need a block transfer (`dataSize = 0`). The command ID rides directly in `availdatainfo.dataTypeArgument`, and the tag ACKs immediately with `PKT_XFER_COMPLETE`:

| Command | Value | Tag Behavior (`oepl_tag.c`) |
| :--- | :--- | :--- |
| `CMD_DO_REBOOT` | `0x00` | Soft-reboots the TLSR8258 (`start_reboot()`) |
| `CMD_DO_SCAN` | `0x01` | Clears `ap_linked` and rescans all candidate channels on next cycle |
| `CMD_DO_RESET_SETTINGS` | `0x02` | Clears `last_completed_data_ver`, `ap_linked`, and resets backoff |
| `CMD_DO_DEEPSLEEP` | `0x03` | Enters indefinite retention/deep sleep (woken only by NFC/pin/reset) |
| `CMD_DO_LEDFLASH` | `0x04` | Extracts 3-byte RGB pattern from `dataVer` and drives tag RGB LEDs |

### Dual-Bank OTA (`DATATYPE_FW_UPDATE = 0x03`)

Telink TLSR8258 flash (`512 KB`) executes directly from **`0x00000`** or **`0x40000`** depending on whichever bank holds a valid `"KNLT"` (`0x544C4E4B`) marker at `+0x08`:

```text
0x00000 - 0x1FFFF (128 KB): Bank A (active firmware or backup)
0x20000 - 0x3FFFF (128 KB): Unified staging area (images & incoming OTA at 0x20100)
0x40000 - 0x5FFFF (128 KB): Bank B (alternate firmware bank)
0x76000 - 0x7FFFF (40 KB):  MAC address (0x76000), calibration, Telink RF/SYS info
```

**OTA Execution Flow (`ota_flash.c`)**:

1. `oepl-ap` serves the `.bin` via `/rawupload?mac=<MAC>&datatype=3` with `dataSize <= 126976 B`.
2. Tag pulls all `4 KB` blocks into staging (`0x20100...`) identically to an image transfer, sends `PKT_XFER_COMPLETE`, and waits for `PKT_XFER_COMPLETE_ACK`.
3. `ota_flash_apply_staged()` verifies:
   - Binary size bounds and **Telink CRC-32** (`crc32_telink`) stored in the final 4 bytes.
   - `IMAGE_TYPE` match against the running board (`0x0231` for `m3na`, `0x0226` for `xm3na`, `0x0242` for `xl3na`, `0x0243` for `endor0420`, `0x0244` for `endor0750`, `0x0245` for `endor0750-nfc`), blocking cross-board flashes.
4. Tag copies the verified binary from `0x20100` to the **inactive bank** (`0x40000` if running from `0x00000`, or `0x00000` if running from `0x40000`), verifies the copied bank's CRC-32 again, then writes the `"KNLT"` boot flag and **clears the old bank's `"KNLT"` header byte** before rebooting—preventing a half-written power failure from ever bricking the device.

---

## Source Cross-References

- **Tag Firmware (`tag/`)**:
  - Protocol & Radio State Machine: [`src/oepl_tag.c`](../src/oepl_tag.c), [`src/oepl_tag.h`](../src/oepl_tag.h)
  - Check-In Retry & AP Scan Recovery: [`docs/checkin-recovery.md`](checkin-recovery.md)
  - Board Pins, `hwType`, `IMAGE_TYPE`: [`src/board_config.h`](../src/board_config.h)
  - BWR Pixel Mapping & Streaming: [`src/epd/epd_pixel_map.c`](../src/epd/epd_pixel_map.c), [`src/epd/epd.c`](../src/epd/epd.c)
  - Per-Controller EPD Drivers & LUTs: [`src/epd/epd_drivers.h`](../src/epd/epd_drivers.h), [`src/epd/epd_uc8151.c`](../src/epd/epd_uc8151.c), [`src/epd/epd_ssd1680.c`](../src/epd/epd_ssd1680.c), [`src/epd/epd_uc8176.c`](../src/epd/epd_uc8176.c), [`src/epd/epd_ssd1683.c`](../src/epd/epd_ssd1683.c), [`src/epd/epd_uc8179.c`](../src/epd/epd_uc8179.c)
  - Dual-Bank OTA & Staging Guard: [`src/ota_flash.c`](../src/ota_flash.c)
  - Passive NFC Wakeup: [`src/nfc_wake.c`](../src/nfc_wake.c)
- **Shared & AP Stack (`shared/`, `ap-radio/`, `esphome/`)**:
  - Wire Protocol Structs: [`shared/oepl_proto.h`](../../shared/oepl_proto.h)
  - UART v2 Framing: [`shared/oepl_radio_v2.h`](../../shared/oepl_radio_v2.h)
  - AP Radio MAC & Block Cache: [`ap-radio/src/oepl_mac.c`](../../ap-radio/src/oepl_mac.c), [`ap-radio/src/block_cache.c`](../../ap-radio/src/block_cache.c)
  - ESP32 Image Pipeline & Transport: [`esphome/components/oepl_ap/image_pipeline.cpp`](../../esphome/components/oepl_ap/image_pipeline.cpp), [`esphome/components/oepl_ap/v2_transport.cpp`](../../esphome/components/oepl_ap/v2_transport.cpp)

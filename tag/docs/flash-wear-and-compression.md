# Flash Wear-Leveling, Image Caching & G5 Compression

This document explains why `tlsr-oepl` and `oepl-ap` implement **G5 streaming image compression**, **rotating multi-slot flash staging**, **external flash staging (`GD25Q16EQ`) on 7.5" tags**, and **`dataVer` flash cache hits**.

---

## 1. Motivation: Why Single-Slot Raw Staging Was a Bottleneck

Originally, every new image update (`info.dataVer != ctx->current_ver`) followed a fixed raw path:

1. **Full uncompressed RF transfer (`DATATYPE_IMG_RAW_1BPP` / `2BPP`)**:
   - `2.13"` (`m3na`): `4,000 B` (1bpp) / `8,000 B` (2bpp)
   - `2.66"` (`xm3na`): `5,624 B` (1bpp) / `11,248 B` (2bpp)
   - `4.2"` (`xl3na`, `endor0420`): `15,000 B` (1bpp) / `30,000 B` (2bpp)
   - `7.5"` (`endor0750`, `endor0750-nfc`): `48,000 B` (1bpp) / `96,000 B` (2bpp — `24` blocks × `42` IEEE 802.15.4 frames = `1,008` packets)
2. **Single fixed flash staging offset (`0x20000`)**:
   - Every image update erased sector `0x20000` (and as many contiguous `4 KB` sectors as the payload spanned).
   - Standard embedded SPI NOR flash sectors are typically rated for **`100,000` program/erase (P/E) cycles**.
   - At **100 new refreshes per day**, erasing `0x20000` on every update wears that sector out in:
     $$\frac{100{,}000\text{ cycles}}{100\text{ refreshes/day}} = 1{,}000\text{ days} \approx 2.74\text{ years}$$
   - By contrast, [`settings.c`](../src/settings.c) packs `26 B` settings structs across two `4 KB` sectors (`157 × 2 = 314` saves per erase), giving `> 850 years` at 100 refreshes/day. The single-slot staging area was the sole flash endurance bottleneck.
3. **No history across screen toggles**:
   - Because each image overwrote `0x20000`, cycling back and forth between recurring screens (e.g., dashboard A ↔ dashboard B) forced a full wireless re-download and a flash erase every time.

---

## 2. G5 Streaming 2D Compression (`DATATYPE_IMG_G5 = 0x31`)

### Why a 2D Scanline Codec Instead of `zlib`
Both endpoints run under tight SRAM limits:
- **`oepl_ap` (WT32-ETH01 ESP32, no PSRAM)**: [`image_pipeline.cpp`](../../esphome/components/oepl_ap/image_pipeline.cpp) caps plane buffers at `~36 KB`. Standard `zlib`/`miniz` `tdefl` requires `~120–160 KB` of heap for hash/window tables.
- **`tag/` (TLSR8258)**: Total SRAM is `64 KB` (`32 KB` retained). Allocating a `32 KB` `zlib` sliding window per plane won't fit alongside firmware `.ramcode`/`.bss`, `s_block_buf`, and stack—especially because every BWR controller needs **`p0` and `p1` simultaneously** during `DTM1` pixel mapping ([`epd_pixel_map.c`](../src/epd/epd_pixel_map.c)).

Our shared [`oepl_g5.c`](../../shared/oepl_g5.c) / [`oepl_g5.h`](../../shared/oepl_g5.h) 2D scanline codec (inspired by CCITT Group 4 / BitBank Group 5) encodes each row relative to the previous row using:
- **1-bit identical-row skip** (`1` = copy previous row, `0` = 2D coded)
- **2D vertical edge codes** (`V0`, `VL1..3`, `VR1..3`) and **Pass** (`P`)
- **Horizontal mode** (`H`) with prefix-coded run lengths (`5`/`10`/`14` bits)

### Wire Container & Zero-Extra-RAM Decoding
```text
+---------------+-------+-------+-------+--------+--------------+--------------+
| magic "G5"(2) | flags | rsvd  | width | height | p0_comp_size | p1_comp_size |  (16 B header)
+---------------+-------+-------+-------+--------+--------------+--------------+
| compressed Plane 0 bitstream (p0_comp_size B)                                |
| compressed Plane 1 bitstream (p1_comp_size B, present when flags & 0x01)     |
+------------------------------------------------------------------------------+
```

- **Auto-fallback on AP**: When the tag advertises `CAP_SUPPORTS_COMPRESSION` (`0x08`) in `PKT_AVAIL_DATA_REQ`, `oepl-ap` compresses the quantized planes row-by-row (~`0.5 KB` encoder RAM). If `g5_size >= raw_size` (e.g., heavily dithered noise), it automatically falls back to `DATATYPE_IMG_RAW_1BPP` / `2BPP`.
- **Zero extra RAM on Tag**:
  - **Sequential boards (`xm3na`, `xl3na`, `endor0420`, `endor0750`, `endor0750-nfc`)**: `epd.c` places two `oepl_g5_dec_t` decoders (`~348 B` each, including `64 B` flash I/O buffers and `2 × 128 B` scanlines) inside `shared_scratch_ram` (idle during image display) and streams decoded rows directly into `EPD_WriteData()`.
  - **`m3na` (`250×128`)**: Because `UC8151` streams bytes in reverse order (`3999..0`), `epd.c` pre-decodes `p0` (`4 KB`) and `p1` (`4 KB`) into `shared_scratch_ram` (`16 KB`) before powering on the EPD, then streams backwards.

**Impact**: Cuts RF airtime and radio energy substantially on UI/text/chart screens (e.g., `96,000 B → ~4.7 KB` on clean UI layouts, and `96,000 B → ~34.6 KB` even on a half-dithered test frame), and reduces how many `4 KB` flash sectors are erased per transfer.

### Selective G5 Multi-Region Deltas (`DATATYPE_IMG_SELECTIVE_G5 = 0x32`)

For small multi-region dashboard updates (e.g., clock stamp + sensor values), `DATATYPE_IMG_SELECTIVE_G5` (`0x32`, gated on `CAP_SUPPORTS_SELECTIVE = 0x20`) reuses the same 16-byte `oepl_g5_hdr_t` 2-plane container with a **2-bit per-pixel mask** `(p0, p1)`:
- `(0,0)` = `HOLD` (unchanged pixel, driven at `0 V` on the panel)
- `(1,0)` = `WHITE`, `(0,1)` = `BLACK`, `(1,1)` = `RED`
- Optional header flags select the waveform: `OEPL_G5_FLAG_SELECTIVE_BWR` (`0x02`) for 4-state BWR, `OEPL_G5_FLAG_SELECTIVE_FAST` (`0x04`) for compact fast B&W, or neither for safe B&W that clears prior Red inside dirty regions.

Because untouched pixels are predominantly `(0,0)`, G5 run-length/vertical coding collapses multi-region updates to a tiny fraction of a full frame (e.g., `endor0750` / `endor0750-nfc` `800×480`: **`96,000 B → ~240–1,350 B`**, `endor0420` / `xl3na` `400×300`: **`30,000 B → ~460–880 B`**, `xm3na` `296×152`: **`11,248 B → ~108–115 B`**, `m3na` `128×250`: **`8,000 B → ~216–339 B`** — over `95–99%` reduction and a single 4 KB RF block). Note that `m3na` requires the G5 canvas width padded to `128` (`122` active lines + `6` padded bits masked to `HOLD` inside `epd.c`).

---

## 3. Append-Only Rotating Cache Partitions & `GD25Q16EQ` External Flash

Compression shrinks payloads and radio airtime, **but without partition rotation and append-only packing, sector `0x20000` would still be erased on every new image**.

[`epd_cache.c`](../src/epd/epd_cache.c) and [`board_config.h`](../src/board_config.h) divide staging into **append-only rotating partitions**:

- **Partition State Machine (`1 ACTIVE + up to N-1 LOCKED`)**:
  - Exactly **one partition is `ACTIVE`** (`state = 0xFF` in `epd_part_hdr_t`) and can be appended sequentially with variable-size image records (`epd_rec_hdr_t` + payload).
  - If the `ACTIVE` partition has enough blank space (`0xFF`) for a new image, the tag **appends directly with zero flash erases**.
  - When a new image no longer fits (or if an aborted transfer left non-`0xFF` tail bytes), the tag **locks** the active partition (`state = 0x00` written in place without an erase), erases the **oldest `LOCKED` partition** (lowest `seq`), marks it `ACTIVE`, and writes the new image there.
  - Partition `0` keeps `boot_guard = 0x00000000` at offset `+0x08` (`0x20008`) so the Telink ROM bootloader never treats `0x20000` as a firmware bank.

| Board / Display | Max 2bpp Payload | Storage Medium | Partition Geometry | Typical Wear Reduction (with G5) |
| :--- | :--- | :--- | :--- | :--- |
| **`m3na`** (`2.13"`) | `8,000 B` | Internal flash (`0x20000`–`0x3FFFF`) | **`4 × 32 KB`** (`1` active + up to `3` locked) | ~15–60+ images per full rotation (`40+`–`150+` years @ 100/day) |
| **`xm3na`** (`2.66"`) | `11,248 B` | Internal flash (`0x20000`–`0x3FFFF`) | **`4 × 32 KB`** (`1` active + up to `3` locked) | ~8–40+ images per full rotation (`20+`–`100+` years @ 100/day) |
| **`xl3na` / `endor0420`** (`4.2"`) | `30,000 B` | Internal flash (`0x20000`–`0x3FFFF`) | **`4 × 32 KB`** (`1` active + up to `3` locked) | Worst-case raw: `4×` (`~11 yrs`); G5 (`~4–10 KB`): `~12–30+` imgs/cycle (`~30–80+` yrs) |
| **`endor0750` / `endor0750-nfc`** (`7.5"`) | `96,000 B` | External `2 MB` `GD25Q16EQ` (`0x000000`–`0x1FFFFF`) | **`16 × 128 KB`** (`1` active + up to `15` locked) | Worst-case raw: `16×` (`~44 yrs`); G5 (`~10–35 KB`): `~50–150+` imgs/cycle (`> 130` yrs) |
| **`endor0750` / `endor0750-nfc` fallback** | `96,000 B` | Internal flash (`0x20000`–`0x3FFFF`, if ext flash absent) | **`1 × 128 KB`** | Still appends multiple `< 64 KB` G5 images before erasing |

- **External Flash Power Management (`endor0750`, `endor0750-nfc`)**: [`ext_flash.c`](../src/ext_flash.c) probes the `GD25Q16EQ` JEDEC ID (`0x9F`) at boot, wakes it (`0xAB`) only for partition reads/erases/writes, restores `GPIO_PD2` (`LED_BLUE`, which shares Telink's `SPI_GPIO_GROUP_B6B7D2D7` hardware CS pin), and puts it back into Deep Power-Down (`0xB9`) with floated SPI lines before retention sleep.
- **Why `m3na` uses rotating flash partitions instead of RAM-only**: Retaining `4 × 32 KB` append-only partitions in flash lets `m3na` cache dozens of previous images across deep sleep and reboots while keeping flash wear negligible.

---

## 4. Zero-Download `dataVer` Flash Cache Hits

Because both `ACTIVE` and `LOCKED` partitions retain all committed `epd_rec_hdr_t` records until that partition is recycled, [`oepl_tag.c`](../src/oepl_tag.c) calls `hal->image_cache_hit()` ([`epd_stage_try_cached()`](../src/epd/epd.c) → [`epd_cache_find()`](../src/epd/epd_cache.c)) before sending any `PKT_BLOCK_REQUEST`:

1. **Already on screen** (`info.dataVer == ctx->current_ver`): tag immediately ACKs `PKT_XFER_COMPLETE` with zero flash writes and zero display refresh.
2. **Cached in any `ACTIVE` or `LOCKED` partition** (`info.dataVer`, `dataSize`, `dataType` match a committed record):
   - Tag skips the entire wireless block transfer (**`0` `PKT_BLOCK_REQUEST` frames**) and performs **zero flash erases/writes**.
   - Tag sends `PKT_XFER_COMPLETE`, refreshes the EPD directly from the cached flash offset, and updates `current_ver`.
3. **Cache miss**: tag appends into the `ACTIVE` partition (or locks it and rotates to the oldest `LOCKED` partition if full), commits the `24 B` record header, and displays.

> **Selective G5 exception (`0x32`):** Because `DATATYPE_IMG_SELECTIVE_G5` carries an ephemeral delta mask relative to whatever is currently on screen rather than a standalone full image, the tag intentionally **skips `epd_cache_find()` lookup** and **does not commit a cache record** after staging/displaying it, preserving previously cached full frames intact.

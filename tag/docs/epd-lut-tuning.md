# EPD Waveform & LUT Tuning Guide

Practical reference for tuning e-paper waveforms and driver register initialization across the per-controller drivers in `tag/src/epd/epd_<ctrl>.c`, capturing hardware-verified lessons from tuning **UC8179 (7.5" BWR)** and **SSD1683 (4.2" BWR)** panels in `oepl-tlsr`.

---

## 1. Board & Controller Matrix

| Make Target | Board Macro | Controller | Display | Driver & Custom LUTs |
| :--- | :--- | :--- | :--- | :--- |
| `endor0750` | `BOARD_ENDOR_0750` | `IL0371`/`EK79655`-family 1-byte-CDI (`EPD_UC8179_LEGACY_1B_CDI=1`) | 7.5" 800×480 BWR (active-HIGH `DTM2` via 1-byte `0x50=0x87`) | [`epd_uc8179.c`](../src/epd/epd_uc8179.c): `kUc8179LegacyFull*` (`26.43 s @ 40 Hz`), `kUc8179LegacyFastBw*` (`4.88 s` nom / `4.93 s` meas @ `50 Hz`), `kUc8179LegacyFastBwr*` (`14.68 s` nom / `14.64 s` meas @ `50 Hz`, zero mid-refresh Black fade), `kUc8179LegacyPartial*` (`3.04 s` nom / `3.10 s` meas @ `50 Hz`) |
| `endor0750-nfc` | `BOARD_ENDOR_0750_NFC` | `UC8179` / `GD7965` (`EPD_UC8179_LEGACY_1B_CDI=0`) | 7.5" 800×480 BWR (active-HIGH `DTM2` via 2-byte `0x50=0x20,0x07`) | [`epd_uc8179.c`](../src/epd/epd_uc8179.c): `kUc8179Lut*Fast` (`5.08 s @ 50 Hz`), `kUc8179Lut*FastBwr` (`11.32 s @ 50 Hz`, readable B&W + R-as-B at `5.08 s`), `kUc8179Lut*Partial` |
| `endor0420` | `BOARD_ENDOR_0420` | `SSD1683` | 4.2" 400×300 BWR | [`epd_ssd1683.c`](../src/epd/epd_ssd1683.c): `kSsd1683LutFastBw` (`3.60 s` nom / `~3.82 s @ 50 Hz`), `kSsd1683LutFastBwr` (`16.16 s` nom / `~16.39 s @ 50 Hz`, readable B&W + R-as-B at `2.00 s`), `kSsd1683LutPartialBw` (`1.60 s` nom / `~1.81 s @ 50 Hz`) |
| `xl3na` | `BOARD_HANSHOW_E31PA` | `UC8176` | 4.2" 400×300 BWR | [`epd_uc8176.c`](../src/epd/epd_uc8176.c): `kUc8176Lut*Fast`, `kUc8176Lut*Partial` |
| `xm3na` | `BOARD_HANSHOW_E31A` | `SSD1680` | 2.66" 296×152 BWR | [`epd_ssd1680.c`](../src/epd/epd_ssd1680.c): `kSsd1680LutFastBw`, `kSsd1680LutPartialBw` |
| `m3na` | `BOARD_HANSHOW_E31HA` | `UC8151` | 2.13" 250×122 BWR | [`epd_uc8151.c`](../src/epd/epd_uc8151.c): `kUc8151Lut*Fast`, `kUc8151Lut*Partial` |

Mode selection lives in [`epd_select_refresh_mode()`](../src/epd/epd_pixel_map.c), and pixel/color-plane polarity mapping lives in [`epd_map_oepl_byte()`](../src/epd/epd_pixel_map.c).

---

## 2. 7.5" Controller Reference (`UC8179` vs `1-Byte-CDI` `endor0750`)

Although both `endor0750` and `endor0750-nfc` share the `0x36` OEPL `hwType`, hardware `0x70` (`REV`) and `0xA2` (`ROTP`) dumps showed they use two distinct controller revisions:

- **`endor0750-nfc` (`BOARD_ENDOR_0750_NFC`, `EPD_UC8179_LEGACY_1B_CDI=0`):** `UC8179` / `GD7965` (`REV = FF FF FF FF`), 2-byte `0x50` CDI, 4-bit `0x30` PLL, 60-byte KWR LUTs (`0x20`–`0x24`), and clean `0x02` (`POF`) power-off.
- **`endor0750` (`BOARD_ENDOR_0750`, `EPD_UC8179_LEGACY_1B_CDI=1`):** older 1-byte-CDI `IL0371`/`EK79655`-family silicon (`REV = FF FF 13 00 00 00 00`), 1-byte `0x50` CDI, `IL0371`-style `M/N` `0x30` PLL, `42 B` `0x23`/`0x24` LUTs in `KWR` mode (verified from `0xA2` OTP dump `0x0100`–`0x01FF`), and a shutdown quirk on `0x02` (`POF`).

### LUT Byte Format (`0x20..0x24`, 6 bytes per group)

Each LUT group encodes four voltage phases and a repeat count:

```text
Byte 0: Levels = (P0 << 6) | (P1 << 4) | (P2 << 2) | P3
Byte 1: T0     (frames for Phase 0)
Byte 2: T1     (frames for Phase 1)
Byte 3: T2     (frames for Phase 2)
Byte 4: T3     (frames for Phase 3)
Byte 5: Repeat (repeat count; 0 stops execution at that group)
```

Pixel voltage encoding (2 bits per phase):
- `00` = `0 V` (GND)
- `01` = `+VDH` (`+15 V`, drives Black pigment toward viewer)
- `10` = `-VDL` (`-15 V`, drives White pigment toward viewer)
- `11` = `+VDHR` (auxiliary positive red rail)

Channel register assignments in [`epd_hw_init_panel()`](../src/epd/epd_uc8179.c):
- **`KW` mode (`KW/R = 1`, Fast/Partial B&W — 7 groups = `42 B` per channel):**
  - `0x20` (`LUTC`): `VCOM` (`Levels = 0x00` GND; `T0..T3` & `Repeat` govern global phase timing)
  - `0x21` (`LUTWW`): White → White (`OLD=0, NEW=0` in `DDX=11` mode)
  - `0x22` (`LUTBW` / `KW`): Black → White
  - `0x23` (`LUTWB` / `WK`): White → Black
  - `0x24` (`LUTBB`): Black → Black (set to `kUc8179LutZero` for global Fast B&W where `OLD` is pre-filled with `0xFF` White)
- **`KWR` mode (`KW/R = 0`, Fast BWR):**
  - `0x20` (`LUTC`, `60 B` / 10 groups): `VCOM`
  - `0x21` (`LUTWW`): unused in `KWR` mode
  - `0x22` (`LUTR`, `60 B` / 10 groups): Red (`DTM2` active)
  - `0x23` (`LUTW`, `60 B` on `UC8179`, `42 B` on `1-Byte-CDI`): White
  - `0x24` (`LUTK`, `60 B` on `UC8179`, `42 B` on `1-Byte-CDI`): Black

### Key Control Registers (`UC8179` vs `1-Byte-CDI`)

| Cmd | Name | `UC8179` (`endor0750-nfc`) | `1-Byte-CDI` (`endor0750`) |
| :--- | :--- | :--- | :--- |
| `0x00` | `PSR` (Panel Setting) | `0x0F` (Full BWR OTP); `0x2F` (`REG=1, KW/R=0` Fast BWR); `0x3F` (`REG=1, KW/R=1` Fast/Partial B&W) | `0xAF` (`REG=1, KW/R=0` Full & Fast BWR, OTP bit 7 preserved); `0x3F` (`REG=1, KW/R=1` Fast/Partial B&W) |
| `0x01` | `PWR` (Power Setting) | Fast B&W: `07 07 3F 3F` (`±15 V`); Fast BWR: **`07 07 3F 3F 0E`** (`VDHR=+5.2 V`, required because `REG=1` ignores OTP `0x01` on `UC8179`); Full BWR OTP: leave untouched | Full BWR: **`03 00 35 35 14`** (`±13.0 V`, `VDHR=+6.4 V`); Fast BWR: **`03 00 3F 3F 12`** (`±15.0 V`, `VDHR=+6.0 V`); Fast/Partial B&W: `03 00 3F 3F 0F` |
| `0x06` | `BTST` (Booster Soft Start) | Leave at OTP default (`0x06` overrides can stall `0x04` `PON`) | Leave at OTP default (`57 63 34 00`) |
| `0x30` | `PLL` (Frame Rate) | 4-bit: **`0x06` = 50 Hz** (Fast B&W, Fast BWR, Partial), `0x07` = 60 Hz, `0x08` = 70 Hz, `0x09` = 80 Hz | `IL0371`-style `M/N`: **`0x3D` = 40 Hz** (Full BWR), **`0x3C` = 50 Hz** (Fast B&W, Fast BWR, Partial); `0x32` (~86 Hz) causes TFT gate-ON charging starvation / switching droop on this silicon (uniformly washed-out neutral-gray Black and pale vertical Red strips even at 2× pulse duration), and `0x09` runs at only **~27 Hz** |
| `0x40` | `TSC` (Temp Read) | `EPD_WriteCmd(0x40); EPD_CheckStatus(100); EPD_SPI_read();` | Must release `CS=1` after `0x40`, wait `EPD_CheckStatus(100)`, and read 2 bytes with per-byte `CS` + `1 µs` `T_ACC` margin (`uc8179_read_tsc_temp_c()`) |
| `0x50` | `CDI` (Data Interval) | **2-byte:** `0x20, 0x07` (BWR: `DTM1 0=W/1=B`, `DTM2 1=R/0=NR`); `0x31, 0x07` (`DDX=11` B&W: `0=B/1=W`) | **1-byte:** `0x87` (OTP-native BWR: `DTM2 1=R/0=NR`); `0xB7` (`DDX=11` B&W: `0=B/1=W`). Sending 2-byte `0x20, 0x07` writes `0x20` (`DDX=10`), inverting `DTM2` to active-LOW |
| `0x60` | `TCON` (Non-Overlap) | Leave at OTP default | Full BWR / Fast BWR / Fast B&W / Partial B&W: **`0x44`** (`13.3 µs` S2G/G2S non-overlap) |
| `0x70` | `REV` (Chip ID) | `FF FF FF FF` | `FF FF 13 00 00 00 00` |
| `0x82` | `VCOM_DC` | Fast B&W / Fast BWR: **`0x22` (`-1.80 V`)** (gives `+7.00 V` effective Red with `VDHR=+5.2 V`); leave untouched on Full BWR OTP | Full BWR: **`0x2A` (`-2.20 V`)** (`+8.60 V` eff. Red with `VDHR=+6.4 V`); Fast BWR: **`0x22` (`-1.80 V`)** (`+7.80 V` eff. Red with `VDHR=+6.0 V`); Fast/Partial B&W: `0x1D` (`-1.55 V`, OTP default) |

---

## 3. Hard-Won 7.5" Waveform & Shutdown Rules

All findings below were verified directly on live `endor0750` (`750-1`) hardware over SWS Printf:

1. **`T0` in `VCOM` (`0x20`) must be non-zero:**
   Setting `T0 = 0` in a `VCOM` group (e.g., `{0x00, 0, 0, 75, 0, 1}`) causes the controller state machine to skip/terminate that group completely—leaving old content partially cleared with zero new content rendered. Always keep `T0 > 0` in `VCOM`, and split long spans across `T0`–`T2`.
2. **Always include a 1-frame `0 V` gap (`T3 = 1`) when `Repeat > 1`:**
   Clean transitions between repeated clear pulses prevent gate/source switching overlap.
3. **Minimum global clear flashes on 7.5" BWR glass:**
   - A `1×` flash (`15f +VDH / 28f -VDL`) leaves heavy marks from the previous screen.
   - Opposite-phase flashing (`+VDH → -VDL` on some pixels vs `-VDL → +VDH` on others) fails to clear ghosting.
   - Pairing a fast bipolar AC shake (`5×` `5f +VDH / 5f -VDL`) with `3×` balanced macro clear flashes (`19f +VDH / 21f -VDL`) clears prior Black and Red content far better than a `2×` clear alone.
4. **Shared charge-pump starvation & source-column crosstalk (most critical pitfall):**
   The 7.5" board shares one boost inductor (`L3`) and sense resistor (`0.47 Ω` `RESE`) across all source drivers. Driving White (`-15 V`) and Black (`+15 V`) **at the same time** causes two severe failure modes:
   - *Booster starvation & Black kickback fade:* When most of the panel drives `-15 V` (White), it loads the shared booster and starves `+VDH`. With `0` uncontested Black frames (100% overlap with White), Black does not render at all; with only `15–20` uncontested Black frames, Black looks washed out and fades after the refresh finishes.
   - *Source-column red tinting on Black-BG / White-text UIs:* Columns that mix White text (`-15 V`) and Black background (`+15 V`) slew `30 V` peak-to-peak (`+15 V ↔ -15 V`) during overlapping phases. That source slew droops `+VDH` in those columns just enough to enter the lower-threshold **Red** pigment activation window on BWR Spectra film, creating visible vertical red-tinted bands above/below white text.
5. **Fast B&W (`kUc8179Lut*Fast`, `254f`, `5.08 s @ 50 Hz`):**
   - Running at **`50 Hz`** (`0x3C` on `1-Byte-CDI`, `0x06` on `UC8179`) eliminates the per-row TFT charging starvation seen at `80–86 Hz` (where doubling `+VDH` pulse time made almost no difference, while dropping to `50 Hz` immediately darkened Black across shuffled panels).
   - **Group 0 (`30f`):** `5×` fast bipolar AC unstick shake (`0x48, 2, 1, 2, 1, 5`) breaks up settled Black and Red pigment from prior frames.
   - **Group 1 (`72f`):** `3×` balanced all-screen clear (`0x48, 11, 1, 11, 1, 3`).
   - **Group 2 (`40f`) — White Scrub (`WW`/`BW` `1000 ms`, `WB` `580 ms`):** `WW`/`BW` drive `0xA0, 18, 21, 1, 0, 1` (`39f -VDL`, `1000 ms` total White including `G1`), while `WB` drives `0x80, 18, 21, 1, 0, 1` (`18f -VDL` = `580 ms` total erase, then holds `0 V` so Black is not over-buried before `G3`).
   - **Group 3 (`112f`) — Factory-Style Pulsed Pure Black (`0x44, 4, 3, 4, 3, 8`):** `16×` short `80 ms` `+VDH` pulses separated by `60 ms` `0 V` rests (`1280 ms` ON on `WB` while `WW`/`BW` hold `0 V`). Continuous DC `+VDH` sags the shared `+VDH` booster rail and drags slower Red pigment up into Black; `50 Hz` pulsed `+VDH` saturates deep Black cleanly without needing `40 Hz`, extra `+VDH` time, or a `VCOM_DC` override.
6. **Fast BWR (`kUc8179Lut*FastBwr`, `566f`, `11.32 s @ 50 Hz`; readable B&W + R-as-B at `5.08 s`):**
   - **Red voltage rails (`0x01`/`0x82`) in `REG=1` mode:** `1-Byte-CDI` (`endor0750`) preserves OTP `0x01`/`0x82` (`+5.4 V` / `-1.55 V` → `+6.95 V` effective Red). On `UC8179` (`endor0750-nfc`), `REG=1` does **not** load OTP `0x01`/`0x82` (leaving reset defaults `VDHR=+3.0 V` and `VCOM=-0.10 V`, which erases Red pixels from B→W instead of B→R), so `epd_uc8179.c` explicitly writes `0x01 = 07 07 3F 3F 0E` (`VDHR=+5.2 V`) before `0x04 PON` and `0x82 = 0x22` (`-1.80 V` → `+7.00 V` effective Red). Only `0x00` (`REG=1, KW/R=0`), `0x30` (`PLL = 50 Hz`), `0x50` (`CDI`), and `0x20..0x24` differ between controllers.
   - **Groups 0–2 (`142f`):** `50 Hz` AC shake + macro clear + full `1000 ms` White scrub (`0xA0`) on `LUTW` **and `LUTR`** (`LUTK` trims to `0x80` = `580 ms` erase). Keeping the full `1000 ms` `G2` White erase on `LUTR` clears prior-screen traces under solid red blocks at `0 ms` cost.
   - **Group 3 (`112f`) — Dark R-as-B Park (`640 ms`):** `LUTK` runs the full `16× (4f +VDH / 3f 0V)` (`1280 ms` ON), `LUTW` holds `0 V`, and `LUTR` drives `16× (2f +VDH / 5f 0V)` (`0x40`, `640 ms` ON) so the full layout is quickly readable as crisp B&W + dark R-as-B by **`t = 5.08 s`**.
   - **Group 4 (`200f`) — Clean Red Pull (`5×`):** `5×` (`3f -VDL` `60 ms` Black/ghost-clearing kick → `36f +VDHR` `720 ms` → `1f 0V`, `0xBC, 3, 18, 18, 1, 5`) on `LUTR`. (`40 ms` kicks left heavy ghosting behind large red blocks; `60 ms` kicks erase both the `640 ms` R-as-B park and prior-screen marks cleanly.)
   - **Group 5 (`84f`) — Pulsed Rail-Recovery Red Finish (`6×`):** `3× (10f +VDHR 200 ms → 4f 0V 80 ms → 10f +VDHR 200 ms → 4f 0V 80 ms)` (`0xCC, 10, 4, 10, 4, 3`) on `LUTR` keeps `+VDHR` recovered so full-height vertical red strips stay uniform without oversaturating Red.
   - **Group 6 (`28f`) — Pulsed Black Snap-Back (`0x44, 4, 3, 4, 3, 2` on `LUTK`):** `4×` short `80 ms` `+VDH` pulses (`320 ms` ON) restore deep Black contrast after the Red stage while `LUTW`/`LUTR` hold `0 V`.
   - **Explicit `0x00` wait rows in `LUTK`/`LUTW`:** Both `kUc8179LutWhiteFastBwr` and `kUc8179LutBlackFastBwr` must repeat the exact `T0..T3` + `Repeat` bytes in `G4` and `G5` (with `Levels = 0x00`), otherwise `Repeat = 0` halts `LUTK` before reaching `G6`. Keeping the entire sequence within 7 groups (`G0`–`G6` = `42 B`) also fits `1-Byte-CDI`'s `42 B` `0x23`/`0x24` registers cleanly while `UC8179` takes `60 B` padded with zeros.
7. **Full BWR on `1-Byte-CDI` `endor0750` (`kUc8179LegacyFull*`, `1057f`, `26.43 s @ 40 Hz`):**
   - **Fixing vertical column darkening:** Native `REG=0` OTP (`±15.0 V`, `50 Hz`, `TCON = 0x22`) reloads Bank `0x0500`'s header (`3C 3F 3F 2E 2F`) automatically on `DRF`, overwriting external `0x01` trims and leaving heavy-black columns visibly darker/streaked after refresh. Running the exact extracted Bank `0x0500` waveform (plus `10f` `0 V` end-rest) in `REG=1` (`0x00 = 0xAF`) at **`40 Hz` (`0x3D`)**, softened **`±13.0 V` (`0x01 = 03 00 35 35 14`)**, and wider **`TCON = 0x44` (`13.3 µs`)** non-overlap eliminates the vertical column artifact while keeping zero BWR→BW ghosting.
   - **Explicit `0x82 VCOM_DC` prevents `REG=1` Red fade-out:** In `REG=0`, Bank `0x0500`'s header byte `0x0504 = 0x2E` (scaling `24 → 2A → 2C → 2E` with temperature) is applied automatically, whereas global OTP `0x0040` is `0x1D` (`-1.55 V`). Leaving `0x82` at `-1.55 V` in `REG=1` under-drives Red and causes faded Red; explicitly writing `0x82 = 0x2A` (`-2.20 V`) with `VDHR = +6.4 V` (`0x14`, `+8.60 V` effective Red) restores deep, non-fading Red.
8. **Safe Shutdown (`epd_hw_set_sleep()`):**
   - **`UC8179` (`endor0750-nfc`):** Send `0x02` (`POF`), raise `GPIO_EPD_CS = 1`, delay `10 ms`, wait `EPD_CheckStatus(500)`, then send Deep Sleep (`0x07, 0xA5`). Without `CS = 1` + delay, `0x07, 0xA5` can fire while the charge pump is still shutting down.
   - **`1-Byte-CDI` (`endor0750`):** Executing `0x02` (`POF`) or `0x00 = 0x8D` (`SHD_N=0`) triggers an internal discharge on this silicon that washes out all colors over ~20 s. Skip `0x02` (`POF`) completely and issue a **hardware `RESET` pulse (`RESET=0` 10 ms → `RESET=1` 10 ms → `EPD_CheckStatus(500)`, dropping `0x71 FLG` cleanly to `0x13` = `PON=0, POF=1` without kicking the panel)** followed directly by `0x07, 0xA5` (`DSLP`).
9. **Tuned `1-Byte-CDI` (`endor0750`) Wireless-Optimized Waveforms (`50 Hz`, `TCON = 0x44`, Pixel 3 12MP / 1080p@30fps verified via `op 0x10`/`0x11`):**
   - **Never fire `-VDL` on `LUTW` during the Red pull while `LUTK = 0 V`:** On this silicon, firing `-VDL` (`-15 V`) on `LUTW` alone (either in a standalone post-Red group or in-phase with `LUTR`'s `-VDL` kicks in `G3/G4`) couples capacitively through the source columns — punching white stripes through Red pixels in `G5`, or fading all Black pixels to light gray across `G3/G4` (`L_B: 19 → 146`) before `G6` snaps them back. Keep `LUTW = 0x00` throughout `G3–G6` (`b_mid_fade: ~120 → 0.2`) and put all `-VDL` white scrubbing **before Stage 1 Black** (`G0`/`G1`).
   - **Give `LUTK` the full `G1` `-VDL` scrub (`40f = 800 ms`):** Shortening `LUTK` to `15f` leaves latent Red pigment on `OLD=RED → NEW=BLACK` transitions; running the full `40f` `-VDL` scrub across all channels plus a `10×` pulsed `+VDH` snap-back reduces `R→B` tinting while keeping `contrast ≈ 144.4–145.1`.
   - **All-White-first order for Fast B&W:** Driving all `-VDL` pulses (`G0` HF white-biased AC shake + `G1` pulsed `-VDL` scrub) **before** pulsed `+VDH` Black (`G2`) eliminates post-Black White crosstalk, cuts flicker (`ww_dip: 109.8 → 39.0`), runs faster (`4.88 s` vs `5.08 s`), and increases contrast (`130.5 → 135.4`).
   - **Strictly time-separated rails + same-polarity equalization for Partial B&W:** Simultaneous `BW`/`WB` driving starves the shared booster and degrades static regions (`rt_contrast: 160 → 57.2`). Time-separating `BW` (`G1`) and `WB` (`G2`) plus same-polarity `WW+BW` (`G3`) and `BB+WB` (`G4`) equalization (with `T0 > 0` in every `VCOM` group!) eliminates the old `T0=0` skip bug (`L_BB_blk: 89.8 → 11.7`, `edge_p95: +100.06 → +4.60`) while keeping static regions flicker-free.

| Array ([`epd_uc8179.c`](../src/epd/epd_uc8179.c)) | Mode / Regs | Timing (nom / meas) | Group Structure & Measured Quality (`endor0750`, `temp = 25 °C`) |
| :--- | :--- | :---: | :--- |
| **`kUc8179LegacyFastBwr*`** | `KWR` `0x00=0xAF`, `0x50=0x87`, `0x01=03 00 3F 3F 12` (`±15 V`, `VDHR=+6.0 V`), `0x82=0x22` (`-1.80 V`), `0x60=0x44`, `0x30=0x3C` (`50 Hz`) | `734f` = `14.68 s` / `14.64 s` (Stage 1 `~2.8 s`) | **G0** `80f`: `8×[3f +B, 1f 0V, 5f -W, 1f 0V]`; **G1** `60f`: full `1200 ms` `-W` scrub (all ch); **G2** `112f`: pulsed `B` (`1280 ms` ON) + `R-as-B` (`640 ms` ON); **G3** `210f`: `5×[4f -W, 37f +R, 1f 0V]` (`LUTW=0V`); **G4** `160f`: `4×[3f -W, 36f +R, 1f 0V]` (`LUTW=0V`); **G5** `84f`: `3×[10f +R, 4f 0V, 10f +R, 4f 0V]`; **G6** `28f`: `2×[4f +B, 3f 0V, 4f +B, 3f 0V]` touch-up. **`b_mid_fade: ~120 → 0.0` (dash) / `0.7` (`1→2`)**, `ww_dip: 85.5 → 37.3–40.2`, `contrast = 139.2` (`138.9` @ 30 s soak), `dRG_R = 129.5` (`132.0` @ soak), `dRG_WR = 136.7` (`139.1`), `dRG_BR = 135.6` (`137.8`), `dL_BW = -6.5`, `dL_RB = 3.1`. |
| **`kUc8179LegacyFastBw*`** | `KW` `0x00=0x3F`, `0x50=0xB7`, `0x01=03 00 3F 3F 0F`, `0x82=0x1D` (`-1.55 V`), `0x60=0x44`, `0x30=0x3C` (`50 Hz`) | `244f` = `4.88 s` / `4.93 s` | **G0** `72f`: `8×[3f +B, 1f 0V, 4f -W, 1f 0V]`; **G1** `60f`: `2×[12f -W, 3f 0V, 12f -W, 3f 0V]` (all ch); **G2** `112f`: `8×[4f +B, 3f 0V, 4f +B, 3f 0V]` (`WB/BB`). **`ww_dip: 109.8 → 39.0`**, `contrast: 130.5 → 135.9`, `L_W: 143.5 → 148.7`, `L_B: 13.0 → 12.8`, `R→W` `dRG_R = 21.2` (matches old `20.3`). |
| **`kUc8179LegacyPartial*`** | `KW` `0x00=0x3F`, `0x50=0xB7`, `0x01=03 00 3F 3F 0F`, `0x82=0x1D`, `0x60=0x44`, `0x30=0x3C` (`50 Hz`) | `152f` = `3.04 s` / `3.10 s` | **G0** `16f`: AC unstick on `BW/WB` only (`WW/BB = 0V`); **G1** `32f`: `BW -W` only; **G2** `56f`: `WB` `8×[4f +B, 3f 0V]` only; **G3** `20f`: `WW+BW` `2×[8f -W, 2f 0V]`; **G4** `28f`: `BB+WB` `4×[4f +B, 3f 0V]`. **`L_BB_blk: 89.8 → 11.0`**, **`edge_p50: +67.55 → +0.30`**, **`edge_p95: +100.06 → +3.66`**, `rt_contrast = 157.7`. |

### Partial-Window Hardware Probe & Selective-LUT Region Refresh (`endor0750` `rev=FFFF13`)

Tested live on the real `800×480` dashboard (targeting the indoor/outdoor sensor card at `x=648, y=208, w=152, h=272`, `5,168 B/plane`) via `op 0x12` / `op 0x13` and Pixel 3 12MP / 1080p@30fps capture:

- **Hardware window commands are NOT supported on `rev=FFFF13`:**
  - `op 0x13` returned `0x71 FLG = 13 13 13 15 15 15 15 15 15 15 15 15` (`PTL_Flag` bit 6 stayed `0` across all 12 sequences: pre/post-`PON` `0x91 PTIN`, 9-byte and 7-byte `0x90 PTL` in both orders with 2 ms `CS=1` gaps, `KW` `0x00=0x3F`, `0x61 TRES` + `0x65 GSST`, and `0x11 DSP`).
  - Live `op 0x12` with `0x91`/`0x90` ignored the window coordinates and wrote `5,168 B` to `(0, 0)`. `0x61 TRES` resized the active window to `152×272`, but `0x65 GSST` was ignored (anchored at `(0, 0)` with vertical column bleed below `y=272`).
- **Software full-frame `KW`-mode selective-LUT region refresh works flawlessly (zero outside disturbance):**
  - Driving the controller in `KW` mode (`0x00=0x3F`, `0x50=0xB7`, `DDX=11`) lets outside pixels stay at `(1, 1)` → **`0x21 LUTWW = 0 V` (strict HOLD)**, leaving outside White, Black, **and Red** completely untouched with zero flicker or seam.
  - **Key silicon discovery:** Even in `KW` mode (`0x00=0x3F`), LUT voltage level **`11b` natively drives `+VDHR` (Red)** when `0x01=03 00 3F 3F 12` and `0x82=0x22` are set before/after `PON`.
  - Verified region-update modes on `x=648, y=208, w=152, h=272`:
    - **Differential selective B&W (`2.15–2.70 s`):** Outside `WW=0 V`, `BW`/`WB` differential updates, optional inside-only `BB=+VDH` equalization (`2.70 s`, `contrast: 63.7 → 79.5`, zero outside flicker in 1080p video). Requires an initial strong `-VDL` clear to avoid faint residue from deeply-settled full-BWR digits; leaves existing inside Red pixels untouched.
    - **Non-differential 3-state selective B&W (`Hold/W/B`, `3.54–4.93 s`, no `OLD` buffer needed):** Outside `(1,1)`→`WW=0 V`, inside `W=(0,1)`→`BW`, `B=(1,0)`→`WB`. Compact `3.54 s` (`174f`) is ghost-free for B&W→B&W; `4.93 s` (`kUc8179LegacyFastBw*`) wipes even saturated Red badges/digits cleanly back to pure B&W with zero pink ghosting.
    - **4-state selective BWR (`Hold/W/B/R`, `14.65 s`):** Outside `(1,1)`→`WW=0 V`, inside `W=(0,1)`→`BW`, `B=(1,0)`→`WB`, `R=(0,0)`→`BB` running the exact 7-group (`42 B`) `kUc8179LegacyFastBwr*` waveform. Achieves vivid Red (`dRG_p95 = 125–131`, 30 s soak `127–129`, matching full-screen `134`), zero ghosting, spotless `R→R` and `R→BW` transitions, and zero outside disturbance (`same_row_outside dL_mean = 2.84–3.87`, `dRG_p95 = 4–6`, `seam_left dL_mean = 2.97–3.75`).
  - **Production protocol (`DATATYPE_IMG_SELECTIVE_G5 = 0x32`, `CAP_SUPPORTS_SELECTIVE = 1 << 5`):** Encodes full-screen 2-bit masks with G5 compression (arbitrarily many disjoint rectangles or pixel-level dirty regions in one update). Wire encoding maps `(0,0)=HOLD (0 V)`, `(1,0)=WHITE`, `(0,1)=BLACK`, `(1,1)=RED` (inverted on the tag to hardware `DDX=11`). Header flags choose `OEPL_G5_FLAG_SELECTIVE_BWR (0x02)` (`kUc8179LegacyFastBwr*`, `14.65 s`), `OEPL_G5_FLAG_SELECTIVE_FAST (0x04)` (`kUc8179LegacySelBwFast*`, `174f = 3.48 s` nom / `3.54 s` meas compact B&W in [`epd_uc8179.c`](../src/epd/epd_uc8179.c)), or safe `4.93 s` B&W (`kUc8179LegacyFastBw*`) clearing prior Red.

---

## 4. Diagnosing Post-Refresh Washout vs Optical Relaxation

When colors look saturated immediately after refresh but visibly wash out over the next 10–20 seconds:

1. **Run the `PON`-Hold test (60 s before `POF`):**
   Keep `PON=1` active for 60 s after `DRF` (`0x12`) completes before shutting down. If colors stay 100% crisp throughout the 60 s `PON` hold and only wash out ~20 s **after** `POF`, the shutdown command itself is kicking the panel (NOT physical FPL relaxation).
2. **Isolate `POF` vs MCU/`DSLP` pin leakage (`3.3 V` cut):**
   Cut target `3.3 V` power immediately after `POF` (without `0x07 0xA5`) vs immediately after `DRF` straight from `PON` (skipping `POF` completely). If cutting `3.3 V` after `POF` still washes out while cutting `3.3 V` straight from `PON` stays crisp, `0x02` (`POF`) is the culprit—replace `POF` with a hardware `RESET` pulse + `0x07, 0xA5` (`DSLP`). (Only if `PON`-hold and raw `3.3 V` cut from `PON` still fade is the cause physical electrophoretic optical relaxation / aged glass.)
3. **Check controller identity (`0x70 REV`) & OTP (`0xA2 ROTP`) across hardware batches:**
   Commercial ESL tags of the same model can use different controllers (`FF FF 13...` 1-byte `0x50` CDI vs `FF FF FF FF` 2-byte `0x50` CDI). Always verify `0x70` (`REV`) and OTP header bytes (`0x0021`–`0x0040`) before assuming register compatibility; sending 2-byte `0x50 = (0x20, 0x07)` to a 1-byte `0x50` controller leaves `0x50 = 0x20` (`DDX=10`), inverting `DTM2` Red polarity.
4. **Avoid over-driving `VDHR` in Full/Fast BWR mode:**
   Pushing `VDHR` too high (e.g., `VDHR = +6.0 V` with `VCOM = -1.80 V`, effective `+7.8 V` across red pixels) exceeds Spectra's red voltage threshold and drags Black pigment up into Red regions, tinting red dark/muddy without stopping optical relaxation. Leaving `0x01` and `0x82` at factory OTP reset defaults (`0x00 = 0x0F`/`0x8F` or `0x2F`/`0xAF`) preserves clean color separation.

---

## 5. SSD1683 (`endor0420`) Waveform Reference

All findings below were verified directly on live `endor0420` (`420-debug`, `temp = 23.5 °C`, OTP `vcom = 0x50`) hardware using the wireless debug protocol (`op 0x10`/`0x11`) plus bench camera inspection (XiaoFang iSC5 & Pixel 3 12MP / 1080p@30fps):

### Register Modes & Byte Format (`0x32`, `227 B`)

`SSD1683` selects between two mutually exclusive `0x32` LUT layouts via `0x22` Display Update Control 2:

- **Native 3-color mode (`0x22 = 0xC7`, Datasheet Fig. 6-6):** **4 channels × 8 groups** (`Group 0..7`, `7 B` each = `224 B`) + `FR` (`1 B`) + `XON[0..3]` / `XON[4..7]` (`2 B`) = `227 B`:
  - `0..55`: `LUTC` (VCOM) · `56..111`: `LUTR` (Red) · `112..167`: `LUTW` (White) · `168..223`: `LUTB` (Black)
  - Verified on hardware: production pixel encoding `(0x26=1, 0x24=1)` for Red pixels (`epd_pixel_map.c`) hits `LUTR` normally in `0xC7` mode.
- **B&W mode (`0x22 = 0xCF`, Datasheet Fig. 6-7):** **5 channels × 6 groups** (`Group 0..5`, `7 B` each = `210 B`) + `14 B` reserve + `FR` / `XON` (`3 B`) = `227 B`:
  - `0..41`: `LUTC` (VCOM) · `42..83`: `LUT1` (`11`, `WW`: Old=W, New=W) · `84..125`: `LUT2` (`10`, `WB`: Old=W, New=B) · `126..167`: `LUT3` (`01`, `BW`: Old=B, New=W) · `168..209`: `LUT4` (`00`, `BB`: Old=B, New=B)
  - Note: in `0x26`/`0x24` differential mode, `0x26` is **Old** (`0=B, 1=W`) and `0x24` is **New** (`0=B, 1=W`). Older comments swapping `LUT2`/`LUT3` were fixed in [`epd_ssd1683.c`](../src/epd/epd_ssd1683.c).
- **Per-group `7 B` layout:** `[RP, VS_A|TP_A, VS_B|TP_B, VS_C|TP_C, VS_D|TP_D, SR_AB, SR_CD]`.
  - Voltage codes (`VS`, bits `[7:6]`): `00 = VSS (0 V / DCVCOM)`, `01 = VSH1 (+15 V Black)`, `10 = VSL (-15 V White)`, `11 = VSH2 (OTP Red)`.
  - Frame rate (`FR`, byte `224`): `0x02 = 50 Hz`, `0x03 = 75 Hz`.
  - **Pitfall:** `SR_AB = 0` silently skips phases A & B, and `SR_CD = 0` silently skips phases C & D—always set `SR_AB`/`SR_CD >= 1` whenever the corresponding `TP` is non-zero.

### Critical Hard-Won Rules for `SSD1683` BWR Glass

1. **Always preserve factory OTP voltages (`0x22 = 0xB1`, then write ONLY `0x32`):**
   This `endor0420` panel's factory OTP readout (`op 0x11`) reports `temp = 23.5 °C`, `st = 0x01`, **`vcom = 0x50` (`-2.0 V`)**, `dm = 0000000000` (Display Mode 1). The old `kSsd1683LutFastBw` and `kSsd1683LutPartialBw` called `ssd1683_load_lut()` which overwrote `0x2C` with hardcoded `0x30` (`-1.2 V`)—a **`0.8 V` DC bias error** that caused severe pink `R→W` ghosting (`dRG = +14.4`) on Fast B&W and bright outlines around unchanged `B→B` text strokes inside new black backgrounds (`edge_p95 = +12.19`) on Partial B&W. All three register LUTs in [`epd_ssd1683.c`](../src/epd/epd_ssd1683.c) now write only `0x32` so OTP-calibrated, temperature-compensated `0x3F/0x03/0x04/0x2C` remain active.
2. **White-biased asymmetric AC unstick dissolves old BWR frames with near-zero flicker:**
   Running `5× [2f VSH1 → 5f VSL]` (`35f = 0.70 s @ 50 Hz`) breaks settled Black and Red pigment without driving the white background black—old images dissolve gently straight into white paper (`W→W` luminance dip ~`1–19` vs `149.5` for factory `0xF7` and `79.9` for the old 2-flash LUT).
3. **Pulsed `VSL` white polish—not `VSH2`—is what eliminates `R→W` ghosting:**
   After Stage 1 clears to B&W, applying short periodic `VSL` pulses on White pixels clears stubborn residual Red/Black pigment completely without flickering White or disturbing Black/Red. That is why a `3.82 s` pure-B&W LUT matches or beats the `16.39 s` 3-color LUT on `R→W` ghosting (`dRG = +0.5 / +0.2`) with no need to force a red pull on 1bpp images.
4. **Use `50 Hz` (`FR = 0x02`) rather than `75 Hz` (`FR = 0x03`) for Fast BWR:**
   At `75 Hz`, the brief `VSL` kick in the red pull stage briefly washed Red pixels pale pink mid-refresh (`mid_red`), whereas `50 Hz` (`3f–6f VSL`) transitions smoothly from Black → deep burgundy → vivid crimson Red.
5. **Same-polarity equalization eliminates `B→B` ghost outlines in differential Partial B&W:**
   When flipping White-BG / Black-text to Black-BG / White-text, holding `BB` (`LUT4`) at `0 V` leaves previously-black strokes lighter than newly driven `W→B` solid black. Driving `BB` to `VSH1` (`20f`) and `WW` to `VSL` (`20f`) in a quiet final equalization phase erases all stroke halos completely while keeping unchanged regions completely flicker-free.
6. **Refresh timeout budget (`epd.c`):**
   `set_refresh_wait_bounds()` sets `EPD_REFRESH_FAST_BWR` timeout to `EPD_REFRESH_TIMEOUT_S` (`35 s`) instead of the old `15 s` cap so slow-red 3-color waveforms cannot time out prematurely.

### Tuned `SSD1683` LUT Summary (`50 Hz`, OTP Voltages Preserved)

| Array ([`epd_ssd1683.c`](../src/epd/epd_ssd1683.c)) | Mode (`0x22`) | Size | Timing (nom / meas) | Group Structure & Measured Quality |
| :--- | :---: | :---: | :---: | :--- |
| **`kSsd1683LutFastBwr`** | `0xC7` (3-color, 4ch×8g) | `227 B` | `808f` = `16.16 s` / `~16.39 s` (**Stage 1 `2.00 s`**) | **G0** `35f`: `5×[2f VSH1→5f VSL]` white-biased AC unstick; **G1** `25f`: `W` `25f VSL`, `B/R` `15f VSL + 10f 0V`; **G2** `40f`: `B/R` `40f VSH1` (jet-black B & R-as-B ready at `~1.6–2.0 s`), `W` `40f VSL`; **G3** `224f`: `R` `4×[6f VSL→50f VSH2]`, `W` `6f VSL` polish, `B` `0V`; **G4** `366f`: `R` `6×[3f VSL→58f VSH2]`, `W` `3f VSL` polish, `B` `0V`; **G5** `108f`: `R` `3×[32f VSH2→4f 0V]` red pack; **G6** `10f`: `B` `8f VSH1` snap-back, `W` `8f VSL`, `2f 0V` settle. Spotless across 5-refresh streaks (`R→W dRG ≈ 0`, zero black flash, vivid Red matching/exceeding OTP `0xF7`). |
| **`kSsd1683LutFastBw`** | `0xCF` (B&W, 5ch×6g) | `227 B` | `180f` = `3.60 s` / `~3.82 s` (**B&W ready `2.00 s`**) | **G0** `35f`: `5×[2f VSH1→5f VSL]`; **G1** `25f`: `W` `25f VSL`, `B` `15f VSL + 10f 0V`; **G2** `40f`: `B` `40f VSH1`, `W` `40f VSL`; **G3** `70f`: `W` `5×[10f VSL→4f 0V]` pulsed white polish, `B` `0V`; **G4** `10f`: `B` `8f VSH1`, `W` `8f VSL`, `2f 0V`. `LUT1/LUT3` share White and `LUT2/LUT4` share Black (independent of `0x26` RAM). Erases heavy 3-color `Pattern A` `R→W` ghosting (`dRG: +14.4 → +0.5`, `+10.5 → +0.2`) in `3.82 s`. |
| **`kSsd1683LutPartialBw`** | `0xCF` (B&W, 5ch×6g) | `227 B` | `80f` = `1.60 s` / `~1.81 s` | **G0** `16f`: AC unstick **only on changing pixels** (`WB`: `2×[4f VSL→4f VSH1]`, `BW`: `2×[4f VSH1→4f VSL]`), `WW/BB` `0V`; **G1** `30f`: `WB` `VSH1`, `BW` `VSL`, `WW/BB` `0V`; **G2** `20f`: same-polarity eq (`WB/BB` `VSH1`, `BW/WW` `VSL`); **G3** `14f`: `2×[5f VSL→2f 0V]` white polish on `BW/WW`. Eliminates `B→B` outlines in black BG (`edge_p95: +12.19 → -1.40`), holds static regions frozen with zero flicker across 8-refresh streaks (`ΔBB = 0.03`, `ΔWW = 0.45`). |

---

## 6. Fast Iteration & OTA A/B Testing Workflow

### Wireless Zero-Reflash Loop (`DEBUG_PROTO=1`, recommended for `SSD1683` / `endor0420`)

For boards compiled with `DEBUG_PROTO=1`, custom LUTs can be iterated wirelessly over the AP **without reflashing the tag or AP**—see [`docs/debug-protocol.md`](debug-protocol.md) for the full wire spec and `op 0x10` / `0x11` payload format:

1. **Build cleanly** (`tag/Makefile` caches `.o` across `DEBUG_PROTO` toggles, so clear the build dir when switching `0 ↔ 1`):
   ```bash
   rm -rf tag/build/tlsr-oepl-endor0420 && make tag TARGET=endor0420 DEBUG_PROTO=1
   ```
2. **Flash once & enable fast-poll (`2 s`):**
   ```bash
   export OEPL_AP_URL=http://<AP_HOST>
   export OEPL_TAG_MAC=<TAG_MAC>
   python3 tools/tag_debug.py --json ota tag/bin/tlsr-oepl-endor0420.bin --wait 120
   python3 tools/tag_debug.py --json poll --interval 2 --duration 900 --wait 30
   ```
3. **Read factory OTP metadata (`op 0x11`)** to confirm `VCOM` and Display Mode before designing LUTs, then send `240 B` test configs via **`op 0x10`** (supports `0xC7`/`0xCF`, optional OTP voltage override, differential partial `old_pat` → `pat`, and procedural stress/dashboard patterns `0..7`).
4. **Restore normal sleep** when done: `python3 tools/tag_debug.py --json poll --interval 0 --duration 0 --wait 15`.

### Legacy OTA A/B Testing Workflow

When iterating on LUTs for boards without a custom debug opcode yet over the ESPHome OEPL AP (`esphome/`):

1. **Speed up check-in cadence:** Temporarily set the test tag's `pullIntervalSec` to `5` s on the AP so OTA images and A/B test frames apply within seconds.
2. **Multiplex candidates in one build:** Temporarily branch on `s_pending_lut` (using OEPL `lut` values such as `1`, `2`, `4`) so up to 3 LUT profiles can be compared back-to-back from a single firmware flash.
3. **Bypass flash image cache during repeats:** Keep alternating between **at least two distinct images** (e.g., a white-BG dark-text layout and a black-BG white-text layout) when re-triggering refreshes; otherwise `epd.c`'s `dataVer` cache hit skips redrawing identical bitmaps.
4. **Always test Black-BG / White-text layouts + 30 s soak:** White-text-on-black-background exposes source-column crosstalk (red/grey vertical banding) and black uniformity far more clearly than sparse black-text-on-white screens. Wait 30 s after each refresh to verify neither Black nor Red kicks back.
5. **Deploy & verify via AP endpoints:**
   ```bash
   curl -fsS -X POST http://<AP_HOST>/tag_ota \
     -F "mac=<TAG_MAC>" -F "ttl=15" -F "force=1" \
     -F "file=@tag/bin/tlsr-oepl-<target>.bin"
   ```
   Verify completion in `/get_db?pos=0` (paginated) by confirming the updated `ver` and `pending == 0`, then restore `pullIntervalSec` and strip all temporary `lut` test hooks before building final release binaries.

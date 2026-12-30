# EPD Waveform & LUT Tuning Guide

Practical reference for tuning e-paper waveforms and driver register initialization across all 5 per-controller drivers (6 boards) in `tag/src/epd/epd_<ctrl>.c`, capturing hardware-verified lessons from **`UC8179` / `IL0371` (7.5" BWR)**, **`SSD1683` (4.2" BWR)**, **`UC8276` / `UC8176` (4.2" BWR)**, **`SSD1680` (2.66" BWR)**, and **`UC8253` / `UC8151D` (2.13" BWR)** in `oepl-tlsr`.

---

## 1. Board & Controller Matrix

| Make Target | Board Macro | Controller | Display | Driver & Custom LUTs |
| :--- | :--- | :--- | :--- | :--- |
| `endor0750` | `BOARD_ENDOR_0750` | `IL0371`/`EK79655`-family 1-byte-CDI (`EPD_UC8179_LEGACY_1B_CDI=1`) | 7.5" 800×480 BWR (active-HIGH `DTM2` via 1-byte `0x50=0x87`) | [`epd_uc8179.c`](../src/epd/epd_uc8179.c): `kUc8179LegacyFull*` (`26.43 s @ 40 Hz`), `kUc8179LegacyFastBw*` (`4.88 s` nom / `4.93 s` meas @ `50 Hz`), `kUc8179LegacyFastBwr*` (`14.68 s` nom / `14.64 s` meas @ `50 Hz`, zero mid-refresh Black fade), `kUc8179LegacyPartial*` (`3.04 s` nom / `3.10 s` meas @ `50 Hz`) |
| `endor0750-nfc` | `BOARD_ENDOR_0750_NFC` | `UC8179` / `GD7965` (`EPD_UC8179_LEGACY_1B_CDI=0`, `rev=FFFFFF`) | 7.5" 800×480 BWR (active-HIGH `DTM2` via 2-byte `0x50=0x20,0x07`) | [`epd_uc8179.c`](../src/epd/epd_uc8179.c): OTP Full BWR (`21.43 s`), `kUc8179Lut*FastBwr` (`13.02 s` nom / `13.31 s` meas @ `50 Hz`, `VCOM=0x2F`, `VDHR=0x0A`), `kUc8179Lut*Fast` (`4.88 s` nom / `5.05 s` meas), `kUc8179Lut*Partial` (`3.04 s` nom / `3.19 s` meas, `0x50=0xA1,0x07`, `VCOM=0x38`), `kUc8179Lut*SelBwFast` (`3.36 s` nom / `3.51 s` meas), Two-Pass `SelG5-BWR` (`P1 ~6.5 s + P2 7.67 s ≈ 14.2 s`, `VCOM=0x38/0x34`) |
| `endor0420` | `BOARD_ENDOR_0420` | `SSD1683` | 4.2" 400×300 BWR | [`epd_ssd1683.c`](../src/epd/epd_ssd1683.c): `kSsd1683LutFastBw` (`3.60 s` nom / `~3.82 s @ 50 Hz`), `kSsd1683LutFastBwr` (`16.16 s` nom / `~16.39 s @ 50 Hz`, readable B&W + R-as-B at `2.00 s`), `kSsd1683LutPartialBw` (`1.60 s` nom / `~1.81 s @ 50 Hz`), `kSsd1683LutSelectiveBwr` (`16.38 s`), `kSsd1683LutSelectiveBw` (`3.82 s`), `kSsd1683LutSelectiveBwFast` (`2.57 s`) |
| `xl3na` | `BOARD_HANSHOW_E31PA` | `UC8276` (`UC8176`-family `rev=000700`, 7-byte LUT) | 4.2" 400×300 BWR | [`epd_uc8176.c`](../src/epd/epd_uc8176.c): OTP Full BWR (`17.14 s`), `kUc8176LutFastBwr*` (`13.96 s` nom / `14.08 s` meas @ `50 Hz`), `kUc8176LutFastBw*` (`3.60 s` nom / `3.66 s` meas), `kUc8176LutPartial*` (`1.60 s` nom / `1.65 s` meas), `kUc8176LutSelBwFast*` (`2.36 s` nom / `2.42 s` meas), Two-Pass `SelG5-BWR` (`P1 3.06 s + P2 12.07 s ≈ 15.2 s`) |
| `xm3na` | `BOARD_HANSHOW_E31A` | `SSD1680` (`st=0x01`) | 2.66" 296×152 BWR | [`epd_ssd1680.c`](../src/epd/epd_ssd1680.c): OTP Full BWR (`18.65 s`), `kSsd1680LutFastBwr` (`11.29 s` nom / `11.54 s` meas), `kSsd1680LutFastBw` (`2.68 s` nom / `2.95 s` meas @ `75 Hz`), `kSsd1680LutPartialBw` (`1.60 s` nom / `1.87 s` meas, `0x3C=0xC0`), `kSsd1680LutSelectiveBwr` (`11.54 s`), `kSsd1680LutSelectiveBw` (`2.95 s`), `kSsd1680LutSelectiveBwFast` (`2.12 s`) |
| `m3na` | `BOARD_HANSHOW_E31HA` | `UC8253` (`UC8151D`-family `rev=0008FE`, 7-byte LUT) | 2.13" 250×122 BWR | [`epd_uc8151.c`](../src/epd/epd_uc8151.c): OTP Full BWR (`17.57 s`, fixed `0x50=0x57` white border), `kUc8151LutFastBwr*` (`9.00 s` nom / `9.07 s` meas @ `50 Hz`, zero start red flash), `kUc8151LutFastBw*` (`3.00 s` nom / `3.05 s` meas), `kUc8151LutPartial*` (`1.36 s` nom / `1.41 s` meas), `kUc8151LutSelBwFast*` (`2.36 s` nom / `2.41 s` meas), Two-Pass `SelG5-BWR` (`P1 2.29 s + P2 6.81 s ≈ 9.2 s`) |

Mode selection lives in [`epd_select_refresh_mode()`](../src/epd/epd_pixel_map.c), and pixel/color-plane polarity mapping lives in [`epd_map_oepl_byte()`](../src/epd/epd_pixel_map.c).

---

## 2. 7.5" Controller Reference (`UC8179` vs `1-Byte-CDI` `endor0750`)

Although both `endor0750` and `endor0750-nfc` share the `0x36` OEPL `hwType`, hardware `0x70` (`REV`) and `0xA2` (`ROTP`) dumps showed they use two distinct controller revisions:

- **`endor0750-nfc` (`BOARD_ENDOR_0750_NFC`, `EPD_UC8179_LEGACY_1B_CDI=0`):** `UC8179` / `GD7965` (`REV = FF FF FF FF`, [`UC8179.pdf`](../reference/endor0750/UC8179.pdf)), 2-byte `0x50` CDI, 4-bit `0x30` PLL, 60-byte KWR LUTs (`0x20`–`0x24`), and clean `0x02` (`POF`) power-off.
- **`endor0750` (`BOARD_ENDOR_0750`, `EPD_UC8179_LEGACY_1B_CDI=1`):** older 1-byte-CDI `IL0371`-family silicon (`REV = FF FF 13 00 00 00 00`, [`IL0371.pdf`](../reference/endor0750/IL0371.pdf)), 1-byte `0x50` CDI, `IL0371`-style `M/N` `0x30` PLL, `42 B` `0x23`/`0x24` LUTs in `KWR` mode (verified from `0xA2` OTP dump `0x0100`–`0x01FF`), and a shutdown quirk on `0x02` (`POF`).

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
| `0x50` | `CDI` (Data Interval) | **2-byte:** `0x20, 0x07` (BWR: `DTM1 0=W/1=B`, `DTM2 1=R/0=NR`); **`0xA0, 0x07`** (`BDZ=1` Hi-Z border, `KWR` Pass 2); **`0x21, 0x07`** (Fast B&W, `DDX=01`); **`0xA1, 0x07`** (`BDZ=1` Hi-Z border, Partial/Selective `KW`, `DDX=01`). **Never use `0x31, 0x07` or `0xB1, 0x07`** (`BDV=11` + `DDX[0]=1` selects unloaded `LUTBD` and hangs `BUSY=1`!) | **1-byte:** `0x87` (OTP-native BWR: `DTM2 1=R/0=NR`); `0xB7` (`DDX=11` B&W: `0=B/1=W`). Sending 2-byte `0x20, 0x07` writes `0x20` (`DDX=10`), inverting `DTM2` to active-LOW |
| `0x60` | `TCON` (Non-Overlap) | Leave at OTP default | Full BWR / Fast BWR / Fast B&W / Partial B&W: **`0x44`** (`13.3 µs` S2G/G2S non-overlap) |
| `0x70` | `REV` (Chip ID) | `FF FF FF FF` | `FF FF 13 00 00 00 00` |
| `0x82` | `VCOM_DC` | Fast BWR & Fast B&W: **`0x2F` (`-2.45 V`, exact OTP Bank 4 zero-drift point)** with `VDHR=0x0A` (`+4.4 V` → `+6.85 V` eff. Red); Partial & Selective `KW` (P1/BW/BW-Fast): **`0x38` (`-2.90 V`)** and Selective `KWR` P2: **`0x34` (`-2.70 V`)** to compensate active-row gate kickback; Full BWR OTP untouched | Full BWR: **`0x2A` (`-2.20 V`)** (`+8.60 V` eff. Red with `VDHR=+6.4 V`); Fast BWR: **`0x22` (`-1.80 V`)** (`+7.80 V` eff. Red with `VDHR=+6.0 V`); Fast/Partial B&W: `0x1D` (`-1.55 V`, OTP default) |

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
   - **`1-Byte-CDI` (`endor0750`):** Executing `0x02` (`POF`) or `0x00 = 0x8D` (`SHD_N=0`) triggers an internal discharge on this silicon that washes out all colors over ~20 s. Conversely, `0x07, 0xA5` (`DSLP`) is silently ignored whenever `PON=0` (leaving `~17.5 µA` standby LDO active, `~20 µA` total). Skip `0x02` (`POF`) and run the PPK2-verified zero-HV sequence: hardware `RESET` (10 ms LOW → 10 ms HIGH) → `0x01 = 00 00 00 00 00` (disables internal boosters so `PON` never kicks the panel) → `0x04` (`PON`, 5 ms + `EPD_CheckStatus(500)`) → `0x07, 0xA5` (`DSLP`, drops `BUSY_N=0` and achieves `~2.5 µA` total @ `3.3 V`, `1.8 µA` @ `2.8 V`).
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

### Tuned `endor0750-nfc` (`UC8179`, `rev=FFFFFF`) Hardware Verification (`temp = 23 °C`)

Key silicon discoveries from `op 0x11` (`0xA2 ROTP` Bank 4 @ `0x424`: `PLL=0x67`, `VDH=0xBF`, `VDL=0x3F`, `VDHR=0x16`, `VCOM_DC=0x2F`, `1051f = 21.43 s @ 50 Hz`), `op 0x13` (`PTL_Flag` flips `0x13 → 0x53 → 0x13`), and live `0x10`/`0x12`/`0x32` sweeps:

- **Fixed `0x50 CDI` `KW`-mode hang:** Old `0x50=0x31, 0x07` (and `0xB1, 0x07`) set `BDV=11` with `DDX[0]=1`, selecting the unloaded `LUTBD` border waveform and stalling `BUSY=1` until timeout on every Fast/Partial B&W refresh. Switching to **`0x21, 0x07`** (Fast B&W) and **`0xA1, 0x07`** (`BDZ=1` Hi-Z border, Partial/Selective `KW`) restores clean `BUSY=0` completion.
- **`VCOM_DC` zero-drift calibration:** Sweeping `300f` all-`HOLD` in `KW` mode proved `0x22 (-1.80 V)` drifted Red (`dR = +1.67/-3.09`), while OTP Bank 4's **`0x2F (-2.45 V)`** was dead-zero (`dW = +0.09/+0.33`, `dB = +0.10/-0.02`, `dR = -0.14/+0.10`). Under active `240×240` selective flips, **`0x38 (-2.90 V)`** cut same-row Red drift by `2.5×` (`dR = +1.93/-2.79` vs `+4.64/-6.82` at `0x2F`) with zero White pinking (`dW = -0.51/+0.68`).
- **Two-Pass `SelG5-BWR` (because `KW` gates `VS=11b +VDHR`):** Even at OTP Bank 4's `+9.25 V` rail (`VDHR=0x16, VCOM=0x2F`), `0x24 LUTKK` ignored `VS=11b` (`B L=129.7, RG=+21.7`) while executing `VS=01b (+VDH)` normally (`B L=18.3`). Selective BWR therefore splits `v2f_vdhr0A` cleanly across two Hi-Z-bordered passes: Pass 1 (`KW 0x3F`, `0x50=0xA1,0x07`, `VCOM=0x38`, `320f ≈ 6.5 s`, `G0..G3` + `42f` KW-only White polish) → Pass 2 (`KWR 0x2F`, `0x50=0xA0,0x07`, `VCOM=0x34`, `VDHR=0x0A`, `373f = 7.67 s`, `DTM1=p1`, `DTM2=p0 & p1`, `LUTW=0 V HOLD`).
- **Safe shutdown:** Standard `0x02 POF` + `0x07 0xA5` shows zero post-POF washout across 30 s soaks.

| Array ([`epd_uc8179.c`](../src/epd/epd_uc8179.c)) | Mode / Regs | Timing (nom / meas) | Measured Quality (`750-nfc`, `temp = 23 °C`) |
| :--- | :---: | :---: | :--- |
| OTP Full BWR | `KWR` `0x00=0x0F`, `0x50=0x20,0x07` | `1051f` = `21.02 s` / `21.43 s` | `L_W=150.8`, `L_B=8.3`, `con=142.5`, `RG_R=130.7` (soak30 `129.2`), `RW=+1.92`, `BW=+6.06`, `RB=-0.30` |
| **`kUc8179Lut*FastBwr`** (`v2f_vdhr0A`) | `KWR` `0x00=0x2F`, `0x50=0x20,0x07`, `0x01=..0A`, `0x82=0x2F` | `651f` = `13.02 s` / `13.31 s` | `L_W=151.8`, `L_B=9.6`, `con=142.2`, **`RG_R=146.5`** (`WR=146.8, BR=147.6, RR=145.2`), **`RW=+0.76`**, `BW=+5.65`, `RB=+5.25` — beats OTP by `+15.8` Red & `2.5×` cleaner `R→W` while `8.1 s` faster |
| **`kUc8179Lut*Fast`** (`fbw_c1_244f`) | `KW` `0x00=0x3F`, `0x50=0x21,0x07` (Fast) / `0xA1,0x07` (`SelG5-BW`), `0x82=0x2F`/`0x38` | `244f` = `4.88 s` / `5.05 s` | `W=148.9`, `B=10.8`, `con=138.1`, `R→W dRG=+3.63`, `BUSY=0`; `SelG5-BW` (`876 B`) clears Red with zero pink ghosting |
| **`kUc8179Lut*Partial`** (`pc_c1_152f`) | `KW` `0x00=0x3F`, `0x50=0xA1,0x07`, `0x82=0x38` | `152f` = `3.04 s` / `3.19 s` | `WB_blk=5.6`, `BB_blk=8.1`, `halo=-2.50`, `rt_con=160.3`, `BUSY=0` |
| **`kUc8179Lut*SelBwFast`** (`fbw_c3_fast`) | `KW` `0x00=0x3F`, `0x50=0xA1,0x07`, `0x82=0x38` | `168f` = `3.36 s` / `3.51 s` | Crisp dark↔light card flips (`1,173–1,348 B`), zero outside/border flicker |
| **`kUc8179LutSelBwrP1*` + `P2*`** | P1 `KW 0xA1,0x07`/`0x38` → P2 `KWR 0xA0,0x07`/`0x34` | `320f + 373f` (`P2 7.67 s` / **`~14.2 s` total**) | All 9 transitions verified (`642 B`): **`W/B/R→R RG=122.9/131.2/133.1`** (soak30 `121.2/128.4/130.3`); `02_sel_bwr` outside drift `r1=-0.8, r2L=+0.8, r2R=-1.4, no_row=+0.4`; zero outside/border flicker in 1080p video |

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
| **`kSsd1683LutSelectiveBwr`** | `0xCF` (Mode 2, 5ch×6g) | `227 B` | `808f` = `16.16 s` / `16.38 s` | Lossless 6-group packing of `kSsd1683LutFastBwr` (`G1`+`G2` merged into `G1` phases A/B/C), border `0x3C=0x80`. `LUT1(11)=HOLD (0 V)`, `LUT2(10)=Black (VSH1)`, `LUT3(01)=White (VSL)`, **`LUT4(00)=Red (VSH2)`** — hardware-verified vivid Red directly in `0xCF` mode (`dRG = 126.4 / 124.1 / 118.4`, 30 s soak `126.9 / 124.2 / 118.0`, `B L = 12.9–13.6`), zero outside flicker/disturbance across same-row/same-col W/B/R (`dL = 1.88–2.94`, `dRG = 1.10–3.15`). |
| **`kSsd1683LutSelectiveBw`** | `0xCF` (Mode 2, 5ch×6g) | `227 B` | `180f` = `3.60 s` / `3.82 s` | Exact timing of `kSsd1683LutFastBw` with `LUT1(HOLD)` and `LUT4(unused)` held at `0 V`, border `0x3C=0x80`. Clears saturated Red inside dirty regions to crisp pure W/B with zero pink `R→W` ghosting and zero outside disturbance (`dL = 1.75–3.75`). |
| **`kSsd1683LutSelectiveBwFast`** | `0xCF` (Mode 2, 5ch×6g) | `227 B` | `118f` = `2.36 s` / `2.57 s` | Compact 3-state B&W (`G0` `24f` AC unstick, `G1` `20f` scrub, `G2` `36f` B/W drive, `G3` `28f` `2×[10f VSL→4f 0V]` polish, `G4` `10f` snap/settle), `LUT1(HOLD)`/`LUT4` at `0 V`. Crisp light↔dark card flips (`contrast = 107.7` on text card) with zero outside flicker. |

---

## 6. `UC8276` (`UC8176`-family `rev=000700`, `xl3na` / `420-XL3N`) Waveform Reference

All findings below were verified directly on live `420-XL3N` (`BOARD_HANSHOW_E31PA`, `hwType = 0x63`, `IMAGE_TYPE = 0x0242`, `temp = 24 °C`) hardware via `op 0x10`/`0x11` and Pixel 3 12MP / 1080p@30fps capture.

### Silicon Identity & 7-Byte-Group Register Format

Reading `0x70 REV`, `0x71 FLG`, and `0xA2 ROTP` (`1,536 B`) revealed that `420-XL3N` (`rev=000700`, `flg0=0x13`, `flg1=0x15`) is **UltraChip `UC8276c` (`UC8276c_A0.6`, [`UC8276.pdf`](../reference/xl3na/UC8276.pdf))**, NOT legacy 6-byte-group `UC8176c`:

- **7-byte LUT groups (`56 B` = `8 × 7 B` on `0x20..0x24`, also accepts `42 B`):** `[RP, VS_A|TP_A, VS_B|TP_B, VS_C|TP_C, VS_D|TP_D, SR_AB, SR_CD]` (`VS`: `00=0V`, `01=+VDH`, `10=-VDL`, `11=+VDHR`; `TP`: `0..63`; `RP=0` stops execution).
- **Frame clock (`0x30 PLL`):** **`0x09` is exact `50.0 Hz`** (`2,055 ms` for `100f`); the old `0x3C` ran at `~167 Hz` (`600 ms` for `100f`).
- **OTP layout (`0xA2 ROTP`):** Default header `0x000..0x022` (`A5 A5`, `PSR=07 0D`, `BTST=D7 D7 3F`, `CDI=57`, `TCON=22`, `TRES=400×300`, temp bounds `1, 5, 10, 15, 20, 25, 127 °C`), plus **6 temperature banks** spaced by `233 B` (`0x028, 0x111, 0x1FA, 0x2E3, 0x3CC, 0x4B5`). Bank 5 (`20–25 °C`) header: `PLL=0x09`, `PWR=03 00 3F 3F 0D` (`VDHR=+5.0 V`), `VCOM_DC=0x10` (`-0.90 V`), `XON=00 00 00`, 4 × `56 B` LUTs (`834f = 16.68 s` nom / **`17.14 s`** meas).
- **`KW` plane order (`0x00=0x3F 0x0D`, `0x50=0xD7`, `DDX=01`):** `0x10 = OLD`, `0x13 = NEW` (`{NEW, OLD}`: `(1,1)→0x21 LUTWW`, `(1,0)→0x22 LUTBW`, `(0,1)→0x23 LUTWB`, `(0,0)→0x24 LUTBB`). Older `epd_uc8176.c` had `0x10`/`0x13` swapped.
- **Safe shutdown:** Standard `0x02 POF` + `CS=1` + `10 ms` + `EPD_CheckStatus(500)` + `0x07 0xA5` shows **zero post-POF washout** across 30 s soaks.

### Hard-Won Rules for `UC8176 rev=000700`

1. **Preserve factory `VDHR=0x0D` (`+5.0 V`) and `VCOM=0x10` (`-0.90 V`):** Pushing `VDHR` to `0x11` (`+5.8 V`) over-drove Red pigment and dropped `RG_R` from **`127.2` to `109.1`**.
2. **Keep `LUTW = 0 V` during the Red pull (`G5`):** Adding `-VDL` polish to `LUTW` during `G5` slightly lowered `R→W` (`+2.88 → +1.61`), but shared booster load dropped `RG_R` from `127.2` to `121.2` (`120.0` soak). Keep `LUTW=0 V` in `G5` (matching `fa_c3`).
3. **Two-Pass `SelG5-BWR` (because `KW` mode gates `VS=11b +VDHR`):** Hardware probing confirmed `0x24 LUTBB` executes `VS=01b (+VDH)` normally in `KW` mode (`0x3F 0x0D`), but silently gates off **`VS=11b (+VDHR)`** regardless of `0x01`/`0x82`/`0x50`. Selective BWR therefore runs two seamless passes with zero AP/Hub/wire changes:
   - **Pass 1 (`KW 0x3F 0x0D`, `0x50=0xD7`, `150f = 3.00 s` nom / `~3.06 s` meas):** `OLD=~p0`, `NEW=~p1` → `0x21 LUTWW=0 V (HOLD)`, `0x22=W`, `0x23=B`, `0x24=R-prep`. Tag waits synchronously for Pass 1 `BUSY` release (10 s cap).
   - **Pass 2 (`KWR 0x2F 0x0D`, `0x50=0xF7` floating border, `DDX=11`, `598f = 11.96 s` nom / `12.07 s` meas):** `DTM1=~p1`, `DTM2=~(p0 & p1)` → `HOLD/W=(1,1)→0x23 LUTW (0 V)`, `B=(0,1)→0x24 LUTB (0 V + 10f +VDH)`, `R=(0,0)→0x22 LUTR (+VDHR)`. MCU sleeps normally during Pass 2. Total wall time **`~15.2 s`** with zero border or outside flicker.

### Tuned `UC8176 rev=000700` LUT Summary (`50 Hz`, Bank 5 Voltages)

| Array ([`epd_uc8176.c`](../src/epd/epd_uc8176.c)) | Mode / Regs | Timing (nom / meas) | Measured Quality (`420-XL3N`, `temp = 24 °C`) |
| :--- | :---: | :---: | :--- |
| OTP Full BWR | `KWR` `0x00=0x0F 0x0D`, `0x50=0x77` | `834f` = `16.68 s` / `17.14 s` | `L_W=161.1`, `L_B=11.2`, `con=149.9`, `RG_R=124.0` (soak30 `123.2`), `RW=+1.53`, `BW=+3.57`, `RB=+1.48` |
| **`kUc8176LutFastBwr*`** (`fa_c3`) | `KWR` `0x00=0x2F 0x0D`, `0x50=0x77` | `698f` = `13.96 s` / `14.08 s` | `L_W=163.1`, `L_B=12.0`, **`con=151.1`**, **`RG_R=127.2`** (`WR=128.9, BR=128.8, RR=123.8`), `RW=+2.88`, `BW=+3.63`, `RB=+1.17` — beats OTP on both contrast & Red while `3.05 s` faster |
| **`kUc8176LutFastBw*`** (`fb_c1`) | `KW` `0x00=0x3F 0x0D`, `0x50=0xD7` | `180f` = `3.60 s` / `3.66 s` | `L_W=161.3`, `L_B=11.5`, `con=149.9`, `R→W=+3.14`, `RR→W=+3.37`, `BW=+4.78` — also powers `SelG5-BW` (safe, zero pink tint) |
| **`kUc8176LutPartial*`** (`pc_c1`) | `KW` `0x00=0x3F 0x0D`, `0x50=0xD7` | `80f` = `1.60 s` / `1.65 s` | `WB_blk=14.2`, `BB_blk=12.7`, `halo=-1.5`, `lt_wht=175.9`, `rt_con=171.9` — spotless zero-halo differential partial |
| **`kUc8176LutSelBwFast*`** | `KW` `0x00=0x3F 0x0D`, `0x50=0xD7` | `118f` = `2.36 s` / `2.42 s` | Crisp dark↔light card flips (`791–877 B`), solid outside `dL=1.54–4.37` / `dRG=0.97–3.89`, zero outside/border flicker in 1080p video |
| **`kUc8176LutSelBwrP1*` + `P2*`** | P1 `KW 0x3F 0x0D`/`0xD7` → P2 `KWR 0x2F 0x0D`/`0xF7` | `150f + 598f` (`P2 12.07 s` / **`~15.2 s` total**) | All 9 transitions verified (`466 B`): `W/B/R→W L=176.7/168.2/160.7`, `→B L=12.2/11.9/13.0`, **`→R RG=123.8/121.5/115.3`** (30 s soak `123.8/121.8/115.2`), solid outside `dL=1.53–4.33` / `dRG=0.93–2.48`, zero outside/border flicker in 1080p video |

---

## 7. SSD1680 (`xm3na` / `266-debug`) Waveform Reference

All findings below were verified directly on live `266-debug` (`BOARD_HANSHOW_E31A`, `hwType = 0x56`, `IMAGE_TYPE = 0x0226`, MAC `6E0155E442091FC5`, `temp = 23–24 °C`) via `op 0x10`/`0x11` and Pixel 3 12MP / 1080p@30fps capture.

### OTP Identity, Frame Rates & Key Silicon Findings

- **OTP readout (`op 0x11`):** `temp=23.5 st=0x01 vsel=0x00 vcom=0x46 dm=0000000036 wv=34000000`. The old hardcoded `kSsd1680LutFastBw` / `kSsd1680LutPartialBw` overwrote `0x2C` with `0x36` (`-1.35 V`) instead of factory **`0x46` (`-1.75 V`)** — a **`0.40 V` DC bias error** that caused gray ghosting on Fast B&W and severe bright `B→B` stroke halos inside inverted black backgrounds on Partial B&W. Writing only `0x32` (`153 B`) preserves factory OTP `0x3F/0x03/0x04/0x2C` across both `DEPG0266RWS800F1HPH0` and `YS4266JS064` variants (while keeping explicit `0x01/0x11/0x44/0x45`).
- **Measured `FR[0..7]` frame rates (`100f` dummy sweep, ~`265 ms` fixed `PON/POF` overhead):** `FR=0: 15 Hz`, `1: 25 Hz`, **`2: 50 Hz`**, **`3: 75 Hz`**, `4: 100 Hz`, `5: 125 Hz`, `6: 150 Hz`, `7: 175 Hz`.
- **Single-pass 4-state Selective G5 (`0xCF` Mode 2):** Unlike `UC8176`/`UC8179`, `SSD1680` natively drives **`VSH2` (Red)** on `LUT0` in `0xCF` Display Mode 2, with `LUT1=White (VSL)`, `LUT2=Black (VSH1)`, and `LUT3=HOLD (0 V)` — **no Two-Pass required**. Border **`0x3C=0xC0` (Hi-Z)** beats `0x80` (VCOM) on both Partial (`halo95: +2.38 → +1.01`) and Selective (`out_dRGB: 3.33 → 2.72`, `out_R_RG: -1.0 → +0.4`).
- **Table 6-4 `0xC7` mapping verified:** Production `(0x26=1, 0x24=1)` hits **`LUT3`**, so `kSsd1680LutFastBwr` populates both `LUT2` and `LUT3` identically with the Red waveform.
- **Macro bipolar clear eliminates `R→B` maroon tint:** Adding `G0 = 4×[10f VSH1 → 10f VSL]` (`80f @ 50 Hz`) + `20f` `VSL` scrub + `60f` `VSH1` park cut `R→B dRG` from `+15.10` (`bwr_c3_75red`) down to **`+5.90`** (`bwr3_mac10_blk`), plateauing cleanly across `mac10/mac12/mac14`, with vivid Red (`RG=140.6` vs OTP `121.8`) and zero post-POF washout on 30 s soaks.

### Tuned `SSD1680` LUT Summary (`0x32` `153 B`, OTP Voltages Preserved)

| Array ([`epd_ssd1680.c`](../src/epd/epd_ssd1680.c)) | Mode / Border | Timing (nom / meas) | Measured Quality (`266-debug`, `temp = 23–24 °C`) |
| :--- | :---: | :---: | :--- |
| OTP Full BWR | `0xF7` / `0x05` | `18.65 s` | `con=167.9`, `W=181.9`, `B=14.0`, `RG=121.8` (soak30 `111.95 → 111.67`), `RW_dRG=-1.84`, `BW_dL=+3.5`, `RB_dRG=-0.41` |
| **`kSsd1680LutFastBwr`** (`bwr3_mac10_blk`) | `0xC7` / `0x05` | `11.29 s` / **`11.54 s`** | `con=167.1`, `W=181.2`, `B=14.2`, **`RG=140.6`** (`+18.8` vs OTP, `7.1 s` faster), **`RW_dRG=+0.31`**, `BW_dL=+2.8`, `RB_dRG=+5.90`; 1080p video shows readable B&W + R-as-B at `~3 s`, zero black flash |
| **`kSsd1680LutFastBw`** (`fbw_c4_75hz`) | `0xCF` / `0x05` | `2.68 s` / **`2.95 s`** | `201f @ 75 Hz`: `con=152.2`, `W=165.1`, `B=12.9`, **`RW_dRG=+1.04`**, `BW_dL=+1.6`, `RB_dL=+1.7` — zero red ghosting |
| **`kSsd1680LutPartialBw`** (`pbw_c2_80f_bc0`) | `0xCF` / `0xC0` | `1.60 s` / **`1.87 s`** | `80f @ 50 Hz`: `WB=15.7`, `BB=10.7`, `BB_dL=-4.99`, **`halo95=+1.01`** — `B→B` stroke halos completely eliminated, static half untouched |
| **`kSsd1680LutSelectiveBwr`** | `0xCF` / `0xC0` | `11.29 s` / **`11.54 s`** | Single-pass 4-state `Hold/W/B/R` (`108 B` `0x32` G5): all 9 transitions clean, **`W/B/R→R RG=133.1/129.0/128.3`** (soak30 **`133.8/130.1/128.8`**), `out_dRGB=2.72`, `out_R_RG: 99.5 → 99.8 (+0.4)`, zero outside/border flicker in 1080p video |
| **`kSsd1680LutSelectiveBw`** | `0xCF` / `0xC0` | `2.68 s` / **`2.95 s`** | Safe 3-state B&W (`113 B` `0x32` G5): wipes saturated Red cleanly to pure B&W with zero pink ghosting |
| **`kSsd1680LutSelectiveBwFast`** | `0xCF` / `0xC0` | `1.85 s` / **`2.12 s`** | Compact `139f @ 75 Hz` (`113–115 B` `0x32` G5): crisp dark↔light card flips, zero outside flicker across 5 consecutive refreshes |

---

## 8. `UC8253` (`UC8151D`-family `rev=0008FE`, `m3na` / `213-debug`) Waveform Reference

All findings below were verified directly on live `213-debug` (`BOARD_HANSHOW_E31HA`, `hwType = 0x45`, `IMAGE_TYPE = 0x0231`, MAC `48A06DFFFEF006AB`, `temp = 24–25 °C`) via `op 0x10`/`0x11` and Pixel 3 12MP / 1080p@30fps capture.

### Silicon Identity, Root Causes & Quirks

- **7-byte-group `UC8253c` (`UC8253c_A0.6`, [`UC8253.pdf`](../reference/m3na/UC8253.pdf), `rev=0008FE`), NOT 6-byte `UC8151c` / `IL0373`:** Full 2 KB `0xA2` OTP dump revealed 233 B/bank format matching `UC8276 rev=000700` (`56 B` = 8 × 7 B per channel on `0x20..0x24`, matching `UC8253.pdf` `R20H`–`R24H`). Bank 5 (20–25 °C): `PLL=0x09` (exact **`50.0 Hz`** matching `R30H FRS[4:0]`: `0x09=50 Hz`, `0x0C=65 Hz`, `0x0F=80 Hz`, `0x13=100 Hz`), `PWR=03 00 3F 3F 19` (`VDHR=0x19`), `VCOM_DC=0x13`, `TCON=0x22`, `CDI=0x57`, `BTST=C7 00 C7`.
- **Root cause of Red border on splash / full refresh:** Legacy `epd_uc8151.c` wrote `0x50=0x97` (`VBD=10` Red border) instead of OTP **`0x50=0x57`** (`VBD=01` white border, `DDX=01`). Fixed across both `FULL_BWR` and `FAST_BWR`.
- **Root cause of legacy Fast/Partial B&W hang (`TIMEOUT 15,001 ms`):** Legacy driver sent 6-byte `44/42 B` LUTs to a 7-byte `56 B` chip, used `PLL=0x3A` (~175 Hz) / `VDHR=0x03`, and had `epd_hw_start_bw_old` (`0x13`) / `epd_hw_start_bw_new` (`0x10`) swapped. On `UC8151D rev=0008FE`, `KW` mode uses **`0x10=OLD`, `0x13=NEW`**.
- **Root cause of full-screen red flash at OTP start:** OTP Bank 5 `G0`–`G2` shakes `LUTR` across the panel before clearing. Custom `Fast BWR` (`fa1b`) applies `+VDHR` only after neutral bipolar pre-clear (`G0..G2`), eliminating full-screen red flash completely.
- **`0x06 BTST = C7 00 C7` hangs `BUSY=1` in `REG=1` mode:** Keeping the post-reset default `BTST` on `REG=1` (`FAST_BWR`/`FAST_BW`/`PARTIAL_BW`/`SelG5`) resolves `BUSY=0` cleanly at the exact frame count; `FULL_BWR` (`REG=0` OTP) continues cleanly with `17 17 17` / factory OTP timing.
- **`KW` gates `VS=11b (+VDHR)`:** Confirmed with `4×45f` strong `+VDHR` staying pure White. `SelG5-BWR` therefore uses **Two-Pass** (Pass 1 `KW 0xFF 0x0D / 0xD7` → Pass 2 `KWR 0xEF 0x0D / 0xD7`, reusing pre-decoded `p0`/`p1` in `shared_scratch_ram`).
- **`0x50 CDI` polarity:** Use `DDX=01` (`0x57` white border for `FULL_BWR`/`FAST_BWR`, `0xD7` floating border for `KW` and `SelG5` Pass 2). Never use `0x77`/`0xF7` (`DDX=11` inverts `DTM2` to full Red background).

### Tuned `UC8151D` LUT Summary (`56 B`, `PLL=0x09` `50.0 Hz`, `VCOM=0x13`, `VDHR=0x19`)

| Array ([`epd_uc8151.c`](../src/epd/epd_uc8151.c)) | Mode / `0x50` | Timing (nom / meas) | Measured Quality (`213-debug`, `temp = 24–25 °C`) |
| :--- | :---: | :---: | :--- |
| OTP Full BWR | `KWR 0x0F` / `0x57` | `869f` = `17.38 s` / `17.57 s` | `W=181.6`, `B=16.7`, `con=164.9`, `RG_R=109.4` (soak30 `95.61 → 95.65`), `RW=-0.8`, `BW=-3.7`, `RB=+0.5`, white border `(150, +8.3)` |
| **`kUc8151LutFastBwr*`** (`fa1b`) | `KWR 0xEF 0x0D` / `0x57` | `450f` = `9.00 s` / **`9.07 s`** | `W=179.3`, `B=18.1`, **`con=161.2`**, `RG_R=106.0` (soak30 `104.1`, `dRG=-1.97`), **`RW=-1.1`**, `BW=-4.1`, **`RB=+0.2`** — nearly `2×` faster than OTP, zero start red flash, white border `(149, +8.6)` |
| **`kUc8151LutFastBw*`** (`fbw1_160_d7`) | `KW 0xFF 0x0D` / `0xD7` | `150f` = `3.00 s` / **`3.05 s`** | From vivid BWR `pat=2`: `W=165.4`, `B=19.5`, `con=146.0`, `RW_RG=+2.8`, `RB_RG=+4.9`, `BW_dL=+5.8` — zero pink ghosting |
| **`kUc8151LutPartial*`** (`pc2_68`) | `KW 0xFF 0x0D` / `0xD7` | `68f` = `1.36 s` / **`1.41 s`** | `pat=5 → 6`: `WB_blk=25.1`, `BB_blk=18.5`, `halo=-6.57`, `BW_wht=123.2` — spotless Light↔Dark, static half frozen |
| **`kUc8151LutSelBwFast*`** | `KW 0xFF 0x0D` / `0xD7` | `118f` = `2.36 s` / **`2.41 s`** | `0x32` G5 (`331 B`): crisp B&W↔B&W updates, untouched region completely frozen |
| **`kUc8151LutSelBwrP1*` + `P2*`** | P1 `KW 0xFF 0x0D`/`0xD7` → P2 `KWR 0xEF 0x0D`/`0xD7` | `112f + 338f` (**`≈ 9.2 s` total**) | `0x32` G5 (`216 B`): pixel-exact Pass 1/Pass 2 alignment, zero border flicker in 1080p video, zero 30 s POF washout |

---

## 9. Fast Iteration & OTA A/B Testing Workflow

### Wireless Zero-Reflash Loop (`DEBUG_PROTO=1`, recommended for `SSD1683` / `endor0420`)

For boards compiled with `DEBUG_PROTO=1`, custom LUTs can be iterated wirelessly over the AP **without reflashing the tag or AP**—see [`docs/debug-protocol.md`](debug-protocol.md) for the full wire spec and `op 0x10` / `0x11` payload format:

1. **Build with `DEBUG_PROTO=1`** (`tag/Makefile` automatically tracks build flags and rebuilds when toggling `DEBUG_PROTO`, or pass `CLEAN=1` for a forced clean rebuild):
   ```bash
   make tag TARGET=endor0420 DEBUG_PROTO=1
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

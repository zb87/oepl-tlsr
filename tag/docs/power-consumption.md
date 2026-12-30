# Power Consumption Analysis — `endor0750-nfc`, `endor0750`, `endor0420`, `xm3na`, `m3na`, & `xl3na`

This document presents the post-fix **Nordic PPK2 (`100 kHz`)** power analysis for **BLOZI Endor 7.5" NFC (`endor0750-nfc`, MAC `A4:C1:38:FF:FE:D8:B4:DC`)** running `oepl-tlsr` with the [`EPD_isolate_pins()`](../src/epd/epd_spi.c) deep-sleep pull fix applied, at a **10 s check-in interval** with one **Fast BWR (`13.31 s`)** update in each capture — plus Section 5.1 (`endor0750` `REV = FF FF 13` `PON=1` Deep-Sleep gate, `A4:C1:38:FF:FE:46:7B:19`), Section 5.2 (`endor0420` 4.2" `SSD1683` `BUSY` pull-down fix & Mode 1 vs. Mode 2 rail-step analysis, `A4:C1:38:FF:FE:20:B6:90`), Section 5.3 (Hanshow `xm3na` 2.66" `SSD1680` `457 µA → 2.30 µA` fix, `6E:01:55:E4:42:FD:AE:C4`), Section 5.4 (Hanshow `m3na` 2.13" `UC8151`/`UC8253c` `74.0 µA → 2.34 µA` fix, `48:A0:6D:FF:FE:F0:06:AB`), Section 5.5 (Hanshow `xl3na` 4.2" `UC8176`/`UC8276c` healthy verification at `2.06–2.07 µA`, `48:A0:6D:FF:FE:01:18:03`), and Section 5.6 (Full 6-Board Fleet Summary):

- **`0750_nfc_3v3.ppk2` (`3.3 V` direct supply):** bare tag baseline after eliminating `UC8179` floating-input leakage.
- **`0750_nfc_4v2.ppk2` (`4.2 V` via `usb-battery-3V3-mini` 3.3 V LDO):** production enclosure power path with a **`523450` 1000 mAh LiPo** (see [`case/endor0750/README.md`](../../case/endor0750/README.md)).

> [!TIP]
> **Headline Results (Post-Fix, `523450` `1000 mAh` LiPo via `usb-battery-3V3-mini`):**
> Fixing `EPD_isolate_pins()` in [`epd_spi.c`](../src/epd/epd_spi.c) dropped deep sleep at `3.3 V` from `7.50 µA →` **`2.60 µA`** (`−65%`), at `3.5 V` from `23.5 µA →` **`2.75 µA`** (`−88%`), and on `4.2 V` `usb-battery-3V3-mini` from `14.24 µA →` **`7.91 µA`** (`−44%`). True `usb-battery-3V3-mini` quiescent overhead is **`+5.32 µA`**. With `1.5%/month` realistic LiPo self-discharge (`~20.8 µA`), expect **`~2.3–2.9 years` per charge** at a responsive `10 s` check-in interval with `1–10` Fast BWR updates/day (`4.5–7.6 yr` load-only), and **`1.73 years`** even at hourly (`24/day`) Fast BWR updates.

---

## 1. Test Setup & Capture Summary

- **Target Hardware:** `endor0750-nfc` (`TLSR8359F512ET32` + `UC8179` / `GDEY075Z08` 7.5" `800×480` BWR + `GD25Q16EQ` 2 MB external flash + `FM11NC08I` NFC transceiver; see [`tag/reference/endor0750/README.md`](../reference/endor0750/README.md))
- **Firmware:** Post-fix build with [`EPD_isolate_pins()`](../src/epd/epd_spi.c) matching factory `stock.bin` (`0x5CF4`) pull levels (`PM_PIN_PULLUP_10K` on `RESET#`/`CS#`/`DC`/`CLK`/`MOSI`, `PM_PIN_PULLDOWN_100K` on `BUSY`)
- **Check-In Interval:** `10 s` (connected to OEPL AP, `+3 dBm` baseline TX)
- **Instrument:** Nordic PPK2 (`formatVersion: 2`, `100,000 samples/s`)

| Metric | `0750_nfc_3v3.ppk2` (`3.3 V` Direct) | `0750_nfc_4v2.ppk2` (`4.2 V` via `usb-battery-3V3-mini`) |
| :--- | ---: | ---: |
| **Duration / Samples** | `73.40 s` (`7,339,520`) | `71.33 s` (`7,133,184`) |
| **Whole-Capture Mean** | `1,136.0 µA` | `1,181.5 µA` |
| **Whole-Capture Charge** | `83.37 mC` (`23.16 µAh`) | `84.28 mC` (`23.41 µAh`) |
| **Peak Current (Boost Inrush)** | `28.81 mA` | `29.56 mA` |
| **Steady-State Deep Sleep** | **`2.597 µA`** (`8.57 µW`) | **`7.913 µA`** (`33.2 µW` @ `4.2 V` / `29.3 µW` @ `3.7 V`) |
| **Update Scenario in Capture** | Zero-download cache hit + `13.31 s` Fast BWR (+ `1`-miss & `2`-miss CIs) | Zero-download cache hit + `13.31 s` Fast BWR |
| **32 kHz RC Sleep Timer Drift** | `-200` to `-340 ppm` | `-40` to `-630 ppm` |

---

## 2. `3.3 V` Direct vs. `4.2 V` via `usb-battery-3V3-mini`

| Parameter | `3.3 V` Direct | `4.2 V` → `3.3 V` LDO | Delta / Notes |
| :--- | ---: | ---: | :--- |
| **Deep sleep floor (pre-refresh)** | **`2.597 µA`** (`2.58–2.60 µA`) | **`7.913 µA`** (`7.90–7.92 µA`) | **`+5.32 µA` LDO quiescent overhead** (`67.2%` of sleep draw) |
| **Deep sleep floor (post-refresh settled)** | `2.262 µA` *(still recovering)* | `7.586 µA` (`−0.33 µA`) | Residual `MBR0530` (`D2`) HV-cap backfeed |
| **Active idle check-in (`NOUPDATE`)** | `8.25 ms` / `38.74 µC` | `8.16 ms` / `39.18 µC` | Linear LDO passes current 1:1 (`I_in ≈ I_out + I_q`) |
| **Post-check-in `2 s` tail** | **`+0.09 µC`** (`+0.09–0.10`) | **`+0.08 µC`** (`+0.06–0.10`) | Essentially zero (down **`98%`** from pre-fix `+4.5–4.9 µC`!) |
| **Total net cost per check-in** | **`38.75 µC`** | **`39.25 µC`** | `+1.3%` |
| **TX / RX plateau (`+3 dBm`)** | `6.62 / 6.12 mA` | `6.58 / 6.24 mA` | Matches linear LDO pass-through |
| **Idle avg @ `10 s`** | **`6.47 µA`** | **`11.84 µA`** | LDO share = **`44.9%`** |
| **Idle avg @ `40 s` *(default)*** | **`3.57 µA`** | **`8.89 µA`** | LDO share = **`59.8%`** |
| **Fast BWR update (`13.31 s`, cache hit)** | **`81.89 mC` (`22.75 µAh`)** | **`83.72 mC` (`23.26 µAh`)** | `+2.2%` (implies `~3.25–3.27 V` LDO `V_out` under load) |

### Bare-Tag Deep Sleep Breakdown (Post-Fix)

Bench verification with and without the 24-pin EPD FPC ribbon at **`3.5 V`**:

- Base board **without** EPD FPC: **`2.67 µA`**
- Full tag **with** EPD FPC (`UC8179` in Deep Sleep, pins pulled per `stock.bin`): **`2.75 µA`** (`~0.08 µA` net EPD Deep Sleep draw!)
- Full tag at **`3.3 V`** (`0750_nfc_3v3.ppk2`): **`2.597 µA`** (`TLSR8359` 16 KB retention `~1.2–1.5 µA` + `GD25Q16EQ` DPD `~0.5–1.0 µA` + `FM11NC08I` `~0.1–0.3 µA` + `UC8179` `~0.1 µA`)

---

## 3. Idle Check-In Dissection & Missed-Packet Retry Cost

### Sub-Phase Breakdown (`0750_nfc_4v2.ppk2`, Check-In #1: `9.485 – 9.493 s`)

Mapped directly to [`main.c`](../src/main.c), [`oepl_tag.c`](../src/oepl_tag.c), and [`radio_802154.c`](../src/radio_802154.c):

| Sub-Phase | Duration | Mean | Charge | Share | Firmware Activity |
| :--- | ---: | ---: | ---: | ---: | :--- |
| Wakeup + 24 MHz XTAL ramp | `1.00 ms` | `1.85 mA` | `1.85 µC` | `4.7%` | `cpu_wakeup_init()`, `clock_init(24M)` |
| Retention restore + RF init | `1.25 ms` | `2.66 mA` | `3.32 µC` | `8.5%` | `gpio_init(0)`, NFC IRQ check, `radio_hw_init()` |
| **CCA Mode 3** | `1.00 ms` | `6.02 mA` | `6.02 µC` | `15.4%` | `RF_MODE_RX` `130 µs` settle + `4 × 128 µs` (`512 µs`) ED/CS |
| TX ramp | `0.25 ms` | `5.07 mA` | `1.27 µC` | `3.2%` | `RF_MODE_TX` `130 µs` settle |
| TX `PKT_AVAIL_DATA_REQ` | `1.45 ms` | `6.55 mA` | `9.50 µC` | `24.2%` | `+3 dBm` baseline TX (`RF_POWER_P3p01dBm`) |
| TX → RX turnaround | `0.25 ms` | `5.50 mA` | `1.38 µC` | `3.5%` | `radio_hw_tx_irq()` switches to `RF_MODE_RX` |
| **RX wait for AP reply** | `2.30 ms` | `6.25 mA` | `14.38 µC` | `36.7%` | Waiting for & receiving `PKT_AVAIL_DATA_INFO` |
| RF sleep + deep-ret entry | `1.00 ms` | `1.46 mA` | `1.46 µC` | `3.7%` | `radio_hw_sleep()`, `nfc_wake_arm_sleep()`, `cpu_sleep_wakeup()` |
| **Total active** | **`8.50 ms`** | **`4.61 mA`** | **`39.19 µC`** | **`100%`** | *(+`0.08 µC` tail on `4.2 V` LDO; +`0.09 µC` on `3.3 V`)* |

### Idle Average Current vs. Check-In Interval

| Interval | `3.3 V` Direct (`2.60 + 38.75/T`) | `4.2 V` LDO (`7.91 + 39.25/T`) | Daily Charge (LDO) | LDO Overhead Share |
| ---: | ---: | ---: | ---: | ---: |
| **`10 s`** | **`6.47 µA`** | **`11.84 µA`** | `0.2841 mAh/d` | `44.9%` |
| **`20 s`** | `4.53 µA` | `9.88 µA` | `0.2370 mAh/d` | `53.8%` |
| **`40 s`** *(default)* | **`3.57 µA`** | **`8.89 µA`** | `0.2135 mAh/d` | `59.8%` |
| **`60 s`** | `3.24 µA` | `8.57 µA` | `0.2056 mAh/d` | `62.1%` |
| **`120 s`** | `2.92 µA` | `8.24 µA` | `0.1978 mAh/d` | `64.5%` |
| **`300 s`** | `2.73 µA` | `8.04 µA` | `0.1931 mAh/d` | `66.1%` |

### Measured Missed-Packet Retry Penalty (`0750_nfc_3v3.ppk2`)

`0750_nfc_3v3.ppk2` captured both a single-retry and a double-miss check-in event caused by `CHECKIN_LISTEN_MS = 60 ms` in [`oepl_tag.c`](../src/oepl_tag.c):

| Check-In Outcome | Trace Time | Active Duration | Peak | Charge | Relative Cost |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Normal `NOUPDATE` (1st attempt) | `1.44 s` | `8.25 ms` | `10.32 mA` | **`38.7 µC`** | `1.0×` |
| **1 missed attempt** (`60 ms` RX timeout + `+10 dBm` retry) | `47.40 s` | `70.69 ms` | `19.75 mA` | **`447.5 µC`** | **`11.6×`** |
| **2 missed attempts** (`2 × 60 ms` RX timeout) | `67.47 s` | `127.90 ms` | `19.84 mA` | **`805.8 µC`** | **`20.8×`** |

---

## 4. Fast BWR (`13.31 s`) Update Phase-by-Phase Breakdown

### `0750_nfc_3v3.ppk2` — `3.3 V` Direct (Cache Hit, `21.446 – 37.404 s`)

| # | Phase | Duration | Mean | Peak | Charge | Share |
| :-: | :--- | ---: | ---: | ---: | ---: | ---: |
| 1 | Check-in Attempt 0 (`+3 dBm`, cache hit) | `8.5 ms` | `4.67 mA` | `10.02 mA` | `39.7 µC` | `0.05%` |
| 2 | Ext-flash cache scan & hit ([`epd_cache.c`](../src/epd/epd_cache.c)) | `10.0 ms` | `3.89 mA` | `11.30 mA` | `38.9 µC` | `0.05%` |
| 3 | EPD HW Reset + init (`2 × 10 ms` `SUSPEND`) | `31.0 ms` | `0.45 mA` | `6.02 mA` | `14.0 µC` | `0.02%` |
| 4 | Fast BWR `0x04 PON` + boost startup inrush | `153.0 ms` | `7.12 mA` | `28.81 mA` | `1,089.0 µC` | `1.33%` |
| 5 | **G5 decode + bit-bang SPI (`96 KB`, `PON` active)** | `2.395 s` | `3.24 mA` | `22.79 mA` | `7,759.9 µC` | **`9.48%`** |
| 6 | **Fast BWR refresh (`13.31 s`, MCU `SUSPEND`)** | **`13.307 s`** | **`5.47 mA`** | `22.14 mA` | **`72,803.9 µC`** | **`88.90%`** |
| 7 | `0x02 POF` + `0x07 0xA5` Deep Sleep | `44.0 ms` | `2.56 mA` | `19.31 mA` | `112.6 µC` | `0.14%` |
| 8 | Immediate post-refresh check-in | `9.5 ms` | `3.91 mA` | `10.06 mA` | `37.1 µC` | `0.05%` |
| | **TOTAL (Event 2)** | **`15.958 s`** | **`5.13 mA`** | **`28.81 mA`** | **`81.89 mC` (`22.75 µAh`)** | **`100%`** |

### `0750_nfc_4v2.ppk2` — `4.2 V` via `usb-battery-3V3-mini` (Cache Hit, `29.497 – 45.523 s`)

| # | Phase | Duration | Mean | Peak | Charge | Share |
| :-: | :--- | ---: | ---: | ---: | ---: | ---: |
| 1 | Check-in Attempt 0 (`+3 dBm`, cache hit) | `8.5 ms` | `4.58 mA` | `7.92 mA` | `39.0 µC` | `0.05%` |
| 2 | Ext-flash cache scan & hit ([`epd_cache.c`](../src/epd/epd_cache.c)) | `20.5 ms` | `3.84 mA` | `4.24 mA` | `78.7 µC` | `0.09%` |
| 3 | EPD HW Reset + init (`2 × 10 ms` `SUSPEND`) | `32.0 ms` | `0.58 mA` | `11.72 mA` | `18.5 µC` | `0.02%` |
| 4 | Fast BWR `0x04 PON` + boost startup inrush | `150.0 ms` | `7.17 mA` | `29.56 mA` | `1,074.8 µC` | `1.28%` |
| 5 | **G5 decode + bit-bang SPI (`96 KB`, `PON` active)** | `2.452 s` | `3.30 mA` | `19.28 mA` | `8,089.3 µC` | **`9.66%`** |
| 6 | **Fast BWR refresh (`13.31 s`, MCU `SUSPEND`)** | **`13.310 s`** | **`5.58 mA`** | `21.13 mA` | **`74,276.9 µC`** | **`88.72%`** |
| 7 | `0x02 POF` + `0x07 0xA5` Deep Sleep | `43.0 ms` | `2.59 mA` | `17.88 mA` | `111.4 µC` | `0.13%` |
| 8 | Immediate post-refresh check-in | `9.5 ms` | `3.67 mA` | `8.87 mA` | `34.8 µC` | `0.04%` |
| | **TOTAL (Event 2)** | **`16.026 s`** | **`5.22 mA`** | **`29.56 mA`** | **`83.72 mC` (`23.26 µAh`)** | **`100%`** |

> [!NOTE]
> **`0x04 PON` Timing in Fast BWR vs. Full BWR:** In [`epd_uc8179.c`](../src/epd/epd_uc8179.c), the custom `Fast BWR` path asserts `0x04 PON` inside `epd_hw_init_panel()` *before* streaming `96 KB` over bit-banged SPI, keeping the boost converter idling during upload (`~3.25–3.30 mA` / `~8.1 mC` vs. `~2.78 mA` / `~6.8 mC` when `PON` runs after SPI — an extra `~1.3 mC` ≈ `0.36 µAh`).

### Per-Waveform Charge Comparison (`usb-battery-3V3-mini`, 1-Block G5 Download)

| Waveform | Refresh Time | Charge (`µAh`) | Savings vs. Full BWR OTP | Basis |
| :--- | ---: | ---: | ---: | :--- |
| **Full BWR OTP** | `21.42 s` | `39.75 µAh` | — | Prior `4.2 V` capture (`39.53 µAh` cache + `0.22 µAh` DL) |
| **Fast BWR** | `13.31 s` | **`23.47 µAh`** | **`−41%`** | Measured `23.26 µAh` cache (`0750_nfc_4v2.ppk2`) + `0.22 µAh` DL |
| **Fast B&W** | `5.05 s` | `~10.67 µAh` | **`−73%`** | Refresh phase scaled from `13.31 s` Fast BWR |
| **Partial B&W** | `3.19 s` | `~7.79 µAh` | **`−80%`** | Refresh phase scaled from `13.31 s` Fast BWR |

*(On `2 MB` `GD25Q16EQ` external flash, a full `128 KB` partition rollover erase adds `~433 ms` / `4.11 mC` = `1.14 µAh` only once per partition cycle, amortized across many G5 images; see [`flash-wear-and-compression.md`](flash-wear-and-compression.md).)*

---

## 5. Root Cause & Verification of the `EPD_isolate_pins()` Fix

Earlier captures showed a sharp voltage-dependent deep-sleep climb above `3.0 V` (`2.39 µA` @ `3.0 V` → `7.50 µA` @ `3.3 V` → `23.5 µA` @ `3.5 V`), a large `~1.5 s` post-check-in relaxation tail, and a `1.6 s` `137–151 µA` 3-step discharge hump after EPD refresh.

**Root cause:** Unplugging the 24-pin EPD FPC dropped `3.5 V` sleep from `23.5 µA → 2.67 µA`, isolating the issue to `UC8179`. Because `endor0750-nfc` has **no MOSFET power gate**, `EPD_isolate_pins()` in [`epd_spi.c`](../src/epd/epd_spi.c) was leaving `DC`/`CLK`/`MOSI`/`BUSY` **floating** (`PM_PIN_UP_DOWN_FLOAT`), allowing `UC8179`'s always-powered CMOS input buffers to drift near `V_CI/2` and draw shoot-through current once `V_CI > 3.0 V`.

Matching factory `stock.bin` (`0x5CF4` — `PM_PIN_PULLUP_10K` on `RESET#`/`CS#`/`DC`/`CLK`/`MOSI` and `PM_PIN_PULLDOWN_100K` on `BUSY`) eliminated **all three symptoms simultaneously**:

| Metric | Pre-Fix (Floating EPD Pins) | Post-Fix (`stock.bin` Pulls) | Reduction |
| :--- | ---: | ---: | ---: |
| Deep sleep @ `3.3 V` direct | `7.501 µA` | **`2.597 µA`** | **`−65.4%`** |
| Deep sleep @ `3.5 V` direct | `23.5 µA` | **`2.75 µA`** *(FPC off: `2.67 µA`)* | **`−88.3%`** |
| Deep sleep @ `4.2 V` LDO | `14.235 µA` | **`7.913 µA`** | **`−44.4%`** |
| Post-check-in `2 s` tail | `+4.54–4.90 µC` | **`+0.08–0.09 µC`** | **`−98%`** |
| Post-refresh `~1.6 s` `137–151 µA` hump | Present | **Eliminated (`0 µA`)** | **`−100%`** |

### Remaining Benign Analog Signature: Post-Refresh HV-Cap Backfeed

After `0x02 POF` + `0x07 0xA5` Deep Sleep, residual charge on the external boost/charge-pump MLCCs bleeds gently back into `3V3` through the `MBR0530` Schottky diode (`D2`) and `L3`:
- At **`3.3 V` direct** (`0750_nfc_3v3.ppk2`, `38–41 s`), backfeed cancels the `2.60 µA` floor (PPK2 reads `0.00 µA`) before slowly recovering over `~20–30 s`.
- At **`4.2 V` LDO** (`0750_nfc_4v2.ppk2`, `46–50 s`), the `7.91 µA` floor dips cleanly by **`−2.84 µA`** to **`5.07 µA`**, recovering to `7.59 µA` by `+21 s`.
- Energy impact is zero/beneficial (reclaimed residual capacitor charge), not a leak.

### 5.1 Non-NFC `endor0750` (`1-Byte-CDI`, `REV = FF FF 13`) Deep-Sleep Gate Quirk & PPK2 Verification

On the non-NFC **`endor0750`** variant (`BOARD_ENDOR_0750`, `EPD_UC8179_LEGACY_1B_CDI=1`, tested on **`A4:C1:38:FF:FE:46:7B:19`**), fixing the floating-pin leak alone still left sleep current stuck at **`~20.15 µA`** across `2.8–3.5 V` (`~17.5 µA` inside the EPD module; unplugging the FPC dropped the board to `~2.5 µA`).

**Diagnostic evidence (automated PPK2 + wireless `op 0x14` sweeps):**
- **`0x02 POF` / `0x00 SHD_N=0` washout:** On `REV = FF FF 13`, issuing `0x02 POF` or `SHD_N=0` kicks the panel and washes out colors over `~20 s` (see [`epd-lut-tuning.md`](epd-lut-tuning.md)).
- **`0x07 0xA5` (`DSLP`) requires `PON = 1`:** When `PON = 0` (right after hardware `RESET` or `0x02 POF`), `0x07 0xA5` is **silently ignored** — leaving the internal standby LDO powered (`~17.5 µA`, `BUSY_N = HIGH`, `0x71 FLG = 0x13`). Every `0x07 0x00..0xFF` argument and `0x05 PMES` (`206.66 µA`, does not unlock `0x07`) failed to drop current while `PON = 0`.
- **Unlocking with `0x04 PON` drops into true Deep Sleep:** Issuing `0x04 PON` before `0x07 0xA5` unlocks `DSLP` and pulls `BUSY_N = LOW` (`0x71 FLG = 0x12`), dropping total system current to **`1.73–2.52 µA`**.
- **Zero-HV production sequence in [`epd_uc8179.c`](../src/epd/epd_uc8179.c):**
  - `RESET (10 ms LOW → 10 ms HIGH)` → **`0x01 = 00 00 00 00 00`** (disables internal `VGH`/`VGL`/`VDH`/`VDL`/`VDHR` boosters so `0x04 PON` never generates HV or disturbs the image) → **`0x04 PON`** (`5 ms` + `EPD_CheckStatus(500)`) → **`0x07 0xA5`** (`DSLP`).
  - Plain `RESET → 0x04 PON → 0x07 0xA5` (without `0x01=0`) measured `1.732 µA` right after sending because of transient HV-cap backfeed (`~0.79 µA` offset) from firing the booster; disabling internal boosters with `0x01=0` gives a clean, zero-kick **`~2.48–2.52 µA @ 3.3 V`**.
- **Deep-sleep GPIO pull rules in [`epd_spi.c`](../src/epd/epd_spi.c):** Even in true Deep Sleep, floating `DC`/`CLK`/`MOSI` (`pm=1`) spikes to `10.75–83 µA`. Keeping `PM_PIN_PULLUP_10K` on `RESET#`/`CS#`/`DC`/`CLK`/`MOSI` with `GPIO_EPD_BUSY` floating (`IE=0`, guarded by `EPD_UC8179_LEGACY_1B_CDI`) achieves the exact `~2.48 µA` floor with zero pull-resistor leak regardless of `BUSY_N` level, while keeping `endor0750-nfc` byte-for-byte unchanged (`SHA-256: 8acf27a6d7ca56f4fc3a028d32c6b493723d9de659f21e4bd8ea4a3c6827dee7`).

**PPK2 Verification Results (`A4:C1:38:FF:FE:46:7B:19`, `100 kS/s`):**

| Stage / Condition | Deep Sleep (`p50`) | Notes |
| :--- | ---: | :--- |
| Pre-fix v1 (`BUSY=PD 100K`, `0x07` ignored) | `33.04 µA` | `BUSY_N` HIGH leak into `100 kΩ` + no DSLP |
| Pre-fix v2 (`BUSY=FLOAT`, `0x07` ignored) | `20.15 µA` | Removed `BUSY` leak; standby LDO still ON (`~23 µA` legacy floating) |
| Post-fix, `3.3 V` post-refresh (`15 s`) | **`2.435 µA`** | `p5=2.083`, `p95=2.787 µA`; quiet slices `2.472–2.494 µA` |
| Post-fix, `3.3 V` cold boot (`15 s`, `1000 ms` off) | **`2.479 µA`** | `avg=6.547 µA` (`0.0216 mW`) incl. `1×` `10 s` check-in (`20.77 mA` peak) |
| **Post-fix, `3.3 V` after user refreshes (`30 s`, `updatecount=597`)** | **`2.523 µA`** | `p5=2.215`, `p95=2.831 µA`; quiet slices `2.448–2.551 µA`; `30 s avg=22.853 µA` (`0.0754 mW`, `0.19044 µAh`) incl. `2×` normal `+10 dBm` CIs (`~61.1 µC` net) + `1×` 1-miss retry (`~487.9 µC`) |
| Post-fix, `3.0 V` direct (`3 s`) | **`2.310 µA`** | `avg=2.327 µA` (`p5=2.090`, `p95=2.574 µA`) |
| Post-fix, `2.8 V` direct (`3 s`) | **`1.772 µA`** | Quiet slices `1.671–1.891 µA` (`p5=1.420 µA`) |

*(Note: Without the single missed-packet retry at `26–27 s`, the measured `10 s` idle average at `+10 dBm` TX is `~8.63 µA` (`2.51 + 61.15/10`); at the default `40 s` interval it is `~4.04 µA`.)*

### 5.2 `endor0420` (4.2" `SSD1683`) PPK2 Baseline, `BUSY` Pull-Down Fix & Deep-Sleep Mode 1 vs. Mode 2 Analysis

Measured on **BLOZI Endor 4.2" (`endor0420`, `BOARD_ENDOR_0420`, MAC `A4:C1:38:FF:FE:20:B6:90`)**, which uses an always-powered **`SSD1683`** (`400×300` BWR, **no EPD power MOSFET**), unpopulated external flash (`U5` DNP), and unpopulated NFC (`U1` DNP; see [`tag/reference/endor0420/README.md`](../reference/endor0420/README.md)).

**Issues found & fixed:**
1. **Same floating-input shoot-through risk on `DC`/`CLK`/`MOSI`/`BUSY` (legacy `v0x011F`):** With the original floating `EPD_isolate_pins()` configuration (`pm=1`), `op 0x14` measured **`7.314 µA`** average (`2.858–15.822 µA`, `p95 = 24.775 µA`) at `3.3 V`. Floating all 6 EPD pins (`pm=6`) jumped to **`30.117 µA`** (`p95 = 41.294 µA`).
2. **`BUSY` (`PC6`) pull-down regression caught & fixed in [`epd_spi.c`](../src/epd/epd_spi.c):** Per [`SSD1683.pdf`](../reference/endor0420/SSD1683.pdf) Command `0x10` — and directly confirmed on hardware by `op 0x14` returning `busy0=0 busy1=1` — `SSD1683` drives `BUSY` **HIGH** during Deep Sleep. Reusing `endor0750-nfc`'s `PM_PIN_PULLDOWN_100K` on `GPIO_EPD_BUSY` (`pm=4`) jumped deep sleep at `3.3 V` from **`2.787 µA → 15.415 µA`** (**`+12.63 µA` continuous leak**, `5.5×` worse). Matching [`endor0420/stock.bin`](../reference/endor0420/stock.bin) (`0x5D4A`: `PM_PIN_PULLUP_10K` on all 6 EPD pins, guarded by `#if defined(EPD_CTRL_SSD1683)`) dropped `3.3 V` deep sleep to **`2.544 µA`** with zero drift while keeping `endor0750-nfc` byte-for-byte unchanged (`SHA-256: 8acf27a6d7ca56f4fc3a028d32c6b493723d9de659f21e4bd8ea4a3c6827dee7`).
3. **Why Deep Sleep Mode 2 (`0x10 0x03`) was rejected despite `−0.45 µA` lower static floor:** When freshly entered, `0x10 0x03` achieved `2.099 µA` @ `3.3 V` (`1.988 µA` @ `3.0 V`, `1.952 µA` @ `2.8 V`) and woke cleanly on `op 0x03` (`EPD done OK ms=19441 busy=0`). However, a **`3300 → 3000 mV` supply step** reproducibly woke `SSD1683` out of Mode 2 (2/2 runs): **`115.97 µA`** (`102.47 µA` @ `2.8 V`, `138.00 µA` back @ `3.3 V`) with `pm=2` (`BUSY=PU_10K`) and **`16.38 µA`** (`16.15 µA` @ `2.8 V`) with `pm=3` (`BUSY=FLOAT`). Deep Sleep Mode 1 (`0x10 0x01`, retained in [`epd_ssd1683.c`](../src/epd/epd_ssd1683.c) matching `stock.bin`) stayed rock-solid asleep across the exact same `3300 → 3000 → 2800 mV` steps.

**Live `DEBUG_PROTO=1` `op 0x14` Sweep (`A4:C1:38:FF:FE:20:B6:90`, `3.3 V`, `100 kS/s`):**

| Case | Setup (`0x10` arg / GPIO pulls) | `busy0→1` | `p50` (`µA`) | Quiet `1 s` Avg (`µA`) | Notes |
| :--- | :--- | :---: | ---: | ---: | :--- |
| `pm4_pd100k_m1` | `RESET+0x12+0x10 0x01`, `BUSY=PD_100K`, `SPI=PU_10K` | `0 → 1` | `15.408` | `15.423` | Uncommitted regression (`+12.87 µA` leak vs. `pm2`) |
| `pm6_allflt_m1` | `RESET+0x12+0x10 0x01`, all 6 `FLOAT` (`IE=0`) | `0 → 1` | `28.821` | `30.117` | `28.70–32.92 µA` (`p95 = 41.29 µA`) |
| `pm1_legacy_m1` | `RESET+0x12+0x10 0x01`, legacy `RST#/CS#=PU_1M`, rest `FLOAT` | `0 → 1` | `3.139` | `7.314` | `2.86–15.82 µA` (`p95 = 24.78 µA`); floating shoot-through |
| **`pm2_stock_m1`** | **`RESET+0x12+0x10 0x01`, all 6 `PU_10K` (`stock.bin`)** | **`0 → 1`** | **`2.567`** | **`2.552`** | **Production fix — stable across `2.8–3.3 V` steps** |
| `pm3_bfloat_m1` | `RESET+0x12+0x10 0x01`, `SPI=PU_10K`, `BUSY=FLOAT` | `0 → 1` | `2.523` | `2.536` | Essentially identical to `pm2` |
| `pm5_spipd_m1` | `RESET+0x12+0x10 0x01`, `RST#/CS#/BUSY=PU_10K`, `DC/CLK/MOSI=PD_100K` | `0 → 1` | `2.523` | `2.527` | Essentially identical to `pm2` |
| `pm2_noreset_m1` | No HW reset + `0x10 0x01`, all 6 `PU_10K` | `0 → 1` | `2.523` | `2.542` | Clean without HW reset |
| `pm2_postb1_m1` | `RESET+0x12+0x22=B1+0x10 0x01`, all 6 `PU_10K` | `0 → 1` | `2.523` | `2.535` | Clean from post-init active state |
| `pm2_nosleep_rst` | `RESET+0x12`, no `0x10`, all 6 `PU_10K` | `0 → 0` | `137.857` | `137.903` | Awake `SSD1683` standby baseline |
| `pm2_stock_m2` | `RESET+0x12+0x10 0x03` (Mode 2), all 6 `PU_10K` | `0 → 1` | `2.083` | `2.099` | Wakes to `115.97 µA` on `3.3 → 3.0 V` step |
| `pm3_bfloat_m2` | `RESET+0x12+0x10 0x03` (Mode 2), `SPI=PU_10K`, `BUSY=FLOAT` | `0 → 1` | `2.083` | `2.101` | Jumps to `16.38 µA` on `3.3 → 3.0 V` step |
| `pm2_postb1_m2` | `RESET+0x12+0x22=B1+0x10 0x03` (Mode 2), all 6 `PU_10K` | `0 → 1` | `2.083` | `2.101` | Same rail-step sensitivity |

**Production Verification (`DEBUG=0 DEBUG_PROTO=0`, `SHA-256: ffaa11dc17ff72295ebc02392b434a1e342e54cbe86684fbaffa176a23540786`, `40 s` CI, `+10 dBm` TX):**

| Condition | Pre-Fix `v0x011F` | Pre-Fix Patch (`BUSY=PD_100K`) | Post-Fix Production (`pm2` + `0x10 0x01`) |
| :--- | ---: | ---: | ---: |
| **Deep sleep @ `3.3 V` (post-OTA / post-refresh)** | `2.787 µA` *(up to `15.8 µA` floating)* | `15.415 µA` | **`2.544 µA`** (`p50 = 2.567 µA`, `4,550` quiet bins) |
| **Deep sleep @ `3.3 V` (cold boot, `15 s`)** | `2.888 µA` | — | **`2.547 µA`** (`p50 = 2.567 µA`, `std = 0.168 µA`) |
| **Deep sleep @ `3.0 V` (`1–5 s` settled)** | `2.409 µA` | — | **`2.385 µA`** (`p50 = 2.398 µA`) |
| **Deep sleep @ `2.8 V` (`1–5 s` settled)** | `2.326 µA` | — | **`2.308 µA`** (`p50 = 2.300 µA`) |
| **Check-in (`NOUPDATE`, `+10 dBm` TX)** | `576.17 µC` *(`71.96 ms` `ping`)* | — | **`62.17 µC`** (`8.04 ms`, peak `21.55 mA`, `2 s` tail `0.35 µC`, total **`62.52 µC`**) |
| **Idle avg @ `40 s` *(default, `+10 dBm`)*** | `—` | — | **`4.107 µA`** (`0.099 mAh/d`) |
| **Idle avg @ `10 s` (`+10 dBm`)** | `—` | — | **`8.796 µA`** (`0.211 mAh/d`) |
| **Idle avg @ `60 s` (`+10 dBm`)** | `—` | — | **`3.586 µA`** (`0.086 mAh/d`) |

*(Battery note: At `4.11 µA` idle @ `40 s` and `+10 dBm` TX — ignoring self-discharge — a `600 mAh` `3.0 V` `CR2450` covers `~16.7 yr` of idle load, and a `1000 mAh` LiPo (`850 mAh` usable) is overwhelmingly dominated by LiPo self-discharge (`1.5%/mo ≈ 20.8 µA`, yielding `~3.2–3.9 yr` depending on daily refreshes and regulator `I_q`).)*

### 5.3 `xm3na` (Hanshow 2.66" `SSD1680`) `457 µA → 2.30 µA` Deep-Sleep Root Cause, Fix & Verification

Measured on **Hanshow Stellar-XM3N@ (`xm3na` / `E31A`, `BOARD_HANSHOW_E31A`, MAC `6E:01:55:E4:42:FD:AE:C4`)**, with `SSD1680` `296×152` BWR and `FM11NC08I` NFC (`capabilities = 42` incl. `CAP_NFC_WAKE`; see [`tag/reference/xm3na/README.md`](../reference/xm3na/README.md)).

**Root cause found:**
- On `xm3na_3v3.ppk2` (`v0x0116`, `10 s` CI, `+10 dBm` TX) and live `3.3 V` baseline, deep sleep sat at **`457.1 µA`** (`361.4 µA` @ `3.0 V`, `306.8 µA` @ `2.8 V`; PPK2 auto-ranging also frequently latched in Range 2 reading `~582 µA` after `26.6 mA` TX pulses).
- **Neither `PB7` nor `PC5` cuts `VDD` to `SSD1680` on this unit:** With `SSD1680` held awake at **`139.4 µA`**, toggling `PB7` (`OUT=1`, `OUT=0`, `PU_10K`) and `PC5` (`OUT=1`, `OUT=0`, `PU_10K`) produced **zero** current change (`139.32–139.57 µA`).
- Because [`board_config.h`](../src/board_config.h) defined `GPIO_EPD_PWR_ENABLE` as `GPIO_PB7`, [`epd_spi.c`](../src/epd/epd_spi.c) floated all 6 EPD pins and drove `OUT=0` (and [`epd.c`](../src/epd/epd.c) `epd_init()` skipped `epd_hw_set_sleep()` on cold boot). On an always-powered `SSD1680`, pulling/floating `RESET#` (`PD4`) wakes the chip from Deep Sleep (`0x10 0x01`) and causes severe leakage (`36.7–588.6 µA` floating, `463.9 µA` with `PD_100K` `vt[15]`, **`457.1 µA`** in legacy firmware).
- Disassembly of [`xm3na/stock.bin`](../reference/xm3na/stock.bin) `vt[13]` (`0x3D4E0`) confirms the factory sleep configuration sets **all 6 EPD pins (`PD4`, `PB4`, `PD7`, `PB5`, `PB6`, `PA1`) to `PM_PIN_PULLUP_10K` (`OUT=1, OE=0, IE=0`)**.

**Live `DEBUG_PROTO=1` `op 0x14` Isolation Sweep (`6E:01:55:E4:42:FD:AE:C4`, `3.3 V`, `100 kS/s`):**

| Case | Configuration | `p50` (`µA`) | Quiet `1 s` Range (`µA`) | Notes |
| :--- | :--- | ---: | ---: | :--- |
| `m0_diag` | Pre-fix `EPD_isolate_pins()` + `nfc_wake_arm_sleep()` (`pc=0x53`) | `456.69` | `456.54–457.04` | Baseline `v0x011F` before fix |
| `m1_pb7_*` | `PB7` = `FLOAT`/`PU_1M`/`PD_100K`/`PU_10K` | `456.69–457.17` | `456.83–457.38` | No effect |
| `m2_pc5_*` | `PC5` = `PU_10K`/`PD_100K`/`FLOAT` | `457.17` | `456.95–457.23` | No effect |
| `m3_nfc_*` | `PC6`/`PC0`/`PC1`/`PC4` = `FLOAT`/`PU_10K`/`OUT=0`/`OUT=1` | `456.69` | `456.61–457.01` | No effect (`PC6=PD_100K` adds `+13.3 µA → 470.2 µA`) |
| `m5_led_*` | `PD2`/`PD3`/`PA7` + `PB0`/`PB1`/`PA0` = `FLOAT`/`PU_10K` | `469.19` | `469.01–469.27` | No effect |
| `m4_flt_with_0x10` | `0x10 0x01` + all 6 EPD pins `FLOAT` | `36.74–39.90` | `34.87–588.64` | Floating `RESET#` wakes `SSD1680` |
| `m4_pd100k_with_0x10` | `0x10 0x01` + all 6 EPD pins `PD_100K` (`vt[15]`) | `463.89` | `463.49–464.12` | Matches the `~457 µA` failure |
| `m4_pu10k_no_0x10` | No `0x10` + all 6 EPD pins `PU_10K` | `139.15–140.87` | `139.34–140.88` | Awake `SSD1680` (`PB7`/`PC5` toggles stay `139.3–139.6 µA`) |
| **`m4_epd_pu10k`** | **`0x10 0x01` + all 6 EPD pins `PU_10K` (`vt[13]`)** | **`2.30`** | **`2.30–2.35`** | **`199×` (`−99.5%`) reduction** |
| `m4_pu1m_with_0x10` | `0x10 0x01` + all 6 EPD pins `PU_1M` | `2.35` | `2.32–2.35` | Matches `PU_10K` |

**Fix applied:**
- [`epd_spi.c`](../src/epd/epd_spi.c): excluded `EPD_CTRL_SSD1680` from the floating `#ifdef GPIO_EPD_PWR_ENABLE` branch so `xm3na` applies `PM_PIN_PULLUP_10K` on all 6 EPD pins (including `BUSY` `PA1`), while keeping `PB7` at `EPD_PWR_OFF_PULL_MODE`.
- [`epd.c`](../src/epd/epd.c): updated `epd_init()` to send `epd_hw_set_sleep()` (`0x10 0x01`) on `EPD_CTRL_SSD1680` during cold boot even if splash is skipped.
- All 5 other targets (`m3na`, `xl3na`, `endor0420`, `endor0750`, `endor0750-nfc`) remained **byte-for-byte unchanged**; `xm3na` SHA-256: `a80cfbe1018e10cfed302da5e7d5eaa355f49717b765b4cb7e0a545d64158229`.

**Production Verification (`DEBUG=0 DEBUG_PROTO=0`, `6E:01:55:E4:42:FD:AE:C4`, `10 s` CI, `+10 dBm` TX, `CAP_NFC_WAKE` intact):**

| Condition | Pre-Fix (`xm3na_3v3.ppk2` / `v0x0116`) | Post-Fix Production (`vt[13]` `PU_10K` + `0x10 0x01`) | Reduction |
| :--- | ---: | ---: | ---: |
| **Deep sleep @ `3.3 V` (post-OTA / post-refresh)** | `457.1 µA` *(up to `582 µA` in Range 2)* | **`2.296 µA`** (`p50 = 2.303 µA`) | **`−99.50%` (`199×`)** |
| **Deep sleep @ `3.3 V` (cold boot, `15 s`)** | `457.1 µA` | **`2.311–2.320 µA`** (`p50 = 2.347 µA`) | **`−99.49%`** |
| **Deep sleep @ `3.0 V` (`1–5 s` settled)** | `361.4 µA` | **`2.151 µA`** (`p50 = 2.134 µA`) | **`−99.40%`** |
| **Deep sleep @ `2.8 V` (`1–5 s` settled)** | `306.8 µA` | **`2.026 µA`** (`p50 = 1.992 µA`) | **`−99.34%`** |
| **Check-in (`NOUPDATE`, `+10 dBm` TX)** | `~27.47 mA` peak | **`66.54 µC`** (`8.7 ms`, `22.69 mA` peak, `0.54 µC` `2 s` tail, total **`67.08 µC`**) | **`−4.8 mA` peak** |
| **Idle avg @ `10 s` *(+10 dBm)*** | `476–583 µA` | **`9.004 µA`** (`0.216 mAh/d`, `2×CR2450` `1,200 mAh`: **`~15.2 yr`** idle-only) | **`−98.1%` (`53×`)** |
| **Idle avg @ `40 s` *(default, +10 dBm)*** | `~463 µA` | **`3.973 µA`** (`0.095 mAh/d`, `2×CR2450` `1,200 mAh`: **`~34.5 yr`** idle-only) | **`−99.1%`** |
| **Idle avg @ `60 s` *(+10 dBm)*** | `~461 µA` | **`3.414 µA`** (`0.082 mAh/d`, `2×CR2450` `1,200 mAh`: **`~40.1 yr`** idle-only) | **`−99.3%`** |

*(Verified in Section 5.5: **`xl3na` (`E31PA`, shares `PB7`)** genuinely cuts `VDD` to `UC8276c` and already achieves **`2.06–2.07 µA`** @ `3.3 V` with no firmware fix needed.)*

### 5.4 `m3na` (Hanshow 2.13" `UC8151` / `UC8253c`) `74.0 µA → 2.34 µA` Deep-Sleep Root Cause, Fix & Verification

Measured on **Hanshow Stellar-M3N@ (`m3na` / `E31HA`, `BOARD_HANSHOW_E31HA`, MAC `48:A0:6D:FF:FE:F0:06:AB`)**, with `UC8151`/`UC8253c` `250×122` BWR and `FM11NC08I` NFC (`capabilities = 42` incl. `CAP_NFC_WAKE`; see [`tag/reference/m3na/README.md`](../reference/m3na/README.md)).

**Root cause found:**
- On `m3na_3v3.ppk2` (`v0x011E`, `10 s` CI, `+10 dBm` TX) and live baseline sweep, deep sleep was stuck at **`74.04 µA` @ `3.3 V`** (`37.13 µA` @ `3.0 V`, `35.91 µA` @ `2.8 V` — a sharp `2×` CMOS shoot-through jump above `3.0 V`).
- **Neither `PC5` nor `PB7` cuts `VDD` to `UC8253c` on this unit:** With `UC8253c` held awake at **`36.34 µA`** (`busy0=1 busy1=1`), toggling `PC5` (`OUT=1`, `OUT=0`, `PU_10K`) and `PB7` (`OUT=1`, `OUT=0`, `PU_10K`) changed current by **`0.00 µA`** (`36.32–36.37 µA`).
- Because [`board_config.h`](../src/board_config.h) defined `GPIO_EPD_PWR_ENABLE` as `GPIO_PC5`, [`epd_spi.c`](../src/epd/epd_spi.c) floated all 6 EPD pins and drove `OUT=0` (and [`epd.c`](../src/epd/epd.c) `epd_init()` skipped `epd_hw_set_sleep()` on cold boot).
- **`BUSY_N` (`PA1`) is driven LOW in `0x07 0xA5` Deep Sleep** (`busy0=1 → busy1=0`, exact opposite of `SSD1680`/`SSD1683`): pulling `PA1` up with `PU_10K` (`pm1`) leaked **`+123.5 µA`** (`125.85 µA` total), and `PU_1M` (`pm5`) leaked `+2.1 µA` (`4.50 µA`). Pulling `RST#/CS#/DC/CLK/MOSI = PM_PIN_PULLUP_10K` and `BUSY (PA1) = PM_PIN_PULLDOWN_100K` (`pm2`, matching `endor0750-nfc`) dropped `3.3 V` deep sleep to **`2.39 µA`**.

**Live `DEBUG_PROTO=1` `op 0x14` Sweep (`48:A0:6D:FF:FE:F0:06:AB`, `3.3 V`, `100 kS/s`):**

| Case | Configuration | `busy0→1` | `p50` (`µA`) | Quiet `1 s` Range (`µA`) | Notes |
| :--- | :--- | :---: | ---: | ---: | :--- |
| `baseline_v011F` | Legacy `EPD_isolate_pins()` (all float / `OUT=0`) | — | `73.77` | `73.63–74.10` | Pre-fix `3.3 V` |
| `rst_slp_pm0_prod` | `RST+0x02+0x07`, legacy `FLOAT` / `OUT=0` | `1 → 0` | `74.18` | `73.83–74.20` | Reproduces baseline |
| `rst_slp_pm1_pu10k` | `RST+0x02+0x07`, all 6 `PU_10K` | `1 → 0` | `125.85` | `125.77–125.91` | `BUSY_N=0` fighting `PU_10K` |
| `rst_slp_pm4_pd100k` | `RST+0x02+0x07`, all 6 `PD_100K` (`vt[15]`) | `1 → 0` | `38.01` | `38.02–38.05` | Pulling `RST#` LOW leaks |
| `rst_slp_pm5_pu1m` | `RST+0x02+0x07`, all 6 `PU_1M` | `1 → 0` | `4.50` | `4.47–4.52` | `+2.1 µA` `PA1` `PU_1M` leak |
| `rst_slp_pm6_allflt` | `RST+0x02+0x07`, all 6 `FLOAT` (`IE=0`) | `1 → 0` | `46.26` | `43.40–82.83` | Floating CMOS shoot-through |
| **`rst_slp_pm2_bpd`** | **`RST+0x02+0x07`, `SPI=PU_10K`, `BUSY=PD_100K`** | **`1 → 0`** | **`2.39`** | **`2.38–2.43`** | **Production fix (`2.22 @ 3.0 V`, `2.12 @ 2.8 V`)** |
| `rst_slp_pm3_bflt` | `RST+0x02+0x07`, `SPI=PU_10K`, `BUSY=FLOAT` | `1 → 0` | `2.39` | `2.37–2.41` | Also clean (`2.27 @ 3.0 V`, `2.17 @ 2.8 V`) |
| `rst_pon_slp_pm2` | `RST+PON+0x02+0x07`, `pm2` | `1 → 0` | `1.73` | `1.69–1.76` | Includes `~0.66 µA` transient HV-cap backfeed |
| `awake_pm1` / `PC5` / `PB7` | `RST` only (`UC8253c` awake), toggle `PC5` & `PB7` | `1 → 1` | `36.34` | `36.32–36.38` | Proves neither pin cuts `VDD` |

**Fix applied:**
- [`epd_spi.c`](../src/epd/epd_spi.c): excluded `EPD_CTRL_UC8151` from the floating `#ifdef GPIO_EPD_PWR_ENABLE` branch so `m3na` reuses the existing `UC8179` pull configuration (`RST#/CS#/DC/CLK/MOSI = PM_PIN_PULLUP_10K`, `BUSY = PM_PIN_PULLDOWN_100K`).
- [`epd.c`](../src/epd/epd.c): updated `epd_init()` to send `epd_hw_set_sleep()` on `EPD_CTRL_UC8151` during cold boot even if splash is skipped.
- All 5 other targets (`xl3na`, `xm3na`, `endor0420`, `endor0750`, `endor0750-nfc`) remained **byte-for-byte unchanged**; `m3na` SHA-256: `6f5d05de56317d7b74962e241534b05f4e3a72a6d130116397b79eb6eeedfc25`.

**Production Verification (`DEBUG=0 DEBUG_PROTO=0`, `48:A0:6D:FF:FE:F0:06:AB`, `10 s` CI, `+10 dBm` TX, `CAP_NFC_WAKE` intact):**

| Condition | Pre-Fix (`m3na_3v3.ppk2` / `v0x011E`) | Post-Fix Production (`pm2` + `0x02/0x07`) | Reduction |
| :--- | ---: | ---: | ---: |
| **Deep sleep @ `3.3 V` (post-OTA / post-refresh)** | `74.04 µA` | **`2.258 µA`** *(recovering from `1.91 µA`)* | **`−96.95%` (`32.8×`)** |
| **Deep sleep @ `3.3 V` (settled / cold boot, `15 s`)** | `74.04 µA` | **`2.331–2.353 µA`** (`p50 = 2.347 µA`) | **`−96.83%` (`31.5×`)** |
| **Deep sleep @ `3.0 V` (`4–5 s` settled)** | `37.13 µA` | **`2.205 µA`** (`p50 = 2.134 µA`) | **`−94.06%`** |
| **Deep sleep @ `2.8 V` (`4–5 s` settled)** | `35.91 µA` | **`2.174 µA`** (`p50 = 2.124 µA`) | **`−93.95%`** |
| **Check-in (`NOUPDATE`, `+10 dBm` TX)** | `~29.01 mA` peak | **`62.95 µC`** (`8.4 ms`, `21.26 mA` peak, `0.38 µC` `2 s` tail, total **`63.33 µC`**) | **`−7.8 mA` peak** |
| **Idle avg @ `10 s` (`+10 dBm`)** | `~80 µA` | **`8.591 µA`** (`0.206 mAh/d`, `2×CR2450` `1,200 mAh`: **`~15.9 yr`** idle-only) | **`−89.3%` (`9.3×`)** |
| **Idle avg @ `40 s` *(default, `+10 dBm`)*** | `~75.6 µA` | **`3.841 µA`** (`0.092 mAh/d`, `2×CR2450` `1,200 mAh`: **`~35.7 yr`** idle-only) | **`−94.9%`** |
| **Idle avg @ `60 s` (`+10 dBm`)** | `~75.1 µA` | **`3.313 µA`** (`0.080 mAh/d`, `2×CR2450` `1,200 mAh`: **`~41.3 yr`** idle-only) | **`−95.6%`** |

### 5.5 `xl3na` (Hanshow 4.2" `UC8176` / `UC8276c`) Verification — `2.06–2.07 µA` (Healthy)

Measured on **Hanshow Stellar-XL3N@ (`xl3na` / `E31PA`, `BOARD_HANSHOW_E31PA`, MAC `48:A0:6D:FF:FE:01:18:03`, alias `420-XL3N`)**, with `UC8176`/`UC8276c` `400×300` BWR and `FM11NC08I` NFC (`capabilities = 42` incl. `CAP_NFC_WAKE`, `ver = 0x011F` / `287`, `10 s` CI, `+10 dBm` TX; see [`tag/reference/xl3na/README.md`](../reference/xl3na/README.md)).

**Verdict: Healthy — no abnormality found and no firmware fix required.** `xl3na` achieves the **lowest deep-sleep floor of all 6 boards** in the fleet.

- **Why `xl3na` has no leak (unlike `xm3na` and `m3na`):** `xl3na`'s `PB7` P-MOSFET **genuinely cuts `VDD` to `UC8276c` (`0 V`)**. Therefore, the existing `#ifdef GPIO_EPD_PWR_ENABLE` floating-pin branch in [`epd_spi.c`](../src/epd/epd_spi.c) works exactly as designed — yielding zero EPD standby draw, zero I/O back-powering, and zero post-refresh HV-capacitor backfeed dip.

**Capture Summary (`xl3na_3v3.ppk2`, `67.48 s`, `6,747,648` samples @ `100 kHz`, `3.3 V` direct):**

| Metric | Measured (`3.3 V`, `+10 dBm`) | Notes |
| :--- | ---: | :--- |
| **Deep-sleep floor** (`43` quiet `1 s` bins) | **`2.06–2.07 µA`** (`mean 2.079 µA`, `min 2.035 µA`, `~6.8 µW`) | Lowest across all 6 boards |
| **`NOUPDATE` check-in** (4 events, `10.00–10.01 s` cadence) | **`61.59 µC`** total (`61.16 µC` active + `0.43 µC` `2 s` tail), `8.46–8.74 ms` | Peak `21.01–21.31 mA` (`TX 20.59 mA`, `RX 6.34 mA`, CCA `6.8 mA`) |
| **Idle avg @ `10 s` (`+10 dBm`)** | **`8.24 µA`** | `~33 yr` idle-only on `4`-cell `2,400 mAh` pack |
| **Idle avg @ `40 s` *(default, `+10 dBm`)*** | **`3.62 µA`** | `~75 yr` idle-only on `4`-cell `2,400 mAh` pack |
| **Idle avg @ `60 s` (`+10 dBm`)** | **`3.11 µA`** | Clean `100%` TX success, `0` download failures |
| **Display refresh** (`t = 25.62–44.84 s`) | **`19.22 s`**, mean `2.462 mA`, **`47.30 mC` (`13.14 µAh`)** | Clean recovery: `0.54 µC` `2 s` tail (`2.23 µA` → `2.07 µA`) |

*(Electrical note: During the `19.22 s` refresh, boost-inductor switching spikes reach **`50–62.89 mA`**, peaking at `62.89 mA` around `t = 26–27 s` — roughly `2×` the peak pulse of `endor0750-nfc` (`28.8 mA`) or `m3na` (`19 mA`). This is normal for `UC8276c`'s boost stage driving a 4.2" panel and easily absorbed by `xl3na`'s 4-cell battery pack, though worth noting if ever powering `xl3na` from a high-ESR single coin cell or current-limited regulator.)*

### 5.6 Full 6-Board Deep-Sleep Fleet Summary (`3.3 V` Direct)

| Board | Controller | Pre-Fix Sleep (`3.3 V`) | Post-Fix Sleep (`3.3 V`) | EPD Sleep Architecture |
| :--- | :--- | ---: | ---: | :--- |
| **`xl3na`** | `UC8176` / `UC8276c` (`4.2"`) | `2.06–2.07 µA` *(healthy)* | **`2.06–2.07 µA`** | `PB7` cuts `VDD` to `UC8276c`; floating EPD pins |
| **`xm3na`** | `SSD1680` (`2.66"`) | `457.1 µA` | **`2.30 µA`** | Always-powered; `0x10 0x01` + all 6 EPD pins `PU_10K` (`vt[13]`) |
| **`m3na`** | `UC8151` / `UC8253c` (`2.13"`) | `74.04 µA` | **`2.33–2.35 µA`** | Always-powered; `0x02` + `0x07 0xA5` + `SPI=PU_10K`, `BUSY=PD_100K` |
| **`endor0750`** | `IL0371`-family `1B-CDI` (`7.5"`) | `20.15 µA` *(`33.04 µA` w/ `PD_100K`)* | **`2.48–2.52 µA`** | Always-powered; `RESET` + `0x01=0` + `0x04 PON` + `0x07 0xA5` + `SPI=PU_10K`, `BUSY=FLOAT` |
| **`endor0420`** | `SSD1683` (`4.2"`) | `2.79–15.8 µA` *(`15.42 µA` w/ `PD_100K`)* | **`2.54 µA`** | Always-powered; `0x10 0x01` (Mode 1) + all 6 EPD pins `PU_10K` (`stock.bin`) |
| **`endor0750-nfc`** | `UC8179` (`7.5"` + NFC) | `7.50 µA` *(`23.5 µA` @ `3.5 V`)* | **`2.60 µA`** | Always-powered; `0x02` + `0x07 0xA5` + `SPI=PU_10K`, `BUSY=PD_100K` (`stock.bin`) |

---

## 6. `523450 1000 mAh` LiPo Battery Life Analysis (`usb-battery-3V3-mini`)

### Modeling Assumptions

- **Cell:** `523450` `1000 mAh` LiPo (`3.7 V` nominal, `4.2 V` full charge).
- **Usable capacity:** **`850 mAh`** (`85%` of nominal down to `~3.45–3.50 V`, keeping dropout margin for the `3.3 V` LDO under `20–30 mA` boost pulses).
- **LiPo self-discharge:** Shown **load-only**, with **`1.5%/month`** typical room-temperature LiPo self-discharge (`0.50 mAh/d ≈ 20.8 µA`), and **`3.0%/month`** conservative (`1.00 mAh/d ≈ 41.7 µA`).
- **Post-fix measured inputs (`0750_nfc_4v2.ppk2`):** `I_sleep = 7.913 µA`, `Q_checkin = 39.25 µC`, `Q_fast_bwr = 23.47 µAh`, `Q_full_bwr = 39.75 µAh`, `Q_part_bw = 7.79 µAh`.

### Projected Runtime Table (`usb-battery-3V3-mini`)

| Workload | Load Avg (`µA`) | Daily Load (`mAh/d`) | Load-Only (`850 mAh`) | Realistic (`1.5%/mo` SD) | Conservative (`3.0%/mo` SD) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `10 s` idle only | `11.84 µA` | `0.284 mAh/d` | `8.19 yr` (`2,992 d`) | **`2.97 yr`** (`1,084 d`) | `1.81 yr` (`662 d`) |
| `10 s` + 1 Fast BWR / day | `12.82 µA` | `0.308 mAh/d` | `7.57 yr` (`2,763 d`) | **`2.88 yr`** (`1,053 d`) | `1.78 yr` (`650 d`) |
| `10 s` + 10 Fast BWR / day | `21.62 µA` | `0.519 mAh/d` | `4.49 yr` (`1,638 d`) | **`2.28 yr`** (`834 d`) | `1.53 yr` (`560 d`) |
| `10 s` + 24 Fast BWR / day | `35.31 µA` | `0.847 mAh/d` | `2.75 yr` (`1,003 d`) | **`1.73 yr`** (`631 d`) | `1.26 yr` (`460 d`) |
| `10 s` + 1 Full BWR / day | `13.49 µA` | `0.324 mAh/d` | `7.19 yr` (`2,625 d`) | **`2.82 yr`** (`1,032 d`) | `1.76 yr` (`642 d`) |
| `10 s` + 10 Full BWR / day | `28.40 µA` | `0.682 mAh/d` | `3.41 yr` (`1,247 d`) | **`1.97 yr`** (`719 d`) | `1.38 yr` (`505 d`) |
| `10 s` + 24 Full BWR / day | `51.59 µA` | `1.238 mAh/d` | `1.88 yr` (`687 d`) | **`1.34 yr`** (`489 d`) | `1.04 yr` (`380 d`) |
| `10 s` + 96 Partial B&W / day | `42.98 µA` | `1.032 mAh/d` | `2.26 yr` (`824 d`) | **`1.52 yr`** (`555 d`) | `1.15 yr` (`418 d`) |
| `40 s` + 1 Fast BWR / day | `9.87 µA` | `0.237 mAh/d` | `9.82 yr` (`3,587 d`) | **`3.16 yr`** (`1,153 d`) | `1.88 yr` (`687 d`) |
| `40 s` + 10 Fast BWR / day | `18.68 µA` | `0.448 mAh/d` | `5.19 yr` (`1,896 d`) | **`2.45 yr`** (`896 d`) | `1.61 yr` (`587 d`) |
| `40 s` + 24 Fast BWR / day | `32.37 µA` | `0.777 mAh/d` | `3.00 yr` (`1,094 d`) | **`1.82 yr`** (`666 d`) | `1.31 yr` (`478 d`) |
| `60 s` + 4 Fast BWR / day | `12.48 µA` | `0.300 mAh/d` | `7.77 yr` (`2,838 d`) | **`2.91 yr`** (`1,063 d`) | `1.79 yr` (`654 d`) |
| `300 s` + 1 Fast BWR / day | `9.02 µA` | `0.217 mAh/d` | `10.75 yr` (`3,926 d`) | **`3.25 yr`** (`1,186 d`) | `1.91 yr` (`699 d`) |

### Regulator Comparison (`10 s` + 1 Fast BWR/day, Post-Fix)

Now that the `3.3 V` floating-pin bug is fixed, `usb-battery-3V3-mini` adds only **`+5.32 µA`** and **LiPo self-discharge (`~20.8 µA`)** is the dominant runtime limiter:

| Regulator Option | Deep Sleep | Total Load Avg | Daily Load | Load-Only | Realistic (`1.5%/mo` SD) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **`usb-battery-3V3-mini`** *(measured @ `4.2 V`)* | `7.91 µA` | `12.82 µA` | `0.308 mAh/d` | `7.57 yr` | **`2.88 yr`** |
| `2 µA` `3.3 V` LDO (`TPRT9080-33GJ5` est., [`pcb/README.md`](../../pcb/README.md)) | `4.60 µA` | `9.48 µA` | `0.227 mAh/d` | `10.23 yr` | **`3.20 yr`** |

*(With `usb-battery-3V3-mini` + `523450` LiPo, swapping to a `2 µA` LDO only gains `~+3.8 months`, and slowing check-ins from `10 s → 40 s` only gains `~+3.3 months`. Both `10 s` polling and `usb-battery-3V3-mini` are already in a very comfortable efficiency sweet spot.)*

---

## 7. Remaining Optimization Opportunities

1. **Refresh waveform choice (`89%` of Fast BWR update energy):** Use **Fast BWR (`13.31 s`, `23.5 µAh`, `−41%` vs. Full BWR OTP)** as the default for color layouts, and **Fast B&W (`5.05 s`, `~10.7 µAh`, `−73%`)** or **Partial / Selective G5 B&W (`3.19–3.51 s`, `~7.8 µAh`, `−80%`)** when red isn't changing (see [`epd-lut-tuning.md`](epd-lut-tuning.md)).
2. **Tighten `CHECKIN_LISTEN_MS` ([`oepl_tag.c`](../src/oepl_tag.c)):** Normal AP replies arrive in **`2.30 ms`**, yet missed packets keep RX open for **`60 ms`** (**`447.5 µC`** / `11.6×` for 1 miss; **`805.8 µC`** / `20.8×` for 2 misses in `0750_nfc_3v3.ppk2`). Lowering to `15–20 ms` (if AP turnaround stays `< 10 ms`) cuts retry cost by `~3×`.
3. **Optimize bit-banged `EPD_SPI_Write()` ([`epd_spi.c`](../src/epd/epd_spi.c)) & `PON` order ([`epd_uc8179.c`](../src/epd/epd_uc8179.c)):** Uploading `96 KB` takes `2.45 s` (`8.09 mC` = **`9.7%`** of Fast BWR, **`~29%`** of Partial B&W). Unrolling the 8-bit SPI loop cuts both latency and charge; moving `0x04 PON` after SPI upload (if `UC8179` register writes remain valid without `PON`) would save another `~1.3 mC` (`~0.36 µAh`) per Fast BWR update.
4. **Ultra-low-`I_q` LDO (`TPRT9080-33GJ5`, `2 µA`):** Saves `~3.3 µA` continuously over `usb-battery-3V3-mini` (`+3.8 months` on a LiPo, much more significant on primary lithium cells with `< 0.1%/yr` self-discharge).
5. **Use `64 KB` Block Erase (`0xD8`) on partition rollover ([`epd_cache.c`](../src/epd/epd_cache.c)):** Minor amortized win over `32 × 4 KB` (`0x20`, `433 ms`, `4.11 mC`) when a `128 KB` `GD25Q16EQ` partition wraps.

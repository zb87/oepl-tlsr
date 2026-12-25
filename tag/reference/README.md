# Tag Hardware & Stock Firmware References

Per-board hardware analyses, 512 KB factory SPI flash dumps, PCB teardown photographs, MCU/sourcing identification notes, and display controller datasheets for all ESL tag targets in `oepl-tlsr`.

- **MCU Comparison & Tag Identification (BLOZI / Hanshow):** [`MCU.md`](./MCU.md)
- **Waveform & LUT Tuning Guide:** [`../docs/epd-lut-tuning.md`](../docs/epd-lut-tuning.md)

## Supported Boards

| Make Target | Canonical Device | Board Macro | `DEV_NAME` | Display & Controller | Reference | Stock Dump | PCB Photos |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `m3na` | Hanshow Stellar-M3N@ (`E31HA`) | `BOARD_HANSHOW_E31HA` | `TLSR-OEPL-M3Na` | 2.13" 250×122 BWR (`UC8253` / `UC8151D`-family, 7-byte LUT) | [m3na/README.md](./m3na/README.md) | `m3na/stock.bin` | [`pcb-back.jpg`](./m3na/pcb-back.jpg) |
| `xm3na` | Hanshow Stellar-XM3N@ (`E31A`) | `BOARD_HANSHOW_E31A` | `TLSR-OEPL-XM3Na` | 2.66" 296×152 BWR (`SSD1680`) | [xm3na/README.md](./xm3na/README.md) | `xm3na/stock.bin` | [`pcb-front-closeup.jpg`](./xm3na/pcb-front-closeup.jpg), [`pcb-front-1.jpg`](./xm3na/pcb-front-1.jpg), [`pcb-front-2.jpg`](./xm3na/pcb-front-2.jpg), [`pcb-back.jpg`](./xm3na/pcb-back.jpg), [`two-variants.jpg`](./xm3na/two-variants.jpg) |
| `xl3na` | Hanshow Stellar-XL3N@ (`E31PA`) | `BOARD_HANSHOW_E31PA` | `TLSR-OEPL-XL3Na` | 4.2" 400×300 BWR (`UC8276` / `UC8176`-family, 7-byte LUT) | [xl3na/README.md](./xl3na/README.md) | `xl3na/stock.bin` | [`pcb-front.jpg`](./xl3na/pcb-front.jpg), [`pcb-back.jpg`](./xl3na/pcb-back.jpg) |
| `endor0420` | BLOZI Endor 4.2" (`Endor-0420`) | `BOARD_ENDOR_0420` | `TLSR-OEPL-Endor0420` | 4.2" 400×300 BWR (`SSD1683`) | [endor0420/README.md](./endor0420/README.md) | `endor0420/stock.bin` | [`pcb-back.jpg`](./endor0420/pcb-back.jpg), [`pcb-back-nfc.jpg`](./endor0420/pcb-back-nfc.jpg) |
| `endor0750` / `endor0750-nfc` | BLOZI Endor 7.5" (`Endor-0750` / `Endor-0750-NFC`) | `BOARD_ENDOR_0750` / `BOARD_ENDOR_0750_NFC` | `TLSR-OEPL-Endor0750` / `TLSR-OEPL-Endor0750-NFC` | 7.5" 800×480 BWR (`IL0371`-family 1B-CDI / `UC8179` 2B-CDI) | [endor0750/README.md](./endor0750/README.md) | `endor0750/stock.bin` *(NFC variant)* | [`pcb-1-overview.jpg`](./endor0750/pcb-1-overview.jpg), [`pcb-2-boost-fpc.jpg`](./endor0750/pcb-2-boost-fpc.jpg), [`pcb-3-p6-nfc-flash.jpg`](./endor0750/pcb-3-p6-nfc-flash.jpg), [`pcb-4-soc-rf-flash.jpg`](./endor0750/pcb-4-soc-rf-flash.jpg) |

> [!NOTE]
> Each `<target>/stock.bin` file is an authentic 512 KB (`524,288`-byte) internal SPI NOR flash dump preserved for reference and factory restoration. Reference dumps under `tag/reference/` are exempted from the repository-wide `*.bin` rule in `.gitignore` (`!tag/reference/**/*.bin`).

## Display Datasheets

- [m3na/UC8253.pdf](./m3na/UC8253.pdf) — UltraChip `UC8253c_A0.6` (`UC8151D`-family 7-byte-LUT controller, up to 240×416 BWR, verified on live `Stellar-M3N@` 2.13" `rev=0008FE`)
- [xm3na/SSD1680_v0.14.pdf](./xm3na/SSD1680_v0.14.pdf) — Solomon Systech `SSD1680` (up to 176×296 BWR, `Stellar-XM3N@` 2.66")
- [xl3na/UC8276.pdf](./xl3na/UC8276.pdf) — UltraChip `UC8276c_A0.6` (`UC8176`-family 7-byte-LUT controller, up to 400×300 BWR, verified on live `Stellar-XL3N@` 4.2" `rev=000700`)
- [endor0420/SSD1683.pdf](./endor0420/SSD1683.pdf) — Solomon Systech `SSD1683` (up to 400×300 BWR, `Endor-0420` 4.2")
- [endor0583/JD79686AB.pdf](./endor0583/JD79686AB.pdf) — Fitipower `JD79686A` / `JD79686AB` (648×480 single-chip / up to 800×600 BWR, `Endor-0583` 5.83")
- [endor0750/IL0371.pdf](./endor0750/IL0371.pdf) — Good Display `IL0371` (1-byte `CDI` `0x50`, `M/N` `0x30` PLL, matching tested non-NFC `Endor-0750` `rev=FFFF1300000000` silicon)
- [endor0750/GDEW075Z08.pdf](./endor0750/GDEW075Z08.pdf) — Good Display 7.5" 800×480 BWR E-Paper Display (`GD7965` / `UC8179` module spec, `Endor-0750` non-NFC reference)
- [endor0750/UC8179.pdf](./endor0750/UC8179.pdf) — UltraChip `UC8179c_C0.6` (2-byte `CDI` `0x50`, 4-bit `0x30` PLL, 10-group `60 B` KWR LUTs, `Endor-0750-NFC` `rev=FFFFFF`)
- [endor0750/GDEY075Z08.pdf](./endor0750/GDEY075Z08.pdf) — Good Display 7.5" 800×480 BWR E-Paper Display (`UC8179` module spec, `Endor-0750-NFC` variant)

---

## EPD Display Controller Comparison

The controllers under `tag/reference/` fall into two distinct register and waveform architectures:
1. **UltraChip / Good Display / Fitipower (`UC`/`IL`/`GD`/`JD`) family:** `UC8253` (`UC8151D`-family), `UC8276` (`UC8176`-family), `JD79686AB`, `IL0371`, and `UC8179` (`GD7965`). All use `0x00 PSR` / `0x01 PWR` / `0x10 DTM1` / `0x13 DTM2` / `0x20`–`0x24` LUTs / `0x30 PLL/OSC` / `0x50 CDI` (`UC8253`/`UC8276` use **7-byte-per-group** `56 B` LUTs, whereas `IL0371`/`UC8179`/`JD79686AB` use **6-byte-per-group** `42–60 B` LUTs).
2. **Solomon Systech (`SSD`) family:** `SSD1680` and `SSD1683`. Both use `0x24`/`0x26` dual RAM planes, `0x21`/`0x22` update pipelines, `0x32` unified LUT blocks with nested repeat loops and half-group `XON`, `0x37` hardware RAM Ping-Pong, and `0x44`/`0x45` RAM write windows.

### Side-by-Side Architecture & Waveform Matrix

| Feature | `UC8253` (`m3na`) | `UC8276` (`xl3na`) | `JD79686AB` | `UC8179` / `IL0371` (`endor0750*`) | `SSD1680` (`xm3na`) | `SSD1683` (`endor0420`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Datasheet** | [`UC8253.pdf`](./m3na/UC8253.pdf) | [`UC8276.pdf`](./xl3na/UC8276.pdf) | [`JD79686AB.pdf`](./endor0583/JD79686AB.pdf) | [`UC8179.pdf`](./endor0750/UC8179.pdf), [`IL0371.pdf`](./endor0750/IL0371.pdf) | [`SSD1680_v0.14.pdf`](./xm3na/SSD1680_v0.14.pdf) | [`SSD1683.pdf`](./endor0420/SSD1683.pdf) |
| **Family** | UltraChip (`UC8151D`-fam.) | UltraChip (`UC8176`-fam.) | Fitipower (UC-derived) | UC / GD / IL | Solomon Systech | Solomon Systech |
| **Max Single-Chip Res.** | **240 × 416** | **400 × 300** | 648 × 480 *(presets to 800×600; cascadable)* | 800 × 600 *(cascadable)* | 176 × 296 *(cascadable)* | 400 × 300 *(cascadable)* |
| **LUT Format & Capacity** | `0x20`–`0x24`, **7 B/group**<br>**8 groups (`56 B`/ch)** w/ nested `RP × (SR_AB, SR_CD)` | `0x20`–`0x24`, **7 B/group**<br>**8 groups (`56 B`/ch)** w/ nested `RP × (SR_AB, SR_CD)` | `0x20`–`0x24`, 6 B/group<br>BW: 7 groups (42 B)<br>BWR: **7–10 groups** via `R26H` | `0x20`–`0x24`, 6 B/group<br>KW: 7 groups (42 B)<br>KWR: 10 groups (60 B)* | `0x32` 153 B (+6 B = 159 B)<br>**12 groups × 4 phases (48 phases)**<br>Nested `RP` × (`SR_AB`, `SR_CD`) | `0x32` 227 B (+6 B = 233 B)<br>BW: 6×4 (24 ph) / BWR: 8×4 (32 ph)<br>Nested `RP` × (`SR_AB`, `SR_CD`) |
| **Per-Channel Independent Timing** | No (locked to `LUTC`) | No (locked to `LUTC`) | No (locked to `LUTC`) | No (locked to `LUTC`) | No (shared `TP[0..255]`/`RP`/`SR` across LUT0–4) | **Yes** (independent `TP[0..63]`/`RP`/`SR` per LUT channel) |
| **Frame Rate Control** | `0x30` `FRS[4:0]`<br>**5 – 150 Hz** (`0x09 = 50 Hz`) | `0x30` `FRS[4:0]`<br>**5 – 150 Hz** (`0x09 = 50 Hz`) | `R30H` `M/N` divider<br>**4 – 200 Hz** (20+ steps) | `0x30` 4-bit table (`UC8179`: **5–200 Hz**); `M/N` (`IL0371`) | **Per-group `FR[0..11]`**<br>Meas `15–175 Hz` (`FR=2: 50 Hz, 3: 75 Hz`) | Global `FR[3:0]`<br>**25 – 125 Hz** (12.5 Hz steps) |
| **All-Gate-ON (`XON`) in LUT** | **Yes** — `STATE_XON[15:0]` | **Yes** — `STATE_XON[15:0]` | **Yes** — `R25H` `XON[9:0]` (per state 1–10) | No *(AMV only)* | **Yes** — `XON[nAB]`/`XON[nCD]` (half-group) | **Yes** — `XON[nAB]`/`XON[nCD]` (half-group) |
| **Partial / Selective Refresh** | `PTL` (`0x90`) + Two-Pass `SelG5-BWR` (`KW` gates `VS=11b`; `0x10=OLD, 0x13=NEW`) | `PTL` (`0x90`) + Two-Pass `SelG5-BWR` (`KW` gates `VS=11b`; `0x10=OLD, 0x13=NEW`) | `R14H`/`R15H`/`R16H` (`PDRF`) coord window; full gate scan + **`DFV_EN`** | `PTL` (`0x90`); `UC8179` Two-Pass `SelG5-BWR` (`KW` gates `VS=11b`); `IL0371` Single-Pass `SelG5-BWR` | `0x44`/`0x45` + **Single-Pass 4-state `0xCF` `SelG5-BWR`** (`0x3C=0xC0` Hi-Z) | `0x44`/`0x45` + **Single-Pass 4-state `0xCF` `SelG5-BWR`** (`0x3C=0x80` VCOM) |
| **Auto `NEW → OLD` Sync (BW)** | No | No | No | **Yes** — `0x50` `N2OCP=1` (`UC8179`) | **Yes** — `0x37` `RAM Ping-Pong` | **Yes** — `0x37` `RAM Ping-Pong` |
| **Source Voltage Rails** | **`VDH/VDL`: ±2.4–±15.0 V**<br>**`VDHR`: +2.4–+15.0 V** | **`VDH/VDL`: ±2.4–±15.0 V**<br>**`VDHR`: +2.4–+15.0 V** | `VSH/VSL`: ±2.4–±15.0 V (0.2 V)<br>**`VSHR`: +2.4–+11.0 V (0.1 V)** | `VDH/VDL`: ±2.4–±15.0 V (0.2 V)<br>`VDHR`: +2.4–+15.0 V (0.2 V) | `VSH1/VSH2`: +2.4–+17.0 V (0.1 V ≤8.8 V)<br>`VSL`: -5.0–-17.0 V (0.5 V) | `VSH1`: +8.6–+17.0 V (0.2 V)<br>**`VSH2`: +2.4–+17.0 V (0.1 V ≤8.6 V)**<br>`VSL`: -5.0–-17.0 V (0.5 V) |
| **Gate Voltage (`VGH/VGL`)** | **Programmable ±20 V** | **Programmable ±20 V** | Programmable (up to ±20 V) | Programmable ±9 V – ±20 V | Programmable ±10 V – ±20 V | Programmable ±10 V – ±20 V |
| **Key Verified Quirks & Capabilities** | `0xE3 PWS`; `0x50=0x57` white border (`0x97`=red); `0x06 BTST=C7 00 C7` hangs `REG=1`; `0x77/0xF7` inverts `DTM2` | `0xE3 PWS`; `0x50=0x77` KWR / `0xD7` KW / `0xF7` P2; `rev=000700` | `R25H` `XON` + `VCOM_H`; `R16H` `DFV_EN`; `RE8H PWS`; `RE9H AUTO`; `2-Frame OFF` | `UC8179`: `0x50=0x31/0xB1` hangs `LUTBD`, `VCOM_DC` kickback shift; `IL0371`: `0x02 POF` washout (use HW RESET) | Per-group `FR`; 48 phases; OTP `vcom=0x46` (`-1.75 V`); `0x01/0x44` required for `YS4266JS064` | Fully independent per-LUT timing; ±17 V + 0.1 V `VSH2`; OTP `vcom=0x50`; `0x3F EOPT` |

*\*Note: Older 1-byte-CDI `Endor-0750` silicon (`IL0371`/`EK79655`-family) limits `0x23`/`0x24` to 42 bytes in KWR mode and uses `M/N` `0x30` PLL; see [`../docs/epd-lut-tuning.md`](../docs/epd-lut-tuning.md).*

---

### Deep Dive: Partial Refresh, Fast Refresh & Custom Waveform Playability

#### 1. Partial Refresh Mechanics
- **True Hardware Gate-Cropping (`UC8253`, `UC8276`, `UC8179`):**
  The `0x90 PTL` command exposes `PT_SCAN = 0`, which restricts gate line scanning strictly to rows inside `[VRST, VRED]`. Rows outside the partial window are never selected, physically eliminating crosstalk, background disturbance, and unnecessary capacitive charging. On large 7.5" glass (`UC8179`), this is a major advantage because it drastically lowers transient booster load compared to full-screen scanning—allowing higher frame rates inside small partial windows without triggering the full-screen charge-pump sag documented in [`epd-lut-tuning.md`](../docs/epd-lut-tuning.md). Pairing `PT_SCAN = 0` with **`N2OCP = 1`** on `UC8179` automatically copies `NEW → OLD` after each `DRF`, cutting SPI transfers in half for continuous partial updates.
- **Coordinate Window + Hardware Same-Pixel Masking (`JD79686AB`):**
  `JD79686AB` replaces `PTIN`/`PTL`/`PTOUT` with direct coordinate commands (`R14H PDTM1`, `R15H PDTM2`, `R16H PDRF`). Setting **`DFV_EN = 1`** in `R16H` (BW mode) forces any pixel inside the window where `NEW == OLD` to follow `VCOM` (0 V net bias), while out-of-window pixels also track `VCOM`. However, gate lines still scan the entire panel and there is no automatic `NEW → OLD` copy, so the MCU must maintain or upload the `OLD` window via `PDTM1`.
- **Differential Full-Scan + Hardware RAM Ping-Pong (`SSD1680`, `SSD1683`):**
  Neither `SSD1680` nor `SSD1683` supports arbitrary rectangular gate cropping; `0x44`/`0x45` only bounds SPI RAM writes while gate scanning runs across the full `MUX` height (`0x01`). Instead, unchanged pixels remain still via differential LUTs (`LUTWW = 0 V`, `LUTBB = 0 V`). Enabling **`RAM Ping-Pong`** (`0x37` `F[6]=1`, BW mode) lets the controller swap/synchronize the `0x24` (NEW) and `0x26` (OLD) buffers automatically on every refresh. *(Tip: for a top-anchored horizontal strip starting at row 0, temporarily reducing `0x01 MUX` can shorten frame time on `SSD1680`/`SSD1683`, though it cannot isolate mid-screen bands.)*

#### 2. Fast Refresh, Custom LUTs & Grayscale Flexibility
- **`SSD1683` — Best Overall Waveform Sandbox:**
  Because every LUT channel (`LUTC`, `LUTWW`, `LUTBW`, `LUTWB`, `LUTBB` or `C`/`R`/`W`/`B`) has its own independent `TP`/`RP`/`SR` counters, you never have to pad dummy `0x00` rows to stay synchronized with `LUTC`. Nested `RP × SR` loops pack complex shake-and-settle sequences into fewer groups, half-group `XON` accelerates full-panel clears, ±17 V rails shorten drive pulses, and the 0.1 V-step `VSH2` rail can be repurposed in BW mode as a dedicated intermediate voltage for clean **4-level / 8-level grayscale** and **sub-second (~0.3–0.6 s) partial updates**. `0x3F EOPT` also lets you switch cleanly between 2-frame TFT discharge (`0x22`) and floating hold (`0x07`).
- **`SSD1680` — Best Mixed-Rate Waveform Engine (Small Panels):**
  Uniquely among all six controllers, `SSD1680` provides **per-group frame rate selection `FR[0..11]` (25–200 Hz)** across 12 groups (48 phases) with `TP` up to 255 frames—allowing a slow, low-droop 50 Hz clear phase and a crisp 200 Hz (5 ms/frame) fine-pulse settle/grayscale phase inside the same refresh cycle, plus half-group `XON` and `RAM Ping-Pong`.
- **`JD79686AB` — Most Capable UC-Family Derivative for Fast Clears & Low Power:**
  Fixes two classic UC-family limitations on mid/large panels (such as 5.83" 648×480): adds **`R25H XON[9:0]`** (per-state all-gate-on for fast clears) and **`VCOM_H[9:0]`**, provides fine `M/N` frame rates up to **200 Hz** alongside 0.1 V `VSHR` steps, exposes **`RE8H PWS`** (VCOM/Source transition power-saving pulse widths to reduce coin-cell current spikes), and explicitly documents **`2-Frame OFF`** discharge suppression for cold temperatures (<10 °C) to prevent post-refresh washout.
- **`UC8179` / `GD7965` — Best Large-Panel Partial & Auto-Color Switching:**
  Physical panel capacitance on 7.5" glass caps reliable full-screen refresh rates around 40–60 Hz despite a 200 Hz PLL ceiling, making **`PT_SCAN = 0` + `N2OCP = 1`** the primary route to fast, crosstalk-free partial updates. In mixed B&W/BWR dashboards, **`0x2A LUTOPT` (`ATRED = 1`)** can automatically detect red-free frames in KWR mode and skip the slow red stage in hardware.
- **`UC8253` & `UC8276` — 7-Byte-LUT Engines on `m3na` & `xl3na`:**
  Support 8 groups × 7 bytes (`56 B`/ch) with nested `RP × (SR_AB, SR_CD)` loops, `STATE_XON[15:0]`, `0xE3 PWS`, `±15 V` source rails, and `±20 V` gate rails (`R30H FRS[4:0]` `0x09 = 50.0 Hz` verified on both chips). Note that live `KW` mode (`0x10=OLD, 0x13=NEW`) **gates `VS=11b (+VDHR)`** on both `UC8253 rev=0008FE` and `UC8276 rev=000700`, so `SelG5-BWR` (`0x32`) uses a **Two-Pass** sequence (Pass 1 `KW` → Pass 2 `KWR`, zero border flicker).

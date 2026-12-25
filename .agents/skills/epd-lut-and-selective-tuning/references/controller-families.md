# Controller Family Reference & Pitfalls

Quick lookup of hardware-verified differences, register traps, and troubleshooting fixes across the 4 EPD controller families in `oepl-tlsr`. Full measured tables live in [epd-lut-tuning.md](../../../../tag/docs/epd-lut-tuning.md).

---

## 1. Solomon `SSD1680` (`xm3na`) & `SSD1683` (`endor0420`)

| Aspect | `SSD1680` (`2.66"`, `xm3na`) | `SSD1683` (`4.2"`, `endor0420`) |
| :--- | :--- | :--- |
| **`0x32` LUT layout** | `153 B` (`5ch × 12 B VS + 12g × 7 B + 6 B FR + 3 B XON`) | `227 B` (`0xC7`: `4ch × 8g × 7 B + FR + 2×XON`; `0xCF`: `5ch × 6g × 7 B + 14 B + FR + 2×XON`) |
| **OTP voltage preservation** | **Write `0x32` only**; preserve factory `0x3F/0x03/0x04/0x2C` (measured OTP `vcom=0x46`; old hardcoded `0x36` was off by `0.40 V`) | **Write `0x32` only**; preserve factory `0x3F/0x03/0x04/0x2C` (measured OTP `vcom=0x50`; old hardcoded `0x30` was off by `0.80 V`) |
| **3-color `0xC7` Red channel** | Production `(0x26=1, 0x24=1)` hits **`LUT3`** (`kSsd1680LutFastBwr` fills both `LUT2` and `LUT3`) | Production `(0x26=1, 0x24=1)` hits `LUTR` (`56..111`) |
| **B&W `0xCF` diff channels** | `LUT0=BB(0,0)`, `LUT1=BW(0,1)`, `LUT2=WB(1,0)`, `LUT3=WW(1,1)`, `LUT4=VCOM`; `0x26=OLD`, `0x24=NEW` | `LUT1(11)=WW`, `LUT2(10)=WB`, `LUT3(01)=BW`, `LUT4(00)=BB`; `0x26=OLD`, `0x24=NEW` |
| **Measured frame rates (`FR`)** | `0:15, 1:25, 2:50, 3:75, 4:100, 5:125, 6:150, 7:175 Hz` (`75 Hz` for Fast B&W / SelBwFast; `50 Hz` for Fast BWR / Partial) | `0x02=50 Hz`, `0x03=75 Hz` (`50 Hz` recommended across all modes; `75 Hz` turns Red pink mid-pull) |
| **Partial / Selective border `0x3C`** | **`0xC0` (Hi-Z)** beats `0x80` (`halo95: +2.38 → +1.01`) | **`0x80`** (paired with `0xCF` Mode 2) |
| **Selective `0x32` mode** | **Single-Pass** (`0xCF` Mode 2: `LUT0=R(VSH2)`, `LUT1=W(VSL)`, `LUT2=B(VSH1)`, `LUT3=HOLD(0 V)`) | **Single-Pass** (`0xCF` Mode 2: `LUT1(11)=HOLD(0 V)`, `LUT2(10)=B(VSH1)`, `LUT3(01)=W(VSL)`, `LUT4(00)=R(VSH2)`) |
| **Must-watch traps** | In each 7 B group, `RP` is repeat count (`0` executes once) and `TP=0` skips the phase; `R→B` maroon tint needs `G0` macro bipolar clear (`4×[10f VSH1 → 10f VSL]`) | `SR_AB=0`/`SR_CD=0` silently skips those phases; set `Fast BWR` timeout to `35 s` (not `15 s`) |

---

## 2. UltraChip 7-Byte `UC8276c` (`xl3na`) & `UC8253c` (`m3na`)

| Aspect | `UC8276c` (`4.2"`, `rev=000700`) | `UC8253c` (`2.13"`, `rev=0008FE`) |
| :--- | :--- | :--- |
| **LUT group format** | **7 bytes/group**, `56 B` (`8 × 7 B`): `[RP, VS_A\|TP_A, VS_B\|TP_B, VS_C\|TP_C, VS_D\|TP_D, SR_AB, SR_CD]` (`RP=0` stops) | Same (**not** legacy 6-byte `IL0373` / `UC8151c`) |
| **OTP layout** | `233 B/bank` × 6 temp banks; Bank 5 (`20–25 °C`): `PLL=0x09`, `VDHR=0x0D`, `VCOM=0x10`, `CDI=0x57` | `233 B/bank` × 6 temp banks; Bank 5 (`20–25 °C`): `PLL=0x09`, `VDHR=0x19`, `VCOM=0x13`, `CDI=0x57`, `BTST=C7 00 C7` |
| **Measured frame rate (`0x30 PLL`)** | **`0x09 = 50.0 Hz`** (legacy `0x3C` ran at `~167 Hz`) | **`0x09 = 50.0 Hz`**, `0x0C=65 Hz`, `0x0F=80 Hz`, `0x13=100 Hz` (legacy `0x3A` ran at `~175 Hz`) |
| **`KW` plane order** | **`0x10 = OLD`, `0x13 = NEW`** (`DDX=01`: `{NEW,OLD}` → `11:WW, 10:BW, 01:WB, 00:BB`) | **`0x10 = OLD`, `0x13 = NEW`** (legacy swapped `0x10`/`0x13` and hung) |
| **`0x50 CDI` & border** | `0x77` (`KWR`), `0xD7` (`KW`), `0xF7` (`SelG5` Pass 2 floating border) | **`0x57` white border** (`FULL_BWR`/`FAST_BWR`), **`0xD7` floating border** (`KW` & `SelG5` P2). **Never use `0x97` (Red border) or `0x77`/`0xF7` (inverts `DTM2` to full Red background)** |
| **Selective `0x32` mode** | **Two-Pass** (`KW` gates `VS=11b +VDHR`; P1 `KW 0x3F 0x0D / 0xD7` → P2 `KWR 0x2F 0x0D / 0xF7`) | **Two-Pass** (`KW` gates `VS=11b +VDHR`; P1 `KW 0xFF 0x0D / 0xD7` → P2 `KWR 0xEF 0x0D / 0xD7`) |
| **Must-watch traps** | Raising `VDHR` to `0x11` over-drove Red (`RG_R: 127.2 → 109.1`); keep `LUTW=0 V` during Red pull (`G5`) | Writing `0x06 BTST=C7 00 C7` in `REG=1` hangs `BUSY=1` — keep post-reset default `BTST`; OTP shakes `LUTR` at start causing full-screen startup red flash |
| **Shutdown sequence** | Standard `0x02 POF` + `CS=1` + `10 ms` + `CheckStatus` + `0x07 0xA5` (no washout) | Same (no post-`POF` washout) |

---

## 3. UltraChip 6-Byte `UC8179c` (`endor0750-nfc`, `rev=FFFFFF`)

- **LUT format:** 6 bytes/group `[Levels, T0, T1, T2, T3, Repeat]`; `KW` 7 groups `42 B`, `KWR` 10 groups `60 B`.
- **`0x50 CDI` (2-byte):**
  - `KWR`: `0x20, 0x07` (normal) / `0xA0, 0x07` (`BDZ=1` Hi-Z border, `SelG5` P2)
  - `KW`: `0x21, 0x07` (Fast B&W) / `0xA1, 0x07` (Partial/Selective `KW` Hi-Z border)
  - **Never use `0x31, 0x07` or `0xB1, 0x07`** (`BDV=11` + `DDX[0]=1` selects unloaded `LUTBD` and hangs `BUSY=1` until timeout).
- **Explicit `0x01`/`0x82` required in `REG=1`:** `UC8179` does not auto-load OTP `0x01`/`0x82` when `REG=1`, leaving reset defaults `VDHR=+3.0 V` / `VCOM=-0.10 V` which erase Red to White.
- **`VCOM_DC` calibration:** OTP Bank 4 **`0x2F (-2.45 V)`** is dead-zero static drift; active selective updates use **`0x38 (-2.90 V)`** (P1) and **`0x34 (-2.70 V)`** (P2), cutting same-row Red drift by `2.5×`.
- **Selective `0x32` mode:** **Two-Pass** (`KW` gates `VS=11b +VDHR`; P1 `KW 0x3F` → P2 `KWR 0x2F, 0xA0,0x07`).
- **Shutdown sequence:** `0x02 POF` → `CS=1` → `10 ms` → `CheckStatus(500)` → `0x07 0xA5` (no washout).

---

## 4. `IL0371`-family 1-Byte-CDI (`endor0750`, `rev=FFFF13`)

- **Identification:** shares `hwType=0x36` with `endor0750-nfc`, but reports `0x70 REV = FF FF 13 00 00 00 00` and accepts **1-byte `0x50 CDI`** only (`0x87` BWR / `0xB7` B&W `DDX=11`). Sending 2-byte `0x20, 0x07` inverts `DTM2` polarity.
- **`0x30 PLL`:** `0x3D = 40 Hz` (Full BWR), `0x3C = 50 Hz` (Fast/Partial). `0x32 (~86 Hz)` causes charging starvation; `0x09` runs at only `~27 Hz`.
- **`KWR` LUT length cap:** `0x23`/`0x24` are `42 B` (7 groups); keep `Fast BWR` within 7 groups.
- **Key silicon quirks & workarounds:**
  - **`T0` in `VCOM (0x20)` must be `> 0`**, or the state machine skips the entire group silently.
  - **Skip `0x02 POF` / `SHD_N=0`:** triggers internal discharge washing out colors over ~20 s; issue a hardware **`RESET` pulse (10 ms LOW → 10 ms HIGH → `CheckStatus(500)`) followed directly by `0x07 0xA5`**.
  - **Hold `LUTW = 0 V` during Red pull:** firing `-VDL` on White couples into Black pixels, fading them gray mid-refresh (`L_B: 19 → 146`).
  - **Hardware partial window (`0x90`/`0x91`/`0x65`) is unsupported** (`PTL_Flag` stays `0`), while **`KW` mode natively drives `VS=11b (+VDHR)`** — so Selective G5 uses **Single-Pass 4-state** (`HOLD=(1,1)→0 V`).

---

## 5. Symptom → Root Cause → Fix Table

| Symptom | Most Likely Root Cause | Check / Fix |
| :--- | :--- | :--- |
| Full-screen startup red flash | Opening OTP/LUT groups drive `LUTR` | Keep `LUTR` off `+VDHR` until after neutral/white-biased AC unstick and Stage 1 |
| Red border around panel | `0x50 CDI` `VBD` selects Red level (e.g., `0x97`) | Switch to white border (`0x57`) or floating/Hi-Z border for partial/selective (`0xD7` / `0xC0` / `0x80` / `0xA1,0x07`) |
| `BUSY=1` timeout hang | ① Unloaded `LUTBD` (`0x31/0xB1,0x07`)<br>② `BTST` conflict in `REG=1` (`UC8253`)<br>③ 6 B vs 7 B LUT mismatch or swapped `0x10`/`0x13` | Verify `REV` via `op 0x11`, match LUT group length, keep post-reset default `BTST`, fix `0x50` |
| Bright outline around old black strokes in inverted black BG | `BB` held at `0 V` while new `W→B` black was actively driven | Add same-polarity equalization (`WB+BB` → `+B/VSH1`, `BW+WW` → `-W/VSL`) and preserve OTP `VCOM` |
| Pink `R→W` tint after Fast B&W | ① Hardcoded `VCOM` overwrote OTP<br>② Insufficient `-W`/`VSL` white polish | Write `0x32` only to preserve OTP voltages; add pulsed `-W`/`VSL` polish (no `+VDHR` needed) |
| Black fades gray mid-Red-pull or red vertical bands | Simultaneous W/B/R drive droops shared booster or couples across columns | Hold `LUTW=0 V` during Red pull; drop to `50 Hz`; pulse `+VDH`/`+VDHR` |
| Crisp at finish, washed out ~20 s later | ① `0x02 POF` internal discharge<br>② Over-driven `VDHR` or `VCOM` drift | Run 60 s `PON`-Hold test; if `POF` is culprit, replace `0x02` with `RESET` pulse + `0x07 0xA5` |
| `SelG5-BWR` Red stays white/gray | `KW` mode gates `VS=11b (+VDHR)` on this silicon | Switch to **Two-Pass** (P1 `KW` → P2 `KWR` with floating/Hi-Z border) |

# ESL MCU Comparison & Tag Model Identification Guide

Reference notes for evaluating surplus Electronic Shelf Labels (ESLs) for compatibility with the native IEEE 802.15.4 `oepl-tlsr` stack, plus hardware-verified serial/model decoding rules for **BLOZI (保资)** and **Hanshow (汉朔)** tags.

---

## 1. Common ESL MCU / SoC Comparison

`oepl-tlsr` uses native **IEEE 802.15.4 (250 kbps O-QPSK, PAN ID `0x4447`, default channel `27` / `2485 MHz`)** between the AP radio coprocessor (`ap-radio/`) and tags (`tag/`). A tag MCU must therefore have hardware **IEEE 802.15.4** PHY support to join an existing `oepl-tlsr` Access Point directly.

| MCU / SoC | CPU Core & Clock | Flash / SRAM | IEEE 802.15.4 (250k O-QPSK) | Max TX Power | Sleep Current (Typ.) | Debug / Flash Interface | Protection & Recovery | `oepl-tlsr` Compatibility |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- | :--- | :--- |
| **Telink `TLSR8258` / `TLSR8359`** *(B85 die)* | 32-bit TC32 @ 48 MHz | **512 KB / 64 KB** | **Yes** *(native, incl. Ch 27)* | **+10 dBm** | ~1.2–1.5 µA *(16 KB ret.)* | 1-wire **SWS** (`PA7`, `tlsr-flasher` / `TlsrPgm`) | Usually unlocked or BP-bit writable; factory flash can be backed up first | **Native / Primary target** — full protocol, HAL, dual-bank OTA, and toolchain already supported |
| **Telink `TLSR8251` / `TLSR8250`** *(B85 family)* | 32-bit TC32 @ 48 MHz | 512 KB / **32 KB** (`8251`) | **Yes** *(B85 radio)* | +10 dBm | ~1.2–1.5 µA | 1-wire **SWS** | Same as `TLSR8258` | **Compatible** with minor SRAM budget adjustments (`32 KB` SRAM on `8251`) |
| **Telink `TLSR8208`** *(low-cost)* | 32-bit T-MCU | 128–512 KB / 16–20 KB | **No** *(BLE 5.3 / 2.4G prop. only)* | +10 dBm | ~1.2 µA | 1-wire **SWS** | Same as Telink | **Incompatible** with 802.15.4 AP (BLE / proprietary 2.4G only) |
| **Nordic `nRF52811`** | ARM Cortex-M4 @ 64 MHz *(no FPU)* | **192 KB / 24 KB** | **Yes** *(native; `FREQUENCY=85` supports Ch 27 / 2485 MHz)* | **+4 dBm** | ~1.5 µA *(SysON + 24 KB + RTC)* | 2-wire **SWD** (J-Link / CMSIS-DAP) | `APPROTECT` usually enabled; **recoverable** via mass erase (`nrfjprog --recover`), factory MAC lives in read-only FICR | **High protocol reuse** — AP/Hub need zero changes; reuses `oepl_proto.h`, `oepl_g5.*`, and `oepl_tag.*` with a bare-metal nRF52 HAL (no SoftDevice) |
| **Nordic `nRF52810`** | ARM Cortex-M4 @ 64 MHz *(no FPU)* | 192 KB / 24 KB | **No** *(BLE / 2.4G prop. only)* | +4 dBm | ~1.5 µA | 2-wire **SWD** | Same as `nRF52811` | **Incompatible** — visually identical packages to `nRF52811`; always verify chip marking |
| **TI `CC2640` / `CC2640R2F` / `CC2640R2L`** | ARM Cortex-M3 @ 48 MHz + M0 RF core | **128 KB / 20 KB** *(+8 KB cache)* | **No** *(BLE & 2.4G GFSK only; 802.15.4 requires `CC2650`/`CC2652`)* | +5 dBm | ~1.1 µA *(Standby + RTC)* | **2-wire cJTAG** / JTAG *(needs XDS110 or cJTAG J-Link)* | `CCFG` JTAG lock; recoverable via Forced Mass Erase **unless `ERASE_CONF` is also disabled** (permanent brick) | **Incompatible** with 802.15.4 AP; heavy TI-RTOS/ROM-patch RF stack; only suitable for standalone BLE firmware |
| **TI `MSP430G2553` + `A7106`** *(legacy Hanshow)* | 16-bit MSP430 @ 16 MHz | **16 KB / 512 B** | **No** *(A7106 2.4G FSK only)* | ~0 dBm | <0.5 µA | Spy-Bi-Wire / BSL | Legacy factory firmware | **Incompatible** — too little flash/RAM and non-802.15.4 radio; useful only as donor EPD glass |
| **Budget BLE-only SoCs** (`PHY6222`, `DA14585`, `OM6621`, `CH571`) | Cortex-M0 / M4 / RISC-V | Varies | **No** *(BLE / prop. only)* | 0 to +10 dBm | ~1–2 µA | SWD / UART bootloader | Often OTP or locked | **Incompatible** with 802.15.4 AP (standalone BLE projects only) |

### Porting Notes for `nRF52811` vs `TLSR8258`
If adapting `nRF52811` tags (e.g., Hema 2.13" BWR tags) to join an `oepl-tlsr` network:
- **Zero AP / Hub protocol changes:** `NRF_RADIO` supports `MODE = Ieee802154_250Kbit` with hardware CRC-16, and `NRF_RADIO->FREQUENCY` covers `2400–2500 MHz` (`(ch - 10) * 5`, so channel `27` = `85` → `2485 MHz`).
- **Reusable C core:** [`shared/oepl_proto.h`](../../shared/oepl_proto.h), [`shared/oepl_g5.c`](../../shared/oepl_g5.c), and [`tag/src/oepl_tag.c`](../src/oepl_tag.c) are already decoupled behind `oepl_tag_hal_t` and compile cleanly under `arm-none-eabi-gcc`.
- **Bare-metal radio only:** Do **not** flash a Nordic SoftDevice BLE stack; driving `NRF_RADIO` directly keeps firmware ~30–50 KB inside the 192 KB internal flash.
- **Memory & TX power adjustments:** Shrink or union the 16 KB splash scratch buffer with the 4.1 KB `s_block_buf` to stay comfortably within 24 KB SRAM (a 2.13" plane is only 4,000 B), clamp `rf_set_tx_power()` to `+4 dBm`, and place multi-slot image caching / OTA in external SPI flash if populated (otherwise use a single compact internal staging slot).

---

## 2. BLOZI (保资) `BZ` Serial Number & Model Decoding

Commercial BLOZI `Endor` ESLs share identical plastic housings and back-label layouts (`MODEL: Endor`) across **TI `CC2640R2L`** and **Telink `TLSR8359`** hardware generations. You **cannot** distinguish the MCU from the enclosure or the `MODEL: Endor` string alone—the **21-character `BZ` serial number (`S/N`)** on the back label is the reliable external identifier.

### `BZ` Serial Number Structure

```text
BZ   454    2109    213    R   A   0046243
│     │      │       │     │   │      └─ 7-digit unit sequence number
│     │      │       │     │   └─ Minor revision code (A)
│     │      │       │     └─ Color code: R = Black/White/Red (3-color)
│     │      │       └─ Display size: 213 = 2.13", 420 = 4.2", 583 = 5.83", 750 = 7.5"
│     │      └─ Manufacture date (YYMM): e.g. 2012 = Dec 2020, 2109 = Sep 2021
│     └─ ★ 3-digit hardware platform / MCU code ★
└─ Brand prefix: BZ = BLOZI
```

### Hardware-Verified Platform Mapping

During the 2021 TI silicon shortage, BLOZI migrated the `Endor` lineup from TI `CC2640R2L` to Telink `TLSR8359F512ET32` between May and August 2021, changing the platform prefix from `BZ433` to `BZ45x`:

| `S/N` Prefix | Manufacture Date (`YYMM`) | Verified PCB Silkscreen & Revision Date | Verified MCU | `oepl-tlsr` Ready? |
| :--- | :--- | :--- | :--- | :---: |
| **`BZ433`** | `2012`, `2101`, `2103` | `BLOZI_ED0213 2019/12/18` | **TI `CC2640R2L`** | ❌ No |
| **`BZ451`** | `2111` | `Telink0213 2021-05-025` | **Telink `TLSR8359F512ET32`** | ✅ Yes |
| **`BZ454`** | `2109`, `2110` | `Telink0213 2021-05-025`, `Endor Telink0750 2021-0816` ([`endor0750`](./endor0750/README.md)) | **Telink `TLSR8359F512ET32`** | ✅ Yes |
| **`BZ455`** | `2109`, `2110` | `Telink0213 2021-05-025`, `Endor Telink0420 2021-07-22` ([`endor0420`](./endor0420/README.md)) | **Telink `TLSR8359F512ET32`** | ✅ Yes |

### Screening Rules & Pitfalls
1. **Select `BZ45x` (`BZ451` / `BZ454` / `BZ455`), reject `BZ433`:** Sellers frequently mix `BZ433` (`2103` `CC2640R2L`) and `BZ45x` (`2109`–`2111` `TLSR8359`) units in the same lot because the shells are identical. Always inspect the `S/N` of every unit or confirm the batch prefix.
2. **Date cutoff (`YYMM >= 2106`):** The `Telink0213` PCB was designed on `2021-05-25`, `Endor Telink0420` on `2021-07-22`, and `Endor Telink0750` on `2021-08-16`. Any `BZ` tag dated `2105` or earlier is almost certainly `CC2640R2L`.
3. **Newer `EDxxxx` model labels & numeric S/Ns (e.g. `MODEL: ED0213RG45W`, `S/N: 5424070103712`):**
   - `ED` = Endor series, `0213` = 2.13", `R` = BWR 3-color, `W` = white enclosure; FCC ID `2A7NT-ED0213` / Japan Giteki `211-200801` cover the unified 2.4 GHz Endor family (`ED0154`–`ED1020`) and factory screens still display BLOZI's 10-digit zero-padded BCD ESL ID (e.g., `0000011397`).
   - However, 2024+ numeric-S/N batches (`...240701...`) may have undergone cost-down BOM revisions (e.g., `TLSR8208` or non-Telink BLE SoCs). Always verify one open PCB marking before buying in bulk.

---

## 3. Hanshow (汉朔) Model Number Decoding

Hanshow's `Stellar` lineup spans multiple incompatible MCU generations. Identifying whether a tag is from the **`TLSR8359` (`3N@` / `E31`)** generation versus the legacy **`Stellar Classic` (`MSP430 + A7106` / `CC2640`)** generation prevents buying incompatible hardware.

### Modern `Stellar` Telink Generation (`TLSR8359` — `oepl-tlsr` Compatible)

Example models: `Stellar-S3TN@`, `Stellar-M3N@ (E31HA)`, `Stellar-XM3N@ (E31A)`, `Stellar-L3N@`, `Stellar-XL3N@ (E31PA)`.

```text
Stellar - XM   3   [T]   N   @   (E31 P A)
          │    │    │    │   │     │  │ └─ Option suffix: A = no reed switch
          │    │    │    │   │     │  └─ Variant/tier: H = compact/2.13", P = Pro/4.2"
          │    │    │    │   │     └─ Hardware platform: E31 = Telink TLSR8359 + FM11NC08
          │    │    │    │   └─ @ = RGB LED indicator populated
          │    │    │    └─ ★ N = NFC transceiver (FM11NC08) & Telink TLSR8359 generation ★
          │    │    └─ Optional panel/environmental variant (e.g., T on S3TN@ 1.54" 152×152)
          │    └─ Color count: 3 = 3-color BWR (Black/White/Red)
          └─ Screen size code
```

#### Common Size Codes (`Stellar` Series)

| Code | Display Size | Typical Resolution | Typical Controller | Known `oepl-tlsr` / Reference Model |
| :--- | :---: | :---: | :--- | :--- |
| **`S`** | 1.54" | 152 × 152 *(Holitech `HINK-E0154A07-A1`)* or 200 × 200 | `SSD1675`/`SSD1681` or `UC8151` | `Stellar-S3TN@` (`TLSR8359`, NFC + RGB LED) |
| **`M`** | 2.13" | 250 × 122 | `UC8253` (`UC8151D`-family, 7-byte LUT) | `Stellar-M3N@` (`E31HA`, [`m3na`](./m3na/README.md)) |
| **`XM`** | 2.66" | 296 × 152 | `SSD1680` | `Stellar-XM3N@` (`E31A`, [`xm3na`](./xm3na/README.md)) |
| **`L`** | 2.9" | 296 × 128 | `SSD1680` / `IL0373` family | `Stellar-L3N@` (`TLSR8359`) |
| **`XL`** | 4.2" | 400 × 300 | `UC8276` (`UC8176`-family, 7-byte LUT) | `Stellar-XL3N@` (`E31PA`, [`xl3na`](./xl3na/README.md)) |

#### Quick Visual & Hardware Checks for Telink `E31` Hanshow Tags
- **Model string:** Look for **`3N@`** (e.g., `S3TN@`, `M3N@`, `XM3N@`, `L3N@`, `XL3N@`) and platform code **`E31`** (NFC NDEF typically reads `"汉朔科技E31"`).
- **Barcode format:** 16-digit or 18-digit decimal barcode IDs (e.g., `095146231463444196`).
- **Battery bay test pads:** Exposed 2×4 gold test pad array (`SWS`, `RXD`, `TXD`, `NRST`, `GND`, `VCC`) accessible directly under the rear battery cover for solderless SWS dumping and flashing.

### Legacy `Stellar Classic` Generation (`MSP430` / `CC2640` — Avoid for `oepl-tlsr`)

Example models: `Stellar Classic-290-N`, `Stellar Classic-213-N`, `Stellar Classic-154-N`.

- **Naming difference:** Uses `Classic-<size>-N` (monochrome B/W) or `Classic-<size>-C` (color) instead of `3N@` / `E31`.
- **Unpaired screen signature:** Displays a 4-byte hyphenated hexadecimal ID + 2-digit status code (e.g., `5C-20-BE-99 96`).
- **Typical silicon:** TI **`MSP430G2553` + Amiccom `A7106`** (16 KB Flash / 512 B RAM, non-802.15.4 FSK radio) or early TI **`CC2640`**. Neither can run `oepl-tlsr` firmware or talk to an IEEE 802.15.4 AP; these units are only useful as bare e-paper panel donors.

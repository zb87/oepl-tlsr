# Hardware & Stock Firmware Reference: Hanshow Stellar-XM3N@ (E31A)

## 1. Executive Summary & Device Identification

This document provides a technical reverse engineering, flash dump verification, PCB hardware inspection, and custom firmware porting analysis of the 512 KB internal SPI flash dump and PCB photographs from a **Hanshow (汉朔科技) Stellar-XM3N@ (`E31A`) 2.66" 3-Color Electronic Shelf Label (ESL)**:

* **Firmware Image Path:** [`stock.bin`](./stock.bin)
* **Hardware Photos:**
  * [`pcb-front-closeup.jpg`](./pcb-front-closeup.jpg) — Close-up component-side PCB view (`HS_EL5102_6M_61_02 2034`, `TLSR8359F512ET32`, `FM11NC08I`, `TXD`/`RXD` vias, RGB LED, boost circuit, 24-pin FPC)
  * [`pcb-front-1.jpg`](./pcb-front-1.jpg), [`pcb-front-2.jpg`](./pcb-front-2.jpg) — Full PCB front views
  * [`pcb-back.jpg`](./pcb-back.jpg) — Battery compartment back cover showing exposed 2×4 test pads (`SWS`, `RXD`, `VCC`, `TXD`, `NRST`, `GND`) and NFC coil trace
  * [`two-variants.jpg`](./two-variants.jpg) — Side-by-side comparison of the two 2.66" `SSD1680` display variants (`YS4266JS064` / FPC `60105-00474` on top vs `DEPG0266RWS800F1HPH0` on bottom)
* **Dump File Size:** `524,288 bytes` (`0x080000` — Exact 512 KB internal SPI NOR flash capacity)
* **Target Hardware:** **Hanshow Stellar-XM3N@ (`E31A`)** (`tag/Makefile` target: `xm3na`, board macro: `BOARD_HANSHOW_E31A`, `DEV_NAME`: `TLSR-OEPL-XM3Na`; 2.66" BWR; model decoding: `XM` = 2.66", `3` = 3-color BWR, `N` = NFC / TLSR8359, `@` = RGB LED, `E31` = platform, `A` = no reed switch; PCB marking **`HS_EL5102_6M_61_02 2034`**)
* **Silicon Platform:** Telink **`TLSR8359F512ET32`** (QFN32, marking `TLSR8359 / F512ET32 / ZHN2023 / EEA055`; 32-bit TC32 RISC Core @ 16 MHz / 24 MHz, 64 KB SRAM, 512 KB Internal SPI NOR Flash, 2.4 GHz RF Transceiver)
* **NFC Subsystem:** Fudan Micro **`FM11NC08I`** (TSSOP-8, marking `FM11NC / 08I / 034N0G`; ISO/IEC 14443-A dual-interface NFC tag / bit-banged I2C interface, NDEF text `"汉朔科技E31"`)
* **Display Panel:** **2.66" $296 \times 152$ Black/White/Red (BWR)** E-Paper Display (`SSD1680` controller over bit-banged SPI driven by a relocatable flash overlay at `0x3D000` + `2R2` (`2.2 Ω`) current-sense resistor)
* **Hanshow Provisioning Identity (`0x0C200` / `0x7D000`):**
  * **4-Byte ESL RF ID:** `40 4A A5 54` (`0x54A54A40` LE / `54:A5:4A:40` BE; panel capability mask `0x54A54A40 & 0xC60FFFE0 == 0x44054A40`)
  * **ASCII Barcode Strings:** `210038061354118780` + `2100381354118780`
* **Telink Factory Calibration Sectors (`0x76000` / `0x77000`):** **Blank (`0xFF`)** — Stock Hanshow firmware uses `0x0C000`/`0x0C200`/`0x7D000` for device identity rather than Telink's standard `0x76000` MAC/calibration layout.
* **Firmware Architecture:** **Dual-stage OTA bootloader (`0x00000`–`0x09730`) + Main Hanshow Application (`0x0D000`–`0x23FF4`) + Relocatable EPD Driver Overlay (`0x3D000`–`0x3F630`)**.
* **Power Subsystem:** `2 × CR2450` (`3.0 V` parallel lithium coin cells) + `GPIO_PB0` ADC battery monitor.

```mermaid
graph TD
    subgraph Silicon ["Telink TLSR8359F512ET32 SoC (QFN32)"]
        CPU["32-bit TC32 RISC Core"]
        SRAM["64 KB Internal SRAM<br>(0x840000 - 0x850000)"]
        FLASH["512 KB Internal SPI NOR Flash<br>(Sector Size: 4 KB)"]
        RF["2.4 GHz RF Transceiver<br>(Hanshow Proprietary GFSK & BLE 5.0 Capable)"]
        SWS["SWS Single-Wire Debug / Flash<br>(GPIO_PA7 -> Battery-Bay SWS Pad)"]
    end

    subgraph Memory_Layout ["512 KB Internal Flash Layout (stock.bin)"]
        BOOT["Stage-1 Bootloader / OTA Copier (0x00000 - 0x09730, 38.7 KB)<br>Checks 0x7C000 OTA flag & 0x40016 magic, copies OTA or boots 0x0D000"]
        FACT["Factory ID / Provisioning Backup (0x0AFF0, 0x0C000, 0x0C100, 0x0C200)<br>RF ID: 40 4A A5 54 | CRC16-XMODEM: 0x3284 | SN: 210038061354118780"]
        APP["Stage-2 Hanshow Application (0x0D000 - 0x23FF4, 94.2 KB)<br>Zero-padded fixed 192 KB slot through 0x3CFFF"]
        EPD_OVL["Relocatable EPD Driver Overlay (0x3D000 - 0x3DD12) + Descriptor (0x3F000 - 0x3F630)<br>SSD1680 296x152 BWR VTable (0x3F5E0) | Panel ID Mask 0x44054A40"]
        NV["Runtime Config & Working Identity (0x7B000, 0x7D000 - 0x7D76B)<br>0x7D000 CRC 0x70B6 | 0x7D100 CRC 0xAE88 | 0x7D700 CRC 0x3073"]
        TELINK_BLANK["Telink MAC & Trim Sectors (0x76000, 0x77000)<br>BLANK (All 0xFF) - Provision before flashing BLE SDK!"]
    end

    subgraph Peripherals ["HS_EL5102_6M_61_02 PCB Subsystems"]
        EPD["2.66'' 296x152 BWR EPD (SSD1680)<br>Bit-Bang SPI: PB4(CS), PB5(CLK), PB6(SDA)<br>Ctrl: PD4(RST), PD7(DC), PA1(BUSY), PC5(PWR_EN) | 2R2 RESE"]
        NFC["FM11NC08I NFC Tag (TSSOP-8)<br>Bit-Bang I2C: PC0(SDA), PC1(SCL)<br>Ctrl: PC6(CS/PWR), PC4(IRQ Wakeup) | NDEF: '汉朔科技E31'"]
        LED_BAT["RGB LED (Active LOW: PD2, PD3, PA7)<br>Battery ADC: PB0 | UART/Debug Pads: TXD, RXD, PB1, PA0"]
    end

    Silicon --> Memory_Layout
    Memory_Layout --> Peripherals
```

---

## 2. Dump Integrity Verification, Binary Headers & Memory Map

### 2.1 File Hashes & Binary Metrics

| Metric | Value | Notes |
| :--- | :--- | :--- |
| **Dump File Size** | `524,288` bytes (`0x080000`) | Exact 512 KB internal SPI flash capacity |
| **MD5 Hash (Full 512 KB Dump)** | `724356b462e2597eb7fad4951121b1a6` | Verified dump |
| **SHA256 Hash (Full 512 KB Dump)** | `cceb648b25cd66011549d4792626ed40754744c6fcbdc4cd5b5995be88f490a9` | Verified dump |
| **Stage-1 `_bin_size_` (`0x00018`)** | `0x00009730` (`38,704` bytes) | Bootloader/OTA copier (`0x00100`–`0x08200` heavily zero-padded; main code at `0x08200`–`0x09400`) |
| **Stage-2 Core Span (`0x0D000`)** | `0x0D000` – `0x23FF4` (`94,196` bytes) | Followed by fixed `0x00` padding up to `0x3CCFF` (`cstartup` copies `0x3A800`–`0x3C000` zeros) |
| **Stage-2 EPD Overlay (`0x3D000`)** | `0x3D000` – `0x3DD12` (`3,347` bytes) + `0x3F000`–`0x3F62F` (`1,584` B) | Standalone compiled EPD driver module + 20-function vtable (`0x3F5E0`) |
| **Total Non-`0xFF` Bytes (512 KB)** | `247,298` bytes | `47.17%` of flash non-erased (including `0x00` slot padding between `0x24000` and `0x3CCFF`) |

---

### 2.2 Stage-1 & Stage-2 Vector Headers

#### Stage-1 Bootloader Header (`0x00000` – `0x00020`)

```text
Offset    Raw Bytes (Hex)              Decoded Field Description
-----------------------------------------------------------------------------------------
0x00000   28 80 00 00                  tj __reset (TC32 branch to Stage-1 cstartup)
0x00004   00 00 00 00                  Reserved / Version
0x00008   4B 4E 4C 54                  Signature: 'TLNK' (0x544C4E4B in Little-Endian)
0x0000C   00 0B 88 00                  _icload_size_div_16_: 0x00880B00
0x00010   BE 80 00 00                  tj __irq
0x00014   00 00 00 00                  Reserved
0x00018   30 97 00 00                  _bin_size_: 0x00009730 (38,704 bytes)
```

Stage 1 (`0x081FC`–`0x0831A`) reads `0x7C000` (19 B) and `0x0C100` (12 B, `0x40` byte), checks the OTA magic `0x12345678` at `0x40016` and OTA header word `0x66886688` at `0x7C002..0x7C005` (`0x3344`/`0x1122`/`0x9977` state flags), copies OTA images if pending, and otherwise loads Stage 2 from **`0x0D000`** (`0xD0 << 8`, copying `([0x0D01A] + 0xFF) & ~0xFF` = `0x6000` bytes / 24 KB via `0x081BC` to SRAM `0x840000`) before resetting into Stage 2 (`0x800602 = 0x88`).

#### Stage-2 Application Header (`0x0D000` – `0x0D020`)

```text
Offset    Raw Bytes (Hex)              Decoded Field Description
-----------------------------------------------------------------------------------------
0x0D000   28 80 00 00                  tj __reset (TC32 branch to Stage-2 cstartup at 0x0D054)
0x0D004   00 00 00 00                  Reserved
0x0D008   4B 4E 4C 54                  Signature: 'TLNK'
0x0D00C   00 06 88 00                  _icload_size_div_16_: 0x00880600 (RAM icload: 0x6000 = 24 KB)
0x0D010   26 81                        tj __irq (at SRAM 0x0010)
0x0D012   F4 6F 01 00                  Stage-2 core span: 0x00016FF4 (0x0D000..0x23FF4)
0x0D016   00 D0 00 00                  App Flash Base: 0x0000D000
0x0D01A   00 60 00 00                  Stage-1 Copy Size: 0x00006000 (24 KB loaded by 0x081BC)
```

---

### 2.3 Disassembled Stage-2 SRAM & Linker Layout (`cstartup` @ `0x0D054` – `0x0D198`)

Tracing `0x0D054`–`0x0D198` maps out the exact 64 KB `TLSR8359` SRAM usage (`0x840000` – `0x850000`):

| Memory Section | Flash LMA | SRAM VMA | Size | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **`.ram_code`** | `0x0D000` – `0x13000` | `0x840000` – `0x846000` | `24,576` B (`24 KB`) | Startup, IRQ, MSPI flash routines, GPIO SDK helpers, RF modem/baseband init |
| **`.retention_data` / `.data`** | `0x13000` – `0x144AC` | `0x846000` – `0x8474AC` | `5,292` B | Initialized globals (`0x846938` ESL cfg struct, `0x84707C` timers, `0x8470C4` RF cfg) |
| **EPD State Struct** | `0x3CC00` – `0x3CC1C` | `0x847C00` – `0x847C1C` | `28` B | Runtime EPD descriptor (dimensions, temperature byte `+18`, flags `+17`) |
| **Zeroed Scratch / BSS A** | — (zeroed at `0x0D076`) | `0x848000` – `0x848100` | `256` B | Zero-initialized low buffer |
| **Small `.data` Block B** | `0x23FA8` – `0x23FF4` | `0x848C00` – `0x848C4C` | `76` B | Contains `adc_vref` scalar & NFC NDEF `"汉朔科技E31"` template |
| **`.bss` (Zeroed)** | — (zeroed at `0x0D066`) | `0x848C50` – `0x849320` | `1,744` B | ADC sample buffer (`0x8492AC`), RF state, stack guards |
| **Framebuffer (`e800`)** | `0x3A800` – `0x3C000` | `0x84E800` – `0x850000` | `6,144` B (`6.0 KB`) | 1-plane BWR display framebuffer (`296 × 152 / 8 = 5,624 B`), zeroed from flash padding |
| **IRQ Stack (`sp_irq`)** | — | Down from `0x848DD0` | — | Dedicated interrupt stack (`0x0D058`) |
| **Supervisor Stack (`sp_svc`)** | — | Down from `0x84E800` | `~21.5 KB` headroom | Main thread stack (`0x0D060`, grows down below framebuffer) |

---

## 3. 512 KB Internal Flash Partition Table

Scanning the entire `524,288`-byte dump (`stock.bin`) reveals a structured multi-sector layout:

| Flash Address Range | Size | Allocation / Partition Description | Status in Dump |
| :--- | :--- | :--- | :--- |
| `0x00000` – `0x09730` | `38,704` B | **Stage-1 Bootloader / OTA Copier** (`0x00100`–`0x08200` `0x00`-padded; code at `0x08000`–`0x09730`) | Active |
| `0x09730` – `0x0AFF0` | ~6.2 KB | Unused / Erased Gap | Blank (`0xFF`) |
| `0x0AFF0` – `0x0AFFB` | `12` B | **Device Header Tag** (`40 4a b5 54 ff ff ff ff 25 00 00 00`) | Populated |
| `0x0C000` – `0x0C100` | `257` B | **Hanshow Provisioning & Trim Data Block** (includes `40 4A A5 54` ID at `0x0C01C`) | Populated |
| `0x0C100` | `1` B | **Boot Status Byte** (`0x40`, read by Stage 1 at `0x0823C`) | Populated |
| `0x0C200` – `0x0C23D` | `62` B | **Primary Factory Identity & Hardware Capability Record** (CRC16-XMODEM `0x3284`) | Populated |
| `0x0D000` – `0x23FF4` | `94,196` B | **Stage-2 Hanshow Application** (`.ram_code`, `.text`, `.rodata`, `.data`) | Active |
| `0x24000` – `0x3CCFF` | `101,632` B | **Fixed Zero-Padded Slot** (ensures EPD overlay stays at fixed `0x3D000` / `0x3F000`) | `0x00`-filled |
| `0x3D000` – `0x3DD12` | `3,347` B | **Relocatable `SSD1680` EPD Driver Overlay** (`tc32` code called via `0x3F5E0` vtable) | Active |
| `0x3F000` – `0x3F62F` | `1,584` B | **EPD Panel Descriptor (`296×152`), Sequence Tables (`0x3F400`), & VTable (`0x3F5E0`)** | Active |
| `0x40000` – `0x75FFF` | ~216 KB | **Stage-2 OTA Staging Bank** (Stage 1 checks `0x40016 == 0x12345678`; `0x70000..0x705AE` has sparse leftover data) | Mostly `0xFF` |
| `0x76000` – `0x76FFF` | `4 KB` | **Telink Factory MAC & Calibration Sector** | **Blank (`0xFF`)** |
| `0x77000` – `0x77FFF` | `4 KB` | **Telink XTAL Cap Trim Sector** | **Blank (`0xFF`)** |
| `0x7B000` – `0x7B07D` | `126` B | **Extended Device / Display Metadata** (`25 01 ... e0 72 84 00`) | Populated |
| `0x7C000` – `0x7CFFF` | `4 KB` | **Stage-1 OTA State Sector** (`0x66886688` + flags, read at `0x0822E`) | Blank (`0xFF`) |
| `0x7D000` – `0x7D76A` | `1.85 KB` | **Working Identity & State Mirrors** (`0x7D000`, `0x7D100`, `0x7D200`, `0x7D300`, `0x7D500`–`0x7D700`) | Populated |
| `0x7F000` | `1` B | **Single-Byte Flag** (`0x4F`) | Populated |

---

## 4. Hanshow Provisioning Sectors, CRC-16 Verification & MAC Warning

Unlike stock Telink BLE SDK firmwares (and unlike BLOZI Endor devices), **Hanshow Stellar-XM3N@ (`E31A`) leaves `0x76000` and `0x77000` completely blank (`0xFF`)**. Instead, device identity and hardware configuration are stored in CRC-16/XMODEM-protected Hanshow sectors (`0x0C200` and `0x7D000`–`0x7D700`):

### 4.1 Boot-Time Identity Loading (`0x189D0` & `0x184F4`)

1. Stage 2 calls `0x186C4` to read **`62` bytes (`0x3E`) from `0x7D000`** into RAM `0x846938`, computing CRC-16/XMODEM (`poly = 0x1021`, `init = 0x0000` via lookup table at `0x23948` / helper `0x2246C`) over bytes `[2..61]` and comparing against little-endian `[0..1]`.
2. If `0x7D000` fails CRC validation, `0x184F4` falls back to **`0x0C200` (`62` bytes)** and restores it to `0x7D000` (`0x18758`). If both fail, `0x18A0A` halts after `"get rf id error!!!\r\n"`.

### 4.2 Exact Decoded Provisioning Records (Verified with CRC-16/XMODEM)

| Flash Sector | Length | Stored LE CRC `[0..1]` | Computed CRC `[2..N-1]` | Decoded Payload & Notable Fields |
| :--- | :---: | :---: | :---: | :--- |
| **`0x0C200`** (Factory Backup) | `62` B | `0x3284` (`84 32`) | **`0x3284`** (Match) | `+0x16..0x19`: RF ID `40 4A A5 54`<br>`+0x1C..0x3D`: `"210038061354118780"` + `"2100381354118780"` |
| **`0x7D000`** (Working Copy) | `62` B | `0x70B6` (`b6 70`) | **`0x70B6`** (Match) | Identical RF ID `40 4A A5 54` & barcode strings; updated counters/RSSI/timestamps (`+7`, `+8`, `+18..+21`) |
| **`0x7D100`** (RF / Sync Config) | `37` B | `0xAE88` (`88 ae`) | **`0xAE88`** (Match) | `02 00 05 ff 01 1e 03 03 10 04 b4 00 04 00 ... 06 c1 9c 9d ...` |
| **`0x7D500`** (NFC Status) | `2` B | — | — | `01 01` |
| **`0x7D600`** (Marker) | `4` B | — | — | `AA 55 AA 55` |
| **`0x7D700`** (Session State) | `107` B | `0x3073` (`73 30`) | **`0x3073`** (Match) | `00 00 00 00 00 05 00 10 b4 00 ...` (zeroed runtime slots) |

> [!CAUTION]
> **Do NOT Run Legacy `0x01F000` MAC Migration Blindly!**
> Legacy migration scripts designed for Hanshow single-stage tags (such as [`Hanshow Stellar-M3N@ (E31HA)`](../m3na/README.md)) assume MAC/identity resides at `0x01F000`. **On `stock.bin` (`xm3na`), `0x01F000` is executable Stage-2 application code (`2a ec 10 a3 ff 97 ...`), NOT a MAC address!**
> * Its genuine 4-byte Hanshow RF ID (`40 4A A5 54` $\rightarrow$ `54:A5:4A:40`) is located at **`0x0C01C`** / **`0x0C216`** / **`0x7D016`**.
> * Furthermore, **`0x76000` and `0x77000` are blank (`0xFF`)**, so you **must** write a valid 6-byte MAC to `0x76000` (plus crystal trim byte such as `0x60` at `0x77000` if needed) when migrating to custom Telink SDK firmware (`oepl-tlsr`), otherwise the Telink SDK will fall back or fail MAC initialization.

---

## 5. PCB Hardware Inspection & Verified GPIO Matrix

### 5.1 PCB Component Inventory

Inspection of [`pcb-front-closeup.jpg`](./pcb-front-closeup.jpg), [`pcb-front-1.jpg`](./pcb-front-1.jpg), [`pcb-front-2.jpg`](./pcb-front-2.jpg), and [`pcb-back.jpg`](./pcb-back.jpg):

| Designator / Region | Visible Part / Marking | Package | Role |
| :--- | :--- | :--- | :--- |
| **PCB Silkscreen** | `HS_EL5102_6M_61_02 2034` | White-masked green FR-4 | Hanshow Stellar 2.66" mainboard (`2020 wk 34` date code) |
| **SoC** | **`TLSR8359`** / `F512ET32` / `ZHN2023` / `EEA055` | QFN32 | Telink 2.4 GHz SoC (`512 KB` internal flash, `64 KB` SRAM) |
| **Crystal** | Unmarked silver SMD crystal (`24.000 MHz`) | 4-pad SMD | High-speed RF/CPU reference oscillator |
| **RF Antenna** | PCB meandering trace antenna (top right) | PCB Trace | Integrated 2.4 GHz monopole with pi matching network |
| **NFC IC** | **`FM11NC`** / **`08I`** / `034N0G` | TSSOP-8 | Fudan Micro ISO14443-A dual-interface NFC tag wired to PCB perimeter coil loop |
| **Display Connector** | 24-pin top/bottom contact ZIF FPC socket (left edge) | 0.5 mm FPC | Drives 2.66" $296 \times 152$ BWR panel |
| **EPD Boost Converter** | Shielded SMD inductor + 3× Schottky diodes + SOT-23 switch MOSFET + `2R2` (`2.2 Ω`) `RESE` resistor + bulk MLCCs | Discrete | Generates `VGH`/`VGL`/`VSH`/`VSL` high voltages for `SSD1680` |
| **Status LED** | 4-pin common-anode RGB LED (top-right) | PLCC-4 SMD | Driven Active LOW by `PD2`, `PD3`, `PA7` |
| **Test Pads (Front)** | Gold circular vias labeled **`TXD`** and **`RXD`** | Exposed vias | UART/debug test points |
| **Test Pads (Back)** | 2×4 rectangular pad window inside battery bay ([`pcb-back.jpg`](./pcb-back.jpg)) | Exposed test pads | Silkscreened **`SWS`**, **`RXD`**, **`VCC`**, **`TXD`**, **`NRST`**, **`GND`** (plus external **`FPC-7...`** corner pads) |
| **Power Supply** | `2 × CR2450` (parallel battery compartment) | Spring contacts | `3.0 V` lithium coin cell rail |

### 5.2 Complete Firmware-Verified GPIO Pin Matrix

Cross-referencing the Stage-2 application, the `0x3D000` EPD overlay (`epd_3d.bin`), and [`../../src/board_config.h`](../../src/board_config.h) confirms these exact pin mappings (matching the `HS_EL5102` family pinout):

| Subsystem | Function | Telink GPIO | Direction / Configuration | Exact Firmware Evidence |
| :--- | :--- | :--- | :--- | :--- |
| **EPD (`SSD1680`)** | **`EPD_CS`** | **`GPIO_PB4`** | Output, Active LOW | `0x3D3CC` (`0x110`, `PB_OEN` bit 4), `0x3D8F8`/`0x3D920` |
| **EPD (`SSD1680`)** | **`EPD_CLK`** | **`GPIO_PB5`** | Output (Bit-banged SPI SCK) | `0x3D3CC` (`0x120`, `PB_OEN` bit 5), `0x3D7D8` (`0x90 << 1`) |
| **EPD (`SSD1680`)** | **`EPD_MOSI` / `SDA`** | **`GPIO_PB6`** | Output / Bi-dir Input (3-wire read `0x1B`) | `0x3D3CC` (`0x140`, `PB_OEN` bit 6), `0x3D838` (reads temp via `PB6`) |
| **EPD (`SSD1680`)** | **`EPD_RST`** | **`GPIO_PD4`** | Output, Active LOW pulse | `0x3D3A0` (`PD_OUT` bit `0x10`, `200`-tick low/high pulse) |
| **EPD (`SSD1680`)** | **`EPD_DC`** | **`GPIO_PD7`** | Output (`0` = Cmd, `1` = Data) | `0x3D3CC` (`0x380`, `PD_OEN` bit 7), `0x3D8F8`/`0x3D920` |
| **EPD (`SSD1680`)** | **`EPD_BUSY`** | **`GPIO_PA1`** | Input, **Active HIGH (`1` = busy)** | `0x3D3CC` (`PA_FUNC` bit 1), `0x3D948` (`gpio_read(0x002)`) |
| **EPD Power Gate** | **`EPD_PWR_EN`** | **`GPIO_PB7` / `GPIO_PC5`** | Output, active LOW (`PB7` on `E31A`) / config-gated (`PC5`) | Hardware bring-up & overlay `vt[0]/vt[14]` (`0x3D32C`/`0x3D35C`) confirmed **`GPIO_PB7` (active LOW)** is the actual EPD power gate on `BOARD_HANSHOW_E31A` (`xm3na`; see [`../../src/board_config.h`](../../src/board_config.h)); `0x1A0B4` also toggles `PC5` when `0x846938[24]` bit 4 is set |
| **EPD / Reed Shared** | **`EPD_BS` / `REED_SW`** | **`GPIO_PB7`** | Output in `0x3D32C` / Input `10k` PU at `0x1FD08` | `0x3D32C` & `0x1FD08` (`0xC0 << 1 = 0x180`; physical reed omitted on `E31A`) |
| **NFC (`FM11NC08I`)** | **`NFC_SDA`** | **`GPIO_PC0`** | Bit-Bang Open-Drain + `10k` PU | `0x1BF4C`–`0x1C1F8` (`PC_OEN` bit 0, `0x0201`), `0x1C2B4` |
| **NFC (`FM11NC08I`)** | **`NFC_SCL`** | **`GPIO_PC1`** | Bit-Bang Output + `10k` PU | `0x1BF4C`–`0x1C1F8` (`PC_OEN` bit 1), `0x1C2B4` |
| **NFC (`FM11NC08I`)** | **`NFC_IRQ`** | **`GPIO_PC4`** | Input + Deep-Sleep Pad Wakeup | `0x1C230` (`0x84 << 2 = 0x210`), `cpu_set_gpio_wakeup` (`0x1C288`) |
| **NFC (`FM11NC08I`)** | **`NFC_CS` / Power** | **`GPIO_PC6`** | Output, driven LOW (`0`) | `0x1C2B4` (`PC_OEN` &= `~0x40`, `PC_OUT` &= `~0x40`) |
| **Status RGB LED** | **`LED_R` / `G` / `B`** | **`PD2` / `PD3` / `PA7`** | Output, **Active LOW (`0`)** | `0x1E6FC`–`0x1E780` (`PD2`=`0x304`, `PD3`=`0x308`, `PA7`=`0x080`, init `OUT=1`) |
| **Power Monitoring** | **`VBAT_ADC`** | **`GPIO_PB0`** | Analog Input (`adc_pin_tab` @ `0x23B48`) | `0x22670` $\rightarrow$ `0x22568(0x0101)` (`GPIO_PB0`) |
| **Debug / Flash** | **`SWS` / UART** | **`PA7` (`SWS`), `PB1`, `PA0`** | SWS (`PA7`, shared w/ LED_B) & `TXD`/`RXD` | `0x1FB38` clears `PB1` (`0x102`) low; `printf` (`0x22780`) stubbed out in release |

---

## 6. Peripheral Subsystems Reverse Engineering

### 6.1 Relocatable `SSD1680` EPD Driver Overlay (`0x3D000` – `0x3F630`)

A notable architectural feature of this Hanshow firmware is that **the entire EPD controller driver is isolated into a standalone flash overlay** at `0x3D000`–`0x3F630`:
* **Hardware Match Check (`0x2124C`):** At refresh time, Stage 2 masks the provisioned 32-bit board word from `0x7D000[22..25]` (`0x54A54A40`) with `0xC60FFFE0` and verifies that it matches `0x3F005..0x3F008` (`0x44054A40`). On mismatch, it aborts with error `28` (`0x21282`).
* **Panel Geometry Descriptor (`0x3F000`, decoded at `0x21160`):**
  * `0x3F009..0x3F00A`: **`0x0128` (`296`)** $\rightarrow$ EPD Height / Long axis
  * `0x3F00B..0x3F00C`: **`0x0098` (`152`)** $\rightarrow$ EPD Width / Short axis
  * `0x3F00D..0x3F00E`: **`0x0104` (`260`)** $\rightarrow$ Panel ID stored at `0x847C00[0..1]`
  * `0x3F00F`: **`0x7D` (`125`)** $\rightarrow$ Panel parameter stored at `0x847C00[16]`
* **Sequence Tables (`0x3F400`–`0x3F5DF`) & VTable (`0x3F5E0`–`0x3F62F`):**
  * `0x3F400`: `[0, 1, 2, 3, 4, 5, 6, 0xFF]` (Power on, GPIO init, HW reset `PD4`, SWRESET `0x12`, wait BUSY `PA1`, initialize `SSD1680` & read on-chip temperature via 3-wire SPI `0x1B` on `PB6`)
  * `0x3F450` / `0x3F478`: `[7, 8, 0xFF]` & `[9, 10, 0xFF]` (Set RAM counters `0x4E = 0x01`, `0x4F = 0x0127` [`295`], stream `5,624` bytes from `0x84E800` to `0x24` [B/W] and `0x26` [Red])
  * `0x3F4A0`: `[11, 5, 12, 13, 16, 14, 15, 0xFF]` (Display Update Control `0x22 -> 0xC7` + Master Activation `0x20`, wait `100 ms` + `PA1` BUSY, Deep Sleep `0x10 -> 0x01`, float EPD GPIOs for sleep).

#### 6.1.1 Two Display Panel Variants (`DEPG0266RWS800F1HPH0` vs `YS4266JS064`) & Noise Fix

Two 2.66" 296×152 BWR display variants exist on the `HS_EL5102_6M_61_02` PCB (shown side-by-side in [`two-variants.jpg`](./two-variants.jpg)). Both use the **same Solomon Systech `SSD1680` controller**, GPIO pinout, `PA1` Active-HIGH `BUSY`, and `PB7` Active-LOW power gate, but differ in factory OTP programming:

| Property | Variant 1 — Majority (bottom in [`two-variants.jpg`](./two-variants.jpg)) | Variant 2 — Top in [`two-variants.jpg`](./two-variants.jpg) |
| :--- | :--- | :--- |
| **Panel Marking / Visuals** | `DEPG0266RWS800F1HPH0` (DKE) | `YS4266JS064` (`SPPOTM1`), FPC silkscreen `60105-00474`, circular `+` glass fiducials, black CoG overcoat |
| **Stock Overlay Panel ID (`0x3F005` / `0x3F001`)** | `0x44054A40` / `0x41` (`stock.bin`) | `0x44054A80` / `0x43` (`variant2_partial_dump.bin`) |
| **Controller / Bus / Polarity** | `SSD1680`, `PA1` Active-HIGH `BUSY`, `PB7` Active-LOW `PWR_EN` | `SSD1680`, `PA1` Active-HIGH `BUSY`, `PB7` Active-LOW `PWR_EN` |
| **OTP Defaults (`0x01`, `0x44`, `0x45`)** | Programmed in OTP (`X = 0x01..0x13`, `Y = 0x0127..0x0000`) | **`0x01` & `0x44` not programmed in OTP** (`0x44` remains at POR `0x00..0x15`, 22 B/row) |
| **Stock Overlay `vt[6]` (`0x3D9A0`)** | Omits `0x01`, `0x11`, `0x44`, `0x45`; relies on OTP | Explicitly sends `0x01` (`0x27, 0x01, 0x00` — MUX = 296), `0x11` (`0x01`), `0x44` (`0x01, 0x13` — 19 B/row), `0x45` (`0x27, 0x01, 0x00, 0x00`), and `0x18` (`0x80`) |

* **Why Variant 2 rendered random noise:** Previously, [`epd_ssd1680.c`](../../src/epd/epd_ssd1680.c) only wrote `0x11` and `0x45` and omitted `0x01` and `0x44`. On `YS4266JS064`, leaving `0x44` at its `SSD1680` power-on default (`0x00..0x15` = 22 bytes/row = 176 px instead of 19 bytes/row = 152 px) caused 5,624-byte (`296 × 19`) frame writes to shear every row by 24 pixels and leave the tail of RAM filled with uninitialized power-on SRAM noise.
* **Unified fix:** [`epd_ssd1680.c`](../../src/epd/epd_ssd1680.c) now explicitly writes `0x01` (`0x27, 0x01, 0x00`), `0x11` (`0x03`), `0x44` (`0x01, 0x13`), and `0x45` (`0x00, 0x00, 0x27, 0x01`) after OTP load (`0x22 0xB1` + `0x20`), so a single `xm3na` firmware build drives both variants cleanly with identical orientation.
* **Live hardware tuning summary (`266-debug`, `op 0x10`/`0x11`, `temp = 23–24 °C`):** OTP readout returned `st=0x01, vcom=0x46` (`-1.75 V`); preserving factory OTP `0x3F/0x03/0x04/0x2C` (instead of overwriting `0x2C=0x36`, a `0.40 V` bias error) eliminated `B→B` halos. Measured `FR[0..7]` = `15 / 25 / 50 / 75 / 100 / 125 / 150 / 175 Hz`. Tuned `153 B` LUTs achieve OTP **`18.65 s`**, `Fast BWR` **`11.54 s`** (`RG=140.6`), `Fast B&W` **`2.95 s @ 75 Hz`**, `Partial B&W` **`1.87 s`** (`0x3C=0xC0` Hi-Z border), and **Single-Pass** `0xCF` `SelG5-BWR` **`11.54 s`** / `SelG5-BW` **`2.95 s`** / `SelG5-BW-Fast` **`2.12 s`** (see [`../../docs/epd-lut-tuning.md`](../../docs/epd-lut-tuning.md)).

### 6.2 `FM11NC08I` Dual-Interface NFC Tag (`0x1BF4C` – `0x1C850`)

Unlike BLOZI (`200 kHz` HW I2C), Hanshow drives `FM11NC08I` via **software bit-banged I2C** on `GPIO_PC0` (`SDA`) and `GPIO_PC1` (`SCL`) while gating `GPIO_PC6` (`NFC_CS`) LOW (`0x1C2B4`) and monitoring `GPIO_PC4` (`NFC_IRQ`) as a deep-sleep wake source (`0x1C230`–`0x1C288`):
* Accesses `FM11NC08I` I2C register addresses `0x03B5`, `0xFFF3`, `0xFFF4`, `0xFFF7`, `0xFFFA`–`0xFFFC` (`0x1B934`, `0x1C784`) for NFC field detection and contactless FIFO state machine (`0x1B924`).
* Default NDEF text template stored in flash at `0x23FAE`: language `"zh"`, UTF-8 payload **`"汉朔科技E31"`** (Hanshow Technology E31).

### 6.3 ADC Battery Monitor (`0x18B1C` & `0x22670`)

`0x18B1C` calls `0x22670` which initializes **`GPIO_PB0` (`0x0101`)** as the ADC input (`0x22568`, verified against `adc_pin_tab` at `0x23B48`), samples 32 readings into `0x8492CC`, median-sorts 16 values (`0x226CC`), converts to millivolts (`"adc %dmV\r\n"` at `0x231A8`), and discretizes battery health into 4-bit levels (`0`–`15`, stored at `0x8468B8`) across thresholds `0x0CE3` (`3299 mV`) down to `0x076B` (`1899 mV`).

---

## 7. Proprietary 2.4 GHz RF Protocol & Power Management

* **Transceiver Config (`0x0FF00` – `0x10190`):** Uses Telink Proprietary RF modes (`0x800404`, `0x800405`, sync/access code `0x800408`, TX power LUT `0x23F98` `[5, 9, 13, 17, 22, 26, 30, 35, 40, 45, 50, 55, 60, 65, 70, 76]`), channel-hopping table `0x23F78` (`0x23F78`..`0x23F97`), and bit-level CRC-16 (`0x1001` = `0x1021` at `0x10030`) framing over 2.4 GHz GFSK.
* **Wakeup & Sleep (`0x1FD56` – `0x200EC`, `0x1FB8C`–`0x1FCA4`):** Uses hardware feature bits in `0x846938[22..24]` (loaded from `0x7D000`) to enable `PC5` EPD power gating, `PC4` NFC IRQ wakeup (`0x1C230`), `PB7` input pull-up (`0x1FD08`), and deep-sleep retention (`0x2158C`–`0x21A88`). Note that `PA7` is muxed between **Active-LOW Blue LED** and **`SWS` debug** (`0x1E752`).

---

## 8. Custom Firmware Porting (`oepl-tlsr` / `BOARD_HANSHOW_E31A`)

### 8.1 Porting Considerations for Hanshow Stellar-XM3N@ (`E31A`) (`HS_EL5102_6M_61_02`)

1. **Pre-Flash MAC & Crystal Calibration Required:** Because **`0x76000` and `0x77000` are blank (`0xFF`)** in this dump, you must write a 6-byte MAC at **`0x76000`** (for example, derived from the tag's `40 4A A5 54` RF ID or a Telink `A4:C1:38:xx:xx:xx` address) before or alongside flashing `oepl-tlsr` (`xm3na`).
2. **Display Selection & Power Gate:** [`../../src/board_config.h`](../../src/board_config.h) configures `BOARD_HANSHOW_E31A` (`xm3na`) for a **$296 \times 152$ (`2.66"`) BWR `SSD1680`** panel (`PA1` BUSY active HIGH, **`PB7` active-LOW EPD power gate** verified via overlay `vt[0]/vt[14]` at `0x3D32C`/`0x3D35C` and hardware testing, `PD4` RST, `PD7` DC, `PB4` CS, `PB5` CLK, `PB6` MOSI). [`../../src/epd/epd_ssd1680.c`](../../src/epd/epd_ssd1680.c) explicitly writes `0x01`/`0x44`/`0x45` after OTP load so both `DEPG0266RWS800F1HPH0` and `YS4266JS064` panel variants work with the same `xm3na` target.
3. **`SWS` / `LED_B` Conflict (`GPIO_PA7`):** Avoid driving `GPIO_PA7` permanently LOW early in `main()`, as keeping `PA7` pushed LOW can interfere with SWire recovery without a clean reset pulse (`NRST` or power cycle).

### 8.2 Verified Board Definition (`BOARD_HANSHOW_E31A` — see [`../../src/board_config.h`](../../src/board_config.h))

```c
/**********************************************************************
 * Board Configuration: Hanshow Stellar-XM3N@ (E31A) (HS_EL5102_6M_61_02)
 * Silicon Platform:    Telink TLSR8359F512ET32 (QFN32, 512 KB Flash)
 * Display Panel:       2.66" 296x152 BWR (SSD1680)
 **********************************************************************/
#ifndef BOARD_HANSHOW_E31A_H_
#define BOARD_HANSHOW_E31A_H_

#include "drivers/8258/gpio_8258.h"

// --------------------------------------------------------------------
// 2.66" SSD1680 E-Paper Display (Bit-Banged SPI Interface)
// --------------------------------------------------------------------
#define EPD_CS_PIN              GPIO_PB4
#define EPD_SCLK_PIN            GPIO_PB5
#define EPD_MOSI_PIN            GPIO_PB6
#define EPD_DC_PIN              GPIO_PD7
#define EPD_RESET_PIN           GPIO_PD4
#define EPD_BUSY_PIN            GPIO_PA1    // Active HIGH (1 = busy)
#define EPD_PWR_EN_PIN          GPIO_PB7    // Active LOW power gate (verified on E31A)

// --------------------------------------------------------------------
// NFC Dual-Interface Tag (Fudan Micro FM11NC08I, Bit-Bang I2C)
// --------------------------------------------------------------------
#define NFC_SDA_PIN             GPIO_PC0
#define NFC_SCL_PIN             GPIO_PC1
#define NFC_IRQ_PIN             GPIO_PC4    // Deep-sleep wakeup pad
#define NFC_CS_PIN              GPIO_PC6    // Driven LOW by stock firmware

// --------------------------------------------------------------------
// Common-Anode RGB Status LED (Active LOW)
// --------------------------------------------------------------------
#define LED_R_PIN               GPIO_PD2    // Active LOW
#define LED_G_PIN               GPIO_PD3    // Active LOW
#define LED_B_PIN               GPIO_PA7    // Active LOW (shared w/ SWS)
#define LED_ACTIVE_LEVEL        0

// --------------------------------------------------------------------
// Battery Voltage ADC, Optional Reed & SWS Programming
// --------------------------------------------------------------------
#define VBAT_ADC_PIN            GPIO_PB0
#define SWS_PIN                 GPIO_PA7    // Battery-bay 2x4 SWS pad

#endif /* BOARD_HANSHOW_E31A_H_ */
```

---

## 9. Wired SWS Backup, Restoration & Flashing Guide

No disassembly of the display glass is strictly required if you probe or solder fine magnet wire to the **battery compartment 2×4 test pad cutout** visible in [`pcb-back.jpg`](./pcb-back.jpg):
* **Required Connections ([`pcb-back.jpg`](./pcb-back.jpg)):**
  * **`SWS`** $\rightarrow$ SWS Flasher SWire pin (`GPIO_PA7`)
  * **`VCC`** $\rightarrow$ `3.3 V` supply (remove both `CR2450` cells first)
  * **`GND`** $\rightarrow$ Common ground (`GND`)
  * **`NRST`** (optional, bottom-left pad of the cutout) $\rightarrow$ Active-LOW hardware reset if SWS attach fails during deep sleep (or simply toggle `VCC` right as flashing starts).

```bash
# 1. Back up full 512 KB internal flash via tlsr-flasher (ALWAYS DO THIS FIRST)
python3 TlsrPgm.py \
    -p /dev/ttyUSB0 rf 0 0x80000 backup_Hanshow_XM3Na.bin

# 2. Restore authentic dual-stage stock 512 KB dump with verification
python3 TlsrPgm.py \
    -p /dev/ttyUSB0 -v wf 0 tag/reference/xm3na/stock.bin

# 3. Provision a Telink MAC at 0x76000 (blank in stock!) and flash oepl-tlsr firmware
#    (Keep 0x0C000-0x0CFFF and 0x7D000-0x7DFFF backed up separately if planning to revert!)
make -C tag flash TARGET=xm3na SERIAL_PORT=/dev/ttyUSB0
```

> [!CAUTION]
> **Critical Warnings Before Overwriting Flash:**
> 1. **Dual-Stage Offset Risk:** Writing custom firmware to `0x00000` will overwrite the Stage-1 Hanshow bootloader (`0x00000`–`0x09730`) AND—if the custom image exceeds `48 KB` (`0x0C000`)—will overwrite the factory provisioning sectors at **`0x0C000`–`0x0C23D`** (`40 4A A5 54` & `"210038061354118780"`). Always keep a full `512 KB` backup before erasing or flashing `0x00000`.
> 2. **Blank `0x76000`/`0x77000`:** Because Telink factory calibration sectors `0x76000` and `0x77000` are empty (`0xFF`) in this Hanshow unit, custom BLE firmware requires manually writing a valid 6-byte MAC to `0x76000`.

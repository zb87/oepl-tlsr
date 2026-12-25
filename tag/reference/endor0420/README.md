# Hardware & Stock Firmware Reference: BLOZI Endor 4.2" (Endor-0420)

## 1. Executive Summary & Device Identification

This document provides a comprehensive technical reverse engineering, flash dump verification, PCB hardware inspection, and custom firmware porting analysis of the authentic 512 KB internal SPI flash dump and high-resolution PCB photograph from a **BLOZI (保资智能 / BOWTZ) Endor 4.2" (`Endor-0420`) 3-Color Electronic Shelf Label (ESL)**:

* **Firmware Image Path:** [`stock.bin`](./stock.bin)
* **Hardware Photos:**
  * [`pcb-back.jpg`](./pcb-back.jpg) — Back PCB view (`Endor Telink0420`, `2021-07-22`, `change U5`, unpopulated `U5` flash footprint, `P6` 2×4 test pads, `PWR` header, `P5` ZIF FPC, `AN` NFC coil)
  * [`pcb-back-nfc.jpg`](./pcb-back-nfc.jpg) — Sibling `Endor-0420` unit with populated `U1` (`FM11NC08I`) NFC IC
* **Dump File Size:** `524,288 bytes` (`0x080000` — Exact 512 KB internal SPI NOR flash capacity)
* **Target Hardware:** **BLOZI Endor 4.2" (`Endor-0420`)** (`tag/Makefile` target: `endor0420`, board macro: `BOARD_ENDOR_0420`, `DEV_NAME`: `TLSR-OEPL-Endor0420`; Commercial S/N series `BZ4552109420RA...`; PCB silkscreen `Endor Telink0420 2021-07-22 change U5`)
* **Silicon Platform (`U2`):** Telink **`TLSR8359F512ET32`** (QFN32 $5 \times 5\,\text{mm}$, marking `TLSR8359 / F512ET32 / ZHAG2105 / EFL768`; 32-bit TC32 RISC Core @ 24 MHz, 64 KB SRAM, 512 KB Internal SPI NOR Flash, 2.4 GHz RF Transceiver)
* **External Flash (`U5`):** **Unpopulated (DNP)** — USON8 pad and `R9`/`C42` reserved on PCB (`change U5`); all display images and metadata are stored in the **internal 512 KB flash** (`0x44000`–`0x7824F`)
* **NFC Subsystem (`U1`):** **Unpopulated (DNP) on this unit** (bare QFN16 pad visible in [`pcb-back.jpg`](./pcb-back.jpg); `R14` also DNP, while `R2`/`R3`/`R5`/`R10` and `AN` PCB coil are present). *Note: The stock firmware still includes the full `FM11NC08I` I2C driver (`PC0`/`PC1` @ `0x57`/`0xAE`, wakeup IRQ `GPIO_PA0`, default NDEF URI `"http://www.huawei.com"`) to support NFC-populated `0420` variants (such as [`pcb-back-nfc.jpg`](./pcb-back-nfc.jpg)).*
* **Display Panel (`P5`):** **4.2" $400 \times 300$ Black/White/Red (BWR)** E-Paper Display driven by Solomon Systech **`SSD1683`** (24-pin ZIF FPC `P5` with `2.2 Ω` `RESE` resistor `R6` marking `2R2`)
* **Telink Factory MAC (`0x076000`):** **Overwritten (`0x00`)** by stock internal-flash display image storage (`0x73ABA`–`0x7824F`) — **must be re-provisioned before flashing custom BLE firmware**
* **BLOZI Provisioned ESL Device ID (`0x07F000`):** **`0000041151`** (`41151` / `0x0000A0BF`, stored as 5-byte BCD at `0x07F000`: `51 11 04 00 00`)
* **Stock Wireless Protocol:** Proprietary Telink **2.4 GHz GFSK Private Mode** (`250 kbps` control/discovery & `500 kbps` data transfer, sync word `"SxVT"`, 10×4 hopping channels across `2402.0–2480.0 MHz`)
* **Power Subsystem:** Single 2-pin `PWR` header (`3.0 V` battery pack) + `GPIO_PB0` ADC battery monitor

```mermaid
graph TD
    subgraph Silicon ["Telink TLSR8359F512ET32 SoC (U2, QFN32)"]
        CPU["32-bit TC32 RISC Core @ 24 MHz"]
        SRAM["64 KB Internal SRAM<br>(0x840000 - 0x850000)"]
        FLASH["512 KB Internal SPI NOR Flash<br>(Sector Size: 4 KB)"]
        RF["2.4 GHz RF Transceiver<br>(Private 250k / 500k & BLE 5.0 Capable)"]
        SWS["SWS Single-Wire Debug / Flash<br>(GPIO_PA7 -> P6 Pin 3)"]
    end

    subgraph Memory_Layout ["512 KB Internal Flash Layout (stock.bin)"]
        APP["Stock ESL Application (0x00000 - 0x09C90, 40,080 B)<br>Proprietary 2.4 GHz ESL + SSD1683 + FM11NC08I"]
        NV_CFG["Runtime State / Schedule Config (0x1F000 - 0x1F064, 100 B)"]
        IMG_SLOTS["Internal Display Image & Metadata Slots<br>0x44000-0x48000 (16 KB) | 0x50000 (9.8 KB)<br>0x60000 (12.3 KB) | 0x70000 & 0x73ABA-0x7824F (18.3 KB)"]
        MAC_WARN["0x76000 / 0x77000 Telink MAC & Trim<br>OVERWRITTEN WITH 0x00 BY 0x73ABA-0x7824F!"]
        ESL_ID["BLOZI ESL ID Sector (0x7F000)<br>BCD ID: 51 11 04 00 00 (0000041151) | Meta: 00 00 10"]
    end

    subgraph Peripherals ["Endor Telink0420 PCB Subsystems"]
        EPD["4.2'' 400x300 BWR EPD (P5 / SSD1683)<br>Bit-Bang SPI: PB4(CS), PB1(CLK), PA1(MOSI)<br>Ctrl: PC4(DC), PC5(RST), PC6(BUSY) + L3/Q1/R6(2R2)"]
        EXT_FLASH["U5 External SPI Flash (DNP / Unpopulated)<br>Pads reserved: PB5(CS), PD7(CLK), PB7(MOSI), PB6(MISO)"]
        NFC["NFC Tag Pad U1 (DNP on this PCB) + AN Coil<br>Firmware supports FM11NC08I @ 0x57: PC0(SDA), PC1(SCL)<br>Wake IRQ: PA0 | NDEF: http://www.huawei.com"]
        LED_BAT["RGB LED (Active LOW: PD2, PD3, PD4 + R13/R7/R12)<br>Battery ADC: PB0 | PWR (3.0V Battery Pack)"]
    end

    Silicon --> Memory_Layout
    Memory_Layout --> Peripherals
```

---

## 2. Dump Integrity Verification, Binary Header & Memory Map

### 2.1 File Hashes & Binary Metrics

| Metric | Value | Notes |
| :--- | :--- | :--- |
| **Dump File Size** | `524,288` bytes (`0x080000`) | Exact 512 KB internal SPI flash capacity |
| **MD5 Hash (Full 512 KB Dump)** | `70b4f1a797d8b65a887521f2dfd56e3f` | Verified dump |
| **SHA256 Hash (Full 512 KB Dump)** | `7788708de0beef8c228f6784efaaf503c6a80071e5fc072568e3a7edf7a3af05` | Verified dump |
| **Header `_bin_size_`** | `0x00009C90` (`40,080` bytes) | Located at `0x00000` – `0x09C90` (~39.1 KB) |
| **App Non-`0xFF` Bytes** | `39,745` bytes | Clean contiguous image |
| **Total Populated Bytes (512 KB)** | `93,583` non-`0xFF` bytes | `17.85%` internal flash utilization (includes stored EPD frames) |
| **Trailing Telink CRC32** | *Absent (proprietary non-OTA layout)* | Final bytes at `0x09C8C` are `10 02 20 02` (`adc_pin_tab` end) |

---

### 2.2 Telink Vector Header Layout (`0x00000` – `0x00020`)

```text
Offset    Raw Bytes (Hex)              Decoded Field Description
-----------------------------------------------------------------------------------------
0x00000   28 80 00 00                  tj __reset (TC32 branch to cstartup reset at 0x0054)
0x00004   00 00 00 00                  FILE_VERSION / OTA Magic (0x00000000, non-OTA stock)
0x00008   4B 4E 4C 54                  Signature: 'TLNK' (0x544C4E4B in Little-Endian)
0x0000C   80 01 88 00                  _icload_size_div_16_: 0x00880180 (RAM icload: 6,144 B)
0x00010   B6 80 00 00                  tj __irq (TC32 branch to ISR entry at 0x0180 -> 0x04A4)
0x00014   00 00                        MANUFACTURER_CODE: 0x0000
0x00016   00 00                        IMAGE_TYPE: 0x0000
0x00018   90 9C 00 00                  _bin_size_: 0x00009C90 (40,080 bytes)
0x0001C   00 00 00 00                  Reserved / Padding
```

### 2.3 Disassembled SRAM & Linker Layout (`cstartup` @ `0x00054` – `0x0017F`)

| Memory Section | Flash LMA | SRAM VMA | Size | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **`.ram_code` (`_icload_`)** | `0x00000` – `0x01800` | `0x840000` – `0x841800` | `6,144` B (`6.0 KB`) | Vector stub, IRQ, internal flash MSPI routines (`0x718`, `0x758`, `0x7B4`), delay |
| **`.retention_bss`** | — (zeroed) | `0x841800` – `0x841900` | `256` B | Deep-sleep retained zero-init variables |
| **`.retention_data`** | `0x09710` – `0x09A88` | `0x842100` – `0x842478` | `888` B | Deep-sleep retained state (`ESL ID`, RTC counters, paired AP ID, RF state) |
| **`.data`** | `0x09A88` – `0x09C90` | `0x842478` – `0x842680` | `520` B | Initialized globals (NDEF `"huawei.com"`, RF sync word `"SxVT"`, `adc_pin_tab`) |
| **`.bss`** | — (zeroed) | `0x842680` – `0x84F3D0` | `52,560` B (`51.3 KB`) | RF/NFC buffers & `400×300` display/barcode scratch storage |
| **IRQ / SVC Stacks** | — | `0x842800` / `0x850000` | — | Dedicated IRQ stack + ~3.0 KB supervisor stack headroom |

---

## 3. 512 KB Internal Flash Partition Table

Because **`U5` (`GD25Q16EQ`) is unpopulated (`change U5`)** on the `Endor Telink0420` PCB, the stock firmware stores all display pages and metadata directly inside the upper half of the internal 512 KB flash (`0x44000`–`0x7824F`):

| Flash Address Range | Size | Allocation / Partition Description | Status in Dump |
| :--- | :--- | :--- | :--- |
| `0x00000` – `0x09C90` | ~39.1 KB | **Stock BLOZI / Huawei ESL Application Firmware** (`SSD1683` + `FM11NC08I` + Private RF) | Active (`39,745` non-`0xFF` B) |
| `0x09C90` – `0x1F000` | ~84.9 KB | **Unallocated Application Space** | Blank (`0xFF`) |
| `0x1F000` – `0x1F064` | `100` B (in 4 KB sector) | **Runtime ESL State & Pairing Config Sector** (`01 00 00 00 00 01 01 00 ...`) | Populated (`100` bytes) |
| `0x1F064` – `0x44000` | ~148 KB | **Unallocated Flash Space** | Blank (`0xFF`) |
| `0x44000` – `0x48000` | 16 KB | **EPD Display Plane Buffer** (`15,000` B `400×300` 1-bpp plane, `1,324` non-zero bytes) | Populated (`16,113` non-`0xFF` B) |
| `0x50000` – `0x52668` | ~9.6 KB | **Display Page Slot 1 (Metadata + Compressed Frame)** (`ESL ID 0xA0BF`, `399×299` `0x018F×0x012B`) | Populated (`8,368` non-`0xFF` B) |
| `0x60000` – `0x63000` | 12 KB | **Display Page Slot 2 (Metadata + Compressed Frame)** (`ESL ID 0xA0BF`, `399×299`) | Populated (`11,326` non-`0xFF` B) |
| `0x70000` – `0x70022` | `34` B | **Display Page Slot 3 Header** (`01 00 BF A0 ... 8F 01 2B 01`) | Populated (`34` bytes) |
| `0x73ABA` – `0x7824F` | ~17.9 KB | **EPD Display Bitmap / Asset Data** (`1,967` non-zero bytes; **overlaps `0x76000` and `0x77000`!**) | Populated (`17,889` non-`0xFF` B) |
| `0x7F000` – `0x7FFFF` | 4 KB | **BLOZI Provisioned ESL Device ID Sector** (`51 11 04 00 00 00 00 10`) | Populated (`8` bytes) |

---

## 4. Factory Calibration, Overwritten MAC & BLOZI Provisioning

### 4.1 Critical Finding: Overwritten `0x076000` & `0x077000` Sectors

```text
0x073AB0:  ff ff ff ff ff ff ff ff ff ff 00 00 00 00 00 00  |................|
...
0x076000:  00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00  |................|
0x076FF0:  00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00  |................|
0x077000:  00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00  |................|
...
0x078240:  00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ff  |................|
```

> [!CAUTION]
> **Telink Factory MAC (`0x76000`) & Crystal Trim (`0x77000`) Overwritten by Stock Image Storage:**
> Because `Endor-0420` omits the external `U5` SPI flash, the stock BLOZI firmware allocates `0x70000`–`0x7EFFF` as internal display image storage (`.rodata` table `0x8958`–`0x8993` and `0x8AB4`–`0x8AEF`). Writing the image block at `0x73ABA`–`0x7824F` erased and overwrote Telink's factory `0x76000` (IEEE MAC + OTP `0x66`) and `0x77000` (crystal load trim) sectors with `0x00`s.
> * Before running custom Telink SDK firmware (`oepl-tlsr`), **you must write a valid 6-byte MAC at `0x76000`** (for example, `A4:C1:38:00:A0:BF` derived from the tag's `0x0000A0BF` ESL ID) **and `0x60` crystal cap trim at `0x77000`**.

---

### 4.2 BLOZI Provisioned ESL Device ID (`0x07F000`)

```text
0x07F000:  51 11 04 00 00 00 00 10  ff ff ff ff ff ff ff ff  |Q...............|
```

Decoded by the boot routine (`0x0035E`–`0x003E2`) from the 5-byte Little-Endian BCD payload `51 11 04 00 00`:
$$\text{Nibbles} = [1, 5, 1, 1, 4, 0, 0, 0, 0, 0] \implies \text{ESL\_ID} = \mathbf{41,151} \quad (\text{10-digit string: }\mathbf{0000041151} = \mathbf{\texttt{0x0000A0BF}})$$

Notice that the trailing 16-bit ID `BF A0` (`0xA0BF` = `41151`) appears verbatim in the stored page headers at `0x50003`, `0x60003`, and `0x70003`.

---

## 5. Hardware Architecture, PCB Inspection & Pinout Differences vs. [`Endor-0750`](../endor0750/README.md)

### 5.1 PCB Component Inspection ([`pcb-back.jpg`](./pcb-back.jpg))

| RefDes | Package / Type | Marking / Status | Component Role & Comparison vs. [`Endor-0750`](../endor0750/README.md) |
| :--- | :--- | :--- | :--- |
| **PCB** | 2-Layer FR4 | `Endor Telink0420` / `2021-07-22` / `change U5` | BLOZI 4.2" Endor carrier board; top-right wing houses RGB LED + `R13`/`R7`/`R12` |
| **`U2`** | QFN32 ($5 \times 5\,\text{mm}$) | `TLSR8359` / `F512ET32` / `ZHAG2105` / `EFL768` | Telink **TLSR8359F512ET32** SoC (same silicon & 2021 week 05 batch as `Endor-0750`) |
| **`Y2`** | SMD 3225 Crystal | `24.000 MHz` crystal | Reference oscillator with `C20` (DNP) and `C21`; RF matching `L9`, `C30`, `C10`, `C14`, `C28`, `L2`, `C31`, `L1`, `C27`, `C5`, `C1` |
| **`L6`** | Inductor | Ferrite buck inductor | Internal DCDC converter inductor (`C3`, `C33`, `C32`, `C19`, `C7`, `C4`, `C29`) |
| **`U5`** | USON8 footprint | **DNP (Unpopulated)** | External SPI flash site left unpopulated (`change U5`); `R9` and `C42` also DNP |
| **`U1`** | QFN16 footprint | **DNP (Unpopulated on this unit)** | `FM11NC08I` NFC site left unpopulated (`R14` DNP; `R8`, `C9`, `C22`, `AN` coil present). Populated on sibling `0420` units ([`pcb-back-nfc.jpg`](./pcb-back-nfc.jpg)) |
| **`R2/R3/R5/R10`** | 0402 Passives | **All 4 populated** | Pull-up / configuration resistors between `U1`, `U2`, and `P6` |
| **`R13/R7/R12`** | 0402 Resistors | 3 populated resistors (top-right wing) | Current-limiting resistors for the front-facing RGB LED (`PD2`, `PD3`, `PD4`) |
| **`P6`** | 2×4 SMD Test Pads | `1`, `2`, `7`, `8` (Pin 1 square) | Programming header (`Pin 1 = GND`, `Pin 3 = SWS / PA7`, `Pin 5 = 3V3`) |
| **`PWR`** | 2-Pin Header | `+` / `-` polarity silkscreen, `C8` | Single 3.0 V battery pack input (replacing dual `PWR1`+`PWR3` on `Endor-0750`) |
| **`P5`** | 24-Pin ZIF FPC | 0.5 mm pitch flip-lock | Connects to 4.2" $400 \times 300$ BWR `SSD1683` EPD panel |
| **`L3`, `Q1`, `R4`, `R6`** | Boost Converter | `L3`, `Q1` (`K30...`), `R4` (`01E`/`310`), **`R6` (`2R2` = $2.2\,\Omega$)** | `SSD1683` boost stage (`RESE = 2.2 Ω`; `C43`/`C46` DNP; `Endor-0750` instead populated `R47` = `0.47 Ω`) |
| **`D2`, `D3`, `D6`** | SOD-323/523 | 3 × Schottky diodes (`MBR0530` class) | High-voltage charge-pump rectifiers (`C13`, `C36`–`C41`, `C44`, `C45`, `C64`) |

---

### 5.2 Complete Disassembled GPIO Pinout (and Changes from [`Endor-0750`](../endor0750/README.md))

Disassembling `app420.asm` confirms that **EPD SPI, I2C, and VBAT ADC pins are identical to `Endor-0750`, while `NFC_IRQ` (`PA0`) and one RGB LED channel (`PD4`) are swapped**:

| Subsystem | Signal Name | `Endor-0420` GPIO | `Endor-0750` GPIO | Firmware Evidence (`0420`) & Notes |
| :--- | :--- | :--- | :--- | :--- |
| **EPD (`SSD1683`)** | **`EPD_CS#`** | **`GPIO_PB4`** | `GPIO_PB4` | `0x5BD4`, `0x5DFC`, `0x5EBC` (Active LOW) |
| **EPD (`SSD1683`)** | **`EPD_SCLK`** | **`GPIO_PB1`** | `GPIO_PB1` | `0x5BD4`, `0x5DFC`, `0x5EBC` (Bit-banged clock) |
| **EPD (`SSD1683`)** | **`EPD_MOSI`** | **`GPIO_PA1`** | `GPIO_PA1` | `0x5BD4`, `0x5DFC`, `0x5EBC` (Bit-banged data) |
| **EPD (`SSD1683`)** | **`EPD_DC#`** | **`GPIO_PC4`** | `GPIO_PC4` | `0x5E2C` (`0`=Cmd), `0x5ED8` (`1`=Data) |
| **EPD (`SSD1683`)** | **`EPD_RST#`** | **`GPIO_PC5`** | `GPIO_PC5` | `0x5E84` (10 ms LOW reset pulse) |
| **EPD (`SSD1683`)** | **`EPD_BUSY`** | **`GPIO_PC6`** | `GPIO_PC6` | `0x5DD4` (Polls `PC_IN & 0x40`) |
| **NFC (`FM11NC08I`)** | **`NFC_SDA`** | **`GPIO_PC0`** | `GPIO_PC0` | `0x5014` -> `I2C_GPIO_GROUP_C0C1` |
| **NFC (`FM11NC08I`)** | **`NFC_SCL`** | **`GPIO_PC1`** | `GPIO_PC1` | `0x5014` -> `200 kHz` I2C (`0xAE` / `0x57`) |
| **NFC (`FM11NC08I`)** | **`NFC_IRQ`** | **`GPIO_PA0`** *(Swapped)* | `GPIO_PD4` | `0x5BA4` (`PA_OEN \|= 0x01`, `gpio_set_func(PA0, 0)`, wakeup pad) |
| **RGB Status LED** | **`LED_CH_A`** | **`GPIO_PD4`** *(Swapped)* | `GPIO_PA0` | `0x6644`, `0x66BC`, `0x6778` (Active LOW via `R13`/`R7`/`R12`) |
| **RGB Status LED** | **`LED_CH_B`** | **`GPIO_PD2`** | `GPIO_PD2` | `0x6644`, `0x66BC`, `0x6778` (Active LOW) |
| **RGB Status LED** | **`LED_CH_C`** | **`GPIO_PD3`** | `GPIO_PD3` | `0x6644`, `0x66BC`, `0x6778` (Active LOW) |
| **Power / Debug** | **`VBAT_ADC`** | **`GPIO_PB0`** | `GPIO_PB0` | `0x020E` -> `0x6EEC(0x0101)` (`adc_vbat_init(PB0)`) |
| **Debug / Flash** | **`SWS`** | **`GPIO_PA7`** | `GPIO_PA7` | `P6` Pin 3 |
| **SPI Flash (`U5` DNP)** | `CS/CLK/MOSI/MISO` | `PB5 / PD7 / PB7 / PB6` *(DNP)* | `PB5 / PD7 / PB7 / PB6` | Pads unpopulated on `0420`; `0x0356` still sends `0xB9` at boot |

---

## 6. Display Controller (`SSD1683`), Storage & Protocol Analysis

### 6.1 `SSD1683` 4.2" $400 \times 300$ BWR EPD Sequence (`0x5E84` – `0x6550`)

Disassembly of `0x5E84`, `0x5F34`, `0x5F58`, and `0x6340` confirms a Solomon Systech **`SSD1683`** controller (not `UC8176` / `IL0398`):
* **Software & Hardware Reset (`0x5E84`):** Pulses `PC5` LOW for 10 ms, then sends `0x12` (**SW Reset**).
* **RAM Window & Counters (`0x5F72`):** Sets X counter `0x4E -> 0x00` and Y counter `0x4F -> 0x2B, 0x01` (`0x012B = 299`).
* **Black/White Plane (`0x24`, `Write RAM BW`):** Streams `300` rows $\times$ `50` bytes = **`15,000` bytes (`0x3A98`)** directly from internal flash (`0x6598`).
* **Red Plane (`0x26`, `Write RAM RED`):** Streams `15,000` bytes (`0x3A98`) directly from internal flash (`0x6598`).
* **Display Update (`0x6050`–`0x6062`):** Sends `0x22` (`Display Update Control 2`) with `0xF7`, followed by `0x20` (`Master Activation`), waits for `EPD_BUSY` (`PC6`), and enters Deep Sleep (`0x10 -> 0x01` at `0x5F36`).
* **Built-in Code-128 Barcode Renderer (`0x6340`):** Identical to `0750` (Code-128 tables at `0x8B5C`/`0x8DF0`, 0–9 digit font at `0x9050`), scaled for $400 \times 300$ (`50` bytes/row) to display the 10-digit ID `0000041151`.
* **Live hardware tuning summary (`420-debug`, `op 0x10`/`0x11`, `temp = 23.5 °C`, OTP `vcom=0x50`):** Tuned `227 B` LUTs achieve `Fast BWR` **`~16.39 s`** (readable B&W + R-as-B at `2.00 s`), `Fast B&W` **`~3.82 s @ 50 Hz`**, `Partial B&W` **`~1.81 s`** (`0x3C=0x80` VCOM border), and **Single-Pass** `0xCF` `SelG5-BWR` **`16.38 s`** / `SelG5-BW` **`3.82 s`** / `SelG5-BW-Fast` **`2.57 s`** (see [`../../docs/epd-lut-tuning.md`](../../docs/epd-lut-tuning.md)).

### 6.2 Proprietary 2.4 GHz RF & NFC Subsystems

The RF baseband, packet framing, and NFC stack share the same codebase as [`endor0750/stock.bin`](../endor0750/stock.bin):
* **RF Modes:** `RF_MODE_PRIVATE_250K` (`0x40`) for AP discovery/heartbeats and `RF_MODE_PRIVATE_500K` (`0x80`) for image transfers; Sync Word `"SxVT"` (`0x09C74`); 10×4 channel table (`0x9028`, `2402.0–2480.0 MHz`); 64-byte frame with XOR + CRC-16 (`0x8005` / `0xFFFF`).
* **NFC (`FM11NC08I` — Firmware Present, `U1` DNP on this PCB):** The firmware contains the complete I2C `0xAE` (`0x57`) driver on `PC0`/`PC1`, ISO7816-4 APDU handler (`SELECT 0xA4`, `READ BINARY 0xB0`, `UPDATE BINARY 0xD6`), NDEF URI `"http://www.huawei.com"` (`0x09A88`), and `GPIO_PA0` pad wakeup, supporting NFC-populated `0420` units ([`pcb-back-nfc.jpg`](./pcb-back-nfc.jpg)). On [`pcb-back.jpg`](./pcb-back.jpg), the `U1` QFN16 IC itself is unpopulated (DNP).

---

## 7. Custom Firmware Porting (`oepl-tlsr` / `BOARD_ENDOR_0420`)

### 7.1 Porting Considerations for BLOZI Endor 4.2" (`Endor-0420`)

1. **No External Flash Required:** A single $400 \times 300$ 1-bpp channel is **`15,000 bytes`** ($30,000\,\text{B}$ total for BWR). Unlike the 7.5" `Endor-0750` ($96\,\text{KB}$), the 4.2" `Endor-0420` fits a full single-plane or even dual-plane framebuffer inside the `TLSR8359`'s `64 KB` SRAM (`0x840000`–`0x850000`), and fits **4–8+ full 30 KB uncompressed BWR image slots** directly inside the internal 512 KB flash (in `oepl-tlsr`, `4 × 32 KB` rotating staging partitions are defined in [`../../src/board_config.h`](../../src/board_config.h)). Optionally, a `GD25Q16EQ` / `W25Q16` can be soldered onto `U5` (+ `R9`, `C42`) if multi-megabyte asset storage is desired.
2. **Mandatory MAC Restoration (`0x76000` / `0x77000`):** Remember that `0x76000` and `0x77000` are **`0x00` in the stock `0420` dump**! Always flash a valid 8 KB factory blob (MAC + `0x60` crystal trim) to `0x76000` before booting custom firmware.

### 7.2 Verified Board Definition (`BOARD_ENDOR_0420` — see [`../../src/board_config.h`](../../src/board_config.h))

```c
/**********************************************************************
 * Board Configuration: BLOZI Endor 4.2" ESL (Endor Telink0420)
 * Silicon Platform:    Telink TLSR8359F512ET32 (QFN32, 512 KB Flash)
 * Display Panel:       4.2" 400x300 BWR (P5 / Solomon Systech SSD1683)
 **********************************************************************/
#ifndef BOARD_ENDOR_0420_H_
#define BOARD_ENDOR_0420_H_

#include "drivers/8258/gpio_8258.h"

// --------------------------------------------------------------------
// 4.2" SSD1683 E-Paper Display (Bit-Banged SPI Interface)
// --------------------------------------------------------------------
#define EPD_CS_PIN              GPIO_PB4
#define EPD_SCLK_PIN            GPIO_PB1
#define EPD_MOSI_PIN            GPIO_PA1
#define EPD_DC_PIN              GPIO_PC4
#define EPD_RESET_PIN           GPIO_PC5
#define EPD_BUSY_PIN            GPIO_PC6

// --------------------------------------------------------------------
// Optional External SPI NOR Flash (U5 Footprint: DNP by default)
// --------------------------------------------------------------------
#define EXT_FLASH_SPI_GROUP     SPI_GPIO_GROUP_B6B7D2D7 // MISO=PB6, MOSI=PB7, CLK=PD7
#define EXT_FLASH_CS_PIN        GPIO_PB5

// --------------------------------------------------------------------
// Optional NFC Dual-Interface Tag (U1: FM11NC08I - DNP on this unit)
// --------------------------------------------------------------------
#define NFC_I2C_GROUP           I2C_GPIO_GROUP_C0C1     // SDA=PC0, SCL=PC1
#define NFC_I2C_ADDR_8BIT       0xAE                    // 7-bit 0x57
#define NFC_IRQ_PIN             GPIO_PA0                // NOTE: PA0 on 0420 (PD4 on 0750)

// --------------------------------------------------------------------
// Common-Anode RGB Status LED (Active LOW via R13, R7, R12)
// --------------------------------------------------------------------
#define LED_CH_A_PIN            GPIO_PD4                // NOTE: PD4 on 0420 (PA0 on 0750)
#define LED_CH_B_PIN            GPIO_PD2                // Active LOW
#define LED_CH_C_PIN            GPIO_PD3                // Active LOW
#define LED_ACTIVE_LEVEL        0

// --------------------------------------------------------------------
// Battery Voltage ADC & SWS Programming
// --------------------------------------------------------------------
#define VBAT_ADC_PIN            GPIO_PB0
#define SWS_PIN                 GPIO_PA7                // P6 Pin 3

#endif /* BOARD_ENDOR_0420_H_ */
```

---

## 8. Wired SWS Backup, MAC Provisioning & Flashing Guide

Connect to the unpopulated **`P6` 2×4 test pad array** (`Pin 1 Square = GND`, `Pin 3 = SWS / PA7`, `Pin 5 = 3V3`) with the `PWR` battery disconnected:

```bash
# 1. Back up full 512 KB internal flash via tlsr-flasher
python3 TlsrPgm.py \
    -p /dev/ttyUSB0 rf 0 0x80000 backup_Endor_0420.bin

# 2. Provision a valid Telink factory MAC + crystal trim (0x60) at 0x76000 / 0x77000
#    (REQUIRED because stock 0420 image storage overwrote 0x76000/0x77000 with 0x00!)
#    e.g., write a 6-byte MAC at 0x76000 (A4:C1:38:00:A0:BF) and 0x60 at 0x77000

# 3. Flash oepl-tlsr tag firmware to Bank 0 (or restore stock.bin)
make -C tag flash TARGET=endor0420 SERIAL_PORT=/dev/ttyUSB0
# Or restore stock dump:
python3 TlsrPgm.py \
    -p /dev/ttyUSB0 -v wf 0 tag/reference/endor0420/stock.bin
```

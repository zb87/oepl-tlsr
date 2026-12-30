# Hardware & Stock Firmware Reference: BLOZI Endor 7.5" (Endor-0750 / Endor-0750-NFC)

## 1. Executive Summary & Device Identification

This document provides a comprehensive technical reverse engineering, flash dump verification, PCB hardware inspection, and custom firmware porting analysis of the authentic 512 KB internal SPI flash dump and high-resolution PCB photographs from a **BLOZI (保资智能 / BOWTZ) Endor 7.5" (`Endor-0750` / `Endor-0750-NFC`) 3-Color Electronic Shelf Label (ESL)**:

* **Firmware Image Path:** [`stock.bin`](./stock.bin)
* **Hardware Photos:**
  * [`pcb-1-overview.jpg`](./pcb-1-overview.jpg) — Full PCB overview (`Endor Telink0750`, `2021-0816`, `change:D9`, NFC arm `AN 19.5mm`, `PWR1`/`PWR3`, `FPC-C001`)
  * [`pcb-2-boost-fpc.jpg`](./pcb-2-boost-fpc.jpg) — Bottom EPD boost converter (`L3`, `Q1`, `R47`, `D2`/`D3`/`D6`) & 24-pin ZIF FPC connector close-up
  * [`pcb-3-p6-nfc-flash.jpg`](./pcb-3-p6-nfc-flash.jpg) — `P6` 2×4 programming header (`GND`, `SWS`, `3V3`), `U1` (`FM11NC08I`), and `U5` (`GD25Q16EQ`)
  * [`pcb-4-soc-rf-flash.jpg`](./pcb-4-soc-rf-flash.jpg) — `U2` (`TLSR8359F512ET32`), `Y2` (`24.000 MHz`), RF matching network, and `U5` (`GD25Q16EQ`)
* **Related Datasheets:**
  * [`UC8179.pdf`](./UC8179.pdf) — UltraChip `UC8179c_C0.6` (2-byte `CDI` `0x50`, 4-bit `0x30` PLL, 10-group `60 B` KWR LUTs) — **`Endor-0750-NFC`** controller
  * [`GDEY075Z08.pdf`](./GDEY075Z08.pdf) — Good Display `GDEY075Z08` (`UC8179`, Rev 1.0, 2020-08-10) — **`Endor-0750-NFC`** module spec
  * [`IL0371.pdf`](./IL0371.pdf) — Good Display `IL0371` (1-byte `CDI` `0x50`, `M/N` `0x30` PLL) — matches tested **`Endor-0750`** (non-NFC) `rev=FFFF1300000000` silicon
  * [`GDEW075Z08.pdf`](./GDEW075Z08.pdf) — Good Display `GDEW075Z08` (`GD7965`, Rev 2.1, 2019-08-08) — **`Endor-0750`** (non-NFC) module spec
* **Dump File Size:** `524,288 bytes` (`0x080000` — Exact 512 KB internal SPI NOR flash capacity)
* **Target Hardware:** **BLOZI Endor 7.5" (`Endor-0750` / `Endor-0750-NFC`)** (`tag/Makefile` targets: `endor0750` [`BOARD_ENDOR_0750`, `DEV_NAME`: `TLSR-OEPL-Endor0750`] and `endor0750-nfc` [`BOARD_ENDOR_0750_NFC`, `DEV_NAME`: `TLSR-OEPL-Endor0750-NFC`]; Commercial S/N series `BZ4542110750RA...`; PCB silkscreen `Endor Telink0750 2021-0816 change:D9`)

> [!NOTE]
> **Hardware Variant Distinction (`Endor-0750` vs `Endor-0750-NFC`):**
> This `stock.bin` dump and PCB photo set are from the NFC-populated **`Endor-0750-NFC`** variant (`U1 = FM11NC08I` populated), which uses the **`GDEY075Z08`** panel ([`GDEY075Z08.pdf`](./GDEY075Z08.pdf), [`UC8179.pdf`](./UC8179.pdf), `REV = FF FF FF FF`, 2-byte CDI `0x50`, 4-bit `0x30` PLL, 60-byte KWR LUTs). Live `op 0x10`/`0x11` tuning confirmed `21.43 s` OTP, **`13.31 s` Fast BWR** (`VCOM=0x2F, VDHR=0x0A`), **`5.05 s` Fast B&W**, **`3.19 s` Partial B&W** (`0x50=0xA1,0x07, VCOM=0x38`), **`3.51 s` `SelG5-BW-Fast`**, Two-Pass **`SelG5-BWR ~14.2 s`** (`KW` gates `VS=11b`), and that **`0x50=0x31/0xB1` hangs `BUSY=1`** (`LUTBD`).
>
> The non-NFC **`Endor-0750`** variant shares the same PCB/GPIO pinout and `GD25Q16EQ` external flash and uses the **`GDEW075Z08`**-series panel ([`GDEW075Z08.pdf`](./GDEW075Z08.pdf)). Live `0x70` (`REV = FF FF 13 00 00 00 00`) and `0xA2` (`ROTP`) dumps show an **`IL0371`-family 1-byte-CDI** controller ([`IL0371.pdf`](./IL0371.pdf), `0x50 -> 0x87`, `M/N` `0x30` PLL, `42 B` `0x23`/`0x24` LUTs, `0x02 POF` washout fixed via hardware `RESET`, and single-pass **`14.65 s` `SelG5-BWR`**). Additionally, `0x07 0xA5` (`DSLP`) is ignored whenever `PON = 0`, so `epd_hw_set_sleep()` runs a zero-HV unlock sequence (`RESET → 0x01=0 → 0x04 PON → 0x07 0xA5`) with `BUSY` kept floating (`IE=0`) to reach **`~2.5 µA @ 3.3 V`** (see [`../../docs/power-consumption.md`](../../docs/power-consumption.md#51-non-nfc-endor0750-1-byte-cdi-rev--ff-ff-13-deep-sleep-gate-quirk--ppk2-verification)). See [`../../docs/epd-lut-tuning.md`](../../docs/epd-lut-tuning.md) for complete measurements.

* **Silicon Platform (`U2`):** Telink **`TLSR8359F512ET32`** (QFN32 $5 \times 5\,\text{mm}$, marking `TLSR8359 / F512ET32 / ZHAG2105 / EFN956`; 32-bit TC32 RISC Core @ 24 MHz, 64 KB SRAM, 512 KB Internal SPI NOR Flash, 2.4 GHz RF Transceiver)
* **External Storage (`U5`):** GigaDevice **`GD25Q16EQ`** (USON8, **16 Mbit / 2 MB** external SPI NOR flash over Hardware SPI `PB5`/`PB6`/`PB7`/`PD7`)
* **NFC Subsystem (`U1`):** Fudan Micro **`FM11NC08I`** (QFN16, ISO/IEC 14443-A dual-interface NFC tag / I2C FIFO transceiver @ `0x57` / `0xAE`, default NDEF URI `"http://www.huawei.com"` for Huawei CloudCampus / AP ESL ecosystem)
* **Display Panel:** **7.5" $800 \times 480$ Black/White/Red (BWR)** E-Paper Display — **`GDEY075Z08`** (`UC8179`, `FPC-C001 20.08.20 HB`) on `Endor-0750-NFC`; **`GDEW075Z08`**-series on non-NFC `Endor-0750` (`0.47 Ω` `RESE` resistor `R47`)
* **Factory Telink IEEE MAC Address:** **`A4:C1:38:D8:B4:DC`** (OUI `A4:C1:38`: Telink Semiconductor, stored at `0x076000`)
* **BLOZI Provisioned ESL Device ID:** **`0083902548`** (`83902548` / `0x050040D4`, stored as 5-byte BCD at `0x07F000`: `48 25 90 83 00`)
* **Stock Wireless Protocol:** Proprietary Telink **2.4 GHz GFSK Private Mode** (`250 kbps` control/discovery & `500 kbps` data transfer, sync word `"SxVT"`, 10×4 hopping channels across `2402.0–2480.0 MHz`)
* **Power Subsystem:** Dual 2-pin parallel 3.0 V primary lithium battery connectors (`PWR1` & `PWR3`) + `GPIO_PB0` ADC battery monitor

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
        APP["Stock ESL Application (0x00000 - 0x09FD4, 40,916 B)<br>Proprietary 2.4 GHz ESL + UC8179 + FM11NC08I + GD25Q16"]
        NV_CFG["Runtime State / Schedule Config (0x1F000 - 0x1F064, 100 B)<br>01 00 00 00 00 01 01 00 ..."]
        CALIB["Factory Telink MAC & Calib (0x76000)<br>MAC: A4:C1:38:D8:B4:DC | Cal: 0x16, 0xB6 | OTP: 0x66 @ 0x76FFF"]
        XTAL["Crystal Trim Sector (0x77000)<br>Cap Trim: 0x60"]
        ESL_ID["BLOZI ESL ID Sector (0x7F000)<br>BCD ID: 48 25 90 83 00 (0083902548) | Meta: 00 01 14"]
    end

    subgraph Peripherals ["Endor Telink0750 PCB Subsystems"]
        EPD["7.5'' 800x480 BWR EPD (FPC-C001 / UC8179)<br>Bit-Bang SPI: PB4(CS), PB1(CLK), PA1(MOSI)<br>Ctrl: PC4(DC), PC5(RST), PC6(BUSY) + L3/Q1/R47 Boost"]
        EXT_FLASH["GD25Q16EQ 2 MB SPI Flash (U5)<br>HW SPI @ 500 kHz: PB5(CS), PD7(CLK), PB7(MOSI), PB6(MISO)<br>Deep Sleep 0xB9 / Wake 0xAB"]
        NFC["FM11NC08I NFC Tag (U1) + AN 19.5mm Coil<br>HW I2C @ 200 kHz (0x57): PC0(SDA), PC1(SCL)<br>Wake IRQ: PD4 | NDEF: http://www.huawei.com"]
        LED_BAT["RGB LED (Active LOW: PA0, PD2, PD3)<br>Battery ADC: PB0 | PWR1 + PWR3 (3.0V Parallel)"]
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
| **MD5 Hash (Full 512 KB Dump)** | `6d7f2851c30a8e0b339d8298ced628fb` | Verified dump |
| **SHA256 Hash (Full 512 KB Dump)** | `970bd86c76c3293cca1f1d52aebbc39a3842196573e39af86262c361f4e4ce72` | Verified dump |
| **Header `_bin_size_`** | `0x00009FD4` (`40,916` bytes) | Located at `0x00000` – `0x09FD4` (~40.0 KB) |
| **App Non-`0xFF` Bytes** | `40,581` bytes | Clean contiguous image |
| **Total Populated Bytes (512 KB)** | `40,699` non-`0xFF` bytes | `7.76%` internal flash utilization |
| **Trailing Telink CRC32** | *Absent (proprietary non-OTA layout)* | Final bytes at `0x09FD0` are `10 02 20 02` (`adc_pin_tab` end) |

> [!NOTE]
> **No Telink BLE OTA Footer in Stock Firmware:**
> Unlike Tuya Zigbee or `ATC_MiThermometer` BLE OTA binaries, this stock proprietary 2.4 GHz ESL firmware does not append a 4-byte inverted IEEE CRC32 at `_bin_size_ - 4`. Instead, `_bin_size_` (`0x00009FD4`) terminates cleanly at the end of the `.data` initialization image (`adc_pin_tab[]`), and firmware integrity/uniqueness is confirmed by exact vector header alignment, intact `.ram_code`/`.data` linker boundaries, and valid Telink factory sectors (`0x76000`, `0x76FFF`, `0x77000`, `0x7F000`).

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
0x00018   D4 9F 00 00                  _bin_size_: 0x00009FD4 (40,916 bytes)
0x0001C   00 00 00 00                  Reserved / Padding
```

### 2.3 Disassembled SRAM & Linker Layout (`cstartup` @ `0x00054` – `0x0017F`)

Tracing the startup relocation loops (`0x00064`–`0x00104`) reveals the exact SRAM allocation on the 64 KB `TLSR8359` die (`0x840000` – `0x850000`):

| Memory Section | Flash LMA | SRAM VMA | Size | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **`.ram_code` (`_icload_`)** | `0x00000` – `0x01800` | `0x840000` – `0x841800` | `6,144` B (`6.0 KB`) | Vector stub, IRQ, SPI MSPI internal flash routines (`0x718`, `0x758`, `0x7B4`), delay |
| **`.retention_bss`** | — (zeroed) | `0x841800` – `0x841900` | `256` B | Deep-sleep retained zero-init variables |
| **`.retention_data`** | `0x09A54` – `0x09DCC` | `0x842100` – `0x842478` | `888` B | Deep-sleep retained state (`ESL ID`, RTC counters, paired AP ID, RF state) |
| **`.data`** | `0x09DCC` – `0x09FD4` | `0x842478` – `0x842680` | `520` B | Initialized globals (NDEF `"huawei.com"`, RF sync word `"SxVT"`, `adc_pin_tab`) |
| **`.bss`** | — (zeroed) | `0x842680` – `0x84F3D0` | `52,560` B (`51.3 KB`) | Main RF/NFC buffers and `800×480` display/barcode scratch storage |
| **IRQ Stack** | — | Down from `0x842800` | — | Dedicated interrupt stack (`sp_irq` initialized at `0x0058`) |
| **Supervisor Stack** | — | Down from `0x850000` | `~3.0 KB` headroom | Main thread stack (`sp_svc` initialized at `0x0060`) |

---

## 3. 512 KB Internal Flash Partition Table

Scanning the entire `524,288`-byte dump (`stock.bin`) identifies five populated regions, with all remaining sectors erased (`0xFF`):

| Flash Address Range | Size | Allocation / Partition Description | Status in Dump |
| :--- | :--- | :--- | :--- |
| `0x00000` – `0x09FD4` | ~40.0 KB | **Stock BLOZI / Huawei ESL Application Firmware** (`.ram_code`, `.text`, `.rodata`, `.retention_data`, `.data`) | Active (`40,581` non-`0xFF` B) |
| `0x09FD4` – `0x1F000` | ~84.0 KB | **Unallocated Application Space** | Blank (`0xFF`) |
| `0x1F000` – `0x1F064` | `100` B (in 4 KB sector) | **Runtime ESL State & Pairing Config Sector** (Read/written via `0x66D8`/`0x6728` at `0xF8 << 9`) | Populated (`100` bytes) |
| `0x1F064` – `0x76000` | ~348.0 KB | **Unallocated Flash / OTA Space** | Blank (`0xFF`) |
| `0x76000` – `0x76FFF` | 4 KB | **Telink Factory MAC, Calibration & OTP Flag Sector** (`A4:C1:38:D8:B4:DC` + `0x16, 0xB6`, OTP `0x66` @ `0x76FFF`) | Populated (`9` bytes) |
| `0x77000` – `0x77FFF` | 4 KB | **Telink Crystal Load Capacitance Trim Sector** (`0x60` @ `0x77000`) | Populated (`1` byte) |
| `0x78000` – `0x7F000` | 28 KB | **Reserved Flash Region** | Blank (`0xFF`) |
| `0x7F000` – `0x7FFFF` | 4 KB | **BLOZI Provisioned ESL Device ID Sector** (`48 25 90 83 00 00 01 14`, read via `0xFE << 11` at `0x035E`) | Populated (`8` bytes) |

---

## 4. Factory Calibration, IEEE MAC & BLOZI Provisioning Sectors

### 4.1 Telink Factory IEEE MAC & Calibration (`0x076000` – `0x077000`)

```text
0x076000:  dc b4 d8 38 c1 a4 16 b6  ff ff ff ff ff ff ff ff  |...8............|
...
0x076FF0:  ff ff ff ff ff ff ff ff  ff ff ff ff ff ff ff 66  |...............f|
0x077000:  60 ff ff ff ff ff ff ff  ff ff ff ff ff ff ff ff  |`...............|
```

* **Factory IEEE MAC (`0x076000` – `0x076005`):**
  * Little-Endian raw bytes: `DC B4 D8 38 C1 A4`
  * Canonical Big-Endian MAC: **`A4:C1:38:D8:B4:DC`**
  * OUI `A4:C1:38`: **Telink Semiconductor (Shanghai) Co., Ltd.**
* **Factory RF / Calibration Bytes (`0x076006` – `0x076007`):** `16 B6`
* **Flash Capacity / OTP Validity Flag (`0x076FFF`):** **`0x66`** (Standard Telink factory marker confirming valid 512 KB calibration sector)
* **24.000 MHz Crystal Cap Trim (`0x077000`):** **`0x60`** (Standard Telink SDK `CUST_CAP_INFO_ADDR` load capacitance trim byte)

> [!TIP]
> **Ready for Standard Telink SDK (`oepl-tlsr`):**
> Unlike Hanshow `Stellar` tags that store their factory MAC at legacy offset `0x01F000` (or `0x0C000`/`0x7D000`) and leave `0x76000`/`0x77000` blank, this BLOZI `Endor-0750-NFC` dump **already contains an authentic Telink MAC at `0x76000` and `0x60` crystal calibration at `0x77000`**. Custom firmware can use `0x76000` and `0x77000` directly without MAC migration.

---

### 4.2 BLOZI Provisioned ESL Device ID (`0x07F000`)

```text
0x07F000:  48 25 90 83 00 00 01 14  ff ff ff ff ff ff ff ff  |H%..............|
```

Disassembly of `main()` at `0x0035E` – `0x003E2` reveals the exact BCD decoding algorithm applied to the first 5 bytes (`48 25 90 83 00`) read from `0x7F000`:
1. Each byte is split into low nibble (digit $2k$) and high nibble (digit $2k+1$):
   $$\text{Nibbles} = [8, 4, 5, 2, 0, 9, 3, 8, 0, 0]$$
2. Weighted by powers of 10 ($10^0 \dots 10^9$):
   $$\text{ESL\_ID} = 8 + 40 + 500 + 2000 + 0 + 900000 + 3000000 + 80000000 = \mathbf{83,902,548} \quad (\text{10-digit string: }\mathbf{0083902548})$$
3. Stored as a 32-bit Little-Endian integer **`0x050040D4`** (`D4 40 00 05`) at retained RAM `0x00842430`, where it serves as both the device's **over-the-air 2.4 GHz RF Node ID** and the payload of the **Code-128 barcode** rendered on the factory default display screen (`0x06364`).
4. Bytes `0x07F005`–`0x07F007` (`00 01 14`) hold the trailing factory batch/hardware provisioning metadata.

---

### 4.3 Runtime State / Config Sector (`0x01F000` – `0x01F064`)

```text
0x01F000:  01 00 00 00 00 01 01 00  00 00 00 00 00 00 00 00
0x01F010..0x01F063:  (84 bytes of 0x00)
```

At boot (`0x00402`–`0x0044C`), the firmware reads 100 bytes (`0x64`) from `0x01F000` (`0xF8 << 9`):
* `buf[0] = 0x01`: Provisioned / boot-display state (`<= 1` triggers validation of slot/mode indices `buf[1] <= 9`, `buf[2] <= 4`, `buf[3] <= 4` and invokes `0x01860` + `0x0651C`).
* Remainder (`0x00`s): Stored runtime schedule/slot counters and paired AP session parameters.

---

## 5. Hardware Architecture, PCB Inspection & Verified Pinout

### 5.1 PCB Component Identification ([`pcb-1-overview.jpg`](./pcb-1-overview.jpg) – [`pcb-4-soc-rf-flash.jpg`](./pcb-4-soc-rf-flash.jpg))

Inspecting the four high-resolution PCB photographs establishes the complete board-level BOM and layout:

| RefDes | Package / Type | Silkscreen / IC Marking | Component Identification & Circuit Role |
| :--- | :--- | :--- | :--- |
| **PCB** | 2-Layer FR4 (L-shaped) | `Endor Telink0750` / `2021-0816` / `change:D9` | BLOZI 7.5" Endor carrier board with top-left NFC coil arm (`AN 19.5mm`) and left power wing |
| **`U2`** | QFN32 ($5 \times 5\,\text{mm}$) | `TLSR8359` / `F512ET32` / `ZHAG2105` / `EFN956` | Telink **TLSR8359F512ET32** SoC (2021 week 05 silicon date code; 512 KB flash, 64 KB RAM) |
| **`Y2`** | SMD 3225 Crystal | `YXC` / `24.000` / `048DEI` | Yangxing Tech **24.000 MHz** reference crystal with load caps `C20` (DNP) and `C21` |
| **RF Network** | 0402 Passives + PCB Ant | `L9`, `C30`, `C10`, `C14`, `C28`, `L2`, `C31`, `L1`, `C27`, `C5`, `C1` | $\pi$-network RF impedance matching feeding the top-edge 2.4 GHz PCB trace antenna |
| **`L6`** | 0603/0805 Inductor | Unmarked ferrite | External inductor for TLSR8359 internal high-efficiency DC-DC step-down converter (`VDEC`/`VDDF`), bypassed by `C3`, `C33`, `C32`, `C19`, `C7`, `C4`, `C29` |
| **`U5`** | USON8 ($3 \times 2\,\text{mm}$) | `GD25Q` / `16EQ` / `EE5304` / `AJ2115` | GigaDevice **`GD25Q16EQ`** **16 Mbit (2 MB)** 3.3 V SPI NOR Flash (2021 week 15) with `R9` pull-up & `C42` bypass |
| **`U1`** | QFN16 | `FM11NC` / `08I` / `047N0G` | Fudan Micro **`FM11NC08I`** ISO14443-A NFC tag / I2C dual-interface IC with `R2`, `R8`, `R14` (DNP), `C9`, `C22`, feeding the `AN 19.5mm` PCB NFC antenna loop |
| **`P6`** | 2×4 SMD Test Pads | `1`, `2`, `7`, `8` (Pin 1 square) | Unpopulated programming/debug array: Pin 1 = **`GND`**, Pin 3 = **`SWS`** (`PA7`), Pin 5 = **`3V3`** |
| **`F16`–`F20`** | Circular Test Pads | `F16`, `F17`, `F19` (near `U2`); `F18`, `F20` (near `L3`) | Factory test points |
| **`PWR1`, `PWR3`** | 2-Pin Horizontal JST | `+` / `-` polarity silkscreen, `C8` | Dual parallel 3.0 V primary lithium battery pack headers |
| **`FPC` Conn.** | 24-Pin ZIF Flip-Lock | Flex: `FPC-C001` / `20.08.20` / `HB` | 0.5 mm pitch bottom-contact ZIF connector for 7.5" $800 \times 480$ BWR EPD (`GDEY075Z08` / `UC8179` on NFC variant; `GDEW075Z08`-series on non-NFC variant) |
| **`L3`, `Q1`, `R47`** | Boost Converter | `L3` inductor, `Q1` (`K30...` SOT-23 NMOS), `R47` (`0.47 Ω`), `01E`/`310` | `UC8179` external inductive boost switch stage (`RESE = 0.47 Ω` current sense; `R6`, `R4`, `C43`, `C46` DNP) |
| **`D2`, `D3`, `D6`** | SOD-323 / SOD-523 | `053N` (× 3) | Three `MBR0530`-class Schottky barrier diodes forming `UC8179` charge-pump high-voltage rails (`VGH`/`VGL`/`PREVGH`/`PREVGL`) with MLCCs `C13`, `C36`–`C41`, `C44`, `C45`, `C64` |
| **RGB LED + `R3/R5/R10`** | Reverse/Back-side LED | `R3`, `R5`, `R10` (below `P6`) | Common-anode RGB status LED driven through three series current-limiting resistors |

---

### 5.2 Complete Disassembled GPIO & Hardware Pinout Matrix

Every GPIO pin below was extracted directly from the `stock.bin` register/driver disassembly and visually corroborated against the PCB traces in [`pcb-3-p6-nfc-flash.jpg`](./pcb-3-p6-nfc-flash.jpg) and [`pcb-4-soc-rf-flash.jpg`](./pcb-4-soc-rf-flash.jpg):

| Subsystem | Signal Name | Telink GPIO | Direction / Active Level | Firmware Evidence & Functional Details |
| :--- | :--- | :--- | :--- | :--- |
| **E-Paper Display** | **`EPD_CS#`** | **`GPIO_PB4`** | Output, Active LOW (`0`) | `0x5BF4`, `0x5E1C`, `0x5ED4` (Bit-banged SPI Chip Select) |
| **E-Paper Display** | **`EPD_SCLK`** | **`GPIO_PB1`** | Output, Rising-edge clock | `0x5BF4`, `0x5E1C`, `0x5ED4` (Bit-banged SPI Clock) |
| **E-Paper Display** | **`EPD_MOSI`** | **`GPIO_PA1`** | Output, MSB-first | `0x5BF4`, `0x5E1C`, `0x5ED4` (Bit-banged SPI Serial Data) |
| **E-Paper Display** | **`EPD_DC#`** | **`GPIO_PC4`** | Output (`0`=Cmd, `1`=Data) | `0x5E4C` (`0` in cmd), `0x5EF0` (`1` in data) |
| **E-Paper Display** | **`EPD_RST#`** | **`GPIO_PC5`** | Output, Active LOW (`0`) | `0x5EA4` (10 ms LOW pulse + 10 ms recovery) |
| **E-Paper Display** | **`EPD_BUSY`** | **`GPIO_PC6`** | Input (`0` = Busy) | `0x5DF4` (Polls `PC_IN & 0x40` with watchdog clear) |
| **External Flash (`U5`)** | **`FLASH_CS#`** | **`GPIO_PB5`** | Output, Active LOW (`0`) | `0x6540` (`spi_masterCSpin_select(0x120)`) |
| **External Flash (`U5`)** | **`FLASH_MISO`** | **`GPIO_PB6`** | HW SPI `SDI` (Input) | `0x653C` -> `0x7F18(1)` (`SPI_GPIO_GROUP_B6B7D2D7`) |
| **External Flash (`U5`)** | **`FLASH_MOSI`** | **`GPIO_PB7`** | HW SPI `SDO` (Output) | `0x653C` -> `0x7F18(1)` (`SPI_GPIO_GROUP_B6B7D2D7`) |
| **External Flash (`U5`)** | **`FLASH_SCLK`** | **`GPIO_PD7`** | HW SPI `SCLK` @ 500 kHz | `0x6532` (`div=23`) + `0x653C` (`SPI_GPIO_GROUP_B6B7D2D7`) |
| **NFC (`U1`: FM11NC08I)** | **`NFC_SDA`** | **`GPIO_PC0`** | HW I2C SDA (10 kΩ PU) | `0x5014` -> `0x7C18(2)` (`I2C_GPIO_GROUP_C0C1`) |
| **NFC (`U1`: FM11NC08I)** | **`NFC_SCL`** | **`GPIO_PC1`** | HW I2C SCL @ 200 kHz | `0x5014` + `0x501C` (`div=30`, Slave ID `0xAE` / 7-bit `0x57`) |
| **NFC (`U1`: FM11NC08I)** | **`NFC_IRQ`** | **`GPIO_PD4`** | Input / Deep-Sleep Wakeup | `0x5BC0` (Configured as input + PMU pad wakeup, checked at `0x0272`) |
| **Status RGB LED** | **`LED_CH_A`** | **`GPIO_PA0`** | Output, **Active LOW (`0`)** | `0x6784`, `0x6804`, `0x68BC` (All OFF sets `PA0=PD2=PD3=1`) |
| **Status RGB LED** | **`LED_CH_B`** | **`GPIO_PD2`** | Output, **Active LOW (`0`)** | `0x6784`, `0x6804`, `0x68BC` |
| **Status RGB LED** | **`LED_CH_C`** | **`GPIO_PD3`** | Output, **Active LOW (`0`)** | `0x6784`, `0x6804`, `0x68BC` |
| **Power Monitoring** | **`VBAT_ADC`** | **`GPIO_PB0`** | Analog Input (ADC) | `0x020E` -> `0x703C(0x0101)` (`adc_vbat_init(GPIO_PB0)`) |
| **Debug / Flash** | **`SWS`** | **`GPIO_PA7`** | Bi-directional Single-Wire | Routed to `P6` Pin 3 (labeled `SWS` in red on `-3.jpg`) |

```text
       P6 Unpopulated 2x4 Programming Pad Array (pcb-3-p6-nfc-flash.jpg)
       ┌─────────────────────────┐
       │  [1: GND ■]   [2: NC/●] │   (Pin 1 = Square Pad, Top-Left)
       │  [3: SWS ●]   [4: ●   ] │   (SWS = GPIO_PA7)
       │  [5: 3V3 ●]   [6: ●   ] │   (3.3V Supply Rail)
       │  [7: ●    ]   [8: ●   ] │
       └─────────────────────────┘
```

---

## 6. Peripheral Subsystems Reverse Engineering

### 6.1 `UC8179` 7.5" $800 \times 480$ BWR EPD Driver (`0x5DF4` – `0x652E`)

Unlike Hanshow `Stellar` tags that use hardware SPI for the EPD, **`Endor Telink0750` reserves the hardware SPI peripheral for `GD25Q16EQ` (`U5`) and drives the `UC8179` EPD via a dedicated bit-banged SPI routine** (`0x5E1C` for commands, `0x5ED4` for data). The disassembled `stock.bin` driver below targets the NFC variant's **`GDEY075Z08`** (`UC8179`) panel; see [`../../docs/epd-lut-tuning.md`](../../docs/epd-lut-tuning.md) for the non-NFC **`GDEW075Z08`**-series 1-byte-CDI controller differences:
* **Display Initialization & Refresh Sequence (`0x5F4C`, `0x5F6C`, `0x5FAC`, `0x64E8`):**
  1. Hardware Reset (`GPIO_PC5` LOW 10 ms $\rightarrow$ HIGH 10 ms via `0x5EA4`).
  2. Panel Setting (`0x00` $\rightarrow$ `0x0F`): Enables LUT from OTP, $800 \times 480$ BWR 3-color mode (`0x5F4C`).
  3. VCOM and Data Interval (`0x50` $\rightarrow$ `0x20`, `0x07` at `0x5FC6` / `0x6440`).
  4. **Zero-Copy Streaming Frame Upload (`0x5FAC`):**
     * Sends **`0x10` (`DTM1` — Black/White Plane)**: Loops `480` rows $\times$ `100` bytes (`48,000` bytes = $800 \times 480 / 8$), reading 1-byte/block segments directly from external flash `GD25Q16EQ` via `0x6620` and streaming each byte to the EPD without allocating a 48 KB RAM framebuffer.
     * Sends **`0x13` (`DTM2` — Red Plane)**: Loops `0xBB80` (`48,000` bytes) from external flash to the EPD.
  5. **Power On, Refresh & Deep Sleep (`0x5F6C`):**
     * Sends `0x04` (Power ON) $\rightarrow$ waits `EPD_BUSY` (`PC6`)
     * Sends `0x12` (Display Refresh) $\rightarrow$ waits `1000` ticks + `EPD_BUSY`
     * Sends `0x02` (Power OFF) $\rightarrow$ waits `EPD_BUSY`
     * Sends `0x07` + `0xA5` (Deep Sleep) and tri-states/grounds EPD GPIOs via `0x5CF4`.
* **Built-in Factory Barcode Renderer (`0x4EE8` & `0x6364`):**
  * Contains a complete **Code-128** lookup table (`0x8EA0`–`0x913B`) and a **0–9 bitmap digit font** (`0x93E4`–`0x9593`, 10 glyphs $\times$ 36 bytes). On unprovisioned/factory boot or screen clear, `0x6364` renders the 10-digit ESL ID (`0083902548`) as a centered Code-128 barcode plus digits directly to the EPD without needing external flash assets.

---

### 6.2 External 2 MB SPI NOR Flash (`GD25Q16EQ`, `0x6530` – `0x66D6`)

The `GD25Q16EQ` (`U5`, 2,097,152 bytes) stores full $800 \times 480$ dual-plane BWR screen images ($96,000\text{ B}$ per frame):
* **Hardware SPI Setup (`0x6530`):** `500 kHz` Mode 0 SPI (`div = 23` @ 24 MHz) on `PD7` (`CLK`), `PB7` (`MOSI`), `PB6` (`MISO`), and `PB5` (`CS#`).
* **Implemented SPI Commands:**
  * `0xAB` (`0x654C`): Release from Deep Power-Down on MCU wakeup.
  * `0xB9` (`0x6570`): Deep Power-Down before MCU deep sleep (`0x6BB8`).
  * `0x06` (`0x6594`): Write Enable (`WREN`).
  * `0x05` (`0x65B8`): Read Status Register (`RDSR`, polls WIP bit 0).
  * `0x20` (`0x65E8`): 4 KB Sector Erase (24-bit address).
  * `0x03` (`0x6620`): Read Data (24-bit address).
  * `0x02` (`0x664C` / `0x6684`): Page Program (auto-splits across 256-byte page boundaries).
* **External Flash Slot Geometry (`.rodata` tables `0x8B34`–`0x8E9F`):**
  * Image/page slots are allocated in **`0x14000` (80 KB / 20 × 4 KB sector)** and `0x020000`/`0x050000`/`0x080000`/`0x0E4000` multi-bank blocks across the 2 MB address space (supporting up to 20+ uncompressed or RLE-compressed $800 \times 480$ planes plus scheduled page metadata at `0x050000`).

---

### 6.3 `FM11NC08I` NFC & Huawei CloudCampus NDEF Integration (`0x4B48` – `0x5173`)

* **I2C Bus (`0x5010`):** Hardware I2C Master on `GPIO_PC0` (`SDA`) and `GPIO_PC1` (`SCL`) at `200 kHz` (`DivClock = 30`), addressing `FM11NC08I` at 8-bit address `0xAE` (7-bit `0x57`).
* **Default NDEF URI Payload (`.data` @ `0x09DD0`):**
  ```text
  00 0F D1 01 0B 55 01 68 75 61 77 65 69 2E 63 6F 6D
  └─┬─┘ │  │  │  │  │  └──────────────┬─────────────┘
   Len  │  │  │  │  └─ URI Prefix 0x01 ("http://www.")
   15 B │  │  │  └──── Type 'U' (URI Record)
        │  │  └─────── Payload Length = 11 bytes
        │  └────────── Type Length = 1 byte
        └───────────── NDEF Header (MB=1, ME=1, SR=1, TNF=Well-Known)
  Decoded URI: "http://www.huawei.com"
  ```
* **ISO/IEC 7816-4 APDU FIFO Handler (`0x4C98`):** Processes contactless `SELECT` (`0xA4`), `READ BINARY` (`0xB0`), and `UPDATE BINARY` (`0xD6`) commands over `FM11NC08I`'s dual-port FIFO/EEPROM, protected by CRC-16 (`0x4FC4`), allowing a smartphone or PDA to wake the tag via `GPIO_PD4`, read its ESL ID, or push provisioning/page-switch commands.

---

### 6.4 RGB LED (`0x6784` – `0x68EE`)

The status LEDs on `GPIO_PA0`, `GPIO_PD2`, and `GPIO_PD3` are **Active LOW** (common anode connected to 3.3 V through resistors `R3`, `R5`, `R10`). `0x6804(color_idx)` indexes an 8-entry jump table at `0x9594` (`0` = all ON, `1`–`6` = single/dual color combinations, `7` = all OFF / `0x68BC` sets `PA0=PD2=PD3=1`).

---

## 7. Proprietary 2.4 GHz RF Protocol & Power Management

### 7.1 Transceiver Configuration (`0x68F0`, `0x8360` – `0x877F`)

Although `TLSR8359` uses the exact same 2.4 GHz RF baseband as `TLSR8258` (including full BLE 5.0 `1M`/`2M`/`Coded` support in `0x8360`), the stock BLOZI firmware operates in **Telink Proprietary Private Mode**:
* **Modulation Modes:**
  * **`RF_MODE_PRIVATE_250K`** (`r0 = 64` / `0x40` passed to `0x68F0`) — Long-range **250 kbps** GFSK for periodic AP beacon polling, association/discovery (`0x1E34`, opcode `0x80`), and heartbeat reporting (`0x1CC8`).
  * **`RF_MODE_PRIVATE_500K`** (`r0 = 128` / `0x80` passed to `0x68F0` at `0x57F6`, `0x58FA`, `0x5A52`, `0x5A6E`) — **500 kbps** GFSK for bulk bitmap/image frame downloads into `GD25Q16EQ`.
* **RF Access Code / Sync Word (`0x09FB8`):** `53 78 56 54` (`"SxVT"`).
* **TX Power Index:** `29` (`0x1D`, passed to `0x13E8` at `0x6926`).
* **64-Byte Packet Framing (`0x6A48`):**
  * `pkt[0] = 0x40` (frame length), `pkt[4] = 0x39` (protocol marker), `pkt[5..58]` = payload, `pkt[59]` = bytewise XOR checksum over `pkt[4..58]`, `pkt[62..63]` = 16-bit CRC (`0x8005` polynomial, `0xFFFF` seed at `0x6AC2`).
* **Channel Hopping Table (`0x936C`, 10 Groups $\times$ 4 Channels):**
  Configured in 0.5 MHz steps (`f = 2400 + ch/2` MHz via `rf_set_channel` at `0x8478`):
  * **Group 0:** `2402.0`, `2415.0`, `2440.0`, `2465.0` MHz
  * **Group 1:** `2405.0`, `2418.0`, `2443.0`, `2468.0` MHz
  * **Group 2:** `2408.0`, `2421.0`, `2446.0`, `2471.0` MHz
  * **Group 3:** `2404.0`, `2424.0`, `2449.0`, `2474.0` MHz
  * **Group 4:** `2409.0`, `2427.0`, `2452.0`, `2477.0` MHz
  * **Group 5:** `2407.0`, `2430.0`, `2455.0`, `2480.0` MHz
  * **Groups 6–9:** Additional hopping sets spanning `2403.0` – `2472.0` MHz.

### 7.2 Deep-Sleep & RTC Lifecycle (`0x18A0`, `0x6BA4`)

Before entering deep sleep with 32 KB retention (`0x6BA4`), the firmware shuts down the RF transceiver (`0x19C8`), puts `GD25Q16EQ` into Deep Power-Down (`0xB9` via `0x6570`), switches all GPIO ports to high-impedance/low-leakage (`PA..PD_OEN = 0xFF`), tri-states EPD pins (`0x5CF4`), and arms both the **32 kHz RC timer wakeup** and **`GPIO_PD4` (`NFC_IRQ`) pad wakeup**. An internal RTC (`0x18A0`) tracks seconds, minutes, hours, and calendar days (`0x8B20`), triggering an automatic daily display check/refresh at `23:00:00` (`0x1980`–`0x19B6`).

---

## 8. Custom Firmware Porting (`oepl-tlsr` / `BOARD_ENDOR_0750` & `BOARD_ENDOR_0750_NFC`)

### 8.1 Architectural Requirements for $800 \times 480$ BWR

1. **Streaming Framebuffer Architecture:** A single 2-plane $800 \times 480$ BWR image requires **`96,000 bytes` ($93.75\,\text{KB}$)** ($48,000\,\text{B}$ Black/White + $48,000\,\text{B}$ Red), exceeding the `TLSR8359`'s `64 KB` SRAM. Custom firmware (`oepl-tlsr`) streams incoming OEPL/G5 blocks via **`GD25Q16EQ` (`U5`, 2 MB)** (`16 × 128 KB` rotating partitions) and pushes decoded rows to `UC8179` (`0x10` & `0x13`) over the bit-banged EPD pins (see [`../../src/board_config.h`](../../src/board_config.h) and [`../../docs/flash-wear-and-compression.md`](../../docs/flash-wear-and-compression.md)).
2. **Existing Calibration Preserved:** Because `0x76000` already holds `A4:C1:38:D8:B4:DC` and `0x77000` already holds `0x60`, standard Telink SDK initialization works out of the box.

### 8.2 Verified Board Definition (`BOARD_ENDOR_0750` / `BOARD_ENDOR_0750_NFC` — see [`../../src/board_config.h`](../../src/board_config.h))

```c
/**********************************************************************
 * Board Configuration: BLOZI Endor 7.5" ESL (Endor Telink0750 D9)
 * Silicon Platform:    Telink TLSR8359F512ET32 (QFN32, 512 KB Flash)
 * Display Panel:       7.5" 800x480 BWR (GDEY075Z08 / UC8179 on NFC; GDEW075Z08-series on non-NFC)
 **********************************************************************/
#ifndef BOARD_ENDOR_0750_H_
#define BOARD_ENDOR_0750_H_

#include "drivers/8258/gpio_8258.h"

// --------------------------------------------------------------------
// 7.5" UC8179 E-Paper Display (Bit-Banged SPI Interface)
// --------------------------------------------------------------------
#define EPD_CS_PIN              GPIO_PB4
#define EPD_SCLK_PIN            GPIO_PB1
#define EPD_MOSI_PIN            GPIO_PA1
#define EPD_DC_PIN              GPIO_PC4
#define EPD_RESET_PIN           GPIO_PC5
#define EPD_BUSY_PIN            GPIO_PC6
// Note: No separate MOSFET power-gate GPIO; UC8179 uses Deep Sleep (0x07 -> 0xA5).

// --------------------------------------------------------------------
// External 2 MB SPI NOR Flash (U5: GigaDevice GD25Q16EQ)
// --------------------------------------------------------------------
#define EXT_FLASH_SPI_GROUP     SPI_GPIO_GROUP_B6B7D2D7 // MISO=PB6, MOSI=PB7, CLK=PD7
#define EXT_FLASH_CS_PIN        GPIO_PB5
#define EXT_FLASH_SIZE_BYTES    (2 * 1024 * 1024)

// --------------------------------------------------------------------
// NFC Dual-Interface Tag (U1: Fudan Micro FM11NC08I)
// --------------------------------------------------------------------
#define NFC_I2C_GROUP           I2C_GPIO_GROUP_C0C1     // SDA=PC0, SCL=PC1
#define NFC_I2C_ADDR_8BIT       0xAE                    // 7-bit 0x57
#define NFC_IRQ_PIN             GPIO_PD4                // Deep-sleep wakeup pad

// --------------------------------------------------------------------
// Common-Anode RGB Status LED (Active LOW)
// --------------------------------------------------------------------
#define LED_CH_A_PIN            GPIO_PA0                // Active LOW
#define LED_CH_B_PIN            GPIO_PD2                // Active LOW
#define LED_CH_C_PIN            GPIO_PD3                // Active LOW
#define LED_ACTIVE_LEVEL        0

// --------------------------------------------------------------------
// Battery Voltage ADC & SWS Programming
// --------------------------------------------------------------------
#define VBAT_ADC_PIN            GPIO_PB0
#define SWS_PIN                 GPIO_PA7                // P6 Pin 3

#endif /* BOARD_ENDOR_0750_H_ */
```

---

## 9. Wired SWS Backup, Restoration & Flashing Guide

Using the unpopulated **`P6` 2×4 test pad array** visible on the back PCB (labeled in [`pcb-3-p6-nfc-flash.jpg`](./pcb-3-p6-nfc-flash.jpg)):
* **Connections:** `P6 Pin 1 (Square)` $\rightarrow$ **`GND`**, `P6 Pin 3` $\rightarrow$ **`SWS`**, `P6 Pin 5` $\rightarrow$ **`3V3`**.

> [!WARNING]
> **Power Supply Warning During EPD Refresh:**
> Disconnect the `PWR1`/`PWR3` battery packs before connecting external `3.3 V` to `P6`. Conversely, never exceed `3.6 V` (`TLSR8359` absolute max), and when testing full-screen `UC8179` refreshes on bench power, use a dedicated `3.3 V` regulator capable of `>= 100 mA` peak pulses rather than a weak USB-UART internal 3.3 V LDO.

```bash
# 1. Back up full 512 KB internal flash via tlsr-flasher
python3 TlsrPgm.py \
    -p /dev/ttyUSB0 rf 0 0x80000 backup_Endor_0750.bin

# 2. Restore authentic stock 512 KB dump with verification
python3 TlsrPgm.py \
    -p /dev/ttyUSB0 -v wf 0 tag/reference/endor0750/stock.bin

# 3. Flash oepl-tlsr tag firmware to Bank 0 (preserving 0x76000, 0x77000, 0x7F000)
make -C tag flash TARGET=endor0750-nfc SERIAL_PORT=/dev/ttyUSB0
# Or for the non-NFC 1-byte CDI variant:
make -C tag flash TARGET=endor0750 SERIAL_PORT=/dev/ttyUSB0
```

> [!CAUTION]
> **Preserve Factory Calibration & Identity Sectors:**
> Never perform an unbacked chip-erase (`ea`) without keeping a verified full backup. Always preserve:
> * `0x076000` – `0x076FFF`: Telink Factory IEEE MAC (`A4:C1:38:D8:B4:DC`), calibration bytes (`0x16, 0xB6`), and OTP flag (`0x66`).
> * `0x077000` – `0x077FFF`: 24 MHz Crystal load capacitance trim (`0x60`).
> * `0x07F000` – `0x07FFFF`: BLOZI Provisioned ESL ID (`48 25 90 83 00 00 01 14` $\rightarrow$ `0083902548`) if you ever intend to revert to the stock ESL infrastructure.

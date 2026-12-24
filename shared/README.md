# `shared` — Cross-Target Protocol, Compression & OTA Library

Single source of truth for wire protocols, lossless image compression, and dual-bank OTA logic shared identically across the TLSR8258 **tag** firmware, the TLSR8258 **AP radio** coprocessor, and the ESP32 **ESPHome AP** component.

---

## What It Does

Keeping these C/header files in one directory eliminates drift between the three firmware targets:

| File(s) | Purpose | Key Details |
| :--- | :--- | :--- |
| [`oepl_proto.h`](oepl_proto.h) | Native IEEE 802.15.4 OEPL over-the-air protocol | PAN ID `0x4447`, max payload `125 B`, packed 802.15.4 MAC headers, frame types, `DATATYPE_IMG_SELECTIVE_G5 (0x32)`, `CAP_SUPPORTS_SELECTIVE (1 << 5)`, and OEPL packet definitions |
| [`oepl_radio_v2.h`](oepl_radio_v2.h) | ESP32 ↔ TLSR8258 UART v2 transport protocol | COBS + CRC-16/CCITT-FALSE framing, `115200` handshake → `1000000` baud default (`OEPL_V2_BAUD`), `4096 B` blocks / `240 B` chunks, window size `4`, ACK/retry |
| [`oepl_g5.h`](oepl_g5.h) / [`oepl_g5.c`](oepl_g5.c) | Streaming 2D scanline G5 compression | Magic `'G','5'`, 1bpp/2bpp planes (`OEPL_G5_FLAG_2BPP`), selective delta flags (`OEPL_G5_FLAG_SELECTIVE_BWR = 0x02`, `OEPL_G5_FLAG_SELECTIVE_FAST = 0x04`) with 2-bit `(0,0)=HOLD` encoding, max width `1024 px`, low-SRAM streaming encoder/decoder |
| [`tlsr_ota.h`](tlsr_ota.h) / [`tlsr_ota.c`](tlsr_ota.c) | Dual-bank Telink OTA state machine & validator | Bank 0 (`0x00000`) / Bank 1 (`0x40000`), max `128 KB` per bank, `0x4B` boot flag, Telink magic `0x5D 0x02`, manufacturer code `0x1141`, CRC-32 validation |

---

## How Each Target Consumes `shared/`

- **`tag/`**: Includes `../shared` directly and compiles `../shared/oepl_g5.c` (plus `../shared/tlsr_ota.c` in host tests).
- **`ap-radio/`**: Includes `../shared` directly and compiles `../shared/tlsr_ota.c`.
- **`esphome/components/oepl_ap/`**: Contains **symlinks** pointing to `../../../shared/*` so ESPHome's `external_components` git loader compiles the exact same files with zero duplication.

> **Note:** On `hub/`, the TypeScript server maintains a matching TS port of the G5 and Selective G5 encoders (`hub/server/oepl/g5.ts`) verified by `hub/tests/g5-quantizer.test.ts` and `hub/tests/selective-g5.test.ts`.

---

## Compiling & Testing

`shared/` has no standalone build — it is compiled as part of each target and exercised by all three host unit test suites:

```bash
# Run all 3 host unit test suites from the repo root
make test
```

---

## Tips

- **Preserve symlinks:** Do not replace the symlinks inside `esphome/components/oepl_ap/` with copied files. Keep git symlink support enabled when cloning (on Windows, enable `git config core.symlinks true` or Developer Mode).
- **Avoid target-specific headers:** Files in `shared/` must compile cleanly under `tc32-elf-gcc` (C99/gnu99), host `gcc` (gnu11), and ESP-IDF `g++` (C++17). Guard MCU-specific includes with `#if defined(MCU_CORE_826x)` or similar.
- **Check struct packing:** Wire structs use `__attribute__((packed))` and little-endian field layout; avoid unguarded compiler-specific padding changes.
- **Keep G5 in sync:** If you modify the G5 wire format in `oepl_g5.{h,c}`, update `hub/server/oepl/g5.ts` and the embedded quantizer/encoder in `esphome/components/oepl_ap/web_ui.html` to match.
- **Change baud rate safely:** Override `OEPL_V2_BAUD` at compile time (e.g., `make -C ap-radio BAUD=2000000`) rather than hardcoding a different default in `oepl_radio_v2.h`.

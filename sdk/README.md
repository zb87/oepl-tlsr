# `sdk` — Shared Telink TLSR8258 Bare-Metal SDK

Minimal, vendored Telink TLSR8258 bare-metal SDK and firmware-patching tool shared by [`tag/`](../tag/README.md) and [`ap-radio/`](../ap-radio/README.md).

---

## What It Contains

| Path | Description |
| :--- | :--- |
| `platform/boot/` | Startup assembly (`cstartup_8258.S`), boot config (`link_cfg.S`), and linker script (`boot_8258.link`) |
| `platform/chip_8258/` | TLSR8258 peripheral headers (`rf_drv.h`, `pm.h`, `gpio.h`, `i2c.h`, `spi.h`, `uart.h`, `timer.h`, etc.) plus `adc.c` and `flash.c` |
| `platform/lib/libdrivers_8258.a` | Precompiled Telink TLSR8258 driver library |
| `platform/tc32/div_mod.S` | Software integer division/modulo helpers for TC32 |
| `platform/platform.h` | Top-level platform header selector |
| `proj/common/` | Common compiler macros, types, bit helpers, and assertions |
| `tools/tl_check_fw.py` | Post-build firmware patcher (16-byte padding, length, `0x5D 0x02` magic, CRC-32) |
| `LICENSE.txt` | Apache License 2.0 (also mirrored at the repository root [`LICENSE`](../LICENSE)) |

---

## Installing the TC32 Toolchain

Both `tag/` and `ap-radio/` compile with the **Telink TC32 GCC toolchain** (`tc32-elf-gcc`).

- **Default expected path:** `/opt/tc32/bin/tc32-elf-gcc`
- **Custom path overrides:**
  - For `tag/`: `make -C tag TC32PATH=/path/to/tc32/bin <target>`
  - For `ap-radio/`: `make -C ap-radio COMPILE_PREFIX=/path/to/tc32/bin/tc32`
- **Python 3:** Required for `tools/tl_check_fw.py`.

---

## Firmware Patching (`tools/tl_check_fw.py`)

Raw binaries produced by `tc32-elf-objcopy -O binary` will **not** boot on a TLSR8258 ROM bootloader until patched. Both Makefiles invoke `python3 ../sdk/tools/tl_check_fw.py <file>.bin` automatically, which:

1. Checks whether bytes `0x06..0x07` already equal the Telink magic `0x5D 0x02` (idempotent).
2. Pads the binary with `0xFF` to a 16-byte multiple.
3. Writes total image length (including the 4-byte CRC) as little-endian `uint32` at offset `0x18..0x1B`.
4. Writes the Telink boot magic `0x5D 0x02` at offset `0x06..0x07`.
5. Appends an inverted IEEE CRC-32 checksum (4 bytes, little-endian).

---

## Tips

- **Match ABI flags:** Do not remove `-fpack-struct`, `-fshort-enums`, or `-fshort-wchar` from the `tag/` or `ap-radio/` Makefiles — `libdrivers_8258.a` was compiled with those ABI settings.
- **No direct edits needed:** When porting a new board or display driver, keep board-specific changes inside `tag/src/` or `ap-radio/src/` rather than modifying `sdk/`.
- **Do not run `tl_check_fw.py` on unaligned manual patches:** If you inspect a `.bin` file after building, its final 4 bytes are the CRC-32 and `0x06..0x07` must be `5D 02`.
- **Host unit tests do not use `sdk/`:** `make test` compiles with native `gcc`/`g++` and needs neither `tc32-elf-gcc` nor `libdrivers_8258.a`.

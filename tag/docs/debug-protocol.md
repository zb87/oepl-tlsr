# Bidirectional Debug Communication Protocol

This protocol lets you (or an autonomous agent) experiment with new e-paper refresh modes, partial updates, custom LUT tables, or register sequences **without reflashing or changing the AP**.

- **Production tags (`DEBUG_PROTO=0`, default):** Retain zero log-queue RAM and only respond to `DEBUG_OP_PING (0xF0)`; all other debug opcodes return `ERR:DEBUG_PROTO=0`.
- **Debug tags (`DEBUG_PROTO=1`):** Mount custom opcodes (`0x00..0xEF`) in [`tag/src/debug_handler.c`](../src/debug_handler.c), queue async logs in Retention RAM across deep sleep, and support temporary 1–60 s fast-poll sessions.

---

## Wire Protocol (`shared/oepl_proto.h`)

### Downlink (AP → Tag): `DATATYPE_DEBUG_DATA (0xD0)`
Carried inside standard `oepl_avail_data_info` + OEPL block transfer:
- `dataType`: `0xD0` (`DATATYPE_DEBUG_DATA`)
- `dataTypeArgument`: 1-byte opcode
  - `0x00..0xEF`: Open for custom handlers in `tag/src/debug_handler.c`
  - `0xF0`: `DEBUG_OP_PING` — built-in ping/telemetry reply
  - `0xF1`: `DEBUG_OP_SET_POLL` — 4-byte LE `<uint16 interval_s, uint16 duration_s>` (`0, 0` disables fast poll)
  - `0xF2`: `DEBUG_OP_FLUSH_LOGS` — immediately drains queued Retention RAM logs
- `dataSize`: `0` B (inline trigger), `1..4096` B (single block in SRAM), or `4097..65536` B (multi-block stream)
- `nextCheckIn`: optional `0x8000 | sec` override (1–4 s honored directly on `DATATYPE_DEBUG_DATA`)

### Uplink (Tag → AP): `PKT_TAG_RETURN_DATA (0xE1)`
Chunked into ≤90 B frames with per-chunk `PKT_TAG_RETURN_DATA_ACK (0xE2)`:
- `dataType`: `0xD0` (`TAG_RET_DEBUG_LOG`), `0xD1` (`TAG_RET_DEBUG_BIN`), `0xD2` (`TAG_RET_DEBUG_RESP`)
- `partId`: bits `0..6` = chunk index (`0..127`), bit `7` (`0x80`, `TAG_RET_PART_FINAL`) = final chunk
- `dataVer`: correlates responses to the downlink command `dataVer` (or unique ID for async logs)

The AP radio coprocessor (`ap-radio/src/oepl_mac.c`) deduplicates on `(mac, dataVer, partId, dataType)`, so multi-part messages arrive intact while RF retries are ACKed cleanly.

---

## AP HTTP & WebSocket API

| Endpoint / Event | Purpose |
| :--- | :--- |
| `POST /debug_cmd` | Queue `DATATYPE_DEBUG_DATA` via JSON (`{"mac","op","text"\|"hex","ttl","next_checkin"}`), form, or raw `application/octet-stream` with query params `?mac=...&op=...&ttl=...&next_checkin=...` (≤64 KB). |
| `GET /debug_logs?mac=...&since=ID&limit=N` | Poll the AP's in-RAM ring buffer (128 chunks, never persisted to SPIFFS). |
| `POST /debug_logs/clear[?mac=...]` | Clear buffered tag return logs. |
| WS `{"tagReturn":{...}}` | Real-time push for every received chunk. |

The AP Web UI also includes a **Debug** tab for sending preset/custom commands and viewing live return logs.

---

## Tag Firmware API (`DEBUG_PROTO=1`)

Edit [`tag/src/debug_handler.c`](../src/debug_handler.c):

- `debug_handler_on_cmd(opcode, ver, data, len)` — handles `0x00..0xEF` with `0..4096` B payloads.
- `debug_handler_on_stream_begin / block / commit` — handles `4097..65536` B multi-block payloads (e.g., custom LUTs or partial bitmaps).
- `debug_proto_send_resp(ver, data, len)` / `debug_proto_send_resp_fmt(ver, fmt, ...)` — send correlated reply (`TAG_RET_DEBUG_RESP`).
- `debug_proto_queue_log(fmt, ...)` — append async UTF-8 log to Retention RAM FIFO (1024 B, flushed on every check-in, including after EPD refreshes).
- `debug_proto_queue_bin(TAG_RET_DEBUG_BIN, ver, data, len)` — queue raw binary uplink.

Starter opcodes in `tag/src/debug_handler.c`:
- `0x01`: Echo payload back verbatim.
- `0x02`: Return telemetry (`hw`, `vbat`, `temp`, `busy`, `bank`, `refresh`).
- `0x03`: Trigger EPD splash refresh (emits async `EPD done OK ms=...` log on completion).

Board-specific EPD tuning opcodes (`EPD_CTRL_SSD1683` / `endor0420`, compiled only when `DEBUG_PROTO=1`):
- `0x10`: On-the-fly SSD1683 waveform refresh test with a **240-byte config payload** (`epd_debug_ssd1683_refresh()` in [`tag/src/epd/epd.c`](../src/epd/epd.c)):
  - `[0]` `flags`: `0x01` = BW mode (`0xCF`, else `0xC7` 3-color), `0x02` = override voltages (`[234..239]`), `0x04` = OTP Full (`0xF7`), `0x08` = apply custom `0x3C` border (`[2]`), `0x10` = write Red pixels with `0x24=0,0x26=1`, `0x20` = run compiled `EPD_REFRESH_FAST_BWR`, `0x40` = differential partial B&W (`old_pat` → `0x26`, `pat` → `0x24`, forces `0xCF` and default border `0x80`).
  - `[1]` `pat` (new procedural 400×300 pattern): `0` = all White, `1`/`2` = orthogonal 9-transition BWR stress patterns A/B, `3`/`4` = simulated weather dashboards A/B, `5` = partial B&W Light-Left / Static-Right, `6` = partial B&W Dark-Left / Static-Right, `7` = full-screen Dark Mode.
  - `[2]` `border_val` (`0x3C`) · `[3]` `ctrl1_val` (`0x21` byte 0, e.g. `0x40` bypasses Red RAM to `0`) · `[4]` `timeout_s` (`0` = default `35 s`) · `[5]` `old_pat` (for `flags & 0x40`) · `[6]` reserved.
  - `[7..233]` `lut[227]` (`0x32` register payload).
  - `[234..239]` optional voltage overrides: `0x3F (EOPT)`, `0x03 (VGH)`, `0x04 (VSH1, VSH2, VSL)`, `0x2C (VCOM)`.
  - Emits `"ssd1683_started flags=... pat=... temp=..."` immediately and an async `"EPD done OK ms=... busy=0"` log when `BUSY` releases.
- `0x11`: Read SSD1683 OTP metadata (`0x1B` temp, `0x2F` status/chip ID, `0x2D` display options incl. factory `vcom` & display mode, `0x2E` user ID) after `0x22=0xB1` (`epd_debug_ssd1683_read_otp()`).

> Note: On TLSR8258 (`-nostdlib`), `mini_vsnprintf` supports `%s`, `%c`, `%d`, `%u`, `%ld`, `%lu`, `%x`, `%X`, `%lx`, `%lX` (avoid `%llx` and `%zu`).

---

## Agent Looping Workflow (`tools/tag_debug.py`)

> Note: `--json` is a **top-level flag** and must be placed before the subcommand. Also, `tag/Makefile` does not automatically rebuild cached `.o` files when toggling `DEBUG_PROTO=0/1`, so clear `tag/build/tlsr-oepl-<target>` before switching build modes.

```bash
export OEPL_AP_URL=http://oepl-ap.local
export OEPL_TAG_MAC=AABBCCFEFF010203

# 1. Edit tag/src/debug_handler.c, then clean-build ONLY the tag with DEBUG_PROTO=1
rm -rf tag/build/tlsr-oepl-endor0420
make tag TARGET=endor0420 DEBUG_PROTO=1

# 2. Push tag firmware over OTA (AP stays untouched)
python3 tools/tag_debug.py --json ota tag/bin/tlsr-oepl-endor0420.bin --wait 120

# 3. Enable fast-poll (every 2 s for 180 s)
python3 tools/tag_debug.py --json poll --interval 2 --duration 180 --wait 45

# 4. Run experiment and wait for response + async EPD completion log
python3 tools/tag_debug.py --json send --op 0x03 --wait 15 --until "EPD done"

# 5. Send binary payload (e.g., 240 B SSD1683 tuning cfg or <=64 KB custom stream)
python3 tools/tag_debug.py --json send --op 0x10 --file ./lut_test.bin --wait 25 --until "EPD done"

# 6. Restore normal sleep when done
python3 tools/tag_debug.py --json poll --interval 0 --duration 0 --wait 15
```

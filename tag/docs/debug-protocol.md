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

> Note: On TLSR8258 (`-nostdlib`), `mini_vsnprintf` supports `%s`, `%c`, `%d`, `%u`, `%ld`, `%lu`, `%x`, `%X`, `%lx`, `%lX` (avoid `%llx` and `%zu`).

---

## Agent Looping Workflow (`tools/tag_debug.py`)

```bash
export OEPL_AP_URL=http://oepl-ap.local
export OEPL_TAG_MAC=AABBCCFEFF010203

# 1. Edit tag/src/debug_handler.c, then build ONLY the tag with DEBUG_PROTO=1
make tag TARGET=endor0420 DEBUG_PROTO=1

# 2. Push tag firmware over OTA (AP stays untouched)
python3 tools/tag_debug.py ota tag/bin/tlsr-oepl-endor0420.bin --wait 120 --json

# 3. Enable fast-poll (every 2 s for 180 s)
python3 tools/tag_debug.py poll --interval 2 --duration 180 --wait 45 --json

# 4. Run experiment and wait for response + async EPD completion log
python3 tools/tag_debug.py send --op 0x03 --wait 15 --until "EPD done" --json

# 5. Send large binary payload (e.g., custom LUT or partial bitmap, <=64 KB)
python3 tools/tag_debug.py send --op 0x10 --file ./lut_test.bin --wait 20 --json

# 6. Restore normal sleep when done
python3 tools/tag_debug.py poll --interval 0 --duration 0 --wait 10 --json
```

# Tag Check-In Retry & AP Scanning Recovery Protocol

This document specifies how `tlsr-oepl` manages sleep intervals after missed check-ins, tracks offline retry duration, transitions into AP scanning mode after 300 seconds, and applies tiered exponential backoff during prolonged AP outages.

---

## 1. Design Goals

1. **Preserve responsiveness for short-interval tags**: A tag configured for a fast check-in interval (e.g., `15 s`) that misses a single packet retries at `15 s` instead of jumping straight to `40 s`.
2. **Bound battery drain on long-interval tags**: A tag configured for a long check-in interval (e.g., `600 s` or `3600 s`) caps its retry interval at **`40 s`** (`OEPL_RETRY_MAX_INTERVAL_SEC`) when a check-in fails, so transient interference or a momentary AP reboot is recovered quickly without waiting another full period.
3. **Resilience before dropping the AP link**: A linked tag retries on its known channel for **`300 s`** (`OEPL_OFFLINE_SCAN_THRESHOLD_S`) measured from the first missed check-in before assuming the AP moved channels or disappeared.
4. **Low-power multi-channel discovery during outages**: Once `offline_sec > 300 s` (or on unlinked cold boot), the tag enters **AP Scanning Mode**, sweeping all candidate channels at `+10 dBm` with a 3-attempt-per-tier `2x` exponential backoff capped at **`1800 s`** (`30 min`).

---

## 2. State Machine

```mermaid
stateDiagram-v2
    [*] --> LinkedNormal: "Cold boot with saved AP link"
    [*] --> APScanMode: "Cold boot without saved AP link"

    LinkedNormal --> LinkedNormal: "Check-in OK (sleep = nextCheckIn, reset offline counters)"
    LinkedNormal --> LinkedRetry: "Check-in missed (retry = clamp(last_checkin_sec, 5s, 40s))"

    LinkedRetry --> LinkedNormal: "Check-in OK (reset offline_sec, pending_offline_sec, scan_misses)"
    LinkedRetry --> LinkedRetry: "TIMED wakeup and offline_sec <= 300s (retry = clamp(last_checkin_sec, 5s, 40s))"
    LinkedRetry --> APScanMode: "TIMED wakeup and offline_sec > 300s (unlink AP)"
    LinkedRetry --> APScanMode: "CMD_DO_SCAN or CMD_DO_RESET_SETTINGS"

    APScanMode --> LinkedNormal: "PONG + Check-in OK (save AP link, reset all recovery counters)"
    APScanMode --> APScanMode: "Scan miss or PONG without Check-in OK (backoff 40x3 -> 80x3 -> ... -> 1800s)"
```

---

## 3. Protocol Constants & State Variables

All timing constants and state fields are defined in [`tag/src/oepl_tag.h`](../src/oepl_tag.h) and implemented in [`tag/src/oepl_tag.c`](../src/oepl_tag.c).

### Constants

| Constant | Value | Meaning |
| :--- | :---: | :--- |
| `OEPL_DEFAULT_CHECKIN_SEC` | `40 s` | Default check-in interval on boot or when `nextCheckIn == 0` |
| `OEPL_RETRY_MIN_INTERVAL_SEC` | `5 s` | Minimum allowed check-in / retry sleep interval |
| `OEPL_RETRY_MAX_INTERVAL_SEC` | `40 s` | Maximum retry sleep interval while linked |
| `OEPL_OFFLINE_SCAN_THRESHOLD_S` | `300 s` | Cumulative timed retry budget before entering AP Scanning Mode |
| `OEPL_SCAN_BACKOFF_BASE_SEC` | `40 s` | Initial AP Scanning Mode sleep duration |
| `OEPL_SCAN_BACKOFF_STEPS` | `3` | Failed scan cycles per backoff tier before doubling |
| `OEPL_SCAN_BACKOFF_MAX_SEC` | `1800 s` | Maximum AP Scanning Mode sleep duration (`30 min`) |

### Retention SRAM Context (`oepl_tag_ctx_t`)

| Field | Type | Role |
| :--- | :--- | :--- |
| `ap_linked` | `bool` | `true` when associated with an AP MAC + channel; `false` triggers AP scan |
| `last_checkin_sec` | `uint32_t` | Most recent decoded `nextCheckIn` from a successful check-in (default `40 s`) |
| `missed_checkins` | `uint32_t` | Total consecutive failed check-in cycles across retry + scan phases |
| `offline_sec` | `uint32_t` | Cumulative elapsed seconds of completed `TIMED` retry sleeps since the first miss |
| `pending_offline_sec` | `uint32_t` | Retry sleep duration scheduled on the previous linked miss, credited on the next `TIMED` wakeup |
| `scan_misses` | `uint32_t` | Consecutive failed cycles while in AP Scanning Mode |

---

## 4. Exact Sleep & Transition Rules

### 4.1 Normal Check-In (`oepl_decode_next_checkin_sec`)

On a successful `PKT_AVAIL_DATA_INFO` response:

1. `missed_checkins`, `scan_misses`, `offline_sec`, and `pending_offline_sec` are all reset to `0`.
2. `nextCheckIn` is decoded and clamped to `[5, 86400]` seconds (`0` decodes to `40 s`; bit `0x8000` indicates seconds, otherwise minutes).
3. The decoded value is stored in `ctx->last_checkin_sec` for future retry calculations.

### 4.2 Linked Missed Check-In Retry (`oepl_compute_retry_sec`)

When `ap_linked == true` and both `PKT_AVAIL_DATA_REQ` attempts (`baseline_tx_dbm`, then `+10 dBm`) receive no valid `PKT_AVAIL_DATA_INFO`:

```text
retry_sec = oepl_compute_retry_sec(last_checkin_sec)
          = 40                      if last_checkin_sec == 0
          = clamp(last_checkin_sec, 5, 40)   otherwise
```

- The tag stays linked on its current `channel` and `ap_mac`.
- `pending_offline_sec` is set to `retry_sec`, and the tag sleeps for `retry_sec`.
- **When the tag wakes up**:
  - If `wakeup_reason == WAKEUP_REASON_TIMED`, `pending_offline_sec` is added to `offline_sec` and `pending_offline_sec` is cleared.
  - If `wakeup_reason != WAKEUP_REASON_TIMED` (e.g., an early `WAKEUP_REASON_NFC` tap), `pending_offline_sec` is **not** added to `offline_sec` because the scheduled timer sleep did not finish.

### 4.3 Entering AP Scanning Mode (`offline_sec > 300 s`)

At the start of a cycle (after crediting `pending_offline_sec` if `WAKEUP_REASON_TIMED`):

- If `ap_linked && !force_scan && offline_sec > 300`:
  - The tag sets `ap_linked = false`, `scan_misses = 0`, and immediately enters **AP Scanning Mode** on that wakeup.
- When `ap_linked == false` or `force_scan == true`:
  - `scan_channels()` sweeps `{27, 11, 15, 20, 25, 26}` at `+10 dBm`, sending broadcast `PKT_PING` (`0xED`) and listening `45 ms` per channel for a unicast `PKT_PONG` (`0xEE`).
  - If `PKT_PONG` arrives, the tag updates `channel` and `ap_mac` (calling `save_ap_link`), sets `wakeup_reason = WAKEUP_REASON_NETWORK_SCAN` (if it was `WAKEUP_REASON_TIMED`), and immediately attempts `PKT_AVAIL_DATA_REQ`.
  - If no `PKT_PONG` arrives—or if `PKT_PONG` arrives but the subsequent `PKT_AVAIL_DATA_REQ` fails—the tag stays unlinked (`ap_linked = false`), increments `scan_misses`, clears `pending_offline_sec = 0`, and sleeps for `oepl_compute_backoff_sec(scan_misses)`.

### 4.4 AP Scanning Mode Exponential Backoff (`oepl_compute_backoff_sec`)

Each backoff tier repeats **3 times** (`OEPL_SCAN_BACKOFF_STEPS = 3`) before doubling, up to `1800 s`:

```text
tier = (scan_misses - 1) / 3        (for scan_misses >= 1)
sleep_sec = min(40 << tier, 1800)   (with tier >= 6 clamped directly to 1800)
```

| `scan_misses` | Tier | Sleep After Miss | Cumulative Scan Time After Sleep |
| :---: | :---: | :---: | :--- |
| `1, 2, 3` | 0 | `40 s` | `40 s`, `80 s`, `120 s` (2 min) |
| `4, 5, 6` | 1 | `80 s` | `200 s`, `280 s`, `360 s` (6 min) |
| `7, 8, 9` | 2 | `160 s` | `520 s`, `680 s`, `840 s` (14 min) |
| `10, 11, 12` | 3 | `320 s` | `1160 s`, `1480 s`, `1800 s` (30 min) |
| `13, 14, 15` | 4 | `640 s` | `2440 s`, `3080 s`, `3720 s` (62 min) |
| `16, 17, 18` | 5 | `1280 s` | `5000 s`, `6280 s`, `7560 s` (126 min) |
| `19+` | 6+ | `1800 s` | `+1800 s` (`+30 min`) per cycle |

---

## 5. Worked Timeline Examples

### Example A: Fast-Polling Tag (`last_checkin_sec = 15 s`)

1. `t = 0 s`: Linked check-in misses on channel `27` -> `offline_sec = 0`, `pending_offline_sec = 15`, sleeps `15 s`.
2. `t = 15 s .. 300 s`: Misses #2 through #21 each credit `+15 s` -> `offline_sec` reaches `300 s` on miss #21 (still `<= 300 s`), so all 21 attempts retry on channel `27` every `15 s`.
3. `t = 315 s`: Wakeup #22 credits `+15 s` -> `offline_sec = 315 s > 300 s` -> drops AP link (`ap_linked = false`) and immediately sweeps `{27, 11, 15, 20, 25, 26}`.
4. If no AP is found, it enters the `40, 40, 40, 80, 80, 80, 160...` scan backoff schedule.

### Example B: Long-Interval Tag (`last_checkin_sec = 600 s`)

1. `t = 0 s`: Linked check-in misses -> `oepl_compute_retry_sec(600) = 40 s` (`pending_offline_sec = 40`), sleeps `40 s`.
2. `t = 40 s .. 280 s`: Misses #2 through #8 each credit `+40 s` -> `offline_sec` reaches `280 s` on miss #8 (`<= 300 s`), retrying on the linked channel every `40 s`.
3. `t = 320 s`: Wakeup #9 credits `+40 s` -> `offline_sec = 320 s > 300 s` -> enters AP Scanning Mode immediately and begins the `40, 40, 40, 80, 80, 80, 160...` scan backoff schedule.

---

## 6. Edge Cases & Retention Guarantees

- **Unlinked Cold Boot**: If no valid AP link is stored in flash settings (`ap_linked == false`), the tag enters AP Scanning Mode on boot and immediately uses the `40 x 3 -> 80 x 3 -> ... -> 1800` schedule if no AP replies.
- **NFC Early Wakeup**: A passive NFC tap (`WAKEUP_REASON_NFC`) wakes the tag immediately regardless of whether it is in Linked Retry or AP Scanning Mode, cancels the remaining sleep countdown, and probes immediately. In Linked Retry mode it does not falsely credit unfinished timer sleep toward `offline_sec`.
- **PONG Without Check-In Reply**: If `PKT_PING` receives `PKT_PONG` during a scan cycle, `scan_channels()` tentatively links the tag to that channel/AP, but if the immediate `PKT_AVAIL_DATA_REQ` gets no `PKT_AVAIL_DATA_INFO`, `oepl_tag_run_cycle()` clears `ap_linked = false` again so the next cycle stays in AP Scanning Mode and advances `scan_misses`.
- **OTA Retention Layout Guard**: Because `oepl_tag_ctx_t` sits in TLSR8258 retention SRAM (`RAM`), `APP_BUILD` in [`tag/src/version_cfg.h`](../src/version_cfg.h) was bumped (`0x06 -> 0x07`) so `main.c` detects `s_ret_fw_ver != FILE_VERSION` after an OTA reboot and forces a clean cold boot before initializing the new context layout.

---

## Source Cross-References

- Protocol State Machine & Constants: [`src/oepl_tag.h`](../src/oepl_tag.h), [`src/oepl_tag.c`](../src/oepl_tag.c)
- Deep-Sleep Retention & Wakeup Loop: [`src/main.c`](../src/main.c)
- Firmware Version Guard: [`src/version_cfg.h`](../src/version_cfg.h)
- Host Loopback Tests: [`tests/test_oepl_tag.c`](../tests/test_oepl_tag.c)

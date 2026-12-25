---
name: epd-lut-and-selective-tuning
description: >-
  Workflow for tuning e-paper (EPD) Fast BWR, Fast B&W, and Partial B&W LUT
  waveforms and adding Selective G5 (DATATYPE_IMG_SELECTIVE_G5 = 0x32)
  multi-region refresh in oepl-tlsr, including OTP inspection, PLL/frame-rate
  measurement, ghosting/crosstalk/red-border/startup-red-flash/washout
  debugging, and bench-camera verification via pixel-cam. Use whenever the user
  asks to tune or refine EPD LUTs/waveforms, add partial or selective region
  refresh, bring up a new e-paper controller variant, or debug ghosting, red
  borders, startup red flash, or post-refresh washout.
---

# EPD LUT Tuning & Selective G5 Region Refresh Workflow

This skill consolidates the hardware-verified procedure used across all 6 tag targets in `oepl-tlsr` (`SSD1680`, `SSD1683`, `UC8276c`, `UC8253c`, `UC8179c`, and the `IL0371`-family 1-byte-CDI variant) to tune waveforms and implement `DATATYPE_IMG_SELECTIVE_G5 (0x32)` multi-region refresh.

## Scope & Companion Tools

- **Companion tools / skills:**
  - Wireless debug CLI: `tools/tag_debug.py` (with `DEBUG_PROTO=1`)
  - Bench camera: use the `pixel-cam` skill (12MP snapshots, `watch --exec` synchronized 1080p recording, manual focus lock, and mandatory `focus --unlock` + `sleep` on completion)
  - Low-level fallback (optional): if wireless is unresponsive or the target hangs, use the `tlsr-sws-debug` skill to read SWS Printf logs
- **Repository reference docs:**
  - Verified per-controller waveforms & measurements: [epd-lut-tuning.md](../../../tag/docs/epd-lut-tuning.md)
  - Debug protocol & `op 0x10`/`0x11`/`0x12`/`0x13` payload specs: [debug-protocol.md](../../../tag/docs/debug-protocol.md)
  - Board targets, stock dumps & controller PDFs: [tag/reference/README.md](../../../tag/reference/README.md)
- **Skill references (load on demand):**
  - Controller-family differences, register pitfalls & troubleshooting table: [controller-families.md](./references/controller-families.md)
  - `pixel-cam` workflow, quantitative metrics & command templates: [camera-metrics-and-scripts.md](./references/camera-metrics-and-scripts.md)

---

## Phase 0 — Hardware Profiling, OTP Inspection & Baseline

**Never trust filenames, silkscreen, or stale comments** — commercial ESL tags sharing the same `hwType` frequently ship with different silicon revisions or LUT group lengths.

1. **Build and flash `DEBUG_PROTO=1` firmware:**
   `tag/Makefile` tracks `.build_flags` automatically, so toggling `DEBUG_PROTO` requires no manual `rm -rf`.
   ```bash
   make tag TARGET=<target> DEBUG_PROTO=1
   export OEPL_AP_URL=http://<AP_HOST>
   export OEPL_TAG_MAC=<TAG_MAC>
   python3 tools/tag_debug.py --json ota tag/bin/tlsr-oepl-<target>.bin --wait 120
   python3 tools/tag_debug.py --json poll --interval 2 --duration 900 --wait 30
   ```
2. **Read true silicon identity and full OTP via `op 0x11`:**
   - **Solomon (`SSD1680` / `SSD1683`):** read `0x1B` temp, `0x2F` status/chip ID, `0x2D` (factory `vcom` and Display Mode), and `0x2E` user ID. Record factory `vcom` and **never overwrite** OTP voltage registers (`0x3F/0x03/0x04/0x2C`) when loading custom `0x32` LUTs.
   - **UltraChip / IL0371 (`UC8179` / `UC8276` / `UC8253` / `1B-CDI`):** read `0x70 REV`, `0x71 FLG`, `0x40 TSC` temp, and chunk-read `0xA2 ROTP` (e.g., Bank 5 for `20–25 °C` in `233 B/bank` layouts). Confirm **6-byte vs 7-byte LUT groups** and factory `PLL`/`PWR`/`VCOM_DC`/`CDI`/`TCON`/`BTST`.
   - If the real `REV`/OTP contradicts an existing datasheet under `tag/reference/`, replace/add the matching PDF and update the README.
3. **Measure true `100f` PLL frame rate:**
   Sweep candidate `0x30 PLL` or `FR` bytes with a dummy `100f` all-`0 V` LUT, subtract fixed `PON`/`POF` overhead, and confirm the actual `50 Hz` / `75 Hz` settings (common trap: mistaking `167 Hz` for `50 Hz` or `27 Hz` for `60 Hz`).
4. **Capture OTP Full BWR baseline + 30 s soak + shutdown diagnosis:**
   - Capture the OTP Full BWR 9-transition matrix (`pat=1/2`) and a `t=30 s` soak shot as the baseline for all comparisons.
   - If colors look saturated right after refresh but wash out over 10–20 s, run a **60 s `PON`-Hold test**: if colors remain crisp during `PON=1` and fade only after `POF`, `0x02 POF` is kicking the panel (on `IL0371` 1B-CDI, replace `0x02` with a hardware `RESET` pulse + `0x07 0xA5`).
5. **Check polarity, border, and hang traps early:**
   - Verify border configuration (e.g., `UC8253` writing `0x50=0x97` produces a Red border; fix to `0x57` white border; prefer Hi-Z/floating borders for Partial/Selective).
   - Verify `KW`-mode `0x10`/`0x13` plane order (`OLD` vs `NEW`) and `0x50 CDI` polarity.
   - Verify whether `REG=1` requires explicit `0x01`/`0x82` writes or post-reset default `BTST` (see [controller-families.md](./references/controller-families.md)).

---

## Phase 1 — Zero-Reflash Wireless Iteration Loop

1. Fix the `pixel-cam` framing and lock focus (`focus --lock`) so autofocus and exposure drift do not corrupt color comparisons.
2. Build `op 0x10` binary configs per [camera-metrics-and-scripts.md](./references/camera-metrics-and-scripts.md) and send them via `tools/tag_debug.py --json send --op 0x10 --file <cfg.bin> --wait 35 --until "EPD done"`.
3. **Always evaluate 4 test patterns per candidate** (never rely on white-background black-text alone):
   - **Orthogonal 9-transition matrix (`pat=1 ↔ pat=2`):** simultaneously covers all `W/B/R → W/B/R` transitions for saturation and ghosting.
   - **Black-BG / White-text or dense dashboard (`pat=3/4` or `7`):** most aggressively exposes source-column crosstalk (red/gray vertical banding) and black uniformity.
   - **Differential partial inversion (`pat=5 ↔ pat=6`):** checks both `B→B` stroke halos (`halo95`) and static-half flicker.
   - **30 s soak + 1080p video (`watch --exec`):** captures `ww_dip`, `b_mid_fade`, startup red flash, and Stage 1 readability time.
4. Change one variable at a time (frame rate & voltages → Stage 1 clear → Red pull → snap-back & polish), logging metrics in a table for traceability.

---

## Phase 2 — Fast BWR Waveform Tuning Rules

1. **Start at `50 Hz`:** BWR glass frequently suffers TFT charging starvation or pink mid-refresh washout at `75–86 Hz`; `50 Hz` is the most reliable baseline.
2. **Use neutral or white-biased AC unstick instead of heavy black flashes:**
   - Never fire `LUTR` in the opening groups (causes a full-screen startup red flash, e.g., `UC8253` OTP).
   - Break up settled Black and Red pigment with neutral/white-biased AC pulses (e.g., `5×[2f +B → 5f -W]` or `8×[3f +B, 1f 0V, 5f -W, 1f 0V]`) to minimize `ww_dip`.
3. **Stage 1: readable B&W + R-as-B park:**
   - Drive both `B` and `R` to `+VDH`/`VSH1` in Stage 1 so the full layout becomes legible within `2–5 s`.
   - On glass prone to maroon `R→B` tinting (e.g., `SSD1680`), precede Stage 1 with a strong macro bipolar clear (e.g., `4×[10f VSH1 → 10f VSL]`).
4. **Stage 2: Red pull without crosstalk or rail droop:**
   - Use repeated short `-W`/`VSL` kicks followed by `+VDHR`/`VSH2` pulses, plus pulsed rest gaps (e.g., `10f +R / 4f 0V`) so the charge pump recovers.
   - On weak shared-booster silicon (`IL0371` 1B-CDI, `UC8276`), **hold `LUTW = 0 V` throughout the Red pull**; firing `-VDL` on White during Red pull couples through source columns, fading Black mid-refresh or dropping Red saturation.
   - Avoid pushing `VDHR` too high: over-driving exceeds the Red threshold and drags Black pigment upward, making Red muddy and lowering `RG_R`.
5. **Final pulsed Black snap-back:** follow the Red stage with short `+VDH`/`VSH1` pulses on `LUTK`/`LUTB` to restore deep Black contrast.
6. **Verify `T0`/`SR`/`Repeat` alignment across all channels:** pad `LUTK`/`LUTW` with explicit `Levels=0x00` wait groups matching `LUTR` duration so `LUTK` does not halt early on `Repeat=0` / `SR=0` before the final Black snap-back.

---

## Phase 3 — Fast B&W Waveform Tuning Rules

1. **Goal:** clear a **saturated prior BWR frame** cleanly back to pure B&W (`R→W dRG` near `0`, zero pink ghosting) in `~2.9–5.0 s` without requiring an `OLD` frame buffer.
2. **Recommended structure:** `AC unstick → strong -W/VSL erase (all W/B channels) → pulsed +B/VSH1 Black → optional pulsed -W/VSL white polish`.
   - **White-first ordering** markedly lowers `ww_dip` and Black crosstalk on shared-booster panels.
   - **Eliminating `R→W` pink ghosting comes from pulsed `-W`/`VSL` polish**, not from driving `+VDHR` in 1bpp mode.
3. **Preserve OTP voltages:** on `SSD1680`/`SSD1683`, write `0x32` only — a `0.4–0.8 V` `VCOM` offset directly causes `R→W` pink tint.

---

## Phase 4 — Partial B&W Differential Tuning Rules

1. **Unstick changing pixels (`BW`/`WB`) only:** keep static `WW` and `BB` pixels strictly at `0 V` during unstick and main drive so untouched areas remain flicker-free.
2. **Append same-polarity equalization:**
   - After `WB` and `BW` finish, drive `WB+BB` together to `+B`/`VSH1` and `BW+WW` together to `-W`/`VSL` (optionally adding a short white polish).
   - This is the decisive fix for **bright `B→B` stroke halos (`halo95`)** when inverting white-BG/black-text into black-BG/white-text.
3. **Time-separate rails on weak-booster glass:** if simultaneous `BW` and `WB` drive droops the booster, split them into sequential groups (keeping `T0 > 0` in every `VCOM` group).
4. **Use Hi-Z / floating borders:** `SSD1680`: `0x3C=0xC0`, `SSD1683`: `0x3C=0x80`, `UC8179`: `0x50=0xA1,0x07`, `UC8276`/`UC8253`: `0x50=0xD7` so screen borders never flash during partial updates.

---

## Phase 5 — Selective G5 (`DATATYPE_IMG_SELECTIVE_G5 = 0x32`) Integration

### 1. Protocol & Mode Semantics
- Wire `2bpp` encoding (sent by AP/Hub via `0x32`): `(0,0)=HOLD (0 V)`, `(1,0)=WHITE`, `(0,1)=BLACK`, `(1,1)=RED`.
- `epd_select_selective_mode()` selects among 3 refresh modes from G5 header flags:
  - `OEPL_G5_FLAG_SELECTIVE_BWR (0x02)` → `EPD_REFRESH_SELECTIVE_BWR` (4-state `Hold/W/B/R`)
  - `OEPL_G5_FLAG_SELECTIVE_FAST (0x04)` → `EPD_REFRESH_SELECTIVE_BW_FAST` (compact 3-state `Hold/W/B` for fast B&W-only updates)
  - Default → `EPD_REFRESH_SELECTIVE_BW` (full 3-state `Hold/W/B` that wipes prior Red cleanly to B&W)

### 2. Probe Single-Pass vs Two-Pass Hardware Support First
Test driving `VS=11b` / `VSH2` on a small patch in `KW`/B&W mode with the board's `VDHR`/`VCOM` rails:
- **Single-Pass (Red rail active in `KW`/Mode 2):** `SSD1680` (`0xCF` Mode 2), `SSD1683` (`0xCF` Mode 2), `IL0371` 1B-CDI (`KW 0x00=0x3F`, `0x50=0xB7`). Map `HOLD` to a `0 V` channel and run the tuned `W`/`B`/`R` waveforms on the remaining three.
- **Two-Pass (`KW` gates `VS=11b / +VDHR`):** `UC8179c` (`rev=FFFFFF`), `UC8276c` (`rev=000700`), `UC8253c` (`rev=0008FE`).
  - **Pass 1 (`KW`):** `HOLD=0 V`, `W`, `B`, `R-prep` (wait synchronously for `BUSY` release, 10 s cap).
  - **Pass 2 (`KWR`, floating/Hi-Z border):** `HOLD/W=(1,1)→0 V`, `B→0 V + final Black snap-back`, `R→+VDHR` Red pull (reuse pre-decoded `p0`/`p1` in `shared_scratch_ram` or re-stream from staged G5).

### 3. Calibrate Zero-Drift `VCOM_DC` Under `HOLD`
- Sweep `300f` all-`HOLD` (`0 V`) in `KW` mode to locate the zero-drift `VCOM_DC` (e.g., `0x2F` on `UC8179c`).
- Re-measure **same-row / same-column** untouched `W/B/R` drift (`out_dL`, `out_dRG`) during active region flips and trim `VCOM_DC` if needed to offset gate kickback (e.g., `UC8179c` uses `0x38` on P1 and `0x34` on P2).

### 4. Code Change Checklist
1. `tag/src/board_config.h`: define `#define EPD_SUPPORTS_SELECTIVE_G5 1` (automatically advertises `CAP_SUPPORTS_SELECTIVE = 1 << 5`).
2. `tag/src/epd/epd_<ctrl>.c` & `.h`: add `k*LutSelectiveBwr`, `k*LutSelectiveBw`, `k*LutSelectiveBwFast` (plus `P1`/`P2` and `epd_<ctrl>_init_sel_bwr_pass2()` for Two-Pass targets).
3. `tag/src/epd/epd.c`:
   - Add timeout bounds for all 3 Selective modes in `set_refresh_wait_bounds()`.
   - Implement/extend `stream_g5_selective_staged()` (and `stream_g5_selective_<ctrl>_p2()` for Two-Pass).
   - Expose `compiled_mode` `4/5/6` in the `op 0x10` debug handler for on-hardware regression.
4. `tag/src/epd/epd_pixel_map.c`: verify `epd_select_selective_mode()` and target `p0/p1` polarity mapping.
5. `tag/tests/test_oepl_tag.c`: add host unit tests covering 4-state `HOLD/W/B/R` encoding, LUT frame counts, and Two-Pass/Single-Pass mapping.

---

## Phase 6 — End-to-End Verification, Release & Cleanup

1. **Real `0x32` wireless verification:** encode and upload `SelG5-BWR`, `SelG5-BW`, and `SelG5-BW-Fast` payloads via AP `/rawupload`, capture 1080p video + `30 s` soak images with `pixel-cam`, and verify:
   - Clean 9-transition quality and Red saturation inside dirty regions;
   - Zero visible flicker or tint drift on untouched same-row/same-col `W/B/R` regions;
   - Zero border flicker;
   - Pixel-exact Pass 1 / Pass 2 alignment on Two-Pass controllers.
2. **Version bump & build checks:**
   - Bump `APP_BUILD` in `tag/src/version_cfg.h`;
   - Run `make test` and confirm all 3 suites pass (`test_oepl_tag`, `test_tlsr_proto`, `test_esp32_ap`);
   - Run `make tag-all` to build release binaries (`DEBUG=0 DEBUG_PROTO=0`, verify `.build_flags`).
3. **Restore test bench state:**
   - Disable fast-poll: `python3 tools/tag_debug.py --json poll --interval 0 --duration 0 --wait 15`;
   - OTA the release binary (**without** `--force`) and verify updated `ver`, `pending == 0`, and `capabilities & 0x20 != 0` in `/get_db`;
   - Restore the test tag's original `pullIntervalSec`;
   - Unlock and sleep the camera: `pixel-cam focus --unlock && pixel-cam sleep`.
4. **Update docs:** record final measured timings, frame counts, voltages, and silicon quirks in [epd-lut-tuning.md](../../../tag/docs/epd-lut-tuning.md), [debug-protocol.md](../../../tag/docs/debug-protocol.md), and `tag/reference/<target>/README.md`.

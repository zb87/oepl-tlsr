# Bench Camera Protocol, Quantitative Metrics & Command Templates

Used alongside the `pixel-cam` skill and `tools/tag_debug.py` to keep every LUT tuning round comparable and reproducible.

---

## 1. Standard `pixel-cam` Workflow

1. **Before sweeping:** fix the tag and camera positions without direct glare, take a framing check snapshot, and **lock focus** (`focus --lock`) so autofocus/exposure shifts do not skew color deltas.
   - Core `pixel-cam` subcommands: `snap` (12MP still), `watch --exec "<cmd>"` (command-synchronized 1080p video), `focus` (lock/unlock), `sleep` (power down).
   - Consult the `pixel-cam` skill's `SKILL.md` for exact flags.
2. **Per-candidate capture cadence:**
   - `t=0`: trigger the refresh inside `watch --exec` to capture the full transition (for `ww_dip`, `b_mid_fade`, Stage 1 readability time, startup red flash, and border flicker).
   - `t=done`: immediately take a 12MP snapshot and crop color-patch ROIs.
   - `t+30 s`: take a soak snapshot to check post-`POF` and resting stability of Red and Black.
3. **Cleanup when finished:** unlock focus (`focus --unlock`) and put the camera to sleep (`sleep`).

---

## 2. Quantitative Metrics & Acceptance Targets

Extract these metrics across `pat=1 ↔ pat=2` (9-transition matrix), `pat=5 ↔ pat=6` (differential partial inversion), and `pat=3/4` (realistic dashboards):

| Category | Metric | Definition | Target Reference |
| :--- | :--- | :--- | :--- |
| **Static contrast** | `L_W`, `L_B`, `contrast` | Mean luminance of White/Black ROIs and `L_W - L_B` | Match or beat OTP Full BWR (`Fast BWR` gap typically `< 4–5`) |
| **Red saturation** | `RG_R` | Mean `R - G` on Red patches (`W→R`, `B→R`, `R→R`) | Near or above OTP Full BWR; no darkened `R→R` |
| **30 s stability** | `soak30` | `contrast` and `RG_R` drift from `t=0` to `t=30 s` | `ΔRG < 3`, no visible overall washout |
| **Ghosting matrix** | `RW_dRG` | Residual `R - G` on prior-Red → new-White vs `W→W` | `≤ +3.0` (excellent `< +1.5`) |
| **Ghosting matrix** | `BW_dL` | Luminance delta on prior-Black → new-White vs `W→W` | Within `±6` |
| **Ghosting matrix** | `RB_dRG` / `RB_dL` | Reddish/brownish residue on prior-Red → new-Black vs `B→B` | `RB_dRG < +6.0` |
| **Motion / UX** | `ww_dip` | Deepest `W→W` background luminance drop in 1080p frames | Lower is calmer (tuned targets typically `30–40`) |
| **Motion / UX** | `b_mid_fade` | Mid-refresh gray fade on Black pixels during Red pull | Ideally `≈ 0` |
| **Partial quality** | `halo95` | 95th-percentile bright delta of old `B→B` strokes vs new `W→B` black | `≤ +4` (ideal `≤ +1` or negative) |
| **Region isolation** | `out_dL` / `out_dRG` | Delta on untouched same-row/same-col `W/B/R` and border across `SelG5` | Near camera noise floor (`dL ≈ 1–4`, `dRG ≈ 1–3`), zero visible flicker in video |

---

## 3. Standard Command Templates

### 3.1 Build, OTA & Fast-Poll
```bash
export OEPL_AP_URL=http://<AP_HOST>
export OEPL_TAG_MAC=<TAG_MAC>

# 1. Build debug firmware (Makefile tracks .build_flags automatically)
make tag TARGET=<target> DEBUG_PROTO=1

# 2. OTA flash and wait for completion
python3 tools/tag_debug.py --json ota tag/bin/tlsr-oepl-<target>.bin --wait 120

# 3. Enable 2 s fast-poll for 900 s
python3 tools/tag_debug.py --json poll --interval 2 --duration 900 --wait 30
```

### 3.2 Read Chip `REV` & OTP (`op 0x11`)
```bash
# Read chip info (REV / FLG / TSC temp / header OTP)
python3 tools/tag_debug.py --json send --op 0x11 --wait 15

# Chunk-read UltraChip 0xA2 ROTP (LE <uint16 offset, uint16 count>, count <= 256)
python3 -c '
import struct, subprocess
for off in range(0, 1536, 128):
    hx = struct.pack("<HH", off, 128).hex()
    subprocess.run(["python3", "tools/tag_debug.py", "--json", "send", "--op", "0x11", "--hex", hx, "--wait", "15"], check=True)
'
```

### 3.3 Live `op 0x10` Waveform Tests & Compiled-Mode Regression
Full payload layouts live in [debug-protocol.md](../../../../tag/docs/debug-protocol.md):
- `SSD1680` (`xm3na`): `166 B` (`[7..159]` = `153 B` `0x32` LUT)
- `SSD1683` (`endor0420`): `240 B` (`[7..233]` = `227 B` `0x32` LUT)
- `UC8179` / `1B-CDI` / `UC8276` / `UC8253`: `320 B` (`[20..319]` = 5 × `60 B` slots `0x20..0x24`)

```bash
# Send custom LUT config and wait for EPD completion log
python3 tools/tag_debug.py --json send --op 0x10 --file /tmp/lut_test.bin --wait 35 --until "EPD done"

# Regress a compiled refresh mode (set compiled bit in flags, mode = 0..6):
# 0=FULL_BWR, 1=FAST_BWR, 2=FAST_BW, 3=PARTIAL_BW, 4=SELECTIVE_BW, 5=SELECTIVE_BW_FAST, 6=SELECTIVE_BWR
```

### 3.4 Real `DATATYPE_IMG_SELECTIVE_G5 (0x32)` End-to-End Test
- Header flags: `OEPL_G5_FLAG_2BPP` plus optional `0x02` (`SELECTIVE_BWR`) or `0x04` (`SELECTIVE_BW_FAST`); omitting both selects safe 3-state `SELECTIVE_BW`.
- Wire 2-bit pixel encoding `(p0, p1)`: `(0,0)=HOLD`, `(1,0)=WHITE`, `(0,1)=BLACK`, `(1,1)=RED`.
- Upload via AP `POST http://<AP_HOST>/rawupload` (`mac`, `dataType=50` i.e. `0x32`, `file`, `ttl`) while recording with `pixel-cam watch --exec` to confirm zero border and untouched-region flicker.

### 3.5 Cleanup: Disable Fast-Poll, Test, Build & OTA Release
```bash
# Disable fast-poll
python3 tools/tag_debug.py --json poll --interval 0 --duration 0 --wait 15

# Run all host unit tests and build release binaries (DEBUG=0 DEBUG_PROTO=0)
make test && make tag-all

# Verify .build_flags have no DEBUG_PROTO=1
head -n 1 tag/build/*/.build_flags

# OTA release firmware back (do NOT pass --force)
python3 tools/tag_debug.py --json ota tag/bin/tlsr-oepl-<target>.bin --wait 120
```

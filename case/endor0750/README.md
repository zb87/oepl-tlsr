# Endor0750 7.5" E-Paper 3D-Printed Enclosure & Slide-In Sleeve

Parametric 3D-printed enclosure (`Top Plate` + `Base Plate`) and XL3N-style half-height slide-in dock/sleeve (`Case`) for the **BLOZI Endor 7.5" (`endor0750`)** e-paper tag powered by a **523450 1000 mAh LiPo** and **USB-battery-3V3-mini** charger/regulator — designed around the **Bambu Lab A1 Mini (`180 × 180 mm`)** build plate.

---

## Hardware Dimensions Modeled

| Component | Measured / Modeled Dimensions | Notes |
| :--- | :--- | :--- |
| **Endor0750 Display Glass** | `170.5 × 111.3 × 1.8 mm` (incl. black foam backing) | Active screen `163.9 × 98.3 mm` (`3.3 mm` L/R/T bezels, `9.7 mm` bottom white chin masked) |
| **Endor0750 Back PCB** | `0.9 mm` PCB + `3.2 mm` max components (`4.1 mm` total) | Center stem (`X: -16.8..+15.8 mm`), `PWR1`/`PWR3` side tab (`X: +15.8..+29.0 mm`, `Y: -15.8..+15.0 mm`), `+3.0 mm` top antenna/LED strip (`10.6 mm` tall, `2.1 mm` from front-right glass edge), `+1.8 mm` bottom FPC (`X: -9.5..+6.0 mm`), front `D9` LED `5.8 mm` from right glass edge |
| **523450 LiPo Battery** | `51.5 × 34.1 × 6.0 mm` | Placed **side-by-side** beside the PCB on the back-left (front-right `+X`) bare-glass zone, lowered to `Y = -31.0..+21.3 mm` (`15.85 mm` above the USB-C charger PCB) so stock leads reach cleanly — keeping total enclosure thickness down to **`10.9 mm`** |
| **USB-battery-3V3-mini** | `11.1 (W) × 11.6 (D, incl. 0.8 mm USB-C) × 2.1 mm` (excl. USB-C) | Mounted at bottom of back-left (front-right `+X`) zone (`X = +60.0 mm`) with bottom-edge USB-C exit, molded insertion backstops, and `1.8 mm` back pinhole over the charging LED |

---

## Enclosure Dimensions & Features

| Part | Outer Dimensions (mm) | Key Features |
| :--- | :---: | :--- |
| **`Top Plate`** | `177.5 × 122.9 × 9.3` | `1.0 mm` front bezel, `2.0 mm` perimeter wall, 45° chamfered `163.9 × 98.3 mm` display window, chamfered top-right `D9` status LED window, 16 support-free 45° snap-fit detent grooves (`5 Top, 5 Bottom, 3 Left, 3 Right`) with `0.06 mm` wedge preload to pull the seam flush, front-right bottom USB-C U-notch + `0.9 mm` cable-boot recess, discreet bottom-left pry notch |
| **`Base Plate`** | `177.5 × 122.9 × 9.45` (`1.6 mm` back wall) | Stiff `1.6 mm` solid back cover with `1.8 mm` charging-LED pinhole, 16 perimeter cantilever snap-fit tabs (`0.55 mm` detents, `5.9 mm` cantilever height stopping `0.60 mm` clear behind glass, no screws), 15 perimeter e-paper glass-alignment guide walls (`Z = -0.45 mm`, framing all 4 edges of the `170.5 × 111.3 mm` glass), lowered front-right 523450 battery cradle (`15 mm` bottom wire-exit gap, `13.25 mm` wall-to-wall above USB cradle), USB-battery-3V3-mini cradle (`1.1 mm` SMD clearance rails + raised glass-contact L-walls + bottom U-notch filler lip), plus 9 broad chamfered anti-warp glass-support islands (`Z = -1.95 mm`) leaving a `10.3 mm` open floor corridor directly alongside `PWR1`/`PWR3` |
| **Assembled Enclosure** | **`177.5 × 122.9 × 10.9`** | Tool-less snap-fit closure; fits flat on a `180 × 180 mm` A1 Mini plate (`3.5 mm` side, `4.5 mm` bottom, `7.1 mm` top margins past display glass) |
| **`Case Left` + `Case Right`** *(default)* | `181.2 × 62.0 × 15.2` assembled (`97.0 × 62.0 × 15.2` each) | 2-piece split XL3N-style U-channel dock joined by 2 flush alternating back-wall dovetail joints (`0.20 mm` clearance for light hand-press assembly, completely flat back for wall tape, exact same `15.2 mm` thickness); prints flat at `0°` on a single A1 Mini plate. Single-piece `case_sleeve.stl` (`split_case=False`) is still provided for larger printers |

---

## Files in This Folder

- [`stl/`](stl/) — Print-ready STL meshes exported flat on `Z = 0` (`top_plate.stl`, `base_plate.stl`, `case_sleeve_left.stl`, `case_sleeve_right.stl`, plus single-piece `case_sleeve.stl`)
- [`model.py`](model.py) — Parametric `build123d` (OpenCASCADE) source model (edit `Params` to adjust dimensions, clearances, `show_hardware`, or `print_layout`)

---

## 3D Printing Recommendations (Bambu Lab A1 Mini — Zero Supports!)

All three parts are engineered to print **100% support-free**. Slice the ready-to-print meshes in [`stl/`](stl/) directly (or regenerate them from [`model.py`](model.py) with `print_layout=True`, `show_hardware=False`):

- **Bambu Lab A1 Mini (`180 × 180 mm`) Plate Arrangement:**
  - **`Top Plate`** (`177.5 × 122.9 mm`): Print **front-face down** flat on Plate 1 (no brim needed; disable skirt/purge overlap on X edges).
  - **`Base Plate`** (`177.5 × 122.9 mm`): Print **back-face down** flat on Plate 2 (no brim needed).
  - **`Case Left` + `Case Right`** (`97.0 × 62.0 × 15.2 mm` each, default split mode): Print both **flat on their backs** (`Z = 0`) at **0°** stacked front-to-back on Plate 3 (`~97 × 134 mm` combined footprint — easily fits on a single `180 × 180 mm` A1 Mini plate with no rotation or brim needed). Snap the two alternating dovetail tabs together by hand and tape flat against the wall.
  - *(Optional 1-piece **`case_sleeve.stl`**, `split_case=False`)*: Print **flat on its back** rotated **45° diagonally** (`~169.7 × 169.7 mm` bounding box).
- **Material:** PLA or PETG (PETG offers extra snap-fit flex if opening/closing frequently; PLA works great with the `0.55 mm` 45° detent ramps)
- **Nozzle / Layer Height:** `0.4 mm` nozzle, **`0.20 mm` layer height** (or `0.16 mm` for crispest 45° display bezel chamfer and snap detents)
- **Perimeters / Infill:** `3` walls, `15–20%` gyroid/grid infill, **No supports**

---

## Assembly Notes (Bottom-Up on `Base Plate`)

1. **Solder Power Wiring:** Trim the `523450` battery leads, solder `B+` / `B-` to the `usb-battery-3V3-mini`, and solder `OUT` / `GND` leads to the `PWR3` (`+`) and `PWR1` (`-`) pads (`~13.25 mm` wall-to-wall gap between the USB cradle and battery cradle, plus a `10.3 mm` wide open vertical floor corridor straight up between the battery wall and the `PWR` tab so wires never cross over top of the battery).
2. **Seat USB-C Mini & Battery onto `Base Plate`:**
   - Lay `Base Plate` flat on your desk.
   - Drop the `usb-battery-3V3-mini` into its bottom-right cradle with the **SMD/LED side facing down toward `Base Plate`** (aligned over the `1.8 mm` charging-LED pinhole) and the **USB-C receptacle facing up**.
   - Drop the `523450` battery into its lowered retaining cradle (optional thin strip of double-sided tape on the floor) and route `B+`/`B-` through the `15 mm` bottom wire-exit gap and `OUT`/`GND` neatly along the left side of the battery cradle to `PWR1`/`PWR3`.
3. **Seat E-Paper Display onto `Base Plate`:**
   - Place the `endor0750` face-up directly onto `Base Plate` — the **15 perimeter glass-alignment guide walls** positively register all four edges of the `170.5 × 111.3 mm` glass while the 9 chamfered plateaus and raised cradle walls evenly support the fragile 7.5" glass from underneath.
4. **Click `Top Plate` Straight Down:** Align `Top Plate` over `Base Plate` (matching the front-right bottom USB-C U-notch over the charger lip) and press firmly around the perimeter until all 16 snap tabs click flush. To reopen later, gently pry at the bottom-left seam notch.
5. **Dock:** Slide the assembled enclosure downward into `Case` from the top; slide it out whenever you need to plug in USB-C to recharge.

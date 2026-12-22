# Endor0420 4.2" E-Paper 3D-Printed Enclosure & Slide-In Sleeve

Parametric 3D-printed enclosure (`Top Plate` + `Base Plate`) and XL3N-style half-height slide-in dock/sleeve (`Case`) for the **BLOZI Endor 4.2" (`endor0420`)** e-paper tag powered by a **523450 1000 mAh LiPo** and **USB-battery-3V3-mini** charger/regulator.

---

## Hardware Dimensions Modeled

| Component | Measured / Modeled Dimensions | Notes |
| :--- | :--- | :--- |
| **Endor0420 Display Glass** | `91.1 × 77.1 × 1.2 mm` | Active screen `84.5 × 63.5 mm` (`3.3 mm` L/R/T bezels, `10.3 mm` bottom white chin masked) |
| **Endor0420 Back PCB** | `1.0 mm` modeled PCB clearance (`0.9 mm` PCB) | `+3.0 mm` top antenna/LED strip (`7.5 mm` tall, `5.9 mm` from front-right glass edge); `+0.8 mm` bottom FPC; front LED `8.5 mm` from right glass edge |
| **523450 LiPo Battery** | `51.5 × 34.1 × 5.5 mm` | Placed on back-left (front-right `+X`) in a flat cradle behind the PCB (`0.3 mm` air gap behind the `1.0 mm` modeled PCB clearance) |
| **USB-battery-3V3-mini** | `11.1 (W) × 11.6 (D, incl. 0.8 mm USB-C) × 2.1 mm` (excl. USB-C) | Mounted at bottom of back-left zone with bottom-edge USB-C exit, molded insertion backstop, and `1.8 mm` back pinhole over charging LED |

---

## Enclosure Dimensions & Features

| Part | Outer Dimensions (mm) | Key Features |
| :--- | :---: | :--- |
| **`Top Plate`** | `99.0 × 88.0 × 9.2` | `1.0 mm` front bezel, 45° chamfered `84.5 × 63.5 mm` display window, chamfered top-right status LED window, clean full-depth inner cavity (clicks straight onto `Base Plate`), 12 support-free 45° snap-fit detent grooves (`4 Top, 4 Bottom, 2 Left, 2 Right`) with `0.06 mm` wedge preload to pull the seam flush, bottom USB-C U-notch + cable-boot recess, discreet bottom pry notch |
| **`Base Plate`** | `99.0 × 88.0 × 9.25` (`1.4 mm` back wall) | Solid back cover with `1.8 mm` charging-LED pinhole, 12 perimeter cantilever snap-fit tabs (`0.55 mm` detents; `4 Top, 4 Bottom, 2 Left, 2 Right`, no screws), 10 perimeter e-paper glass-alignment guide walls (`Z = -0.35 mm`, framing all 4 edges of the `91.1 × 77.1 mm` glass), 523450 battery cradle whose bare-glass walls rise to glass-support height (`Z = -1.35 mm`), USB-battery-3V3-mini cradle with `1.1 mm` SMD clearance rails, `8.4 mm` wide wire-exit gap, and L-shaped retaining walls raised to glass-support height (`Z = -1.35 mm`) + bottom U-notch filler lip, plus 4 broad chamfered glass-support plateaus (`~2,180 mm²` total distributed glass support) |
| **Assembled Enclosure** | **`99.0 × 88.0 × 10.6`** | Tool-less snap-fit closure; `3.95 mm` compact side/bottom borders past display glass |
| **`Case` (Slide-In Sleeve)** | `102.7 × 46.0 × 14.7` | Half-height U-channel dock (`1.6 mm` walls, `0.25 mm` slide clearance, 45° chamfered `2.0 mm` front retaining lip staying `5.25 mm` clear of active screen L/R and `12.25 mm` bottom, `0.4 mm` blunt front edge); prints flat on its back without supports; covers and protects the bottom USB-C port & pry notch while docked |

---

## Files in This Folder

- [`stl/`](stl/) — Print-ready STL meshes exported flat on `Z = 0` (`top_plate.stl`, `base_plate.stl`, `case_sleeve.stl`)
- [`model.py`](model.py) — Parametric `build123d` (OpenCASCADE) source model (edit `Params` to adjust dimensions, clearances, `show_hardware`, or `print_layout`)

---

## 3D Printing Recommendations (Zero Supports!)

All three parts are engineered to print **100% support-free**. Slice the ready-to-print meshes in [`stl/`](stl/) directly (or regenerate them from [`model.py`](model.py) with `print_layout=True`, `show_hardware=False`):

- **Material:** PLA or PETG (PETG gives slightly more forgiving snap-fit flex if you open/close the case often; PLA works great with the `0.55 mm` 45° detent ramps)
- **Nozzle / Layer Height:** `0.4 mm` nozzle, **`0.20 mm` layer height** (or `0.16 mm` for crispest 45° display bezel chamfer and snap detents)
- **Perimeters / Infill:** `3` walls, `15–20%` gyroid/grid infill, **No supports**, **No brim** needed (`Case` sleeve prints **flat on its back** on `Z = 0` with a 45° chamfered inner lip — no upright corner overhangs)
- **Surface Finish:** Printing `Top Plate` front-face down on a textured PEI or smooth plate gives a clean matte/satin front bezel

---

## Assembly Notes (Bottom-Up on `Base Plate`)

1. **Solder Power Wiring:** Trim the `523450` battery's MX1.25 plug, solder `B+` / `B-` to the `usb-battery-3v3-mini`, and solder `3.3V` / `GND` leads to the `endor0420` PCB `+` / `-` pads (`~9 mm` wire channel sits between the battery cradle and charger cradle).
2. **Seat USB-C Mini & Battery onto `Base Plate`:**
   - Lay `Base Plate` flat on your desk.
   - Drop the `usb-battery-3v3-mini` into its bottom cradle with the **SMD/LED side facing down toward `Base Plate`** (aligned over the `1.8 mm` charging-LED pinhole) and the **USB-C receptacle facing up**.
   - Drop the `523450` battery into its retaining cradle (optional thin strip of double-sided tape on the `Base Plate` floor).
3. **Seat E-Paper Display onto `Base Plate`:**
   - Place the `endor0420` face-up directly onto `Base Plate` — the **10 perimeter glass-alignment guide walls** positively register all four edges of the `91.1 × 77.1 mm` glass while the broad flat plateaus and raised right-side battery cradle walls evenly support the fragile glass from underneath.
4. **Click `Top Plate` Straight Down:** Align `Top Plate` over `Base Plate` (matching the bottom USB-C U-notch over the charger lip) and press firmly around the perimeter until all 12 snap tabs click into place. To reopen later, gently pry at the bottom-left seam notch.
5. **Dock:** Slide the assembled enclosure downward into `Case` from the top; slide it out whenever you need to plug in USB-C to recharge.

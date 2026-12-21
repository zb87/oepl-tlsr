# Hanshow XM3N@ 2.66" E-Paper 3D-Printed Enclosure & Slide-In Sleeve

Parametric 3D-printed enclosure (`Top Plate` + `Base Plate`) and half-height slide-in dock/sleeve (`Case`) for the **Hanshow Stellar-XM3N@ (`xm3na`)** e-paper tag powered by its stock **3× CR2450** battery pack.

---

## Hardware Dimensions Modeled

| Component | Measured / Modeled Dimensions | Notes |
| :--- | :--- | :--- |
| **Display Module** | `80.5 × 37.8 × 4.4 mm` | White display frame + main board depth (`mod_depth = 4.4 mm`) |
| **Visible Screen** | `60.0 × 30.6 mm` | Borders from front outer edge: `L = 11.2 mm`, `R = 9.3 mm`, `T = 3.6 mm`, `B = 3.6 mm` |
| **Front LED** | `3.0 × 3.0 mm` | Center `4.2 mm` from right edge, `4.9 mm` from top edge |
| **Main Board** | `79.0 × 29.3 mm` | Offset `T = 0.2 mm`, `B = 8.3 mm`, `L = 0.2 mm`, `R = 1.3 mm` from module edges |
| **Battery Pack (3× CR2450)** | `73.9 × 24.6 × 6.1 mm` | Placed behind the main board with `1.5 mm` air gap (`bat_pcb_gap`) and `0.2 mm` rear clearance |

---

## Enclosure Dimensions & Features

| Part | Outer Dimensions (mm) | Key Features |
| :--- | :---: | :--- |
| **`Top Plate`** | `85.0 × 42.3 × 13.2` | `1.0 mm` front bezel, `2.0 mm` perimeter wall, `3.0 mm` corner radius, chamfered `60.0 × 30.6 mm` display window, chamfered top-right LED window, `0.4 mm` outer front chamfer, 9 support-free snap-fit detent grooves (`3 Top, 4 Bottom, 1 Left, 1 Right`), centered bottom pry notch |
| **`Base Plate`** | `85.0 × 42.3 × 9.05` (`1.4 mm` back wall) | Solid back cover, 9 perimeter cantilever snap-fit tabs (no screws), 6 perimeter module-alignment guide walls, contoured 3× CR2450 battery retaining cradle with top wire-exit notch and power cord clearance cutout, 5 chamfered PCB back-support plateaus |
| **`Case` (Slide-In Sleeve)** | `88.7 × 17.65 × 25.0` | Half-height U-channel dock (`1.6 mm` walls, `0.25 mm` slide clearance, `1.2 mm` front retaining lip clear of visible screen) |

---

## Files in This Folder

- [`stl/`](stl/) — Print-ready STL meshes exported flat on `Z = 0` (`top_plate.stl`, `base_plate.stl`, `case_sleeve.stl`)
- [`model.py`](model.py) — Parametric `build123d` (OpenCASCADE) source model (edit `Params` to adjust dimensions, clearances, `show_hardware`, or `print_layout`)

---

## 3D Printing Recommendations (Zero Supports!)

All three parts are engineered to print **100% support-free**. Slice the ready-to-print meshes in [`stl/`](stl/) directly (or regenerate them from [`model.py`](model.py) with `print_layout=True`, `show_hardware=False`):

- **Material:** PLA or PETG (PETG provides extra snap-fit flex if opening/closing often)
- **Nozzle / Layer Height:** `0.4 mm` nozzle, **`0.20 mm` layer height** (or `0.16 mm` for crispest display bezel chamfer and snap detents)
- **Perimeters / Infill:** `3` walls, `15–20%` gyroid/grid infill, **No supports**
- **Orientation:**
  - `top_plate.stl`: front-face down on the build plate
  - `base_plate.stl`: back-face down on the build plate
  - `case_sleeve.stl`: upright on its bottom edge

---

## Assembly Notes

1. **Seat the 3× CR2450 Battery Pack:** Place the pack into the contoured cradle on `Base Plate`, routing the power leads cleanly through the top wire-exit notch toward the PCB `+` / `-` pads.
2. **Seat the XM3N@ Display Module:** Place the module face-up onto `Base Plate` inside the 6 perimeter alignment guides so it rests on the chamfered support plateaus.
3. **Click `Top Plate` Straight Down:** Press firmly around the perimeter until all 9 snap-fit tabs click into place. To reopen later, gently pry at the centered bottom seam notch.
4. **Dock:** Slide the assembled enclosure downward into `Case` from the top.

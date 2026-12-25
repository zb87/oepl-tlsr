# Hanshow XM3N@ 2.66" Ultra-Compact Bare-Glass 3D-Printed Enclosure

Parametric, 100% support-free, snap-fit 3D-printed enclosure (`Front Shell` + `PCB Retainer` + `Back Cover`) and flush-mounted `Wall Clip` for the **Hanshow Stellar-XM3N@ (`xm3na`)** 2.66" e-paper tag powered by its stock **3× CR2450** battery pack — redesigned around the **bare glass panel (no silicone rubber gasket)** to minimize outer footprint and thickness.

---

## Hardware Dimensions (Measured, No Silicone Rubber)

The previous enclosure revision modeled the factory white silicone rubber frame (`80.5 × 37.8 × 4.4 mm`). This revision drops the silicone rubber completely and fits directly to the bare glass panel and main board.

| Component | Parameter | Value (mm) | Notes |
| :--- | :--- | :---: | :--- |
| **Display Glass** | Width (`W`) | `72.0` | Bare glass panel (no silicone rubber gasket) |
| | Height (`H`) | `36.4` | |
| | Thickness (`D`) | `1.1` | |
| **Active Display Area** | Width (`W`) | `60.0` | |
| | Height (`H`) | `30.6` | |
| **Display Borders** | Top / Bottom / Right | `2.9` | Symmetric `2.9 mm` glass border on T / B / R |
| | Left (derived) | `9.1` | `72.0 - 60.0 - 2.9 = 9.1 mm` |
| **Left Display FPC** | Height (`H`) | `14.0` | Centered vertically on glass left edge |
| | Width / Protrusion (`W`) | `1.6` | Protrudes past bare glass left edge |
| **Main Board (PCB)** | Width (`W`) | `79.0` | |
| | Height (`H`) | `29.4` | Top edge aligned flush with display glass top edge (`pcb_top_offset = 0.0`) |
| | Substrate Thickness (`D`) | `0.8` | |
| | Total `D` (tallest SMD, excl. LED) | `2.0` | `1.2 mm` max SMD component height above PCB |
| | Total `D` (including LED) | `2.6` | `1.6 mm` LED height above `0.8 mm` PCB (`pcb_glass_gap = 1.8 mm`) |
| | Left Standout | `2.0` | PCB overhang past left edge of display glass |
| | Right Standout | `5.0` | PCB overhang past right edge of display glass (`79.0 - 72.0 - 2.0`) |
| **Status LED (RGB)** | Width (`W`) | `2.8` | |
| | Height (`H`) | `3.2` | |
| | Thickness (`D`) | `1.6` | Mounted on PCB front face, top-right corner |
| | To PCB Top (from LED top edge) | `3.2` | `Y = +11.8 .. +15.0 mm` in enclosure coords |
| | To PCB Right (from LED right edge) | `1.0` | `X = +35.7 .. +38.5 mm` in enclosure coords (`Ø1.90 mm` filament bore) |
| **Battery Pack** | 3× CR2450 (`W × H × T`) | `73.9 × 24.6 × 6.1` | Stock parallel pack, red/black leads soldered underneath cells to center PCB `+`/`-` pads |

---

## Design Philosophy & Architecture

This enclosure is built for the **smallest practical footprint and lowest Z-stackup** while remaining tool-less, repairable, easy to assemble (even with the battery already soldered!), and 100% support-free to FDM print:

1. **Bare-Glass Stepped Front Pocket (`Front Shell`):**
   - Dropping the silicone rubber frame shrinks outer width from `85.0 → 81.4 mm` (`-3.6 mm`) and height from `42.3 → 40.6 mm` (`-1.7 mm`, with generous `0.50 mm` bare-glass XY clearance per side and **sharp 90° zero-radius glass pocket corners**).
   - A stepped internal cavity locates the `72.0 × 36.4 × 1.1 mm` glass flush behind a `0.8 mm` front bezel, with dedicated reliefs for the left FPC (`14.0 × 1.6 mm`), the top-right RGB LED (`2.8 × 3.2 mm` housing pocket below `Z = -1.15 mm` feeding a **`Ø1.90 mm` circular light-pipe bore** with a 45° rear-entry chamfer for a short piece of transparent `1.75 mm` 3D-printer filament), and the adjacent 0402 resistors beside the LED (preserving a solid rib between glass and LED bore).
   - Every internal step monotonically widens from the front face (`Z = +0.80 mm`) toward the back seam (`Z = -10.65 mm`), so `Front Shell` prints front-face down with **zero supports**.
2. **PCB-to-Glass Air Gap (`1.8 mm`):**
   - The main board seats directly on flat landing ledges inside `Front Shell` at `Z = -2.90 mm`, leaving a **`1.8 mm`** gap behind the glass (`Z = -1.10 mm`) — `0.2 mm` clearance above the `1.6 mm` LED and `0.6 mm` headroom over the tallest non-LED SMD component (`1.2 mm`).
   - Place a **thin foam pad** between the display glass and main board (in the inactive area) to hold the bare glass gently forward against the front bezel without requiring any printed overhang bar on `PCB Retainer`.
3. **Locally Thinned Side Walls at the PCB Drop-In Slot:**
   - Outer walls are **`1.6 mm`** thick on the top, bottom, and lower left/right edges (below the PCB) to house full-strength snap-fit grooves.
   - Along the upper left and right edges where the `79.0 mm` PCB slots in, the side walls thin locally to **`1.0 mm`** (`wall_pcb`) — shaving `1.2 mm` off total width without weakening the snap-fit perimeter.
4. **Flat-Front, Bottom-Slotted `0.6 mm` `PCB Retainer` with Contoured Battery Cradle:**
   - **100% flat front (`+Z`) face:** No protruding front bar — prints flat front-face down on `Z = 0` with zero overhangs and effortless bed adhesion.
   - **Wide `5.15 mm` solid top bridge (`Y ∈ [+13.0, +18.15] mm`):** Ties the Left and Right wings rigidly together so the thin `0.6 mm` spacer resists flexing during handling.
   - **Open central wire bay (`X ∈ [-24.5, +16.5], Y ∈ [-13.5, +13.0] mm`) + narrow `12.0 mm` bottom U-slot throat (`X ∈ [-16.0, -4.0] mm`):** You can **solder the battery pack to the PCB first**, then slide `PCB Retainer` straight down from the top (`+Y → -Y`) between the battery and PCB with the red/black leads routing freely through the narrow bottom throat and open central bay.
   - **Smooth rear-facing (`-Z`) contoured `3× CR2450` cradle (`3.8 mm` tall):** Holds the battery pack in exact alignment before closing the back cover, with wire-exit and snap-tab flex clearances cut cleanly out.
5. **Thin `1.0 mm` Rib-Reinforced `Back Cover` with 10 Support-Free Snap-Fits:**
   - Thinning the back wall to **`1.0 mm`** (`back_t`, adjustable down to `0.6 mm`) achieves a total assembled thickness of **`12.45 mm`** while **internal stiffening ribs** keep the cover rigid without blocking the battery or snap-fit flex zones:
     - **Perimeter stiffening ring** (`1.1 mm` wide, `1.2 mm` tall along tabbed edges and `1.6 mm` along untabbed upper L/R edges), notched around the battery cells and all snap tabs.
     - **Non-battery structural ribs** (`1.8 mm` tall): full-width upper longitudinal spine (`Y = +7.2 .. +8.4 mm`), truss bridges spanning between the wall-mount boss and the Left/Right clamping plateaus, vertical plateau-to-top ribs, and contoured V-valley gussets outside the cell perimeter.
   - 10 cantilever snap-fit tabs (`4 Top, 4 Bottom, 1 lower-Left, 1 lower-Right`) engage 45° detent grooves cut strictly into the full `1.6 mm` walls; four chamfered clamping pillars transfer snap-fit pressure onto the solid Left & Right wings of `PCB Retainer`.
6. **Zero-Thickness-Penalty Recessed Wall Mount with Independent Flange Thickness (`socket_flange_t`):**
   - Reuses the empty upper-center bay above the `24.6 mm` battery pack (`X ∈ [-10.4, +10.4], Y ∈ [+7.8, +17.8] mm`) to embed a recessed **T-slot keyhole socket** flush inside `Back Cover` — adding **0 mm** to overall enclosure thickness.
   - The retaining flange thickness at the clip slot (**`socket_flange_t`, default `1.2 mm`**) is decoupled from `back_t` (`0.8 mm`), keeping the mount strong even when the back wall is ultra-thin. `Wall Clip` automatically tracks `socket_flange_t`.
   - Twin subtle click-detent nubs retain the mated **`Wall Clip`** (flat back for VHB/double-sided tape; optional 2× countersunk M3 screw holes via `wall_clip_screw_holes=True`). Its top edge sits flush with the T-head (`Y = +16.60 mm`) so it prints upright (`rotate(Axis.X, -90)`) with zero overhangs.

---

## Coordinate System & Z-Stackup Reference

When `print_layout=False` (viewing the **front** of the display):

- **`X = 0`**: Center of the `79.0 mm` main board & outer enclosure (`X ∈ [-40.7, +40.7]`)
- **`Y = 0`**: Center of the `36.4 mm` display glass & outer enclosure (`Y ∈ [-20.3, +20.3]`)
- **`Z = 0`**: Front face of the bare display glass (`+Z` toward viewer, `-Z` toward back)

| Layer (Front → Back) | Z Range (mm) | Thickness / Gap (mm) | Notes |
| :--- | :---: | :---: | :--- |
| Front bezel (`Front Shell`) | `+0.80` → `0.00` | `0.80` | Chamfered active-area window & `Ø1.90 mm` LED filament bore |
| Bare display glass | `0.00` → `-1.10` | `1.10` | `72.0 × 36.4 mm`, `0.50 mm` XY clearance, 90° square pocket corners |
| Glass-to-PCB air gap (LED zone) | `-1.10` → `-2.90` | `1.80` | `0.2 mm` above `1.6 mm` LED (`0.6 mm` over SMDs); add thin foam pad |
| Main board substrate | `-2.90` → `-3.70` | `0.80` | `79.0 × 29.4 mm`, `0.20 mm` XY clearance |
| PCB-to-retainer clearance | `-3.70` → `-3.75` | `0.05` | Nominal zero-collision CAD clearance |
| `PCB Retainer` plate | `-3.75` → `-4.35` | `0.60` | Flat front face; rear contoured cradle reaches `-8.15` |
| Retainer-to-battery clearance | `-4.35` → `-4.40` | `0.05` | Nominal zero-collision CAD clearance |
| 3× CR2450 battery pack | `-4.40` → `-10.50` | `6.10` | Seated in rear cradle; leads route through central bay & bottom throat |
| Rear clearance to seam | `-10.50` → `-10.65` | `0.15` | `Z = -10.65` is the `Front Shell` / `Back Cover` seam |
| `Back Cover` wall | `-10.65` → `-11.65` | `1.00` | Rib-reinforced; wall-mount socket uses independent `socket_flange_t = 1.20 mm` |
| **Total Assembled Enclosure** | **`+0.80` → `-11.65`** | **`12.45`** | **`81.4 × 40.6 × 12.45 mm`** |

> **Adjusting for real-world fit:** Tune `glass_clear` (`0.50 mm`), `vis_margin` (`0.6 mm` display window expansion per side), `pcb_clear` (`0.20 mm`), `pcb_glass_gap` (`1.8 mm`), `led_hole_d` (`1.9 mm`), `retainer_t` (`0.6 mm`), `back_t` (`1.0 mm`), `socket_flange_t` (`1.2 mm`), `snap_clear` (`0.15 mm`), or `mount_clear` (`0.25 mm`) in `Params` inside [`model.py`](model.py) or via CAD Studio sliders.

---

## Enclosure Parts & Outer Dimensions

| Part | Outer Dimensions (mm) | Key Features |
| :--- | :---: | :--- |
| **`Front Shell`** | `81.4 × 40.6 × 11.45` | `0.8 mm` bezel, chamfered `61.2 × 31.8 mm` display window (`+0.6 mm` per side via `vis_margin`), `Ø1.90 mm` LED filament light-pipe bore (45° rear-entry chamfer), square 90° bare-glass pocket (`0.50 mm` XY clearance), `1.6 mm` T/B/lower L/R walls, `1.0 mm` thinned PCB-slot L/R walls, `2.0 mm` corner radius, `0.35 mm` front outer chamfer, 10 45° snap-fit detent grooves, centered bottom pry notch |
| **`PCB Retainer`** | `78.9 × 36.9 × 4.40` | `0.6 mm` flat-front spacer (`0.25 mm` XY clearance), wide `5.15 mm` solid top bridge, open central wire bay (`X ∈ [-24.5, +16.5], Y ∈ [-13.5, +13.0]`), narrow `12.0 mm` bottom U-slot wire throat (`X ∈ [-16.0, -4.0]`), smooth rear `3.8 mm` `3× CR2450` cradle (trimmed cleanly around bottom U-slot) |
| **`Back Cover`** | `81.4 × 40.6 × 7.20` (`1.0 mm` wall) | 10 cantilever snap-fit tabs, perimeter & non-battery stiffening ribs (`1.2–1.8 mm` tall), 4 chamfered clamping pillars landing on the Left/Right wings of `PCB Retainer`, flush recessed T-slot wall-mount socket with independent `1.2 mm` flange (`socket_flange_t`) and click-detent nubs, `0.35 mm` rear outer chamfer |
| **`Wall Clip`** | `28.0 × 10.8 × 5.10` | Flush-back `1.8 mm` mounting plate for VHB tape (optional 2× countersunk M3 holes via `wall_clip_screw_holes=True`), protruding T-head automatically tracking `socket_flange_t` with `0.25 mm` slide clearance |
| **Assembled Enclosure** | **`81.4 × 40.6 × 12.45`** | Tool-less snap-fit closure; **zero added thickness** for wall mounting |

---

## Files in This Folder

- [`stl/`](stl/) — Print-ready binary STL meshes oriented flat on `Z = 0` (`front_shell.stl`, `pcb_retainer.stl`, `back_cover.stl`, `wall_clip.stl`)
- [`model.py`](model.py) — Standalone parametric `build123d` (OpenCASCADE) source model (edit `Params` for dimensions, clearances, `wall_clip_screw_holes`, `show_hardware`, or `print_layout`)
- [`params.json`](params.json) — CAD Studio active parameters and part visibility settings

---

## 3D Printing Recommendations (100% Support-Free)

All four parts are designed to print **without supports**. Slice the STLs in [`stl/`](stl/) directly (or regenerate from [`model.py`](model.py) with `print_layout=True, show_hardware=False`):

- **Material:** PLA or PETG (PETG provides slightly more forgiving flex on the 10 snap-fit tabs and wall-mount click detents)
- **Nozzle / Layer Height:** `0.4 mm` nozzle, **`0.16–0.20 mm` layer height** (`0.16 mm` recommended for crispest chamfered bezel, `Ø1.90 mm` LED filament bore, `0.6 mm` retainer, `1.0 mm` PCB-slot walls, and T-slot tolerances)
- **Perimeters / Infill:** `3` walls, `15–20%` gyroid/grid infill, **Supports: Off**
- **Build-Plate Orientation (`Z = 0`):**
  - `front_shell.stl`: front-face down on the build plate (textured PEI gives a clean matte bezel)
  - `pcb_retainer.stl`: **flat front-face down** (smooth contoured battery cradle extrudes upward)
  - `back_cover.stl`: outer back-face down on the build plate
  - `wall_clip.stl`: upright on its flush top edge (`T`-profile extrudes cleanly upward from `Z = 0`)

---

## Assembly & Wall-Mounting Notes

1. **Solder Battery Leads (Can Be Done First):** Solder the `3× CR2450` pack's red/black leads cleanly to the center PCB `+` / `-` pads underneath the middle cell.
2. **Seat Display Glass, Foam Pad & Main Board:** Lay `Front Shell` face-down on a clean soft cloth. Drop the bare `72.0 × 36.4 mm` glass into the front stepped pocket (left FPC folded into its relief slot). Place a **thin compressible foam pad** on the back of the display glass (clear of the LED and tallest SMDs) so the glass stays gently pressed forward, then drop the `79.0 × 29.4 mm` main board onto the `Z = -2.90 mm` ledges (`1.8 mm` gap behind glass; `0.2 mm` above the `1.6 mm` LED). Insert a short trimmed piece of transparent `1.75 mm` filament into the `Ø1.90 mm` LED light-pipe bore from the rear.
3. **Slide In `PCB Retainer`:** Lift the battery pack slightly, orient `PCB Retainer` with its **flat face down (`+Z`)** and **contoured battery cradle facing up (`-Z`)**, and slide it straight down from the top (`+Y → -Y`) between the PCB and battery — pass the red/black leads cleanly through the narrow `12.0 mm` bottom U-slot throat into the open central bay.
4. **Seat Battery & Snap `Back Cover` On:** Lower the `3× CR2450` pack into the contoured cradle on `PCB Retainer`. Align the ribbed `Back Cover` over `Front Shell` and press firmly around the **perimeter** (never press on the display glass center) until all 10 snap-fit tabs click home. To reopen later, gently pry at the centered bottom seam notch.
5. **Wall Mounting (Optional):** Attach `Wall Clip` to the wall using VHB double-sided tape (or M3 screws if exported with `wall_clip_screw_holes=True`) with the T-head oriented **upward** (`+Y`). Insert the enclosure's lower recessed entry window over the T-head and slide the enclosure **downward** until the neck clicks past the detent nubs into the locked position.

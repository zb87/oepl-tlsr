# `case` — Parametric 3D-Printable Enclosures

Support-free, snap-fit 3D-printed enclosures (`Top Plate` + `Base Plate`) and half-height slide-in dock sleeves (`Case`) designed in **parametric `build123d` (OpenCASCADE B-Rep)**.

---

## Available Enclosures

| Folder | Target Tag | Power Configuration | Outer Enclosure (mm) | Slide Sleeve (mm) | Pre-Exported STLs | Guide |
| :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| [`endor0420/`](endor0420/) | BLOZI Endor 4.2" (`endor0420`) | 523450 1000 mAh LiPo + USB-C 3.3 V charger | `99.0 × 88.0 × 10.6` | `102.7 × 46.0 × 14.7` | `top_plate.stl`, `base_plate.stl`, `case_sleeve.stl` | [`endor0420/README.md`](endor0420/README.md) |
| [`endor0750/`](endor0750/) | BLOZI Endor 7.5" (`endor0750`) | 523450 1000 mAh LiPo + USB-C 3.3 V charger *(fits 180×180 mm A1 Mini)* | `177.5 × 122.9 × 10.9` | `181.2 × 62.0 × 15.2` *(2× `97.0 × 62.0 × 15.2`)* | `top_plate.stl`, `base_plate.stl`, `case_sleeve_left.stl`, `case_sleeve_right.stl`, `case_sleeve.stl` | [`endor0750/README.md`](endor0750/README.md) |
| [`xm3na/`](xm3na/) | Hanshow Stellar-XM3N@ (`xm3na`) | Stock 3× CR2450 battery pack *(bare glass, no silicone)* | `81.4 × 40.6 × 12.45` | Flush recessed T-slot + `28.0 × 10.8 × 5.1` clip | `front_shell.stl`, `pcb_retainer.stl`, `back_cover.stl`, `wall_clip.stl` | [`xm3na/README.md`](xm3na/README.md) |

---

## What Is Inside Each Folder

```text
case/<board>/
├── README.md        # Exact hardware dimensions, printing notes & assembly guide
├── model.py         # Parametric build123d source (standalone, no external SDK needed)
└── stl/             # Print-ready binary STLs laid flat on Z = 0
    ├── top_plate.stl
    ├── base_plate.stl
    └── case_sleeve.stl
```

---

## Quick Start: Slice & Print

Every file in `stl/` is already oriented flat on `Z = 0` for **100% support-free** FDM printing — just drag into your slicer (OrcaSlicer, PrusaSlicer, Bambu Studio, Cura):

- **Material:** PLA or PETG (PETG provides slightly more forgiving snap-fit flex if you reopen the case often)
- **Nozzle / Layer Height:** `0.4 mm` nozzle, **`0.20 mm` layer height** (or `0.16 mm` for crispest 45° bezel chamfers and snap detents)
- **Walls / Infill:** `3` perimeters, `15–20%` gyroid/grid infill
- **Supports:** **Off** (all overhangs are 45° chamfered)
- **Orientation:** `top_plate.stl` / `front_shell.stl` front-face down, `base_plate.stl` / `back_cover.stl` back-face down, `pcb_retainer.stl` flat front-face down (battery cradle facing up), `case_sleeve*.stl` **flat on its back** for `endor0420`/`endor0750` (for `endor0750`, stack `case_sleeve_left.stl` + `case_sleeve_right.stl` at `0°` on a single `180 × 180 mm` plate, or rotate 1-piece `case_sleeve.stl` **45° diagonally**); `xm3na`'s `wall_clip.stl` prints upright on its flush top edge (zero overhangs)

---

## Customizing & Regenerating STLs (`model.py`)

Each `model.py` includes a lightweight fallback shim for `cad_studio.sdk`, so it runs directly with standard Python + `build123d`:

```bash
pip install build123d

python3 - <<'PY'
import importlib.util
from pathlib import Path
from build123d import export_stl

spec = importlib.util.spec_from_file_location("case_mod", "case/endor0420/model.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# Tweak any field in mod.Params (wall, disp_w, bat_t, snap_clear, etc.)
params = mod.Params(print_layout=True, show_hardware=False, show_case=True)
out_dir = Path("case/endor0420/stl")
out_dir.mkdir(parents=True, exist_ok=True)
for part in mod.build(params):
    export_stl(part.shape, str(out_dir / f"{part.name.lower().replace(' ', '_')}.stl"))
PY
```

Set `print_layout=False, show_hardware=True` when inspecting assembled fit and clearances in a 3D viewer.

---

## Tips & Troubleshooting

- **Surface finish:** Printing `top_plate.stl` face-down on a textured PEI sheet gives a clean, glare-free matte bezel matching the e-paper panel.
- **Tight or loose snap-fits:** Filament shrinkage varies slightly by brand — adjust `snap_clear` in `Params` (default `0.15 mm`) in `0.05 mm` increments if tabs feel too stiff or too loose.
- **Protect the glass during assembly:** Always seat the e-paper display into `base_plate.stl`'s alignment guides first and press `top_plate.stl` down around the **perimeter** — never press on the center of the display glass.
- **Charging & prying:** Both Endor enclosures expose a bottom USB-C cutout and a discreet pry notch on the seam; sliding the enclosure into `case_sleeve.stl` hides and protects both ports when docked.

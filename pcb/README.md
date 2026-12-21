# `pcb` — Companion EasyEDA Pro PCB Projects

Custom companion PCBs for powering, charging, programming, and adding physical buttons to **OpenEPaperLink (`oepl-tlsr`)** ESL tags. Each board ships with both its **editable EasyEDA Pro source project** (`.eprj3`) and **ready-to-order manufacturing exports**.

---

## Boards Overview

| Folder | Purpose | Key Components (from BOM) |
| :--- | :--- | :--- |
| [`endor0420-usb-power/`](endor0420-usb-power/) | Compact USB-C LiPo charger, dual 3.3 V LDO, and USB-UART bridge companion board for **Endor 4.2" (`endor0420`)** | `TP4056` LiPo charger (`U1`, `2.2 kΩ` PROG), 2× `TPRT9080-33GJ5` 3.3 V LDOs (`U2`, `U3`), `CH340K` USB-UART IC (`U4`), 16-pin USB-C (`J1`, `5.1 kΩ` CC pulldowns), 2× 1.25 mm 2-pin connectors (`J2`, `J3`), 4-pin 2.54 mm header (`J4`), red/cyan status LEDs (`D1`, `D2`) |
| [`xm3na-button-board/`](xm3na-button-board/) | Dual-button auxiliary input board for **Hanshow Stellar-XM3N@ (`xm3na`)** | 2× combo switch footprints accepting either MX mechanical (`C49234237`) or 6×6 mm tactile (`C393938`) switches (`SW1`, `SW2`), RC debounce/pull-up network (`100 kΩ`, `1 kΩ`, `100 nF`), 4-pin 2.54 mm header (`J1`) |
| [`xm3na-button-power/`](xm3na-button-power/) | Combined dual-button + USB-C LiPo charger and 3.3 V regulator board for **Hanshow Stellar-XM3N@ (`xm3na`)** | `TP4056` LiPo charger (`U1`, `2.2 kΩ` PROG), `TPRT9080-33GJ5` 3.3 V LDO (`U2`), 16-pin USB-C (`J4`, `5.1 kΩ` CC pulldowns), 2× combo MX/6×6 tactile switches (`SW1`, `SW2`), 2× 1.25 mm 2-pin connectors (`J2`, `J3`), 4-pin 2.54 mm header (`J1`), red/cyan charge LEDs (`D1`, `D2`) |

---

## Folder Structure

Every board folder contains the same layout:

```text
pcb/<board-name>/
├── <board-name>.eprj3/       # EasyEDA Pro folder-format source project (schematic, PCB, panel)
└── exports/
    ├── *_Gerber.zip          # Fabrication Gerbers & Excellon drill files
    ├── *_BOM.csv / .xlsx     # Bill of Materials with LCSC part numbers
    ├── *_PickAndPlace.csv / .xlsx  # SMD centroid placement file
    ├── *_3D.step             # 3D mechanical model for CAD/enclosure checks
    ├── *_PCB.pdf             # Printable PCB layout & schematic PDF
    ├── schematic.png         # Schematic preview image
    ├── pcb_top.png           # Rendered 3D/top board preview
    └── pcb_canvas.png        # 2D PCB copper/silkscreen view
```

---

## How to Order (JLCPCB / PCBWay / etc.)

1. **PCB Fabrication:** Upload `exports/*_Gerber.zip`. Standard **2-layer, 1.6 mm FR-4** (or `0.8 mm` / `1.0 mm` if you want a slimmer stack inside a custom enclosure) works out of the box.
2. **PCBA (Optional SMD Assembly):** Upload `exports/*_BOM.csv` (or `.xlsx`) and `exports/*_PickAndPlace.csv` (or `.xlsx`). All BOM entries already include **LCSC part numbers** (`Cxxxxxx`) for direct part matching.
3. **Inspection:** Check `exports/schematic.png` and `exports/pcb_top.png` before placing your order.

---

## Editing the Designs

1. Open **EasyEDA Pro** (JLCEDA Pro desktop client).
2. Import or open the project directory `pcb/<board-name>/<board-name>.eprj3/`.
3. After editing schematic/PCB layout, re-run DRC and re-export Gerbers, BOM, Pick-and-Place, STEP, and preview images into `exports/`.

---

## Hardware Tips & Safety

- **Verify battery polarity first:** `A1251WR-2P` 1.25 mm JST-style LiPo leads are sold with **both** polarities depending on vendor. Always verify `+` / `-` against the PCB silkscreen with a multimeter before plugging in a LiPo cell!
- **Charge current (`TP4056` `PROG` resistor):** Both charger boards populate a `2.2 kΩ` `RPROG` resistor (`~545 mA` max charge current). Use a LiPo cell rated **≥ 500 mAh** (e.g., `523450` 1000 mAh), or swap the `PROG` resistor to a higher value (`4.7 kΩ ≈ 255 mA`, `10 kΩ ≈ 120 mA`) for smaller cells.
- **USB-C-to-C compatibility:** Both USB-C designs include dual `5.1 kΩ` CC pulldown resistors so modern USB-C PD chargers correctly negotiate 5 V.
- **Dual switch footprints (`SW1`, `SW2`):** On both XM3N@ button boards, each footprint accepts either a low-profile MX mechanical switch (`C49234237`) or a standard `6×6 mm` tactile switch (`C393938`) — populate only one type per switch position.
- **Avoid double-powering:** When using `endor0420-usb-power` with a `CH340K` serial adapter, ensure the target board's battery/LDO rail and any external SWS programmer 3.3 V rail are not fighting each other.

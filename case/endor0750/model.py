"""Parametric 3D-Printed Enclosure & Slide-In Sleeve for Endor0750 7.5" E-Paper Display.

Parametric build123d (OpenCASCADE) model.
Printer constraint: Bambu Lab A1 Mini (180x180mm bed) -> Enclosure 177.5x122.9x10.9mm prints flat;
Case sleeve (181.2x62.0x15.2mm) splits by default into 2 interlocking halves (~97.0x62.0x15.2mm each) that print flat on their backs at 0 deg on a 180x180mm A1 Mini bed, 100% support-free.

Coordinate System (Assembled Mode, viewing FRONT of e-paper display):
  X: Right (+X) / Left (-X), centered on e-paper glass (170.5 mm)
  Y: Up (+Y) / Down (-Y), centered on e-paper glass (111.3 mm)
  Z: Front (+Z) / Back (-Z), Z = 0 is the front face of the e-paper glass
"""

from __future__ import annotations

from dataclasses import dataclass

from build123d import (
    Axis,
    Box,
    BuildPart,
    BuildSketch,
    Cylinder,
    Kind,
    Mode,
    Plane,
    Polygon,
    Rectangle,
    RectangleRounded,
    Shape,
    chamfer,
    extrude,
    fillet,
    loft,
    offset,
)
try:
    from cad_studio.sdk import PartResult, param
except ImportError:
    from dataclasses import dataclass, field as _dc_field
    from typing import Any

    @dataclass
    class PartResult:
        name: str
        shape: Any
        color: str = "#808080"

    def param(default, **_kwargs):
        return _dc_field(default=default)


@dataclass
class Params:
    # --- Display & PCB Parameters ---
    disp_w: float = param(170.5, min=100.0, max=250.0, step=0.5, unit="mm", group="Display & PCB", description="Display width (X)")
    disp_h: float = param(111.3, min=60.0, max=200.0, step=0.5, unit="mm", group="Display & PCB", description="Display height (Y)")
    disp_t: float = param(1.8, min=0.8, max=5.0, step=0.1, unit="mm", group="Display & PCB", description="Display glass + foam thickness")
    pcb_total_h: float = param(4.1, min=1.5, max=10.0, step=0.1, unit="mm", group="Display & PCB", description="PCB + max component height")

    # --- Battery 523450 Parameters ---
    bat_l: float = param(51.5, min=20.0, max=100.0, step=0.5, unit="mm", group="Battery", description="Battery length (Y)")
    bat_w: float = param(34.1, min=15.0, max=80.0, step=0.5, unit="mm", group="Battery", description="Battery width (X)")
    bat_t: float = param(6.0, min=2.0, max=15.0, step=0.2, unit="mm", group="Battery", description="Battery thickness (Z)")

    # --- USB-battery-3V3-mini Parameters ---
    usb_w: float = param(11.1, min=6.0, max=30.0, step=0.1, unit="mm", group="USB Charger", description="USB charger width (X)")
    usb_d: float = param(11.6, min=6.0, max=30.0, step=0.1, unit="mm", group="USB Charger", description="USB charger depth (Y, incl. USB-C)")
    usb_stick_out: float = param(0.8, min=0.0, max=4.0, step=0.1, unit="mm", group="USB Charger", description="USB-C stick-out past PCB")
    usb_pcb_h: float = param(2.1, min=1.0, max=6.0, step=0.1, unit="mm", group="USB Charger", description="USB PCB + SMD height (excl. USB-C)")

    # --- Enclosure Tuning Parameters ---
    wall: float = param(2.0, min=1.4, max=5.0, step=0.1, unit="mm", group="Enclosure", description="Outer wall thickness")
    front_t: float = param(1.0, min=0.6, max=3.0, step=0.1, unit="mm", group="Enclosure", description="Front bezel thickness")
    back_t: float = param(1.6, min=0.8, max=4.0, step=0.1, unit="mm", group="Enclosure", description="Back cover thickness")
    corner_r: float = param(4.0, min=1.0, max=12.0, step=0.5, unit="mm", group="Enclosure", description="Outer corner radius")
    snap_clear: float = param(0.15, min=0.05, max=0.5, step=0.05, unit="mm", group="Enclosure", description="Snap-fit clearance")
    case_clear: float = param(0.25, min=0.1, max=0.8, step=0.05, unit="mm", group="Enclosure", description="Slide sleeve clearance")
    case_h: float = param(62.0, min=35.0, max=100.0, step=1.0, unit="mm", group="Enclosure", description="Slide sleeve height")
    joint_clear: float = param(0.20, min=0.05, max=0.40, step=0.05, unit="mm", group="Enclosure", description="Split sleeve dovetail clearance")

    # --- Assembly ---
    show_case: bool = param(True, group="Assembly", description="Show slide-in case sleeve")
    split_case: bool = param(True, group="Assembly", description="Split slide-in sleeve into 2 interlocking halves for 180x180mm beds")
    show_hardware: bool = param(False, group="Assembly", description="Show reference display, PCB, battery & USB charger")
    print_layout: bool = param(False, group="Assembly", description="Lay parts flat on Z=0 for support-free printing")


def _box_corners(x1: float, y1: float, z1: float, x2: float, y2: float, z2: float) -> Shape:
    return Box(x2 - x1, y2 - y1, z2 - z1).translate(((x1 + x2) / 2.0, (y1 + y2) / 2.0, (z1 + z2) / 2.0))


def _rounded_box(x1: float, y1: float, x2: float, y2: float, z1: float, z2: float, r: float) -> Shape:
    b = _box_corners(x1, y1, z1, x2, y2, z2)
    max_r = min(abs(x2 - x1), abs(y2 - y1)) * 0.45
    rad = min(r, max_r)
    if rad > 0.05:
        v_edges = [e for e in b.edges() if abs(e.bounding_box().size.X) < 0.01 and abs(e.bounding_box().size.Y) < 0.01]
        b = fillet(v_edges, radius=rad)
    return b


def _cyl_z(x: float, y: float, z1: float, z2: float, r: float) -> Shape:
    return Cylinder(r, abs(z2 - z1)).translate((x, y, (z1 + z2) / 2.0))


def _safe_top_chamfer(shape: Shape, width: float) -> Shape:
    try:
        top_face = max(
            [f for f in shape.faces() if abs(f.normal_at().Z - 1.0) < 0.01],
            key=lambda f: f.center().Z,
        )
        return chamfer(top_face.edges(), length=width)
    except Exception:
        return shape


def _chamfered_window_cut(x1: float, y1: float, x2: float, y2: float, z_front: float, chamf_size: float) -> list[Shape]:
    cx, cy = (x1 + x2) / 2.0, (y1 + y2) / 2.0
    w, h = x2 - x1, y2 - y1
    straight = _box_corners(x1, y1, -0.3, x2, y2, z_front + 0.2)

    z_mid = z_front - chamf_size - 0.1
    z_out = z_front + 0.2
    with BuildPart() as loft_bp:
        with BuildSketch(Plane.XY.offset(z_mid)):
            Rectangle(w - 0.2, h - 0.2)
        with BuildSketch(Plane.XY.offset(z_out)):
            Rectangle(w + 2.0 * (chamf_size + 0.2), h + 2.0 * (chamf_size + 0.2))
        loft()
    return [straight, loft_bp.part.translate((cx, cy, 0.0))]


def build(p: Params) -> list[PartResult]:
    # 1. Derived dimensions & coordinate constants
    half_disp_w = p.disp_w / 2.0
    half_disp_h = p.disp_h / 2.0

    bezel_l, bezel_r, bezel_t, bezel_b = 3.3, 3.3, 3.3, 9.7
    win_x1 = -half_disp_w + bezel_l
    win_x2 = half_disp_w - bezel_r
    win_y1 = -half_disp_h + bezel_b
    win_y2 = half_disp_h - bezel_t

    pcb_x1 = -16.8
    pcb_x2 = 15.8
    pcb_y1 = -48.5
    pcb_top_protrude = 3.0
    pcb_arm_h = 10.6
    pcb_arm_right_margin = 2.1
    pcb_arm_x2 = half_disp_w - pcb_arm_right_margin
    pcb_arm_y2 = half_disp_h + pcb_top_protrude
    pcb_arm_y1 = pcb_arm_y2 - pcb_arm_h
    pwr_tab_x2 = 29.0
    pwr_tab_y1 = -15.8
    pwr_tab_y2 = 15.0
    fpc_protrude = 1.8

    led_x = half_disp_w - 5.8
    led_y = half_disp_h + 1.5

    side_margin = 3.5
    bot_margin = 4.5
    top_margin = 7.1

    out_x1 = -half_disp_w - side_margin
    out_x2 = half_disp_w + side_margin
    out_y1 = -half_disp_h - bot_margin
    out_y2 = half_disp_h + top_margin

    wall = p.wall
    cav_x1 = out_x1 + wall
    cav_x2 = out_x2 - wall
    cav_y1 = out_y1 + wall
    cav_y2 = out_y2 - wall
    inner_r = max(0.6, p.corner_r - wall)

    z_front = p.front_t
    z_glass_back = -p.disp_t
    z_pcb_comp_tip = z_glass_back - p.pcb_total_h
    bat_glass_gap = 0.25
    z_bat_top = z_glass_back - bat_glass_gap
    bat_z_clear = 0.25
    z_seam = min(z_bat_top - p.bat_t - bat_z_clear, z_pcb_comp_tip - 1.0)
    z_back = z_seam - p.back_t

    disp_clear = 0.25
    g_pocket_y1 = -half_disp_h - disp_clear
    g_pocket_y2 = half_disp_h + disp_clear

    # Snap-fit geometry (16 perimeter cantilever tabs)
    tab_t = 1.3
    tab_top_z = z_glass_back - 0.60
    detent_out = 0.55
    detent_engage = max(0.15, detent_out - p.snap_clear)
    groove_depth = detent_engage + 0.15
    detent_preload = 0.06
    detent_z_high = tab_top_z - detent_out
    detent_z_low = detent_z_high - 0.90

    # Battery pocket
    bat_pocket_w = p.bat_w + 0.7
    bat_pocket_l = p.bat_l + 0.8
    bat_pocket_x1 = 40.7
    bat_pocket_x2 = bat_pocket_x1 + bat_pocket_w
    bat_pocket_y1 = -31.0
    bat_pocket_y2 = bat_pocket_y1 + bat_pocket_l

    # USB charger pocket
    usb_pcb_d = p.usb_d - p.usb_stick_out
    usb_center_x = 60.0
    usb_clear_xy = 0.25
    usb_pocket_x1 = usb_center_x - p.usb_w / 2.0 - usb_clear_xy
    usb_pocket_x2 = usb_center_x + p.usb_w / 2.0 + usb_clear_xy
    usb_pcb_y1 = cav_y1 + 0.2
    usb_pcb_y2 = usb_pcb_y1 + usb_pcb_d + 0.3
    usb_rail_h = 1.1
    usb_pcb_bot_z = z_seam + usb_rail_h
    usb_pcb_top_z = usb_pcb_bot_z + (p.usb_pcb_h - 1.0)
    usb_port_h = 3.2
    usb_port_center_z = usb_pcb_top_z + usb_port_h / 2.0
    usb_slot_w = 9.8
    usb_slot_z_low = usb_port_center_z - 2.1
    usb_slot_z_high = usb_port_center_z + 2.1

    # =========================================================================
    # 2. TOP PLATE
    # =========================================================================
    top_body = _rounded_box(out_x1, out_y1, out_x2, out_y2, z_seam, z_front, p.corner_r)
    top_cuts: list[Shape] = [
        _rounded_box(cav_x1, cav_y1, cav_x2, cav_y2, z_seam - 1.0, 0.0, inner_r),
        *_chamfered_window_cut(win_x1, win_y1, win_x2, win_y2, z_front, 0.8),
        *_chamfered_window_cut(led_x - 1.3, led_y - 1.2, led_x + 1.3, led_y + 1.2, z_front, 0.5),
        _box_corners(usb_center_x - usb_slot_w / 2.0, out_y1 - 0.5, z_seam - 0.5, usb_center_x + usb_slot_w / 2.0, cav_y1 + 0.5, usb_slot_z_high),
        _box_corners(usb_center_x - 6.0, out_y1 - 0.5, z_seam - 0.5, usb_center_x + 6.0, out_y1 + 0.9, usb_slot_z_high + 0.8),
        _box_corners(-47.5, out_y1 - 0.5, z_seam - 0.2, -40.5, out_y1 + 1.0, z_seam + 0.9),
    ]

    def _make_snap_groove_tool(side: str, c1: float, c2: float) -> Shape:
        cut_lead_in = 0.2
        z_mid1 = detent_z_low + detent_preload + (groove_depth - detent_engage)
        z_mid2 = detent_z_high + 0.25
        z_bot = z_mid1 - (groove_depth + cut_lead_in)
        z_top = z_mid2 + (groove_depth + cut_lead_in)

        if side in ("L", "R"):
            dir_sign = 1.0 if side == "R" else -1.0
            x_wall = cav_x2 if side == "R" else cav_x1
            x_in = x_wall - dir_sign * cut_lead_in
            x_out = x_wall + dir_sign * groove_depth
            with BuildPart() as bp:
                with BuildSketch(Plane.XZ.offset(-c1)):
                    Polygon((x_in, z_bot), (x_out, z_mid1), (x_out, z_mid2), (x_in, z_top), align=None)
                extrude(amount=c2 - c1)
            return bp.part
        else:
            dir_sign = 1.0 if side == "T" else -1.0
            y_wall = cav_y2 if side == "T" else cav_y1
            y_in = y_wall - dir_sign * cut_lead_in
            y_out = y_wall + dir_sign * groove_depth
            with BuildPart() as bp:
                with BuildSketch(Plane.YZ.offset(c1)):
                    Polygon((y_in, z_bot), (y_out, z_mid1), (y_out, z_mid2), (y_in, z_top), align=None)
                extrude(amount=c2 - c1)
            return bp.part

    groove_specs = [
        ("L", -45.5, -32.5), ("L", -6.5, 6.5), ("L", 32.5, 45.5),
        ("R", -45.5, -32.5), ("R", -6.5, 6.5), ("R", 32.5, 45.5),
        ("T", -74.5, -61.5), ("T", -41.5, -28.5), ("T", -6.5, 6.5), ("T", 28.5, 41.5), ("T", 61.5, 74.5),
        ("B", -74.5, -61.5), ("B", -32.5, -19.5), ("B", 14.5, 26.5), ("B", 33.5, 46.5), ("B", 70.5, 81.5),
    ]
    for side, c1, c2 in groove_specs:
        top_cuts.append(_make_snap_groove_tool(side, c1, c2))

    top_body = top_body - top_cuts
    try:
        top_front_face = max(
            [f for f in top_body.faces() if abs(f.normal_at().Z - 1.0) < 0.01],
            key=lambda f: f.center().Z,
        )
        outer_loop_edges = [
            e for e in top_front_face.edges()
            if abs(e.bounding_box().min.X - out_x1) < 0.1
            or abs(e.bounding_box().max.X - out_x2) < 0.1
            or abs(e.bounding_box().min.Y - out_y1) < 0.1
            or abs(e.bounding_box().max.Y - out_y2) < 0.1
        ]
        if outer_loop_edges:
            top_body = chamfer(outer_loop_edges, length=0.4)
    except Exception:
        pass

    # =========================================================================
    # 3. BASE PLATE
    # =========================================================================
    base_body = _rounded_box(out_x1, out_y1, out_x2, out_y2, z_back, z_seam, p.corner_r)
    base_adds: list[Shape] = []

    guide_h = 3.6
    side_guide_t = 1.10
    top_align_t = 1.25
    top_align_len = 6.0
    g_x1 = cav_x1 + p.snap_clear
    g_x2 = cav_x2 - p.snap_clear
    g_y1 = cav_y1 + p.snap_clear
    g_y2 = cav_y2 - p.snap_clear
    z_glass_support = z_glass_back - 0.15
    z_glass_guide_top = -0.45

    for x1, y1, x2, y2 in [
        (g_x1 + 3.5, g_y2 - top_align_t, g_x1 + 3.5 + top_align_len, g_y2),
        (g_x2 - 3.5 - top_align_len, g_y2 - top_align_t, g_x2 - 3.5, g_y2),
    ]:
        base_adds.append(_box_corners(x1, y1, z_seam - 0.1, x2, y2, z_seam + guide_h))

    for x1, y1, x2, y2 in [
        (g_x1, -54.5, g_x1 + side_guide_t, -47.5),
        (g_x1, -30.5, g_x1 + side_guide_t, -8.5),
        (g_x1, 8.5, g_x1 + side_guide_t, 30.5),
        (g_x1, 47.5, g_x1 + side_guide_t, 54.5),
        (g_x2 - side_guide_t, -54.5, g_x2, -47.5),
        (g_x2 - side_guide_t, -30.5, g_x2, -8.5),
        (g_x2 - side_guide_t, 8.5, g_x2, 30.5),
        (g_x2 - side_guide_t, 47.5, g_x2, 54.5),
        (-82.5, g_y1, -76.5, g_pocket_y1),
        (-59.5, g_y1, -49.0, g_pocket_y1),
        (-38.5, g_y1, -34.5, g_pocket_y1),
        (-18.0, g_y1, -11.0, g_pocket_y1),
        (48.0, g_y1, 52.0, g_pocket_y1),
        (-80.0, g_pocket_y2, -50.0, g_pocket_y2 + 1.25),
        (-40.0, g_pocket_y2, -20.0, g_pocket_y2 + 1.25),
    ]:
        base_adds.append(_box_corners(x1, y1, z_seam - 0.1, x2, y2, z_glass_guide_top))

    def _make_snap_tab(side: str, c1: float, c2: float) -> Shape:
        z0 = z_seam - 0.1
        z1 = detent_z_low - detent_out
        z2 = detent_z_low
        z3 = detent_z_high
        z4 = tab_top_z
        if side in ("L", "R"):
            dir_sign = 1.0 if side == "R" else -1.0
            x_outer = (cav_x2 - p.snap_clear) if side == "R" else (cav_x1 + p.snap_clear)
            x_inner = x_outer - dir_sign * tab_t
            x_tip = x_outer + dir_sign * detent_out
            with BuildPart() as bp:
                with BuildSketch(Plane.XZ.offset(-c1)):
                    Polygon(
                        (x_inner, z0), (x_outer, z0), (x_outer, z1),
                        (x_tip, z2), (x_tip, z3), (x_outer, z4), (x_inner, z4),
                        align=None,
                    )
                extrude(amount=c2 - c1)
            return bp.part
        else:
            dir_sign = 1.0 if side == "T" else -1.0
            y_outer = (cav_y2 - p.snap_clear) if side == "T" else (cav_y1 + p.snap_clear)
            y_inner = y_outer - dir_sign * tab_t
            y_tip = y_outer + dir_sign * detent_out
            with BuildPart() as bp:
                with BuildSketch(Plane.YZ.offset(c1)):
                    Polygon(
                        (y_inner, z0), (y_outer, z0), (y_outer, z1),
                        (y_tip, z2), (y_tip, z3), (y_outer, z4), (y_inner, z4),
                        align=None,
                    )
                extrude(amount=c2 - c1)
            return bp.part

    for side, c1, c2 in [
        ("L", -45.0, -33.0), ("L", -6.0, 6.0), ("L", 33.0, 45.0),
        ("R", -45.0, -33.0), ("R", -6.0, 6.0), ("R", 33.0, 45.0),
        ("T", -74.0, -62.0), ("T", -41.0, -29.0), ("T", -6.0, 6.0), ("T", 29.0, 41.0), ("T", 62.0, 74.0),
        ("B", -74.0, -62.0), ("B", -32.0, -20.0), ("B", 15.0, 26.0), ("B", 34.0, 46.0), ("B", 71.0, 81.0),
    ]:
        base_adds.append(_make_snap_tab(side, c1, c2))

    # Battery 523450 retaining cradle walls (all rise to z_glass_support)
    bat_wall_t = 1.4
    for x1, y1, x2, y2, r in [
        (bat_pocket_x1 - bat_wall_t, bat_pocket_y2, bat_pocket_x2 + bat_wall_t, bat_pocket_y2 + bat_wall_t, 0.3),
        (bat_pocket_x1 - bat_wall_t, bat_pocket_y1 - bat_wall_t, bat_pocket_x1, bat_pocket_y2 + 0.4, 0.3),
        (bat_pocket_x2, bat_pocket_y1 - bat_wall_t, bat_pocket_x2 + bat_wall_t, bat_pocket_y2 + 0.4, 0.3),
        (bat_pocket_x1 - bat_wall_t, bat_pocket_y1 - bat_wall_t, 52.5, bat_pocket_y1, 0.3),
        (67.5, bat_pocket_y1 - bat_wall_t, bat_pocket_x2 + bat_wall_t, bat_pocket_y1, 0.3),
    ]:
        base_adds.append(_safe_top_chamfer(_rounded_box(x1, y1, x2, y2, z_seam - 0.1, z_glass_support, r), 0.3))

    # USB cradle rails & retaining walls
    usb_wall_t = 1.2
    usb_rail_w = 1.4
    usb_backstop_in = 1.6
    chg_led_y = usb_pcb_y2 - 3.0
    for x1, y1, x2, y2 in [
        (usb_pocket_x1 - 0.2, usb_pcb_y1, usb_pocket_x1 + usb_rail_w, usb_pcb_y2 + 0.2),
        (usb_pocket_x2 - usb_rail_w, usb_pcb_y1, usb_pocket_x2 + 0.2, chg_led_y - 2.5),
        (usb_pocket_x2 - usb_rail_w, chg_led_y + 0.9, usb_pocket_x2 + 0.2, usb_pcb_y2 + 0.2),
    ]:
        base_adds.append(_box_corners(x1, y1, z_seam - 0.1, x2, y2, z_seam + usb_rail_h))

    usb_wall_l = _box_corners(usb_pocket_x1 - usb_wall_t, usb_pcb_y1, z_seam - 0.1, usb_pocket_x1, usb_pcb_y2 + usb_wall_t, z_glass_support) + \
        _box_corners(usb_pocket_x1 - usb_wall_t, usb_pcb_y2, z_seam - 0.1, usb_pocket_x1 + usb_backstop_in, usb_pcb_y2 + usb_wall_t, z_glass_support)
    base_adds.append(_safe_top_chamfer(usb_wall_l, 0.3))

    usb_wall_r = _box_corners(usb_pocket_x2, usb_pcb_y1, z_seam - 0.1, usb_pocket_x2 + usb_wall_t, usb_pcb_y2 + usb_wall_t, z_glass_support) + \
        _box_corners(usb_pocket_x2 - usb_backstop_in, usb_pcb_y2, z_seam - 0.1, usb_pocket_x2 + usb_wall_t, usb_pcb_y2 + usb_wall_t, z_glass_support)
    base_adds.append(_safe_top_chamfer(usb_wall_r, 0.3))

    base_adds.append(
        _box_corners(usb_center_x - usb_slot_w / 2.0 + 0.15, out_y1 + 0.9, z_seam - 0.1, usb_center_x + usb_slot_w / 2.0 - 0.15, cav_y1 - 0.1, usb_slot_z_low)
    )

    # 9 anti-warp glass-support plateaus
    for x1, y1, x2, y2, r in [
        (-82.5, 2.0, -52.5, 52.5, 2.5),
        (-82.5, -52.5, -52.5, -2.0, 2.5),
        (-49.0, 2.0, -19.5, 52.5, 2.5),
        (-49.0, -52.5, -19.5, -2.0, 2.5),
        (32.0, 25.5, 82.5, 45.5, 2.0),
        (18.5, 18.5, 29.5, 45.5, 1.8),
        (79.0, -36.0, 82.5, 22.5, 1.2),
        (70.0, -52.5, 82.5, -40.0, 1.5),
        (18.5, -52.5, 42.0, -44.0, 1.5),
    ]:
        base_adds.append(_safe_top_chamfer(_rounded_box(x1, y1, x2, y2, z_seam - 0.1, z_glass_support, r), 0.4))

    base_body = base_body + base_adds
    base_body = base_body - _cyl_z(usb_center_x, chg_led_y, z_back - 0.5, z_seam + 0.5, 0.9)

    # =========================================================================
    # 4. SLIDE-IN CASE SLEEVE (45° chamfered front lip for flat-on-back printing)
    # =========================================================================
    case_body: Shape | None = None
    case_left: Shape | None = None
    case_right: Shape | None = None
    c_out_y2 = 0.0
    c_out_z1 = z_back - p.case_clear / 2.0 - 1.6
    if p.show_case:
        c_wall = 1.6
        c_front_lip_overlap = 2.2
        lip_top_land = 0.4
        top_outer_chamf = 0.4
        c_cl = p.case_clear

        c_in_x1 = out_x1 - c_cl
        c_in_x2 = out_x2 + c_cl
        c_in_y1 = out_y1 - c_cl
        c_in_z1 = z_back - c_cl / 2.0
        c_in_z2 = z_front + c_cl / 2.0

        lip_chamf = c_cl + c_front_lip_overlap
        z_chamf_start = c_in_z2 - top_outer_chamf
        z_chamf_top = z_chamf_start + lip_chamf

        c_out_x1 = c_in_x1 - c_wall
        c_out_x2 = c_in_x2 + c_wall
        c_out_y1 = c_in_y1 - c_wall
        c_out_y2 = c_out_y1 + p.case_h
        c_out_z1 = c_in_z1 - c_wall
        c_out_z2 = z_chamf_top + lip_top_land
        c_out_r = p.corner_r + c_wall

        case_outer = _box_corners(c_out_x1, c_out_y1, c_out_z1, c_out_x2, c_out_y2, c_out_z2)
        z_edges = [e for e in case_outer.edges() if abs(e.bounding_box().size.X) < 0.01 and abs(e.bounding_box().size.Y) < 0.01]
        bot_edges = [e for e in z_edges if abs(e.center().Y - c_out_y1) < 0.1]
        if bot_edges:
            case_outer = fillet(bot_edges, radius=c_out_r)
        # Chamfer only the outer front perimeter before cutting the cavity
        case_outer = _safe_top_chamfer(case_outer, top_outer_chamf)

        y_cut_top = c_out_y2 + 12.0
        cx = (c_in_x1 + c_in_x2) / 2.0
        cy = (c_in_y1 + y_cut_top) / 2.0
        w1 = c_in_x2 - c_in_x1
        h1 = y_cut_top - c_in_y1
        r1 = min(p.corner_r + c_cl, min(w1, h1) * 0.45)
        w2 = w1 - 2.0 * lip_chamf
        h2 = h1 - 2.0 * lip_chamf
        r2 = max(0.2, min(r1 - lip_chamf, min(w2, h2) * 0.45))

        with BuildPart() as cav_bp:
            with BuildSketch(Plane.XY.offset(c_in_z1)):
                RectangleRounded(w1, h1, radius=r1)
            extrude(amount=z_chamf_start - c_in_z1)
            with BuildSketch(Plane.XY.offset(z_chamf_start)):
                RectangleRounded(w1, h1, radius=r1)
            with BuildSketch(Plane.XY.offset(z_chamf_top)):
                RectangleRounded(w2, h2, radius=r2)
            loft(ruled=True)
            with BuildSketch(Plane.XY.offset(z_chamf_top)):
                RectangleRounded(w2, h2, radius=r2)
            extrude(amount=(c_out_z2 + 1.0) - z_chamf_top)

        cavity_cut = cav_bp.part.translate((cx, cy, 0.0))
        case_body = case_outer - cavity_cut

        if p.split_case:
            # Flush alternating dovetail joints in the existing 1.6 mm back wall (X = 0)
            y_back_start = c_in_y1 + lip_chamf
            back_span = c_out_y2 - y_back_start
            dt_depth = 6.5
            dt_half_neck = 4.0
            dt_half_head = 6.0
            dt_fillet = 0.8

            if back_span >= 34.0:
                lobes = [
                    (y_back_start + back_span * 0.28, 1.0),   # Lower: Left -> Right
                    (y_back_start + back_span * 0.72, -1.0),  # Upper: Right -> Left
                ]
            else:
                lobes = [(y_back_start + back_span * 0.50, 1.0)]

            mask_x1 = c_out_x1 - 10.0
            mask_x2 = c_out_x2 + 10.0
            mask_y1 = c_out_y1 - 10.0
            mask_y2 = c_out_y2 + 10.0
            half_clear = p.joint_clear / 2.0

            with BuildSketch(Plane.XY) as left_sk:
                Polygon(
                    (mask_x1, mask_y1), (0.0, mask_y1), (0.0, mask_y2), (mask_x1, mask_y2),
                    align=None,
                )
                for y0, sign in lobes:
                    if sign > 0:
                        Polygon(
                            (-0.2, y0 - dt_half_neck),
                            (dt_depth, y0 - dt_half_head),
                            (dt_depth, y0 + dt_half_head),
                            (-0.2, y0 + dt_half_neck),
                            align=None,
                            mode=Mode.ADD,
                        )
                    else:
                        Polygon(
                            (0.2, y0 - dt_half_neck),
                            (-dt_depth, y0 - dt_half_head),
                            (-dt_depth, y0 + dt_half_head),
                            (0.2, y0 + dt_half_neck),
                            align=None,
                            mode=Mode.SUBTRACT,
                        )
            left_face_raw = left_sk.sketch.faces()[0]
            seam_verts = [
                v for v in left_face_raw.vertices()
                if abs(v.X) <= dt_depth + 0.5 and c_out_y1 <= v.Y <= c_out_y2
            ]
            if seam_verts:
                left_face_raw = fillet(seam_verts, radius=dt_fillet)

            with BuildSketch(Plane.XY) as big_sk:
                Polygon(
                    (mask_x1, mask_y1), (mask_x2, mask_y1), (mask_x2, mask_y2), (mask_x1, mask_y2),
                    align=None,
                )
            big_face = big_sk.sketch.faces()[0]
            right_face_raw = big_face - left_face_raw

            left_face = offset(left_face_raw, amount=-half_clear, kind=Kind.ARC)
            right_face = offset(right_face_raw, amount=-half_clear, kind=Kind.ARC)

            z_mask_bot = c_out_z1 - 2.0
            z_mask_h = (c_out_z2 + 2.0) - z_mask_bot
            mask_left = extrude(left_face, amount=z_mask_h).translate((0.0, 0.0, z_mask_bot))
            mask_right = extrude(right_face, amount=z_mask_h).translate((0.0, 0.0, z_mask_bot))

            case_left = case_body & mask_left
            case_right = case_body & mask_right

    # =========================================================================
    # 5. PRINT LAYOUT OR REFERENCE HARDWARE
    # =========================================================================
    if p.print_layout:
        top_body = top_body.rotate(Axis.X, 180).translate((-100.0, 0.0, z_front))
        base_body = base_body.translate((100.0, 0.0, -z_back))
        if case_left is not None and case_right is not None:
            y_shift = top_body.bounding_box().min.Y - 10.0 - c_out_y2
            case_left = case_left.translate((-8.0, y_shift, -c_out_z1))
            case_right = case_right.translate((8.0, y_shift, -c_out_z1))
        elif case_body is not None:
            case_body = case_body.translate((0.0, top_body.bounding_box().min.Y - 10.0 - c_out_y2, -c_out_z1))

    results = [
        PartResult(name="Top Plate", shape=top_body, color="#73a6cc"),
        PartResult(name="Base Plate", shape=base_body, color="#bfc4cc"),
    ]
    if case_left is not None and case_right is not None:
        results.append(PartResult(name="Case Left", shape=case_left, color="#5985ad"))
        results.append(PartResult(name="Case Right", shape=case_right, color="#4a7599"))
    elif case_body is not None:
        results.append(PartResult(name="Case", shape=case_body, color="#5985ad"))

    if p.show_hardware and not p.print_layout:
        hw_glass = _box_corners(-half_disp_w, -half_disp_h, z_glass_back, half_disp_w, half_disp_h, 0.0)
        hw_pcb = (
            _box_corners(pcb_x1, pcb_y1, z_glass_back - 0.9, pcb_x2, pcb_arm_y2, z_glass_back)
            + _box_corners(pcb_x1, pcb_arm_y1, z_glass_back - 0.9, pcb_arm_x2, pcb_arm_y2, z_glass_back)
            + _box_corners(pcb_x2 - 0.5, pwr_tab_y1, z_glass_back - 0.9, pwr_tab_x2, pwr_tab_y2, z_glass_back)
            + _box_corners(pcb_x1 + 1.0, pcb_y1 + 1.0, z_glass_back - 2.9, pcb_x2 - 1.0, pcb_arm_y2 - 2.0, z_glass_back - 0.7)
            + _box_corners(20.0, pwr_tab_y1 + 1.5, z_pcb_comp_tip, pwr_tab_x2 - 1.0, pwr_tab_y2 - 1.5, z_glass_back - 0.7)
            + _box_corners(-9.5, -half_disp_h - fpc_protrude, z_glass_back - 0.9, 6.0, pcb_y1 + 2.0, z_glass_back)
        )
        bat_xc = (bat_pocket_x1 + bat_pocket_x2) / 2.0
        bat_yc = (bat_pocket_y1 + bat_pocket_y2) / 2.0
        hw_bat = _box_corners(bat_xc - p.bat_w / 2.0, bat_yc - p.bat_l / 2.0, z_seam, bat_xc + p.bat_w / 2.0, bat_yc + p.bat_l / 2.0, z_seam + p.bat_t)
        hw_usb = (
            _box_corners(usb_center_x - p.usb_w / 2.0, usb_pcb_y1, usb_pcb_bot_z, usb_center_x + p.usb_w / 2.0, usb_pcb_y1 + usb_pcb_d, usb_pcb_top_z)
            + _box_corners(usb_center_x - 4.5, usb_pcb_y1 - p.usb_stick_out, usb_pcb_top_z - 0.2, usb_center_x + 4.5, usb_pcb_y1 + 6.5, usb_pcb_top_z + usb_port_h)
        )
        results.extend([
            PartResult(name="REF: E-Paper Glass", shape=hw_glass, color="#ebebe6"),
            PartResult(name="REF: Endor0750 PCB", shape=hw_pcb, color="#1f8c38"),
            PartResult(name="REF: Battery 523450", shape=hw_bat, color="#bfc7d1"),
            PartResult(name="REF: USB-battery-3V3-mini", shape=hw_usb, color="#262633"),
        ])

    return results
